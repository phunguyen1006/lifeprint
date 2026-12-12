import json
import math
from datetime import date, timedelta

from .config import CORE, SOURCES, file_lock, get_zone, now, thresholds, write_json
from .database import anki_days, effective, local_day, productivity_days

COMPUTER_TIME_CUTS = [120, 240, 360]


def intensity(count, cuts):
    return 0 if count <= 0 else 1 + sum(count > cut for cut in cuts)


def auto_cuts(counts):
    values = sorted(n for n in counts if n > 0)
    if not values:
        return [1, 2, 3]
    cuts = []
    for q in (0.25, 0.5, 0.75):
        value = values[math.ceil(len(values) * q) - 1]
        cuts.append(max(value, cuts[-1] + 1 if cuts else 1))
    return cuts


def summarize(days, year, today, active_days=None):
    end = min(date(year, 12, 31), today)
    if active_days is None:
        active_days = {d for d, count in days.items() if count > 0}
    selected = {d: days[d] for d in sorted(active_days) if int(d[:4]) == year and d <= end.isoformat()}
    total = sum(selected.values())
    longest = run = 0
    previous = None
    for d in selected:
        item = date.fromisoformat(d)
        run = run + 1 if previous and (item - previous).days == 1 else 1
        longest = max(longest, run)
        previous = item
    current = 0
    if year <= today.year:
        anchor = end
        if end == today and anchor.isoformat() not in active_days:
            anchor -= timedelta(days=1)
        while anchor.isoformat() in active_days:
            current += 1
            anchor -= timedelta(days=1)
    week = (end - timedelta(days=end.weekday())).isoformat()
    return {"total": total, "active": len(selected), "average": round(total / len(selected), 1) if selected else 0,
            "current": current, "longest": longest, "best": max(selected, key=selected.get, default=None),
            "week": sum(n for d, n in days.items() if week <= d <= end.isoformat()),
            "month": sum(n for d, n in selected.items() if d[:7] == end.isoformat()[:7])}


def schedule_snapshot(db, cfg, today):
    win_start = (today - timedelta(days=90)).isoformat()
    win_end = (today + timedelta(days=120)).isoformat()
    gcal_state = db.execute("SELECT status,last_sync_completed,last_error,note FROM sync_state WHERE source='gcal'").fetchone()
    sync_info = dict(gcal_state) if gcal_state else {"status": "pending", "last_sync_completed": None, "last_error": "", "note": ""}
    rows = db.execute(
        """SELECT id,calendar_id,summary,start_date,end_date,start_time,end_time,all_day,location,url,description,meta_json
           FROM calendar_events
           WHERE end_date >= ? AND start_date <= ?
           ORDER BY start_date, all_day DESC, start_time, summary""",
        (win_start, win_end),
    ).fetchall()
    counts = {}
    events = []
    for r in rows:
        counts[r["calendar_id"]] = counts.get(r["calendar_id"], 0) + 1
        meta = {}
        raw_meta = r["meta_json"] if "meta_json" in r.keys() else "{}"
        if raw_meta:
            try:
                parsed = json.loads(raw_meta)
                if isinstance(parsed, dict):
                    meta = parsed
            except ValueError:
                pass
        ev_obj = {
            "id": r["id"],
            "cal": r["calendar_id"],
            "title": r["summary"],
            "startDate": r["start_date"],
            "endDate": r["end_date"],
            "startTime": r["start_time"],
            "endTime": r["end_time"],
            "allDay": bool(r["all_day"]),
            "loc": r["location"],
            "url": r["url"],
            "desc": r["description"] if "description" in r.keys() else "",
        }
        for k in ("links", "recurrence", "status", "organizer", "attendees", "htmlLink"):
            if k in meta and meta[k]:
                ev_obj[k] = meta[k]
        if ev_obj.get("status") == "cancelled":
            counts[r["calendar_id"]] -= 1
            continue
        events.append(ev_obj)
    cal_rows = db.execute(
        """SELECT id,name,color,backend,account,enabled,updated_at,sync_error,covered_from,covered_through FROM calendar_sources
           ORDER BY CASE backend WHEN 'caldav' THEN 0 WHEN 'local' THEN 1 ELSE 2 END, lower(name)"""
    ).fetchall()
    calendars = [{
        "id": r["id"],
        "name": r["name"],
        "color": r["color"],
        "backend": r["backend"],
        "account": r["account"] or "",
        "enabled": bool(r["enabled"]),
        "count": counts.get(r["id"], 0),
        "lastSynced": r["updated_at"],
        "syncError": r["sync_error"],
        "coveredFrom": r["covered_from"],
        "coveredThrough": r["covered_through"],
    } for r in cal_rows]
    return {
        "enabled": bool(cfg.get("gcal-enabled", True)),
        "sync": sync_info,
        "calendars": calendars,
        "events": events,
    }


