"""Date-aligned observations shared by Life Overview and focused reports."""
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from statistics import mean

from ..habits import opportunities, scheduled
from .selectors import iter_dates
from .types import WEEKDAY_FULL
from .weekly import _union_minutes


def calendar_load(events, calendars, dates, zone, demo):
    """Clip each event to local days, merging actual instants before summing."""
    spans = defaultdict(list)
    local_habits = defaultdict(set)
    for event in events:
        meta = event.get("meta")
        if event["all_day"] or (isinstance(meta, dict) and meta.get("status") == "cancelled"):
            continue
        try:
            start, end = (datetime.fromisoformat(event[f"{k}_utc"].replace("Z", "+00:00"))
                          for k in ("start", "end"))
            if not start.tzinfo or not end.tzinfo:
                continue
        except (AttributeError, ValueError):
            continue
        d = max(start.astimezone(zone).date(), date.fromisoformat(dates[0]))
        stop = min(end.astimezone(zone).date(), date.fromisoformat(dates[-1]))
        while d <= stop:
            floor = datetime.combine(d, time.min, zone)
            a = max(start, floor.astimezone(timezone.utc))
            b = min(end, (floor + timedelta(days=1)).astimezone(timezone.utc))
            if a < b:
                spans[d.isoformat()].append((a, b))
                if event.get("habit_id"):
                    local_habits[d.isoformat()].add(event["habit_id"])
            d += timedelta(days=1)
    result = []
    for day in dates:
        covered = bool(calendars) and (demo or all(
            not c.get("sync_error") and (c.get("covered_from") or "9999") <= day <= (c.get("covered_through") or "")
            for c in calendars))
        blocks = spans[day]
        busy = _union_minutes(blocks)
        overlap = sum((b-a).total_seconds() for a, b in blocks) / 60 - busy
        result.append({"date": day, "covered": covered, "busy": busy if blocks or covered else None,
                       "overlap": max(0, round(overlap, 1)), "habits": sorted(local_habits[day]),
                       "intervals": [[a.astimezone(zone).hour*60+a.astimezone(zone).minute,
                                      b.astimezone(zone).hour*60+b.astimezone(zone).minute
                                      if b.astimezone(zone).date().isoformat() == day else 1440]
                                     for a, b in sorted(blocks)]})
    return result


def habit_progress(habit, values, expected, dates, today, demo):
    """Use the next eligible day for recovery. Do not classify a pending day as a miss."""
    prefs = habit.get("prefs", {})
    target = habit["streak_min_value"]
    end = date.fromisoformat(dates[-1])
    def known(day):
        return not prefs.get("auto") or day < prefs["since"] or day in values

    def hit(day):
        return values.get(day, 0) >= target

    def rate(n):
        keys = iter_dates(end - timedelta(days=n-1), end)
        slots = keys if demo else opportunities(habit, keys)
        observed = [k for k in slots if known(k)]
        return round(100*sum(map(hit, observed))/len(observed)) if observed else None

    states = {d: hit(d) for d in expected if known(d)}
    eligible = [k for k in dates if scheduled(habit, k)]
    attempts = [hit(b) for a, b in zip(eligible, eligible[1:])
                if states.get(a) is False and known(b) and (b < today or hit(b))]
    weeks = defaultdict(list)
    missed = [0]*7
    for k in eligible:
        d = date.fromisoformat(k)
        weeks[d-timedelta(days=d.weekday())].append(k)
        if k < today and states.get(k) is False:
            missed[d.weekday()] += 1
    perfect = sum(sum(map(hit, days)) >= (prefs.get("weekly") or len(days))
                  for monday, days in weeks.items()
                  if monday.isoformat() >= max(dates[0], prefs.get("created", "")) and monday+timedelta(days=6) <= end)
    total = sum(hit(k) and scheduled(habit, k) for k in values if k <= today)
    return {"states": states, "rates": [rate(n) for n in (7, 30, 90)], "missed": missed,
            "recovered": sum(attempts), "attempts": len(attempts), "perfect": perfect, "total": total,
            "linked": bool(prefs.get("tasks")), "color": prefs.get("color")}


