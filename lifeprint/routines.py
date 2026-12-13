"""Daily measurements shared by automatic routines and longer goals."""

import json
from collections import defaultdict
from datetime import date, timedelta

from .database import anki_days, effective, effective_event_rows
from .focus import save, state, work_days
from .workspace import completion_day

METRICS = {
    "focus": ("Recorded focus", "min"),
    "project": ("Project time", "min"),
    "tasks": ("Completed tasks", "tasks"),
    "tag": ("Task tag", "tasks"),
    "title": ("Task title contains", "tasks"),
    "repeat": ("Recurring task", "tasks"),
    "deck": ("Anki deck", "reviews"),
    "anki": ("All Anki", "reviews"),
    "app": ("ActivityWatch app", "min"),
    "site": ("ActivityWatch website", "min"),
    "readest": ("Reading", "min"),
    "book": ("Book title contains", "min"),
    "journal": ("Journal", "words"),
    "github": ("GitHub", "commits"),
    "chess": ("Chess", "games"),
    "puzzles": ("Puzzles solved", "puzzles"),
    "books": ("Books finished", "books"),
    "rating": ("Chess rating", "points"),
    "local_git": ("Local Git", "commits"),
    "activitywatch": ("Computer time", "min"),
    "habit": ("Habit goal met", "days"),
}
FILTERS = {"project", "tag", "title", "repeat", "deck", "app", "site", "book", "habit"}
LOGS = {"books", "puzzles", "rating"}


def condition(raw, habit=False):
    metric = raw["metric"]
    query = raw.get("query", "").strip() if metric in FILTERS else ""
    target = int(raw["target"])
    if metric not in METRICS or habit and metric == "habit" or not 1 <= target <= 10000000:
        raise ValueError("Choose a measurement and a positive target.")
    if metric == "site" and any(c in query for c in "/:@?# "):
        raise ValueError("Enter a hostname such as example.org without a URL or path.")
    if metric in FILTERS and not 1 <= len(query) <= 400:
        raise ValueError("Select a filter or enter a name.")
    return dict(metric=metric, query=query, target=target)


def configure(db, req, today):
    from .habits import options, store

    hid = req["id"]
    h = db.execute("SELECT type FROM sp_habits WHERE id=? AND is_enabled=1", (hid,)).fetchone()
    prefs = options(db, hid)
    if not h or h[0] != "ClickCounter" or prefs.get("tasks") or prefs.get("archived"):
        raise ValueError("Choose an active counter without linked tasks.")
    if not req.get("conditions"):
        prefs.pop("rules", None)
    else:
        checks = [condition(c, True) for c in req["conditions"]]
        if len(checks) > 8 or req["mode"] not in ("any", "all"):
            raise ValueError("Choose up to eight conditions.")
        prefs["rules"] = dict(checks=checks, mode=req["mode"], since=prefs.get("rules", {}).get("since", today))
    prefs.pop("_undo", None)
    store(db, hid, prefs)


def active_filters(db, *metrics):
    for key, raw in db.execute("SELECT key,value FROM app_state WHERE key LIKE 'habit:%' OR key='plans:goals'"):
        data = json.loads(raw)
        if key == "plans:goals":
            checks = data
        elif (
            data.get("archived")
            or not db.execute("SELECT 1 FROM sp_habits WHERE id=? AND is_enabled=1", (key[6:],)).fetchone()
        ):
            continue
        else:
            checks = data.get("rules", {}).get("checks", [])
        for check in checks:
            if check["metric"] in metrics:
                yield check["metric"], check["query"].casefold()


def task_sources(db, tasks, tags=None):
    """Preserve series identity when an occurrence leaves the active list."""
    data = state(db, "task_series", {})
    for task in tasks:
        if isinstance(task, dict) and task.get("id") and "repeatCfgId" in task:
            key = str(task["id"])
            if task["repeatCfgId"]:
                data[key] = str(task["repeatCfgId"])
            else:
                data.pop(key, None)
    if data != state(db, "task_series", {}):
        save(db, "task_series", data, "habits")
    if isinstance(tags, dict):
        names = {i: t["title"] for i, t in tags.items() if isinstance(t, dict) and t.get("title")}
        if names and names != state(db, "task_tags"):
            save(db, "task_tags", names, "habits")


