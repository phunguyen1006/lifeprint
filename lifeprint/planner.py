"""Daily planner, dated calendar blocks, current goals and local observations."""

import json
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from . import focus, habits, routines
from .config import get_zone, now
from .database import effective, transaction, valid_day
from .workspace import CALENDAR_ID, completion_day


def blocks(db, start, end, zone):
    events = []
    for block in focus.state(db, "time_blocks", []):
        if not start.isoformat() <= block["day"] <= end.isoformat():
            continue
        day = block["day"]
        local = datetime.fromisoformat(day + "T" + block["at"]).replace(tzinfo=zone)
        begin = local.astimezone(timezone.utc)
        stop = begin + timedelta(minutes=block["minutes"])
        finish = stop.astimezone(zone)
        kind, target = block["kind"], block["target"]
        try:
            title, _ = focus.selected(db, kind, target)
        except ValueError:
            title = block["title"]
        events.append(
            dict(
                id=block["id"],
                calendar_id=CALENDAR_ID,
                summary=title,
                all_day=0,
                start_date=day,
                end_date=(finish - timedelta(microseconds=1)).date().isoformat(),
                start_utc=begin.isoformat(),
                end_utc=stop.isoformat(),
                start_time=block["at"],
                end_time=finish.strftime("%H:%M") if finish.date() == local.date() else "24:00",
                habit_id=target if kind == "habit" else "",
                task_id=target if kind == "task" else "",
                color="#90B9E5" if kind == "task" else "#84B99B",
                location="",
                url="",
                meta={},
                description="Local time block · Edit in Plan",
                block=block,
            )
        )
    return events


def update_blocks(db, req, today, zone):
    items = focus.state(db, "time_blocks", [])
    key = req.get("id")
    old = next((b for b in items if b["id"] == key), None)
    if key and (not old or old["rev"] != req.get("rev")):
        raise ValueError("This block changed. Reopen Plan.")
    if old:
        items.remove(old)
    if req["op"] == "block":
        day = valid_day(req["day"])
        if not -90 <= (date.fromisoformat(day) - today).days <= 120:
            raise ValueError("Choose a date within the calendar window.")
        at, minutes = req["at"], int(req["minutes"])
        wall = datetime.strptime(at, "%H:%M")
        start = datetime.fromisoformat(day + "T" + at).replace(tzinfo=zone)
        end = start.astimezone(timezone.utc) + timedelta(minutes=minutes)
        if (
            wall.strftime("%H:%M") != at
            or not 1 <= minutes <= 1440 - wall.hour * 60 - wall.minute
            or start.astimezone(timezone.utc).astimezone(zone) != start
            or end.astimezone(zone).replace(tzinfo=None)
            != start.replace(tzinfo=None) + timedelta(minutes=minutes)
        ):
            raise ValueError("Choose a valid time and end by midnight without crossing a clock change.")
        kind, target = req["kind"], req["target"]
        if kind not in ("task", "habit"):
            raise ValueError("Select a task or habit.")
        try:
            title, _ = focus.selected(db, kind, target)
        except ValueError:
            if not old or old["kind"] != kind or old["target"] != target:
                raise
            title = old["title"]
        items.append(
            dict(
                id=key or uuid4().hex,
                rev=uuid4().hex,
                kind=kind,
                target=target,
                title=title,
                day=day,
                at=at,
                minutes=minutes,
            )
        )
    focus.save(db, "time_blocks", items, "schedule")


