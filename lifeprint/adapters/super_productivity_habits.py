"""Sync Super Productivity simpleCounter habits and handle local interactive check-ins."""

import json
import uuid

from .common import SyncError
from .super_productivity import MAX_BACKUP_BYTES, file_stamp, latest_backup
from ..config import get_zone, now
from ..database import transaction, valid_day
from ..inputs import decode_json, read_input
from ..sp_scope import activate_provider, active_scope

VALID_HABIT_TYPES = frozenset({"ClickCounter", "StopWatch", "RepeatedCountdownReminder"})
MAX_HABIT_VALUE = 86_400_000


def extract_habits_from_backup(backup_obj, *, observed=None):
    """Extract Super Productivity simpleCounter habits and their daily values."""
    state = backup_obj.get("data", backup_obj)
    sc = state.get("simpleCounter")
    if not isinstance(sc, dict) or not isinstance(sc.get("entities"), dict):
        raise ValueError("Incomplete habit collection.")
    entities = sc["entities"]
    ids = sc.get("ids", list(entities))
    if not isinstance(ids, list) or len(ids) != len(entities) or set(ids) != entities.keys():
        raise ValueError("Incomplete habit list.")
    stamp_iso = now().isoformat()

    habits = []
    days = []
    for order, hid in enumerate(ids):
        item = entities.get(hid)
        if (not isinstance(item, dict) or not isinstance(hid, str) or not hid or len(hid) > 128
                or hid.startswith("local:") or item.get("id", hid) != hid
                or not isinstance(item.get("countOnDay", {}), dict)):
            raise ValueError("Invalid habit record.")
        clean_id = str(item.get("id") or hid or "")[:128]
        if not clean_id:
            continue
        title = (str(item.get("title") or "Untitled habit")[:200]).strip() or "Untitled habit"
        ctype = str(item.get("type") or "ClickCounter")[:64]
        is_enabled = 1 if item.get("isEnabled", True) else 0
        is_on = 1 if item.get("isOn") else 0
        is_track = 1 if item.get("isTrackStreaks", True) else 0
        min_val = max(1, int(item.get("streakMinValue") or 1))
        habits.append((
            clean_id, title, ctype, is_enabled, is_on, is_track, min_val, order, stamp_iso, "super_productivity"
        ))

        for raw_day, value in item.get("countOnDay", {}).items():
            try:
                day = valid_day(raw_day)
            except (ValueError, TypeError):
                continue
            # Only an explicit, valid observation (including zero) can supersede
            # a local edit. Do not coerce false, null or a damaged value to zero.
            if type(value) is not int or not 0 <= value <= MAX_HABIT_VALUE:
                value = None
            if observed is not None:
                observed[clean_id, day] = value
            if value:
                days.append((clean_id, day, value))
    return habits, days