def task_days(db, metric, query, zone):
    days = defaultdict(int)
    series = state(db, "task_series", {})
    tags = state(db, "task_tags", {})
    for t in db.execute("""SELECT id,done_on,title,tag_ids_json,parent_id FROM sp_tasks WHERE is_done=1
                           AND id NOT LIKE 'pending:%' UNION ALL
                           SELECT id,done_on,title,tags,parent_id FROM routine_history
                           WHERE id NOT IN (SELECT id FROM sp_tasks)"""):
        day = completion_day(t[1], zone)
        if not day or (metric == "tasks" and t[4]):
            continue
        ids = json.loads(t[3])
        match = (
            metric == "tasks"
            or metric == "title"
            and query.casefold() in t[2].casefold()
            or metric == "repeat"
            and series.get(t[0]) == query
            or metric == "tag"
            and (query in ids or any(tags.get(i, "").casefold() == query.lstrip("#").casefold() for i in ids))
        )
        days[day] += int(match)
    return dict(days)


def measure(db, metric, query, today, zone, habits=()):
    if metric in LOGS:
        return state(db, "daily:" + metric, {})
    if metric == "habit":
        h = next((h for h in habits if h["id"] == query), None)
        if not h:
            return {}
        from .habits import scheduled

        return {k: int(v >= h["streak_min_value"]) for k, v in h["values"].items() if scheduled(h, k)}
    if metric == "focus":
        return work_days(db)
    if metric == "project":
        return dict(
            db.execute(
                """SELECT day,sum(ms)/60000.0 FROM (
            SELECT day,milliseconds ms FROM sp_task_work WHERE project_id=?
            UNION ALL SELECT day,ms FROM focus_log WHERE remote=0 AND project=?) GROUP BY day""",
                (query, query),
            )
        )
    if metric in ("tasks", "tag", "title", "repeat"):
        return task_days(db, metric, query, zone)
    if metric in ("deck", "book", "app", "site"):
        source = dict(deck="anki", book="readest", app="activitywatch", site="activitywatch")[metric]
        result = defaultdict(int)
        for event in effective_event_rows(db, source, "1970-01-01", today):
            meta = json.loads(event["metadata_json"])
            day = event["local_date"]
            if metric in ("app", "site"):
                key = metric + ":" + query.casefold()
                if key in meta.get("watch", {}):
                    result[day] = meta["watch"][key]
            elif metric == "deck" and meta.get("deck"):
                deck = meta["deck"].casefold()
                if deck == query.casefold() or deck.startswith(query.casefold() + "::"):
                    result[day] += event["activity_count"]
                else:
                    result[day] += 0
            elif metric == "book" and event["title"] and meta.get("book"):
                result[day] += (
                    event["activity_count"]
                    if query.casefold() in event["title"].split(" — ")[0].casefold()
                    else 0
                )
        return dict(result)
    if metric == "anki":
        return {k: v[0] for k, v in anki_days(db).items()}
    return effective(db, metric)


def evaluate(db, rule, today, zone, cache):
    measurements = []
    for c in rule["checks"]:
        key = (c["metric"], c["query"])
        if key not in cache:
            cache[key] = measure(db, *key, today, zone)
        measurements.append((cache[key], c["target"]))
    values = {}
    for day in set().union(*(series for series, _ in measurements)):
        if rule["since"] <= day <= today:
            hits = [series[day] >= target for series, target in measurements if day in series]
            passed = all(hits) if rule["mode"] == "all" else any(hits)
            if len(hits) == len(measurements) or passed == (rule["mode"] == "any"):
                values[day] = int(passed)
    return values


def goal_period(today, period):
    if period == "week":
        start = today - timedelta(days=today.weekday())
        return start, start + timedelta(days=6)
    span = {"month": 1, "quarter": 3, "year": 12}[period]
    month = (today.month - 1) // span * span + 1
    start = today.replace(month=month, day=1)
    stop = date(today.year + (month + span - 1) // 12, (month + span - 1) % 12 + 1, 1)
    return start, stop - timedelta(days=1)


def goals(db, today, zone, habits):
    output = []
    for g in state(db, "plans:goals", []):
        start, end = goal_period(today, g["period"])
        series = measure(db, g["metric"], g["query"], today.isoformat(), zone, habits)
        values = [series.get((start + timedelta(days=i)).isoformat()) for i in range((today - start).days + 1)]
        observed = [v for v in values if v is not None]
        rating = g["metric"] == "rating"
        value = (observed[-1] if observed else 0) if rating else sum(observed)
        left = max(0, g["target"] - value)
        pace = value / len(values)
        eta = None
        if pace and not rating and left / pace < 36500:
            from math import ceil

            eta = (today + timedelta(days=ceil(left / pace))).isoformat() if left else None
        output.append(
            dict(
                **g,
                start=start.isoformat(),
                end=end.isoformat(),
                values=values,
                value=round(value, 2),
                pace=None if rating else round(pace, 2),
                eta=eta,
                needed=None if rating else round(left / ((end - today).days + 1), 3 if 0 < left < 2 else 2),
            )
        )
    return output