def change(db, paths, cfg, req):
    op = req["op"]
    zone = get_zone(cfg["timezone"])
    today = now().astimezone(zone).date()
    if op == "pulse":
        from .adapters.super_productivity_tasks import perform_task_action

        action = req["action"]
        if action in ("bulk", "edit", "correct", "reopen") and req.get("day") == today.isoformat():
            from .adapters.super_productivity_tasks import manage_tasks
            return manage_tasks(db, paths, cfg, req)
        if action not in ("add", "track", "stop", "toggle", "schedule", "backlog", "reschedule", "completed_on") or req.get("day") != today.isoformat():
            raise ValueError("Refresh Today and try again.")
        if action == "add":
            from .sp_scope import provider_scope
            if req.get("source") != provider_scope(cfg) or not cfg["enabled"]:
                raise ValueError("Refresh Lifeprint first.")
            perform_task_action(db, paths, cfg, action, title=req["title"], due_day=req.get("date") or today.isoformat(),
                                estimate=req.get("estimate", 0))
            return
        result = perform_task_action(db, paths, cfg, action, task_id=req["id"], done=True, pulse=req)
        if not result["ok"]:
            raise ValueError(result["error"])
        return
    if op in ("start", "pause", "resume", "stop", "next", "skip"):
        focus.control(db, paths, cfg, req)
        return
    if op in ("check", "increment"):
        from .adapters.super_productivity_habits import perform_habit_action

        perform_habit_action(
            db, paths, cfg, "toggle" if op == "check" else "step", habit_id=req["id"], day=today.isoformat()
        )
        return
    if op in ("done", "reopen"):
        from .adapters.super_productivity_tasks import perform_task_action

        if op == "done":
            focus.selected(db, "task", req["id"])
        elif not db.execute("SELECT 1 FROM sp_tasks WHERE id=? AND is_done=1", (req["id"],)).fetchone():
            raise ValueError("This task is no longer completed.")
        perform_task_action(db, paths, cfg, "toggle", task_id=req["id"], done=op == "done")
        return
    with transaction(db):
        if op in ("block", "unblock"):
            update_blocks(db, req, today, zone)
        elif op == "rule":
            routines.configure(db, req, today.isoformat())
        elif op in ("goal", "remove"):
            current = focus.state(db, "plans:goals", [])
            key = req.get("id")
            updated = [g for g in current if g["id"] != key]
            if key and len(current) == len(updated):
                raise ValueError("This goal is no longer available.")
            if op == "goal":
                title = req["title"].strip()
                if not 1 <= len(title) <= 120 or req["period"] not in ("week", "month", "quarter", "year"):
                    raise ValueError("Enter a goal name and choose a period.")
                updated.append(
                    dict(id=key or uuid4().hex, title=title, period=req["period"], **routines.condition(req))
                )
            focus.save(db, "plans:goals", updated, "habits")
        elif op == "log":
            metric = req["metric"]
            day = valid_day(req["day"])
            value = int(req["value"])
            if metric not in routines.LOGS or day > today.isoformat() or not 0 <= value <= 1000000:
                raise ValueError("Choose a past or current date and a valid daily total.")
            values = focus.state(db, "daily:" + metric, {})
            values[day] = value
            focus.save(db, "daily:" + metric, values, "habits")
        else:
            raise ValueError("Unknown planner action.")
    if op in ("goal", "rule"):
        from .config import enqueue

        metrics = {c["metric"] for c in req.get("conditions", [req])}
        if metrics & {"site", "app"}:
            enqueue(paths, "activitywatch")
        if "deck" in metrics:
            enqueue(paths, "anki")