def tasks_snapshot(db, cfg, today):
    api_row = db.execute("SELECT value FROM app_state WHERE key='sp_api_state'").fetchone()
    api_state = {"connected": False, "error": "", "current_task_id": "", "mode": "backup"}
    if api_row:
        try:
            parsed = json.loads(api_row[0])
            if isinstance(parsed, dict):
                api_state.update(parsed)
        except ValueError:
            pass
    pending_rows = db.execute("SELECT seq, task_id, op, state, error, target_url FROM sp_pending_ops ORDER BY seq").fetchall()
    pending_ids = {r["task_id"] for r in pending_rows}
    pending_count = len(pending_rows)
    attention = []
    for row in pending_rows:
        mismatched = row["target_url"] not in ("", cfg["sp-api-url"])
        if row["state"] == "attention" or mismatched:
            attention.append({"seq": row["seq"], "task_id": row["task_id"], "op": row["op"],
                              "error": "This change belongs to another Super Productivity URL."
                              if mismatched else row["error"]})

    proj_rows = db.execute(
        "SELECT id,title,color FROM sp_projects WHERE is_archived=0 ORDER BY (id != 'INBOX_PROJECT'), lower(title)"
    ).fetchall()
    open_tasks = db.execute(
        """SELECT id,title,project_id,parent_id,due_day,is_done,done_on,time_spent,time_estimate
           FROM sp_tasks WHERE is_done=0
           ORDER BY sort_order ASC, created DESC"""
    ).fetchall()
    done_tasks = db.execute(
        """SELECT id,title,project_id,parent_id,due_day,is_done,done_on,time_spent,time_estimate
           FROM sp_tasks WHERE is_done=1
           ORDER BY coalesce(done_on, modified, 0) DESC, sort_order ASC LIMIT 120"""
    ).fetchall()

    counts = {}
    for t in (*open_tasks, *done_tasks):
        if t["parent_id"]:
            continue
        pid = t["project_id"] or "INBOX_PROJECT"
        c = counts.setdefault(pid, [0, 0])
        c[1] += 1
        if not t["is_done"]:
            c[0] += 1

    projects = [{
        "id": p["id"],
        "title": p["title"],
        "color": p["color"] or "#90BBA5",
        "openCount": counts.get(p["id"], [0, 0])[0],
        "totalCount": counts.get(p["id"], [0, 0])[1],
    } for p in proj_rows]

    items = [{
        "id": t["id"],
        "title": t["title"],
        "projectId": t["project_id"] or "INBOX_PROJECT",
        "parentId": t["parent_id"] or "",
        "dueDay": t["due_day"] or "",
        "isDone": bool(t["is_done"]),
        "doneOn": t["done_on"],
        "timeSpent": t["time_spent"] or 0,
        "timeEstimate": t["time_estimate"] or 0,
        "pending": t["id"] in pending_ids,
    } for t in (*open_tasks, *done_tasks)]

    return {
        "apiConfigured": bool(api_state.get("configured")),
        "apiConnected": bool(api_state.get("connected")),
        "apiError": api_state.get("error") or "",
        "mode": api_state.get("mode") or "backup",
        "pendingOps": pending_count,
        "retryingOps": sum(r["state"] == "retrying" for r in pending_rows),
        "attention": attention,
        "currentTaskId": api_state.get("current_task_id") or "",
        "projects": projects,
        "items": items,
    }


