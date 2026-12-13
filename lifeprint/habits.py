"""Lifeprint-only habit preferences and derived check-ins. Never modify a provider."""
import json
from datetime import date, datetime, timedelta
from uuid import uuid4

from .config import get_zone, now
from .workspace import task_values
from .database import anki_days, effective, productivity_days, transaction, valid_day

SOURCES = {"": ("Manual", ""), "readest": ("Readest", "min"), "anki": ("Anki", "reviews"),
           "github": ("GitHub", "commits"), "journal": ("Journal", "words"),
           "chess": ("Chess", "games"), "super_productivity": ("Super Productivity", "min")}
ICONS = ("book", "run", "water", "mind", "pen", "moon", "code", "heart", "star", "clock")
COLORS = ("#8FB8E8", "#89C5A2", "#83C9D9", "#B5A1DD", "#DBC588", "#969FDE", "#E5AF78", "#D99CA8")
WEEK = list(range(7))


def options(db, hid):
    row = db.execute("SELECT value FROM app_state WHERE key=?", ("habit:" + hid,)).fetchone()
    return json.loads(row[0]) if row else {}


def store(db, hid, prefs):
    db.execute("INSERT OR REPLACE INTO app_state VALUES (?,?)", ("habit:" + hid, json.dumps(prefs)))
    db.execute("UPDATE analytics_revisions SET revision=revision+1 WHERE domain='habits'")


def configure_habit(db, hid, *, title, icon, color, weekdays, weekly, goal, unit, source, timer, today, block=None):
    title = title.strip()
    if not title or len(title) > 200 or icon not in ICONS or color not in COLORS:
        raise ValueError("Choose a name, icon and color.")
    if not weekdays or not set(weekdays) <= set(WEEK) or not 0 <= weekly <= len(set(weekdays)):
        raise ValueError("Select enough days for the weekly target.")
    if source not in SOURCES or not 1 <= goal <= (1440 if timer else 1000000):
        raise ValueError("Check the source and goal.")
    if timer and source:
        raise ValueError("Select either a timer or an automatic source.")
    if block:
        try:
            wall = datetime.strptime(block["at"], "%H:%M")
            minutes = block["minutes"]
            if (wall.strftime("%H:%M") != block["at"] or type(minutes) is not int
                    or not 1 <= minutes <= 1440 - wall.hour * 60 - wall.minute):
                raise ValueError
        except (TypeError, ValueError, KeyError):
            raise ValueError("Use HH:MM and end the block by midnight.") from None
    creating = not hid
    with transaction(db):
        if creating:
            hid = "local:" + uuid4().hex[:12]
            db.execute("""INSERT INTO sp_habits(id,title,type,streak_min_value,source,sort_order,updated_at)
                          VALUES (?,?,?,?,'local',(SELECT coalesce(max(sort_order),0)+1 FROM sp_habits),?)""",
                       (hid, title, "StopWatch" if timer else "ClickCounter",
                        goal * 60000 if timer else goal, now().isoformat()))
        h = db.execute("SELECT * FROM sp_habits WHERE id=?", (hid,)).fetchone()
        if not h:
            raise ValueError("Habit unavailable. Refresh and try again.")
        p = options(db, hid)
        if p.get("timer"):
            raise ValueError("Stop the timer before editing this habit.")
        if creating:
            p["created"] = today
        if timer != (h["type"] == "StopWatch" or
                     h["type"] == "RepeatedCountdownReminder" and h["streak_min_value"] >= 60000):
            raise ValueError("Create a new habit to change timer units.")
        if source and p.get("tasks"):
            raise ValueError("Unlink tasks before using an automatic source.")
        if block is not None:
            if block:
                old = p.get("block", {})
                unchanged = all(block[k] == old.get(k) for k in ("at", "minutes"))
                p["block"] = {"at": block["at"], "minutes": block["minutes"],
                              "since": old["since"] if unchanged else today}
            else:
                p.pop("block", None)
        if p.get("auto", "") != source:
            p["since"] = today
        p.update(title=title, icon=icon, color=color, weekdays=sorted(set(weekdays)), weekly=weekly,
                 goal=goal * 60000 if timer else goal, unit="" if timer else (SOURCES[source][1] or unit.strip()[:18]), auto=source)
        store(db, hid, p)
    return hid