def insights(db, today, zone, definitions, targets):
    notes = []
    read = effective(db, "readest")
    beginning = today.replace(day=1)
    previous = (beginning - timedelta(days=1)).replace(day=1)
    pairs = [
        (
            read.get((beginning + timedelta(days=i)).isoformat()),
            read.get((previous + timedelta(days=i)).isoformat()),
        )
        for i in range(min(today.day - 1, (beginning - previous).days))
    ]
    pairs = [(a, b) for a, b in pairs if a is not None and b is not None]
    if len(pairs) >= 3 and sum(b for a, b in pairs):
        diff = round(100 * sum(a - b for a, b in pairs) / sum(b for a, b in pairs))
        notes.append(["Reading", f"{diff:+d}% vs last month across {len(pairs)} matching recorded dates."])
    since = (today - timedelta(days=35)).isoformat()
    dates = [(today - timedelta(days=n)).isoformat() for n in range(1, 36)]
    for h in definitions:
        prefs = h["prefs"]
        if not h["is_enabled"] or prefs.get("weekly"):
            continue
        groups = defaultdict(list)
        for day in dates:
            if habits.scheduled(h, day) and (
                not prefs.get("auto") or day < prefs["since"] or day in h["values"]
            ):
                groups[date.fromisoformat(day).strftime("%a")].append(
                    h["values"].get(day, 0) < h["streak_min_value"]
                )
        for weekday, days in sorted(groups.items(), key=lambda p: -sum(p[1])):
            if sum(days) >= 3 and sum(days) > len(days) / 2:
                notes.append([h["title"], f"Missed {sum(days)} of {len(days)} scheduled days on {weekday}."])
                break
    hours = defaultdict(float)
    recorded = set()
    for day, start, ms in db.execute(
        "SELECT day, started,ms FROM focus_log WHERE day BETWEEN ? AND ? AND ms>0", (since, today.isoformat())
    ):
        recorded.add(day)
        stop = start + ms / 1000
        while start < stop:
            local = datetime.fromtimestamp(start, zone)
            edge = min(stop, start + 3600 - local.minute * 60 - local.second)
            hours[local.hour] += edge - start
            start = edge
    if len(recorded) >= 3:
        best = max(hours, key=hours.get)
        notes.append(
            [
                "Focus",
                f"{best:02}:00–{best + 1:02}:00 had the most focus time across {len(recorded)} recorded days.",
            ]
        )
    local = focus.task_totals(db)
    estimates = [
        (actual, estimate)
        for tid, spent, estimate, stamp in db.execute("""SELECT id,time_spent,time_estimate,done_on FROM sp_tasks
        WHERE is_done=1 AND parent_id='' AND time_estimate>0""")
        if since <= (completion_day(stamp, zone) or "") <= today.isoformat()
        and (actual := spent + local.get(tid, 0)) > 0
    ]
    if len(estimates) >= 3:
        delta = round(100 * sum(a - b for a, b in estimates) / sum(b for a, b in estimates))
        notes.append(
            [
                "Planning",
                f"Actual time was {delta:+d}% against estimates across {len(estimates)} completed tasks.",
            ]
        )
    for g in targets:
        if g["needed"] and g["needed"] > g["pace"]:
            notes.append(
                [
                    g["title"],
                    f"Aim for {g['needed']:g} {routines.METRICS[g['metric']][1]} per day through {g['end']}.",
                ]
            )
    return notes


def dashboard(db, cfg, today, zone, prefs, *, metrics=None, definitions=None):
    from .statistics import habits_snapshot, schedule_snapshot, tasks_snapshot

    tasks = tasks_snapshot(db, cfg, today)
    metrics = metrics or routines.Measurements(db, today.isoformat(), zone)
    if definitions is None:
        definitions = habits.rows(db, today.isoformat(), zone=zone, metrics=metrics)
    schedule = schedule_snapshot(db, cfg, today, definitions=definitions)
    hidden = {k.casefold() for k in prefs["hidden_calendars"]}
    visible = {
        c["id"]
        for c in schedule["calendars"]
        if c["enabled"]
        and c["id"].casefold() not in hidden
        and c["name"].casefold() not in hidden
        and (schedule["enabled"] or c["id"] == CALENDAR_ID)
    }
    events = [
        {
            k: e[k]
            for k in (
                "id",
                "title",
                "startDate",
                "endDate",
                "startTime",
                "endTime",
                "allDay",
                "block",
                "taskId",
                "habitId",
            )
            if k in e
        }
        for e in schedule["events"]
        if e["cal"] in visible
    ]
    for entries in tasks.pop("history", {}).values():
        tasks["items"].extend(t for t in entries if t["doneDay"] == today.isoformat())
    return dict(
        tasks=tasks,
        habits=habits_snapshot(db, cfg, today, definitions=definitions)["items"],
        events=events,
        window=schedule["window"],
        **desktop_data(db, today, zone, tasks, definitions, metrics),
        activity={
            k: effective(db, k).get(today.isoformat())
            for k, v in prefs["visible"].items()
            if v and k in routines.METRICS
        },
    )


