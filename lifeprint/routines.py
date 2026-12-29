"""Daily measurements shared by automatic routines and longer goals."""

import json
from collections import defaultdict
from datetime import date, timedelta

from .database import anki_decks, deck_days, effective, effective_event_rows, productivity_days, source_revisions
from .focus import save, state, work_days
from .sp_activity import tag_ids, task_records, text_map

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
        names = text_map({i: t.get("title") for i, t in tags.items() if isinstance(t, dict)})
        if names != state(db, "task_tags"):
            save(db, "task_tags", names, "habits")


def task_days(db, metric, query, zone):
    days = defaultdict(int)
    series = state(db, "task_series", {})
    tags = state(db, "task_tags", {})
    for task in task_records(db, zone):
        day = task["done_day"]
        if not day or (metric == "tasks" and task["parent_id"]):
            continue
        if metric == "tag":
            try:
                ids = tag_ids(json.loads(task["tag_ids_json"]))
            except (ValueError, TypeError):
                ids = []
            match = query in ids or any(tags.get(i, "").casefold() == query.lstrip("#").casefold() for i in ids)
        elif metric == "title":
            match = query.casefold() in (task["title"] or "").casefold()
        elif metric == "repeat":
            match = series.get(task["id"]) == query
        else:
            match = metric == "tasks"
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
    if metric == "super_productivity":
        return {d: v[0] for d, v in productivity_days(db).items()}
    if metric == "focus":
        return work_days(db)
    if metric == "project":
        return work_days(db, project=query)
    if metric in ("tasks", "tag", "title", "repeat"):
        return task_days(db, metric, query, zone)
    if metric == "deck":
        return deck_days(db, query, today)
    if metric in ("book", "app", "site"):
        source = "readest" if metric == "book" else "activitywatch"
        result = defaultdict(int)
        for event in effective_event_rows(db, source, "1970-01-01", today):
            meta = json.loads(event["metadata_json"])
            day = event["local_date"]
            if metric in ("app", "site"):
                key = metric + ":" + query.casefold()
                if key in meta.get("watch", {}):
                    result[day] = meta["watch"][key]
            elif metric == "book" and event["title"] and meta.get("book"):
                result[day] += (
                    event["activity_count"]
                    if query.casefold() in event["title"].split(" — ")[0].casefold()
                    else 0
                )
        return dict(result)
    return effective(db, metric)


class Measurements:
    """Share daily series within a read snapshot. Optionally retain them across polls."""

    def __init__(self, db, today, zone, *, sources=None, reuse=None):
        self.db = db
        self.today = today
        self.zone = zone
        self.reuse = reuse
        self.series = {(src, ""): days for src, days in (sources or {}).items()}
        self.streams = source_revisions(db) if reuse else {}
        if reuse:
            self.revisions = dict(db.execute("SELECT domain,revision FROM analytics_revisions"))

    def get(self, metric, query="", habits=()):
        if metric in ("deck", "app", "site", "book", "title"):
            query = query.casefold()
        key = (metric, query)
        if key in self.series:
            return self.series[key]

        def compute():
            if metric == "deck_names":
                return anki_decks(self.db)
            return measure(self.db, metric, query, self.today, self.zone, habits)

        # Habit goals depend on the current definitions. Logs are small and read directly.
        if not self.reuse or metric == "habit" or metric in LOGS:
            value = compute()
        else:
            source = {"deck_names": "anki", "deck": "anki", "book": "readest",
                      "app": "activitywatch", "site": "activitywatch"}.get(metric, metric)
            if source in self.streams:
                revision = self.streams[source]
            else:
                revision = (self.revisions["tasks"],
                            self.revisions["habits"] if metric in ("tag", "repeat") else None,
                            self.streams.get("super_productivity") if metric == "focus" else None)
            value = self.reuse((key, self.today, str(self.zone), revision), compute)
        self.series[key] = value
        return value


def evaluate(rule, today, metrics):
    measurements = [(metrics.get(c["metric"], c["query"]), c["target"]) for c in rule["checks"]]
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


def goals(db, today, zone, habits, metrics=None):
    metrics = metrics or Measurements(db, today.isoformat(), zone)
    output = []
    for g in state(db, "plans:goals", []):
        start, end = goal_period(today, g["period"])
        series = metrics.get(g["metric"], g["query"], habits)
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
