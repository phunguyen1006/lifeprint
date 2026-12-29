import json
import math
from datetime import date, timedelta

from .config import CORE, SOURCES, file_lock, get_zone, now, thresholds, write_json
from .focus import state, task_totals, work_days
from .workspace import completion_day, local_calendar
from .database import anki_days, calendar_status, effective, local_day, productivity_days, source_revisions, source_status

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
    end_key = end.isoformat()
    start_key = date(year, 1, 1).isoformat()
    if active_days is None:
        active_days = {d for d, count in days.items() if count > 0}
    selected = {d: days[d] for d in sorted(d for d in active_days if start_key <= d <= end_key)}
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
            "week": sum(n for d, n in days.items() if week <= d <= end_key),
            "month": sum(n for d, n in selected.items() if d[:7] == end_key[:7])}


def _calendar_events(db, win_start, win_end, cache):
    if cache is not None:
        revision = db.execute("SELECT revision FROM analytics_revisions WHERE domain='schedule'").fetchone()[0]
        # Task links are independent of the calendar provider's revision.
        links = tuple(map(tuple, db.execute(
            "SELECT calendar_id,event_id,start_utc,task_id FROM calendar_task_links ORDER BY 1,2,3")))
        key = (db, revision, win_start, win_end, links)
        if cache.get("calendar_key") == key:
            return cache["calendar"]
    rows = db.execute(
        """SELECT e.*, l.task_id AS linked_task FROM calendar_events e
           LEFT JOIN calendar_task_links l ON l.calendar_id=e.calendar_id AND l.event_id=e.id
             AND l.start_utc=e.start_utc
           WHERE end_date >= ? AND start_date <= ?
           ORDER BY start_date, all_day DESC, start_time, summary""",
        (win_start, win_end),
    )
    counts = {}
    events = []
    for r in rows:
        counts[r["calendar_id"]] = counts.get(r["calendar_id"], 0) + 1
        meta = {}
        raw_meta = r["meta_json"]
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
            "desc": r["description"],
        }
        if r["linked_task"]:
            ev_obj["taskId"] = r["linked_task"]
        ev_obj["startUTC"] = r["start_utc"]
        for k in ("links", "recurrence", "status", "organizer", "attendees", "htmlLink"):
            if k in meta and meta[k]:
                ev_obj[k] = meta[k]
        if ev_obj.get("status") == "cancelled":
            counts[r["calendar_id"]] -= 1
            continue
        events.append(ev_obj)
    if cache is not None:
        cache.update(calendar_key=key, calendar=(counts, events))
    return counts, events


def schedule_snapshot(db, cfg, today, *, definitions=None, cache=None, zone=None):
    win_start = (today - timedelta(days=90)).isoformat()
    win_end = (today + timedelta(days=120)).isoformat()
    sync_info = calendar_status(db)
    counts, external = _calendar_events(db, win_start, win_end, cache)
    # Local blocks depend on habits and tasks. Never append them to cached data.
    events = list(external)
    blocks, local_events = local_calendar(db, date.fromisoformat(win_start), date.fromisoformat(win_end),
                                          today, zone or get_zone(cfg["timezone"]), definitions)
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
    for block in blocks:
        block["coveredFrom"] = block.pop("covered_from")
        block["coveredThrough"] = block.pop("covered_through")
        calendars.append(block)
    for event in local_events:
        events.append({"id": event["id"], "habitId": event["habit_id"], "taskId": event.get("task_id"), "block": event.get("block"), "cal": event["calendar_id"],
                       "title": event["summary"], "startDate": event["start_date"], "endDate": event["end_date"],
                       "startTime": event["start_time"], "endTime": event["end_time"], "allDay": False,
                       "loc": "", "url": "", "desc": event["description"], "habitColor": event["color"]})
    if blocks:
        events.sort(key=lambda e: (e["startDate"], not e["allDay"], e["startTime"] or ""))
    return {
        "enabled": bool(cfg.get("gcal-enabled", True)),
        "sync": sync_info,
        "window": [win_start, win_end],
        "calendars": calendars,
        "events": events,
    }