def add_progress(db, hid, day, amount, instant):
    """Apply a local timer segment or completed round in the caller's transaction."""
    row = db.execute("SELECT source FROM sp_habits WHERE id=?", (hid,)).fetchone()
    if not row or amount <= 0:
        return
    db.execute("""INSERT INTO sp_habit_days VALUES (?,?,min(86400000,?)) ON CONFLICT(habit_id,day)
                  DO UPDATE SET value=min(86400000,value+excluded.value)""", (hid, day, amount))
    if row[0] != "local":
        db.execute("""INSERT INTO sp_habit_overrides
            SELECT habit_id,day,value,max(0,value-?),? FROM sp_habit_days WHERE habit_id=? AND day=?
            ON CONFLICT(habit_id,day) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at""",
            (amount, instant.isoformat(), hid, day))


def action(db, cfg, op, hid, arg=""):
    with transaction(db):
        h = db.execute("SELECT * FROM sp_habits WHERE id=?", (hid,)).fetchone()
        if not h:
            raise ValueError("Habit unavailable.")
        p = options(db, hid)
        instant = now()
        zone = get_zone(cfg["timezone"])
        today = instant.astimezone(zone).date().isoformat()
        if op in ("link", "unlink"):
            links = p.setdefault("tasks", {})
            if op == "unlink":
                links.pop(arg, None)
            else:
                if not h["is_enabled"] or p.get("archived") or p.get("auto") or p.get("rules"):
                    raise ValueError("Choose an active manual habit.")
                task = db.execute("SELECT title FROM sp_tasks WHERE id=?", (arg,)).fetchone()
                if not task or arg.startswith("pending:"):
                    raise ValueError("Wait for the task to sync, then try again.")
                links[arg] = {"title": task["title"]}
            p.pop("_undo", None)
        elif op == "skip":
            day = valid_day(arg or today)
            if day > today or p.get("timer"):
                raise ValueError("Stop the timer or choose a past date.")
            p["skips"] = sorted(set(p.get("skips", [])) ^ {day})
        elif op == "move":
            order = [r["id"] for r in rows(db, today) if r["is_enabled"]]
            if hid not in order or arg not in order:
                raise ValueError("Choose a visible destination.")
            index = order.index(arg)
            order.remove(hid)
            order.insert(index, hid)
            for i, key in enumerate(order):
                store(db, key, {**options(db, key), "order": i})
            return
        elif op == "timer":
            if h["type"] != "StopWatch" or p.get("auto") or p.get("archived") or not h["is_enabled"]:
                raise ValueError("Choose a manual timer habit.")
            if p.get("timer"):
                start = datetime.fromisoformat(p.pop("timer"))
                while start < instant:
                    current = start.astimezone(zone).date()
                    midnight = datetime.combine(current + timedelta(days=1), datetime.min.time(), zone)
                    stop = min(instant, midnight.astimezone(instant.tzinfo))
                    elapsed = int((stop - start).total_seconds() * 1000)
                    add_progress(db, hid, current.isoformat(), elapsed, instant)
                    start = stop
            else:
                from .focus import state
                session = state(db, "focus")
                if session and session["kind"] == "habit" and session["target"] == hid:
                    raise ValueError("Finish the focus session on this habit first.")
                if today in p.get("skips", []):
                    raise ValueError("Resume today first.")
                p["timer"] = instant.isoformat()
        else:
            raise ValueError("Unknown habit action.")
        store(db, hid, p)