def desktop_data(db, today, zone, tasks, definitions, metrics):
    """Extra planner fields only. The native view reuses the existing task, calendar and habit snapshots."""
    targets = routines.goals(db, today, zone, definitions, metrics)
    series = focus.state(db, "task_series", {})
    repeats = {series[t["id"]]: t["title"] for t in tasks["items"] if t["id"] in series}
    tags = focus.state(db, "task_tags", {})
    for t in db.execute("SELECT DISTINCT tag_ids_json FROM sp_tasks"):
        for tag in json.loads(t[0]):
            tags.setdefault(tag, tag)
    decks = metrics.get("deck_names")
    actuals = defaultdict(dict)
    for tid, d, ms in focus.task_work_rows(db):
        actuals[tid][d] = actuals[tid].get(d, 0) + ms / 60000
    sessions = db.execute(
        "SELECT count(DISTINCT session) FROM focus_log WHERE day=? AND ms>0", (today.isoformat(),)
    ).fetchone()[0]
    return dict(
        sessions=sessions,
        goals=targets,
        metrics=routines.METRICS,
        tags=tags,
        decks=decks,
        repeat=repeats,
        actuals=actuals,
        logs={k: focus.state(db, "daily:" + k, {}) for k in routines.LOGS},
        daily=focus.state(db, "daily_goals", {}),
        insights=insights(db, today, zone, definitions, targets),
    )


def preview(today, zone):
    from .analytics_engine.domains import (
        _demo_focus,
        _demo_habits_rows,
        _demo_schedule_rows,
        _demo_tasks_rows,
    )

    start = today - timedelta(days=35)
    projects, tasks = _demo_tasks_rows(start, today, zone)
    _, events = _demo_schedule_rows(start, today + timedelta(days=14), today, zone)
    routines_list, days = _demo_habits_rows(start, today)
    day = today.isoformat()
    items = [
        dict(
            id=t["id"],
            title=t["title"],
            projectId=t["project_id"],
            dueDay=t["due_day"],
            isDone=t["is_done"],
            doneDay=completion_day(t["done_on"], zone),
            timeEstimate=t["time_estimate"],
        )
        for t in tasks
    ]
    entries = []
    for h in routines_list:
        if h["is_enabled"]:
            values = {d["day"]: d["value"] for d in days if d["habit_id"] == h["id"]}
            entries.append(
                dict(
                    id=h["id"],
                    title=h["title"],
                    type=h["type"],
                    due=True,
                    days=values,
                    todayValue=values.get(day, 0),
                    streakMinValue=h["streak_min_value"],
                )
            )
    plans = [
        dict(
            id=e["id"],
            title=e["summary"],
            startDate=e["start_date"],
            endDate=e["end_date"],
            startTime=e.get("start_time"),
            endTime=e.get("end_time"),
            allDay=e["all_day"],
        )
        for e in events
    ]
    first, end = routines.goal_period(today, "month")
    plans.extend(
        dict(id=hid, title=name, startDate=day, endDate=day, startTime=start, endTime=stop, allDay=False)
        for hid, name, start, stop in [
            ("plan1", "Mandarin practice", "11:00", "11:45"),
            ("plan2", "Review notes", "14:30", "15:00"),
            ("plan3", "Reading", "20:00", "20:30"),
        ]
    )
    values = [_demo_focus(today.replace(day=i).isoformat()) for i in range(1, today.day + 1)]
    from math import ceil

    pace = sum(values) / len(values)
    eta = (
        (today + timedelta(days=ceil((1800 - sum(values)) / pace))).isoformat()
        if pace and sum(values) < 1800
        else None
    )
    target = dict(
        id="example",
        metric="focus",
        title="Deep work",
        period="month",
        query="",
        target=1800,
        value=sum(values),
        start=first.isoformat(),
        end=end.isoformat(),
        values=values,
        eta=eta,
        pace=round(sum(values) / len(values), 1),
        needed=round(max(0, 1800 - sum(values)) / ((end - today).days + 1), 1),
    )
    return dict(
        tasks=dict(items=items, projects=projects, workMinutes={day: values[-1]}),
        events=plans,
        habits=entries,
        window=[start.isoformat(), (today + timedelta(days=14)).isoformat()],
        goals=[target],
        metrics=routines.METRICS,
        tags={},
        repeat={},
        decks=[],
        actuals={},
        logs={},
        daily={"super_productivity": dict(target=120, direction="min")},
        activity={"anki": 76, "chess": 3, "readest": 28},
        insights=[
            ["Reading", "+18% vs last month across 9 matching recorded dates."],
            ["Focus", "09:00–10:00 had the most focus time across 19 recorded days."],
            ["Planning", "Actual time was +12% against estimates across 16 completed tasks."],
        ],
    )
