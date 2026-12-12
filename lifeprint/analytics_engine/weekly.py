"""A seven-day review of observed work and scheduled commitments."""

import json
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone

from ..workspace import CALENDAR_ID, local_calendar
from ..database import productivity_days, transaction, valid_day
from .goals import goal_summary
from .domains import _demo_focus, _demo_habits_rows, _demo_schedule_rows, _demo_tasks_rows, _ts_ms_to_local_day


def _union_minutes(intervals):
    total = 0
    end = None
    for start, stop in sorted(intervals):
        if end is None or start >= end:
            total += (stop - start).total_seconds()
        elif stop > end:
            total += (stop - end).total_seconds()
        end = stop if end is None else max(end, stop)
    return round(total / 60, 1)


def build_weekly_review(db, today, zone, anchor, hidden_calendars, *, demo=False, schedule_enabled=True):
    selected = min(today, max(date(1970, 1, 1), date.fromisoformat(valid_day(anchor)))) if anchor else today
    monday = selected - timedelta(days=selected.weekday())
    sunday = monday + timedelta(days=6)
    lo, hi = monday.isoformat(), sunday.isoformat()
    if demo:
        calendars, events = _demo_schedule_rows(monday, sunday, today, zone)
        _, tasks = _demo_tasks_rows(monday, min(today, sunday), zone)
        habits, checkins = _demo_habits_rows(monday, min(today, sunday))
        keys = [(monday + timedelta(days=i)).isoformat() for i in range(7)]
        work = {k: _demo_focus(k) for k in keys if k <= today.isoformat()}
        links = {}
    else:
        calendars = [dict(c) for c in db.execute("SELECT * FROM calendar_sources WHERE enabled=1")]
        events = [dict(e) for e in db.execute(
            "SELECT * FROM calendar_events WHERE end_date>=? AND start_date<=? ORDER BY start_date,start_time",
            (lo, hi),
        )]
        low_ms = int(datetime.combine(monday, time.min, zone).timestamp() * 1000)
        high_ms = int(datetime.combine(sunday + timedelta(days=1), time.min, zone).timestamp() * 1000)
        tasks = [dict(t) for t in db.execute(
            """SELECT id,title,is_done,done_on,due_day,parent_id FROM sp_tasks
               WHERE id NOT LIKE 'pending:%' AND (is_done=0 OR
                    (parent_id='' AND done_on>=? AND done_on<?))
               ORDER BY is_done DESC,(due_day=''),due_day,title""", (low_ms, high_ms),
        )]
        from ..habits import rows, due
        habits = [h for h in rows(db, today.isoformat(), zone=zone) if h["is_enabled"]]
        blocks, local_events = local_calendar(db, monday, sunday, today, zone, habits)
        calendars.extend(blocks)
        events.extend(local_events)
        events.sort(key=lambda e: (e["start_date"], e.get("start_time") or ""))
        checkins = [{"habit_id": h["id"], "day": d, "value": v} for h in habits
                    for d, v in h["values"].items() if lo <= d <= hi and due(h, d)]
        work = {r[0]: round(r[1] / 60000, 1) for r in db.execute(
            "SELECT day,sum(milliseconds) FROM sp_task_work WHERE day BETWEEN ? AND ? GROUP BY day", ((monday - timedelta(days=7)).isoformat(), hi)
        )}
        for day, (minutes, _) in productivity_days(db, start=lo, end=hi).items():
            work.setdefault(day, minutes)
        links = {(r[0], r[1], r[2]): r[3] for r in db.execute(
            """SELECT l.calendar_id,l.event_id,l.start_utc,l.task_id FROM calendar_task_links l
               JOIN calendar_events e ON e.calendar_id=l.calendar_id AND e.id=l.event_id AND e.start_utc=l.start_utc
               WHERE e.end_date>=? AND e.start_date<=?""", (lo, hi)
        )}

    hidden = {str(value).casefold() for value in hidden_calendars}
    visible = {c["id"]: c for c in calendars if (schedule_enabled or c["id"] == CALENDAR_ID) and c.get("enabled", 1)
               and c["id"].casefold() not in hidden and c["name"].casefold() not in hidden}
    candidates = {t["id"]: t["title"] for t in tasks if t.get("id")}
    if not demo:
        for tid in set(links.values()) - candidates.keys():
            row = db.execute("SELECT title FROM sp_tasks WHERE id=?", (tid,)).fetchone()
            if row:
                candidates[tid] = row["title"]
    completed = defaultdict(list)
    for task in tasks:
        day = _ts_ms_to_local_day(task.get("done_on"), zone)
        if task.get("is_done") and not task.get("parent_id") and day:
            completed[day].append(task["title"])
    logged = {(r["habit_id"], r["day"]): r["value"] for r in checkins}
    days = []
    for offset in range(7):
        current = monday + timedelta(days=offset)
        key = current.isoformat()
        floor = datetime.combine(current, time.min, zone).astimezone(timezone.utc)
        ceiling = datetime.combine(current + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
        intervals, agenda = [], []
        for event in events:
            cid = event["calendar_id"]
            if cid not in visible or not event["start_date"] <= key <= event["end_date"]:
                continue
            meta = event.get("meta") or json.loads(event.get("meta_json") or "{}")
            if isinstance(meta, dict) and meta.get("status") == "cancelled":
                continue
            identity = (cid, event["id"], event["start_utc"])
            task_id = links.get(identity, "")
            event_time = "All day"
            if not event["all_day"]:
                start = max(floor, datetime.fromisoformat(event["start_utc"]))
                stop = min(ceiling, datetime.fromisoformat(event["end_utc"]))
                if stop > start:
                    intervals.append((start, stop))
                event_time = start.astimezone(zone).strftime("%H:%M")
            agenda.append({"key": identity, "title": event["summary"], "time": event_time,
                           "calendar": visible[cid]["name"], "task_id": task_id,
                           "task_title": candidates.get(task_id), "habit_id": event.get("habit_id")})
        covered = bool(visible) and (demo or all(
            not cal.get("sync_error") and cal.get("covered_from", "9999") <= key <= cal.get("covered_through", "")
            for cal in visible.values()
        ))
        reached = [habit["title"] for habit in habits if habit.get("is_enabled", True) and
                   logged.get((habit["id"], key), 0) >= habit["streak_min_value"]]
        planned = _union_minutes(intervals) if intervals or covered else None
        days.append({"date": key, "future": current > today, "planned_minutes": planned, "schedule_covered": covered,
                     "focus_minutes": work.get(key) if current <= today else None, "events": agenda,
                     "completed": completed[key], "habits_met": reached})
    from ..habits import opportunities
    pending = sorted((t["due_day"], t["title"]) for t in tasks
                     if not t.get("is_done") and not t.get("parent_id") and t.get("due_day"))
    next_end = (sunday + timedelta(days=7)).isoformat()
    open_due = [{"due": d, "title": title} for d, title in pending if lo <= d <= hi]
    upcoming = [{"due": d, "title": title} for d, title in pending if hi < d <= next_end]
    missed = []
    past = [r["date"] for r in days if r["date"] < today.isoformat()]
    for h in habits:
        prefs = h.get("prefs", {})
        if not h.get("is_enabled", True) or (prefs.get("weekly") and sunday >= today):
            continue
        slots = past if demo else opportunities(h, past)
        count = sum(logged.get((h["id"], k), 0) < h["streak_min_value"] for k in slots
                    if not prefs.get("auto") or k < prefs["since"] or (h["id"], k) in logged)
        if count:
            missed.append({"title": h["title"], "count": count})
    goals = goal_summary(db, monday, today, work, demo=demo)
    return {"goals": goals, "selected": selected.isoformat(), "start": lo, "end": hi, "days": days, "can_next": sunday < today,
            "open_due": open_due, "upcoming": upcoming, "missed": missed,
            "can_previous": monday > date(1970, 1, 1),
            "task_options": [{"id": tid, "title": candidates[tid]} for tid in candidates]}


def set_calendar_task_link(db, event, task_id):
    if not isinstance(event, list) or len(event) != 3 or any(
        not isinstance(part, str) or not part or len(part) > 600 for part in event
    ) or not isinstance(task_id, str) or len(task_id) > 128:
        raise ValueError("Choose a calendar event and a synced task.")
    with transaction(db):
        found = db.execute(
            "SELECT 1 FROM calendar_events WHERE calendar_id=? AND id=? AND start_utc=?", event
        ).fetchone()
        if not found:
            raise ValueError("This event is no longer in the local calendar cache.")
        if task_id:
            if not db.execute("SELECT 1 FROM sp_tasks WHERE id=? AND id NOT LIKE 'pending:%'", (task_id,)).fetchone():
                raise ValueError("This task is not in the local cache.")
            db.execute("INSERT OR REPLACE INTO calendar_task_links VALUES (?,?,?,?)", (*event, task_id))
        else:
            db.execute("DELETE FROM calendar_task_links WHERE calendar_id=? AND event_id=? AND start_utc=?", event)