def build_life(payload, matrix):
    tasks = payload["tasks_analytics"]
    habits = payload["habits_analytics"]
    series = tasks["daily_series"]
    sources = matrix["source_days"]
    selected = payload["selected_sources"]
    rows = []
    for i, k in enumerate(series["dates"]):
        load = payload["schedule_analytics"]["load"][i]
        focus = series["focus_minutes"][i]
        if focus is None:
            focus = sources["super_productivity"].get(k)
        rows.append({"day": k, "active": any(k in matrix["active_sets"][s] for s in selected),
                     "done": series["completed"][i], "focus": focus, "planned": load["busy"],
                     "covered": load["covered"], "met": habits["daily_series"]["completed"][i],
                     "goals": habits["daily_series"]["possible"][i]})
    comparisons = []
    def compare(label, groups, unit, split):
        a, b = groups
        if min(len(a), len(b)) >= 3:
            comparisons.append({"label": label, "split": split, "unit": unit,
                                "means": [round(mean(g), 1) for g in groups], "samples": [len(a), len(b)]})

    past = [r for r in rows if r["day"] < payload["today"]]
    for h in habits["habits_breakdown"]:
        if h["auto"] == "rules":
            continue
        p = h["progress"]
        known = [r for r in past if r["day"] in p["states"]]
        metrics = [("Focus", "focus", "min"), ("Completed tasks", "done", "tasks"),
                   ("Anki", "anki", "reviews"), ("Reading", "readest", "min")]
        for title, key, unit in metrics:
            if (key in ("focus", "done") and (p["linked"] or h["auto"] == "super_productivity")
                    or key == h["auto"] or key in sources and key not in selected):
                continue
            groups = ([], [])
            for r in known:
                val = r.get(key) if key in r else sources[key].get(r["day"])
                if val is not None and (key != "done" or tasks["has_data"]):
                    groups[int(not p["states"][r["day"]])].append(val)
            compare(h["title"]+" · "+title, groups, unit, ["Goal met", "Missed"])
        if h["auto"] != "journal" and "journal" in selected:
            groups = ([], [])
            for r in known:
                n = sources["journal"].get(r["day"])
                if n is not None:
                    groups[int(n == 0)].append(100*int(p["states"][r["day"]]))
            compare("Journal · "+h["title"], groups, "%", ["Wrote", "Zero words"])

    for group in ("calendar", "activitywatch"):
        if group == "activitywatch" and group not in selected:
            continue
        groups = ([], [])
        for r in past:
            if r["focus"] is None:
                continue
            if group == "calendar" and r["covered"]:
                groups[int(not r["planned"])].append(r["focus"])
            elif group == "activitywatch" and r["day"] in sources[group]:
                groups[0].append(sources[group][r["day"]])
                groups[1].append(r["focus"])
        compare("Schedule · Focus" if group == "calendar" else "Computer use · Focus", groups, "min",
                ["Timed plans", "No plans"] if group == "calendar" else ["Active use", "Focus"])
    # Compare goal opportunities with and without a visible local block on the same day.
    blocks = {v["date"]: v["habits"] for v in payload["schedule_analytics"]["load"]}
    grouped = ([], [])
    for h in habits["habits_breakdown"]:
        for k, met in h["progress"]["states"].items():
            if k < payload["today"]:
                grouped[int(h["id"] not in blocks[k])].append(100*int(met))
    compare("Habit schedule · Goal completion", grouped, "%", ["With block", "No block"])
    observations = []
    for metric, name in (("done", "Tasks completed"), ("focus", "Focus minutes")):
        if metric == "done" and not tasks["has_data"]:
            continue
        weekdays = defaultdict(list)
        for r in past:
            if r[metric] is not None:
                weekdays[WEEKDAY_FULL[date.fromisoformat(r["day"]).weekday()]].append(r[metric])
        enough = {k: mean(v) for k, v in weekdays.items() if len(v) >= 3}
        if len(enough) > 1 and max(enough.values()) > min(enough.values()):
            key = max(enough, key=enough.get)
            observations.append([name+" · highest daily average", f"{key} · {enough[key]:.1f} across {len(weekdays[key])} days"])
    return {"days": rows, "comparisons": comparisons, "observations": observations,
            "reading": {k: sources["readest"][k] for k in series["dates"] if k in sources["readest"]}
            if "readest" in selected else {}}
