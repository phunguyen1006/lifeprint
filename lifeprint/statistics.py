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


def snapshot(db, cfg, moment=None):
    instant = moment or now()
    zone = get_zone(cfg["timezone"])
    today = instant.astimezone(zone).date()
    sources = {}
    active = {}
    for src in SOURCES:
        state = db.execute("""SELECT s.*, h.last_success FROM sync_state s
          LEFT JOIN source_config c USING(source) LEFT JOIN history h ON h.stream=c.stream
          WHERE s.source=?""", (src,)).fetchone()
        data = dict(state) if state else {"status": "cached", "last_success": None}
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
    return {"schema_version": 1, "generated_at": instant.isoformat(), "timezone": str(zone),
            "today": today.isoformat(), "years": sorted(years), "sources": sources,
            "auto_sync": cfg["auto-sync"], "enabled": cfg["enabled"]}


def publish(db, paths, cfg):
    with file_lock(paths.cache / "snapshot.lock"):
        db.execute("BEGIN")
        try:
            obj = snapshot(db, cfg)
        finally:
            db.rollback()
        write_json(paths.cache / "snapshot.json", obj)
        diagnostics = {s: {k: v for k, v in obj["sources"][s].items()
                            if k not in ("days", "task_counts", "study_minutes", "years")} for s in SOURCES}
        write_json(paths.cache / "diagnostics.json", {"generated_at": obj["generated_at"], "sources": diagnostics})