def habits_snapshot(db, cfg, today):
    today_iso = today.isoformat()
    habit_rows = db.execute(
        """SELECT id,title,type,is_enabled,is_on,is_track_streaks,streak_min_value,source
           FROM sp_habits WHERE is_enabled=1 ORDER BY sort_order ASC, lower(title)"""
    ).fetchall()
    day_rows = db.execute("SELECT habit_id,day,value FROM sp_habit_days WHERE value>0").fetchall()
    day_map = {}
    for row in day_rows:
        day_map.setdefault(row["habit_id"], {})[row["day"]] = int(row["value"])

    items = []
    completed_today = 0
    for h in habit_rows:
        hid = h["id"]
        min_val = max(1, int(h["streak_min_value"] or 1))
        days = day_map.get(hid, {})
        today_val = int(days.get(today_iso, 0))
        if today_val >= min_val:
            completed_today += 1
        cursor_day = today if today_val >= min_val else (today - timedelta(days=1))
        cur_streak = 0
        while int(days.get(cursor_day.isoformat(), 0)) >= min_val:
            cur_streak += 1
            cursor_day -= timedelta(days=1)
        completed_sorted = sorted(d for d, v in days.items() if v >= min_val and d <= today_iso)
        best_streak = 0
        if completed_sorted:
            run = 1
            prev_dt = date.fromisoformat(completed_sorted[0])
            best_streak = 1
            for s in completed_sorted[1:]:
                cur_dt = date.fromisoformat(s)
                run = run + 1 if (cur_dt - prev_dt).days == 1 else 1
                if run > best_streak:
                    best_streak = run
                prev_dt = cur_dt
        total_days = sum(1 for v in days.values() if v >= min_val)
        items.append({
            "id": hid,
            "title": h["title"],
            "type": h["type"],
            "source": h["source"] or "super_productivity",
            "isOn": bool(h["is_on"]),
            "isTrackStreaks": bool(h["is_track_streaks"]),
            "streakMinValue": min_val,
            "todayValue": today_val,
            "currentStreak": cur_streak,
            "longestStreak": best_streak,
            "totalDays": total_days,
            "days": days,
        })
    return {
        "summary": {
            "enabledCount": len(items),
            "completedTodayCount": completed_today,
        },
        "items": items,
        "archived": [dict(row) for row in db.execute(
            "SELECT id,title FROM sp_habits WHERE is_enabled=0 AND source='local' ORDER BY lower(title)"
        )],
    }