def sync_habits_state(db, paths, cfg, *, backup_data=None):
    """Synchronize SP simpleCounter habits while preserving local habits and active check-in overrides."""
    scope = activate_provider(db, cfg)
    stamp = None
    if backup_data is None:
        try:
            backup_path = latest_backup(cfg.get("super-productivity-path", ""), paths)
            stamp = json.dumps(file_stamp(backup_path))
            previous = db.execute("SELECT value FROM app_state WHERE key='sp_habits_backup'").fetchone()
            if previous and previous[0] == stamp:
                return {"unchanged": True}
            backup_data = decode_json(read_input(backup_path, MAX_BACKUP_BYTES))
            if json.dumps(file_stamp(backup_path)) != stamp:
                return {"unchanged": True}
        except (SyncError, OSError, ValueError):
            return {"habits": 0, "days": 0}

    observed = {}
    try:
        habits, days = extract_habits_from_backup(backup_data, observed=observed)
    except (ValueError, AttributeError, TypeError, OverflowError):
        # Some task-only exports have no counters. Never reconcile them as an empty list.
        return {"unchanged": True, "incomplete": True}
    sp_ids = {h[0] for h in habits}
    with transaction(db):
        if active_scope(db) != scope:
            return {"unchanged": True}
        for (hid, day), value in observed.items():
            if value is None:
                prior = db.execute("SELECT value FROM sp_habit_days WHERE habit_id=? AND day=?", (hid, day)).fetchone()
                if prior:
                    days.append((hid, day, prior[0]))
        db.execute(
            "DELETE FROM sp_habit_days WHERE habit_id IN (SELECT id FROM sp_habits WHERE source='super_productivity')"
        )
        db.execute("DELETE FROM sp_habits WHERE source='super_productivity'")
        db.executemany(
            """INSERT OR REPLACE INTO sp_habits
               (id,title,type,is_enabled,is_on,is_track_streaks,streak_min_value,sort_order,updated_at,source)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            habits,
        )
        db.executemany(
            "INSERT OR REPLACE INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)",
            days,
        )
        # Reconcile local interactive check-in overrides with freshly imported backup
        overrides = db.execute(
            "SELECT habit_id,day,value,base_value FROM sp_habit_overrides"
        ).fetchall()
        for ov in overrides:
            hid, day, ov_val, base_val = ov["habit_id"], ov["day"], int(ov["value"]), int(ov["base_value"])
            if hid not in sp_ids:
                continue
            b_val = observed.get((hid, day))
            if b_val is not None and b_val != base_val:
                # External Super Productivity state changed for this day; retire local override.
                db.execute("DELETE FROM sp_habit_overrides WHERE habit_id=? AND day=?", (hid, day))
            elif ov_val > 0:
                db.execute(
                    "INSERT OR REPLACE INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)",
                    (hid, day, ov_val),
                )
            else:
                db.execute("DELETE FROM sp_habit_days WHERE habit_id=? AND day=?", (hid, day))

        if stamp is not None:
            db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_habits_backup',?)", (stamp,))
    return {"habits": len(habits), "days": len(days)}


def perform_habit_action(
    db,
    paths,
    cfg,
    action,
    *,
    habit_id=None,
    title=None,
    habit_type="ClickCounter",
    streak_min_value=1,
    day=None,
    delta=None,
    value=None,
    enabled=None,
    token=None,
):
    """Execute interactive habit actions (toggle/step/set/add/delete/enable) cleanly in SQLite."""
    from ..habits import options, store
    zone = get_zone(cfg["timezone"])
    today_iso = now().astimezone(zone).date().isoformat()
    stamp_iso = now().isoformat()

    if action == "add":
        clean_title = str(title or "").strip()[:200]
        if not clean_title:
            raise ValueError("Habit title cannot be empty.")
        ctype = str(habit_type or "ClickCounter").strip()
        if ctype not in VALID_HABIT_TYPES:
            raise ValueError(f"Unsupported habit type: {ctype}")
        goal = max(1, min(MAX_HABIT_VALUE, int(streak_min_value or 1)))
        new_id = "local:" + uuid.uuid4().hex[:12]
        with transaction(db):
            max_sort = db.execute("SELECT coalesce(max(sort_order), -1) FROM sp_habits").fetchone()[0]
            db.execute(
                """INSERT INTO sp_habits
                   (id,title,type,is_enabled,is_on,is_track_streaks,streak_min_value,sort_order,updated_at,source)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (new_id, clean_title, ctype, 1, 0, 1, goal, int(max_sort) + 1, stamp_iso, "local"),
            )
            store(db, new_id, {"created": today_iso})
        return {"ok": True, "action": "add", "habit_id": new_id, "title": clean_title}

    hid = str(habit_id or "").strip()
    if not hid:
        raise ValueError("Habit ID is required.")
    h = db.execute(
        "SELECT id,title,type,is_enabled,streak_min_value,source FROM sp_habits WHERE id=?",
        (hid,),
    ).fetchone()
    if not h:
        raise ValueError(f"Unknown habit: {hid}")

    if action == "delete":
        if options(db, hid).get("timer"):
            raise ValueError("Stop the timer before deleting.")
        if h["source"] != "local":
            raise ValueError("Synced Super Productivity habits cannot be deleted; hide them instead.")
        with transaction(db):
            db.execute("DELETE FROM sp_habit_days WHERE habit_id=?", (hid,))
            db.execute("DELETE FROM sp_habit_overrides WHERE habit_id=?", (hid,))
            db.execute("DELETE FROM sp_habits WHERE id=?", (hid,))
            db.execute("DELETE FROM app_state WHERE key=?", ("habit:" + hid,))
        return {"ok": True, "action": "delete", "habit_id": hid}

    if action == "enable":
        with transaction(db):
            p = options(db, hid)
            active = h["is_enabled"] and not p.get("archived")
            next_en = int(not active if enabled is None else bool(enabled))
            if p.get("timer"):
                raise ValueError("Stop the timer before archiving.")
            if h["source"] == "local":
                db.execute("UPDATE sp_habits SET is_enabled=?, updated_at=? WHERE id=?", (next_en, stamp_iso, hid))
            else:
                store(db, hid, {**p, "archived": not next_en})
        return {"ok": True, "action": "enable", "habit_id": hid, "is_enabled": bool(next_en)}

    target_day = valid_day(day) if day else today_iso
    if target_day > today_iso:
        raise ValueError("Cannot log habit values for a future date.")

    with transaction(db):
        h = db.execute("SELECT type,streak_min_value,source FROM sp_habits WHERE id=?", (hid,)).fetchone()
        if not h:
            raise ValueError("This habit is no longer available.")
        p = options(db, hid)
        if p.get("timer"):
            raise ValueError("Stop the timer before changing a check-in.")
        if p.get("rules") or (p.get("auto") and target_day >= p["since"]):
            raise ValueError("This day is tracked automatically.")
        if target_day in p.get("skips", []):
            raise ValueError("Resume this day before adding a check-in.")
        thresh = p.get("goal", max(1, int(h["streak_min_value"] or 1)))
        cur_row = db.execute("SELECT value FROM sp_habit_days WHERE habit_id=? AND day=?", (hid, target_day)).fetchone()
        cur_val = int(cur_row[0]) if cur_row else 0

        from ..workspace import task_values
        floor = task_values(db, p, h["type"], thresh, today_iso, zone).get(target_day, 0)
        if floor >= thresh and action == "toggle":
            raise ValueError("This goal is met by linked tasks. Unlink the task or reopen it in Super Productivity.")
        previous = p.pop("_undo", None)
        change = p.pop("_lastChange", None)
        if action == "undo":
            # A late click must never undo a newer edit or a provider correction.
            if (not token or not change or change["token"] != token or change["day"] != target_day
                    or change["after"] != cur_val or change["floor"] != floor):
                raise ValueError("This entry changed. Review it before editing again.")
            if h["source"] == "super_productivity" and not db.execute(
                    "SELECT 1 FROM sp_habit_overrides WHERE habit_id=? AND day=? AND value=?",
                    (hid, target_day, cur_val)).fetchone():
                raise ValueError("This entry was updated by Super Productivity.")
            next_val = change["before"]
            if change.get("prior"):
                p["_undo"] = change["prior"]
        elif action == "toggle":
            next_val = 0 if cur_val >= thresh else thresh
            if previous and len(previous) == 3 and previous[:2] == [target_day, cur_val] and cur_val == thresh:
                next_val = previous[2]
            elif 0 < cur_val < thresh:
                p["_undo"] = [target_day, thresh, cur_val]
        elif action == "step":
            step = int(delta) if delta is not None else (900_000 if h["type"] == "StopWatch" else 1)
            next_val = max(0, min(MAX_HABIT_VALUE, max(cur_val, floor) + step))
        elif action == "set":
            next_val = max(0, min(MAX_HABIT_VALUE, int(value or 0)))
        else:
            raise ValueError(f"Unsupported habit action: {action}")

        if floor and action == "step" and next_val <= floor and step < 0:
            next_val = min(cur_val, floor)
            if previous and previous[:2] == [target_day, cur_val] and len(previous) == 4 and previous[3] == floor:
                next_val = previous[2]
        elif floor and action == "step" and cur_val < floor and next_val > floor:
            p["_undo"] = [target_day, next_val, cur_val, floor]
        receipt = None
        if action in ("step", "toggle") and next_val != cur_val:
            receipt = uuid.uuid4().hex
            p["_lastChange"] = {"day": target_day, "before": cur_val, "after": next_val,
                                "token": receipt, "prior": previous, "floor": floor}
        if previous or change or receipt or "_undo" in p:
            store(db, hid, p)
        if next_val > 0:
            db.execute(
                "INSERT OR REPLACE INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)",
                (hid, target_day, next_val),
            )
        else:
            db.execute("DELETE FROM sp_habit_days WHERE habit_id=? AND day=?", (hid, target_day))

        if h["source"] == "super_productivity":
            ov_row = db.execute(
                "SELECT base_value FROM sp_habit_overrides WHERE habit_id=? AND day=?",
                (hid, target_day),
            ).fetchone()
            base_val = int(ov_row[0]) if ov_row else cur_val
            db.execute(
                "INSERT OR REPLACE INTO sp_habit_overrides(habit_id,day,value,base_value,updated_at) VALUES (?,?,?,?,?)",
                (hid, target_day, next_val, base_val, stamp_iso),
            )

    return {
        "ok": True,
        "action": action,
        "habit_id": hid,
        "day": target_day,
        "value": max(floor, next_val),
        "undo": receipt,
        "done": max(floor, next_val) >= thresh,
    }