def tasks_snapshot(db, cfg, today, *, zone=None):
    api_row = db.execute("SELECT value FROM app_state WHERE key='sp_api_state'").fetchone()
    api_state = {"connected": False, "error": "", "current_task_id": "", "mode": "backup"}
    if api_row:
        try:
            parsed = json.loads(api_row[0])
            if isinstance(parsed, dict):
                api_state.update(parsed)
        except ValueError:
            pass
    from .sp_scope import PENDING, provider_scope
    scope = provider_scope(cfg)
    changes = db.execute(PENDING + " ORDER BY o.seq").fetchall()
    pending_rows = [r for r in changes if r["scope"] == scope and r["target_url"] == cfg["sp-api-url"]]
    pending_ids = {r["task_id"] for r in pending_rows}
    pending_count = len(pending_rows)
    attention = []
    for row in changes:
        if row["scope"] and row["scope"] != scope:
            continue
        mismatched = not row["scope"] or row["target_url"] != cfg["sp-api-url"]
        if row["state"] == "attention" or mismatched:
            attention.append({"seq": row["seq"], "task_id": row["task_id"], "op": row["op"],
                              "error": "Review this change before reconnecting its original Super Productivity source."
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
           ORDER BY coalesce(done_on, modified, 0) DESC, sort_order ASC"""
    ).fetchall()

    counts = {}
    for t in (*open_tasks, *done_tasks[:120]):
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

    zone = zone or get_zone(cfg["timezone"])
    local = task_totals(db)
    shortcuts = api_state.get("link_sources", {})
    items = [{
        "id": t["id"],
        "title": t["title"],
        "projectId": t["project_id"] or "INBOX_PROJECT",
        "parentId": t["parent_id"] or "",
        "dueDay": t["due_day"] or "",
        "isDone": bool(t["is_done"]),
        "doneOn": t["done_on"],
        "doneDay": completion_day(t["done_on"], zone) if t["is_done"] else None,
        "timeSpent": (t["time_spent"] or 0) + local.get(t["id"], 0),
        "timeEstimate": t["time_estimate"] or 0,
        "pending": t["id"] in pending_ids,
        "linkSource": shortcuts.get(t["id"], ""),
    } for t in (*open_tasks, *done_tasks)]

    # The general Done list stays bounded. Resolve older days directly by local date.
    history = {}
    for item in items[len(open_tasks)+120:]:
        if item["doneDay"] and not item["parentId"]:
            history.setdefault(item["doneDay"], []).append(item)
    return {
        "sourceKey": scope,
        "inboxExcluded": api_state.get("inbox_excluded", []),
        "sampled": api_state.get("sampled", 0),
        "otherDevice": bool(api_state.get("other_device")),
        "timerPending": any(r["op"] in ("track", "stop") and r["state"] != "attention" for r in pending_rows),
        "apiConfigured": bool(api_state.get("configured")),
        "apiConnected": bool(api_state.get("connected")),
        "apiError": api_state.get("error") or "",
        "mode": api_state.get("mode") or "backup",
        "pendingOps": pending_count,
        "retryingOps": sum(r["state"] == "retrying" for r in pending_rows),
        "attention": attention,
        "currentTaskId": api_state.get("current_task_id") or "",
        "projects": projects,
        "items": items[:len(open_tasks)+120],
        "history": history,
        "workMinutes": work_days(db),
        "focus": state(db, "focus"),
    }


def habits_snapshot(db, cfg, today, source_days=None, *, definitions=None):
    from .habits import due, rows, streaks
    items, archived = [], []
    key = today.isoformat()
    if definitions is None:
        definitions = rows(db, key, source_days, get_zone(cfg["timezone"]))
    for h in definitions:
        p = h["prefs"]
        if not h["is_enabled"]:
            if h["source"] == "local" or p.get("archived"):
                archived.append({"id": h["id"], "title": h["title"]})
            continue
        current, best, count = streaks(h, today)
        items.append({
            "id": h["id"], "title": h["title"], "type": h["type"], "source": h["source"],
            "isOn": bool(h["is_on"]), "isTrackStreaks": bool(h["is_track_streaks"]),
            "streakMinValue": h["streak_min_value"], "todayValue": h["values"].get(key, 0),
            "currentStreak": current, "longestStreak": best, "totalDays": count,
            "days": h["values"], "due": due(h, key), "linked": h.get("linked", {}),
            **{k: v for k, v in p.items() if not k.startswith("_")},
        })
    pending = [h for h in items if h["due"]]
    return {"summary": {"enabledCount": len(pending),
                        "completedTodayCount": sum(h["todayValue"] >= h["streakMinValue"] for h in pending)},
            "items": items, "archived": archived}


def heatmaps_snapshot(db, cfg, moment=None, *, cache=None, zone=None):
    instant = moment or now()
    zone = zone or get_zone(cfg["timezone"])
    today = instant.astimezone(zone).date()
    # One entry per daemon, inside publish's consistent read transaction.
    # Only reuse derived counts. Connection state and timestamps always come from SQLite.
    cached = None
    if cache is not None:
        revision = db.execute("SELECT revision FROM analytics_revisions WHERE domain='heatmaps'").fetchone()[0]
        key = (db, revision, today, local_day(instant, zone, cfg["anki-rollover"]), str(zone),
               tuple(cfg["thresholds-" + s] for s in SOURCES))
        if cache.get("key") == key:
            cached = cache["derived"]
    sources = source_status(db, cfg, instant, zone)
    active = {}
    for src, data in sources.items():
        if cached:
            data.update(cached[src])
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
        activity_today = date.fromisoformat(data["today"]) if src == "anki" else today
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
    zone = get_zone(cfg["timezone"])
    data = heatmaps_snapshot(db, cfg, moment, cache=cache, zone=zone)
    from .languages import daily_practice
    if cache is None:
        practice = daily_practice(db, data["today"])
    else:
        if cache.get("practice_key") != cache["key"]:
            cache["practice"] = daily_practice(db, data["today"])
            cache["practice_key"] = cache["key"]
        practice = cache["practice"]
    today = date.fromisoformat(data["today"])
    from . import habits, routines
    from .planner import desktop_data
    tasks = tasks_snapshot(db, cfg, today, zone=zone)
    sources = {k: v["days"] for k, v in data["sources"].items()}
    sources["focus"] = tasks["workMinutes"]
    previous = cache.get("metrics", {}) if cache is not None else {}
    current = {}

    def reuse(key, compute):
        # Keep only filters still in use, for this connection and the latest poll.
        key = (db, key)
        current[key] = previous[key] if key in previous else compute()
        return current[key]

    metrics = routines.Measurements(db, data["today"], zone, sources=sources,
                                    reuse=reuse if cache is not None else None)
    definitions = habits.rows(db, data["today"], zone=zone, metrics=metrics)
    planner = desktop_data(db, today, zone, tasks, definitions, metrics)
    if cache is not None:
        cache["metrics"] = current
    return {**data,
            "practice": practice,
            "planner": planner,
            "schedule": schedule_snapshot(db, cfg, today, definitions=definitions, cache=cache, zone=zone),
            "tasks": tasks,
            "habits": habits_snapshot(db, cfg, today, definitions=definitions),
            "auto_sync": cfg["auto-sync"], "enabled": cfg["enabled"]}


def publish(db, paths, cfg, *, data_changed=True, cache=None):
    with file_lock(paths.cache / "snapshot.lock"):
        db.execute("BEGIN")
        try:
            obj = snapshot(db, cfg, cache=cache)
            revisions = dict(db.execute("SELECT domain,revision FROM analytics_revisions"))
            habits = obj["habits"]["items"]
            # Even manual habits compare against recorded activity in Statistics.
            revisions["habits"] = [revisions["habits"], revisions["heatmaps"]]
            if any(h.get("tasks") or h.get("rules") for h in habits):
                revisions["habits"].append(revisions["tasks"])
            if any(h.get("block") for h in habits) or state(db, "time_blocks", []):
                revisions["schedule"] = [revisions["schedule"], revisions["habits"], revisions["tasks"]]
            # Include connection transitions without invalidating on every successful poll.
            revisions["tasks"] = [revisions["tasks"], obj["tasks"]["apiConnected"], obj["tasks"]["currentTaskId"],
                                  list(source_revisions(db, "super_productivity").get("super_productivity", ()))]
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