def heatmaps_snapshot(db, cfg, moment=None, *, cache=None):
    instant = moment or now()
    zone = get_zone(cfg["timezone"])
    today = instant.astimezone(zone).date()
    # One entry per daemon, inside publish's consistent read transaction.
    # Only reuse derived counts. Connection state and timestamps always come from SQLite.
    cached = None
    if cache is not None:
        revision = db.execute("SELECT revision FROM analytics_revisions WHERE domain='heatmaps'").fetchone()[0]
        key = (revision, today, local_day(instant, zone, cfg["anki-rollover"]), str(zone),
               tuple(cfg["thresholds-" + s] for s in SOURCES))
        if cache.get("key") == key:
            cached = cache["derived"]
    sources = {}
    active = {}
    for src in SOURCES:
        state = db.execute("""SELECT s.*, h.last_success FROM sync_state s
          LEFT JOIN source_config c USING(source) LEFT JOIN history h ON h.stream=c.stream
          WHERE s.source=?""", (src,)).fetchone()
        data = dict(state) if state else {"status": "cached", "last_success": None}
        if cached:
            sources[src] = {**data, **cached[src]}
            continue
        if src == "super_productivity":
            totals = productivity_days(db)
            data["days"] = {day: minutes for day, (minutes, _) in totals.items()}
            data["task_counts"] = {day: tasks for day, (_, tasks) in totals.items()}
            active[src] = {day for day, (minutes, tasks) in totals.items() if minutes or tasks}
        elif src == "anki":
            totals = anki_days(db)
            data["days"] = {day: count for day, (count, _) in totals.items()}
            data["study_minutes"] = {day: minutes for day, (_, minutes) in totals.items()}
            active[src] = {day for day, (count, minutes) in totals.items() if count > 0 or (minutes or 0) > 0}
        else:
            data["days"] = effective(db, src)
            active[src] = {day for day, count in data["days"].items() if count > 0}
        sources[src] = data
    if cached:
        sources["combined"] = cached["combined"]
        return {"schema_version": 1, "generated_at": instant.isoformat(), "timezone": str(zone),
                "today": today.isoformat(), "years": cache["years"], "sources": sources}
    combined = {}
    for src in CORE:
        for day in sorted(active[src]):
            combined[day] = combined.get(day, 0) + 1
    sources["combined"] = {"days": combined}
    active["combined"] = combined.keys()
    years = {today.year, today.year - 1}
    for data in sources.values():
        years.update(int(d[:4]) for d in data["days"])
    for src, data in sources.items():
        days = data["days"]
        activity_today = date.fromisoformat(local_day(instant, zone, cfg["anki-rollover"])) if src == "anki" else today
        data["today"] = activity_today.isoformat()
        manual = thresholds(cfg["thresholds-" + src]) if src != "combined" else [1, 2, 3]
        if src == "journal" and manual is None:
            manual = [99, 299, 699]
        if src == "activitywatch" and manual is None:
            manual = COMPUTER_TIME_CUTS
        data["years"] = {str(y): {**summarize(days, y, activity_today, active[src]),
                                  "cuts": manual or auto_cuts(n for d, n in days.items() if int(d[:4]) == y)}
                         for y in sorted(years)}
    if cache is not None:
        fields = ("days", "years", "study_minutes", "task_counts", "today")
        cache.update(key=key, years=sorted(years), derived={
            s: {k: v for k, v in data.items() if k in fields} for s, data in sources.items()
        })
    return {"schema_version": 1, "generated_at": instant.isoformat(), "timezone": str(zone),
            "today": today.isoformat(), "years": sorted(years), "sources": sources}


def snapshot(db, cfg, moment=None, *, cache=None):
    data = heatmaps_snapshot(db, cfg, moment, cache=cache)
    today = date.fromisoformat(data["today"])
    return {**data,
            "schedule": schedule_snapshot(db, cfg, today),
            "tasks": tasks_snapshot(db, cfg, today),
            "habits": habits_snapshot(db, cfg, today),
            "auto_sync": cfg["auto-sync"], "enabled": cfg["enabled"]}


def publish(db, paths, cfg, *, data_changed=True, cache=None):
    with file_lock(paths.cache / "snapshot.lock"):
        db.execute("BEGIN")
        try:
            obj = snapshot(db, cfg, cache=cache)
            revisions = dict(db.execute("SELECT domain,revision FROM analytics_revisions"))
            # Include connection transitions without invalidating on every successful poll.
            revisions["tasks"] = [revisions["tasks"], obj["tasks"]["apiConnected"]]
            revisions["heatmaps"] = [revisions["heatmaps"], [obj["sources"][s]["status"] for s in SOURCES]]
        finally:
            db.rollback()
        write_json(paths.cache / "snapshot.json", obj)
        if data_changed:
            marker = paths.cache / "analytics-revision.json"
            revision = {"domains": revisions, "today": obj["today"], "timezone": obj["timezone"]}
            try:
                previous = json.loads(marker.read_text())
            except (OSError, ValueError):
                previous = None
            if revision != previous:
                write_json(marker, revision)
        diagnostics = {s: {k: v for k, v in obj["sources"][s].items()
                            if k not in ("days", "task_counts", "study_minutes", "years")} for s in SOURCES}
        diagnostics["gcal"] = dict(obj["schedule"]["sync"])
        write_json(paths.cache / "diagnostics.json", {"generated_at": obj["generated_at"], "sources": diagnostics})
