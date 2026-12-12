"""Local daily targets and observations for Weekly Review."""

import json
from datetime import timedelta

from ..database import effective

METRICS = {
    "anki": ("Anki", "reviews"),
    "readest": ("Reading", "minutes"),
    "super_productivity": ("Tracked work", "minutes"),
    "journal": ("Journal", "words"),
    "chess": ("Chess", "games"),
    "github": ("GitHub", "commits"),
    "activitywatch": ("Computer time", "minutes"),
}


def save_goals(db, goals):
    if not isinstance(goals, dict) or goals.keys() - METRICS.keys():
        raise ValueError("Choose a supported activity.")
    for goal in goals.values():
        if (not isinstance(goal, dict) or goal.keys() != {"direction", "target"}
                or goal["direction"] not in ("min", "max")
                or type(goal["target"]) is not int or not 1 <= goal["target"] <= 1000000):
            raise ValueError("Choose a whole number from 1 to 1,000,000.")
    db.execute("INSERT OR REPLACE INTO app_state VALUES ('daily_goals',?)", (json.dumps(goals),))


def goal_summary(db, monday, today, work, *, demo=False):
    if demo:
        goals = {"anki": {"direction": "min", "target": 80}, "chess": {"direction": "max", "target": 5}}
    else:
        row = db.execute("SELECT value FROM app_state WHERE key='daily_goals'").fetchone()
        goals = json.loads(row[0]) if row else {}
    metrics, insights = [], []
    for source, (label, unit) in METRICS.items():
        if demo:
            series = {(monday + timedelta(days=i)).isoformat(): ((i+9)*17 % 110 if source == "anki" else (i+10) % 8)
                      for i in range(-7, 7) if source in goals}
        else:
            series = effective(db, source)
        if source == "super_productivity":
            series.update(work)
        goal = goals.get(source)
        values, pairs = {}, []
        for i in range(7):
            day = monday + timedelta(days=i)
            if day > today:
                break
            key = day.isoformat()
            value = series.get(key)
            values[key] = value
            previous = series.get((day - timedelta(days=7)).isoformat())
            if day < today and value is not None and previous is not None:
                pairs.append((value, previous))
        metrics.append(dict(source=source, label=label, unit=unit, goal=goal, values=values))
        if len(pairs) >= 3:
            difference = round(sum(a - b for a, b in pairs), 1)
            if difference:
                direction = "more" if difference > 0 else "fewer"
                insights.append(f"{label} · {abs(difference):g} {direction} {unit} across {len(pairs)} "
                                "matching recorded weekdays compared with last week.")
    return {"metrics": metrics, "insights": insights}
