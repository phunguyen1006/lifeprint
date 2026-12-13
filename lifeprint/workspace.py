"""Local projections between Tasks, Habits and Calendar. No provider writes."""
import json
from datetime import date, datetime, timedelta, timezone

from .config import get_zone

CALENDAR_ID = "lifeprint:habits"


def completion_day(timestamp, zone):
    if not timestamp or timestamp <= 0:
        return None
    try:
        seconds = timestamp / 1000 if timestamp >= 100_000_000_000 else timestamp
        return datetime.fromtimestamp(seconds, timezone.utc).astimezone(zone).date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def retain_completions(db, removed):
    """Preserve a completed link when the provider rotates a task out of its cache."""
    if not removed:
        return
    from .habits import store
    for key, value in db.execute("SELECT key,value FROM app_state WHERE key LIKE 'habit:%'").fetchall():
        prefs = json.loads(value)
        links = prefs.get("tasks", {})
        changed = False
        for tid in removed.keys() & links.keys():
            task = removed[tid]
            if task["is_done"] and task["done_on"]:
                links[tid]["completed"] = task["done_on"]
                changed = True
            elif links[tid].pop("completed", None):
                changed = True
        if changed:
            store(db, key[6:], prefs)


def task_values(db, prefs, kind, goal, today, zone):
    """A completion contributes one count. Timers use dated work records only."""
    totals = {}
    for tid, link in prefs.get("tasks", {}).items():
        if kind == "StopWatch" or (kind == "RepeatedCountdownReminder" and goal >= 60000):
            for day, ms in db.execute("SELECT day,milliseconds FROM sp_task_work WHERE task_id=? AND day<=?",
                                      (tid, today)):
                if ms > 0:
                    totals[day] = totals.get(day, 0) + ms
            for day, ms in db.execute("SELECT day,sum(ms) FROM focus_log WHERE kind='task' AND target=? AND remote=0 GROUP BY day", (tid,)):
                totals[day] = totals.get(day,0) + ms
        else:
            task = db.execute("SELECT is_done,done_on FROM sp_tasks WHERE id=?", (tid,)).fetchone()
            stamp = (task[1] if task[0] else None) if task else link.get("completed")
            day = completion_day(stamp, zone or get_zone())
            if day and day <= today:
                totals[day] = totals.get(day, 0) + 1
    return totals


def local_calendar(db, start, end, today, zone, definitions=None):
    """Expand opt-in time blocks only for the requested window, in local wall time."""
    from .habits import due, rows
    from .planner import blocks
    events = blocks(db,start,end,zone)
    if definitions is None:
        if not events and not db.execute("SELECT 1 FROM app_state WHERE key LIKE 'habit:%' AND value LIKE '%\"block\"%'").fetchone():
            return [], []
        definitions = rows(db, today.isoformat(), zone=zone)
    plans = [h for h in definitions if h["is_enabled"] and h["prefs"].get("block")]
    if not plans and not events:
        return [], []
    for h in plans:
        block = h["prefs"]["block"]
        current = max(start, date.fromisoformat(block["since"]))
        while current <= end:
            day = current.isoformat()
            current += timedelta(days=1)
            if not due(h, day):
                continue
            local = datetime.fromisoformat(day + "T" + block["at"]).replace(tzinfo=zone)
            begin = local.astimezone(timezone.utc)
            if begin.astimezone(zone) != local:
                continue  # Nonexistent local time during the spring clock change.
            stop = begin + timedelta(minutes=block["minutes"])
            finish = stop.astimezone(zone)
            events.append({
                "id": h["id"] + "@" + day, "habit_id": h["id"], "calendar_id": CALENDAR_ID,
                "summary": h["title"], "all_day": 0, "location": "", "url": "", "meta": {},
                "start_date": day, "end_date": (finish - timedelta(microseconds=1)).date().isoformat(),
                "start_utc": begin.isoformat(), "end_utc": stop.isoformat(),
                "start_time": block["at"], "end_time": finish.strftime("%H:%M") if finish.date() == local.date() else "24:00",
                "description": "Local habit schedule · Open Habits to edit this time.",
                "color": h["prefs"].get("color", "#90B9E5"),
            })
    calendar = {"id": CALENDAR_ID, "name": "Lifeprint plans" if any(e.get("block") for e in events) else "Lifeprint habits", "color": "#90B9E5", "backend": "local",
                "account": "", "enabled": True, "count": len(events), "syncError": "", "lastSynced": None,
                "covered_from": start.isoformat(), "covered_through": end.isoformat()}
    return [calendar], sorted(events, key=lambda e: e["start_utc"])


def activity_comparisons(db, habits, days):
    """Descriptive comparison. Absent source values are unknown, not zeros."""
    from .database import anki_days, effective, productivity_days
    from .habits import SOURCES, opportunities
    comparisons = {}
    series = {}
    for h in habits:
        p = h["prefs"]
        eligible = opportunities(h, days)
        met = {d for d in eligible if h["values"].get(d, 0) >= h["streak_min_value"]}
        other = eligible - met
        if len(met) < 3 or len(other) < 3:
            continue
        for src, (label, unit) in SOURCES.items():
            if not src or p.get("rules") or src == p.get("auto") or (src == "super_productivity" and p.get("tasks")):
                continue
            if src not in series:
                if src in ("anki", "super_productivity"):
                    values = anki_days(db) if src == "anki" else productivity_days(db)
                    series[src] = {k: v[0] for k, v in values.items()}
                else:
                    series[src] = effective(db, src)
            values = series[src]
            a = [values[k] for k in met if k in values]
            b = [values[k] for k in other if k in values]
            if min(len(a), len(b)) >= 3:
                comparisons.setdefault(h["id"], []).append({
                    "label": label, "unit": unit, "met": round(sum(a)/len(a), 1),
                    "other": round(sum(b)/len(b), 1), "met_days": len(a), "other_days": len(b)})
    return comparisons