def rows(db, today, source_days=None, zone=None):
    """Return a shared projection for the desklet, Statistics and Weekly Review."""
    result = []
    values = {}
    for hid, day, val in db.execute("SELECT habit_id,day,value FROM sp_habit_days"):
        values.setdefault(hid, {})[day] = val
    sources = {} if source_days is None else dict(source_days)
    for row in db.execute("SELECT * FROM sp_habits ORDER BY sort_order,lower(title)"):
        h = dict(row)
        hid = h["id"]
        p = options(db, hid)
        h["prefs"] = p
        h["title"] = p.get("title", h["title"])
        h["streak_min_value"] = p.get("goal", h["streak_min_value"])
        if p.get("archived"):
            h["is_enabled"] = 0
        days = values.get(hid, {})
        src = p.get("auto")
        if src:
            if src not in sources:
                if src in ("anki", "super_productivity"):
                    totals = anki_days(db) if src == "anki" else productivity_days(db)
                    sources[src] = {day: value for day, (value, _) in totals.items()}
                else:
                    sources[src] = effective(db, src)
            days = {k: v for k, v in days.items() if k < p["since"]}
            days.update({k: v for k, v in sources[src].items() if p["since"] <= k <= today})
        if p.get("rules"):
            from .routines import evaluate
            rule = p["rules"]
            p.update(auto="rules", since=rule["since"], unit="goal", goal=1)
            # Preserve pre-rule success and misses for counters with a higher threshold.
            days = {k: int(v >= h["streak_min_value"]) for k, v in days.items() if k < rule["since"]}
            h["streak_min_value"] = 1
            days.update(evaluate(db, rule, today, zone or get_zone(), sources))
        linked = task_values(db, p, h["type"], h["streak_min_value"], today, zone)
        if linked:
            h["linked"] = linked
            # Manual and linked progress may describe the same work. Use the larger total.
            for k, v in linked.items():
                days[k] = max(days.get(k, 0), v)
        if "created" in p:
            p["created"] = min(p["created"], min(days, default=p["created"]))
        h["values"] = {k: v for k, v in days.items() if k not in p.get("skips", []) and k <= today}
        result.append(h)
    return sorted(result, key=lambda h: h["prefs"].get("order", 1000000))


def scheduled(h, day):
    p = h.get("prefs", {})
    return (day >= p.get("created", "") and day not in p.get("skips", ())
            and date.fromisoformat(day).weekday() in p.get("weekdays", WEEK))


def due(h, day):
    if not scheduled(h, day):
        return False
    target = h.get("prefs", {}).get("weekly", 0)
    if not target:
        return True
    d = date.fromisoformat(day)
    prior = [(d - timedelta(days=i)).isoformat() for i in range(1, d.weekday()+1)]
    return sum(scheduled(h, k) and h["values"].get(k, 0) >= h["streak_min_value"] for k in prior) < target


def opportunities(h, days):
    """Count each weekly goal once, even if the check-ins fall late in the week."""
    eligible = [day for day in days if due(h, day)]
    target = h["prefs"].get("weekly")
    if not target:
        return set(eligible)
    weeks = {}
    for key in eligible:
        d = date.fromisoformat(key)
        monday = d - timedelta(days=d.weekday())
        weeks.setdefault(monday, []).append(key)
    counted = set()
    for monday, keys in weeks.items():
        def hit(key):
            return h["values"].get(key, 0) >= h["streak_min_value"]
        prior = sum(scheduled(h, k) and hit(k) for k in
                    ((monday + timedelta(days=i)).isoformat() for i in range(date.fromisoformat(keys[0]).weekday())))
        counted.update(sorted(keys, key=lambda k: (hit(k), k), reverse=True)[:max(0, target-prior)])
    return counted


def streaks(h, today):
    completed = sorted(k for k, v in h["values"].items() if v >= h["streak_min_value"] and scheduled(h, k))
    weekly = h["prefs"].get("weekly", 0)
    if weekly:
        counts = {}
        for key in completed:
            d = date.fromisoformat(key)
            monday = d - timedelta(days=d.weekday())
            counts[monday] = counts.get(monday, 0) + 1
        hits = {m for m, count in counts.items() if count >= weekly}
        end = today - timedelta(days=today.weekday())
    else:
        hits = set(map(date.fromisoformat, completed))
        end = today
    current = longest = 0
    if hits:
        cursor = min(hits)
        while cursor <= end:
            if cursor in hits:
                current += 1
                longest = max(current, longest)
            elif cursor < end and (weekly or scheduled(h, cursor.isoformat())):
                current = 0
            cursor += timedelta(days=7 if weekly else 1)
    return current, longest, len(completed)
