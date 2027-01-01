"""Deep analytics, RPG character attributes, and chart series computed from SQLite."""

import math
import statistics as py_stats
from collections import Counter
from datetime import date, timedelta

from .analytics_engine.selectors import DateWindow
from .config import CORE, SOURCES, VALID_THEMES, desklet_settings, get_zone, is_light_theme, now
from .statistics import COMPUTER_TIME_CUTS, auto_cuts, heatmaps_snapshot, intensity
from .analytics_engine import (
    SOURCE_LABELS,
    SOURCE_UNITS,
    DEFAULT_COLORS,
    activitywatch_details,
    build_activity_comparison_table,
    build_activity_overlap,
    build_contribution_overview,
    build_correlations_and_scatter,
    build_daily_matrix,
    build_day_inspector,
    build_descriptive_insights,
    build_habits_analytics,
    build_kpis,
    build_long_term_trends,
    build_patterns,
    build_period_comparisons,
    build_personal_records,
    build_schedule_analytics,
    build_tasks_analytics,
    build_time_distribution,
    build_unified_timeline,
    build_variability,
    build_xp_analytics,
    cached_call,
    db_fingerprint,
    extract_window_events_analytics,
    get_capability,
    iter_dates,
    resolve_date_window,
    resolve_selected_sources,
)

MIN_YEAR = 2023

SKILL_META = (
    {"id": "strategy", "name": "Strategy", "color": "#E0B85A", "icon": "strategy"},
    {"id": "knowledge", "name": "Knowledge", "color": "#B24BF3", "icon": "knowledge"},
    {"id": "reflection", "name": "Reflection", "color": "#EE8E9B", "icon": "reflection"},
    {"id": "execution", "name": "Execution", "color": "#4CC3A1", "icon": "execution"},
    {"id": "creation", "name": "Creation", "color": "#748FFC", "icon": "creation"},
)

RANK_TIERS = (
    (35, "Grandmaster"),
    (26, "Master"),
    (19, "Expert"),
    (13, "Adept"),
    (8, "Practitioner"),
    (4, "Apprentice"),
    (1, "Novice"),
)

PAIR_TITLES = {
    frozenset(("strategy", "reflection")): "Tactical Sage",
    frozenset(("strategy", "knowledge")): "Grand Tactician",
    frozenset(("strategy", "creation")): "Systems Strategist",
    frozenset(("strategy", "execution")): "Field Commander",
    frozenset(("knowledge", "reflection")): "Philosopher Scholar",
    frozenset(("knowledge", "creation")): "Arcane Architect",
    frozenset(("knowledge", "execution")): "Disciplined Erudite",
    frozenset(("reflection", "creation")): "Creative Chronicler",
    frozenset(("reflection", "execution")): "Mindful Artisan",
    frozenset(("execution", "creation")): "Master Builder",
}

SOLO_TITLES = {
    "strategy": "Chess Tactician",
    "knowledge": "Dedicated Scholar",
    "reflection": "Daily Chronicler",
    "execution": "Focused Executor",
    "creation": "Code Craftsman",
}

WEEKDAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
MONTH_NAMES = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


def clamp_year(year, current_year):
    max_y = max(MIN_YEAR, int(current_year or MIN_YEAR))
    try:
        y = int(year or 0)
    except (TypeError, ValueError):
        y = 0
    return max(MIN_YEAR, min(max_y, y)) if y > 0 else max_y


def read_desklet_prefs(paths, *, default_demo=False):
    """Read visual preferences from Cinnamon spices JSON with schema-aligned defaults."""
    raw, demo = desklet_settings(paths, default_demo=default_demo)
    prefs = {
        "theme": "dark",
        "demo": demo,
        "display-year": 0,
        "colors": dict(DEFAULT_COLORS),
        "visible": {s: s != "local_git" and s != "combined" for s in (*SOURCES, "combined")},
        "order": [*SOURCES, "combined"],
        "hidden_calendars": [],
    }

    def val(key, default):
        entry = raw.get(key)
        return entry["value"] if isinstance(entry, dict) and "value" in entry else default

    theme = val("theme", "dark")
    if theme in VALID_THEMES:
        prefs["theme"] = theme
    try:
        prefs["display-year"] = int(val("display-year", 0) or 0)
    except (TypeError, ValueError):
        prefs["display-year"] = 0
    for src in (*SOURCES, "combined"):
        c = val("color-" + src, DEFAULT_COLORS[src])
        if isinstance(c, str) and c.strip():
            prefs["colors"][src] = c.strip()
        prefs["visible"][src] = bool(val("show-" + src, prefs["visible"][src]))
    raw_order = val("heatmap-order", None)
    if isinstance(raw_order, list):
        ordered = []
        seen = set()
        for item in raw_order:
            src = item if isinstance(item, str) else (item.get("source") if isinstance(item, dict) else None)
            if isinstance(src, str) and src in DEFAULT_COLORS and src not in seen:
                seen.add(src)
                ordered.append(src)
        for src in (*SOURCES, "combined"):
            if src not in seen:
                ordered.append(src)
        prefs["order"] = ordered
    raw_hidden_cals = val("gcal-hidden-calendars", "")
    if isinstance(raw_hidden_cals, str) and raw_hidden_cals.strip():
        prefs["hidden_calendars"] = [p.strip() for p in raw_hidden_cals.split(",") if p.strip()]
    elif isinstance(raw_hidden_cals, list):
        prefs["hidden_calendars"] = [str(p).strip() for p in raw_hidden_cals if str(p).strip()]
    return prefs


def _level_from_xp(xp, base, exponent):
    xp_int = max(0, int(round(xp)))
    level = 1
    rem = xp_int
    while True:
        need = max(1, int(round(base * (level ** exponent))))
        if rem < need:
            rank = next(name for floor, name in RANK_TIERS if level >= floor)
            return {
                "total_xp": xp_int,
                "level": level,
                "level_xp": rem,
                "next_xp": need,
                "progress": round(rem / need, 4),
                "rank": rank,
            }
        rem -= need
        level += 1


def skill_level_from_xp(xp):
    return _level_from_xp(xp, base=120.0, exponent=1.35)


def character_level_from_xp(xp):
    return _level_from_xp(xp, base=300.0, exponent=1.40)


def _date_range_bounds(year, today):
    start = date(year, 1, 1)
    end = min(date(year, 12, 31), today)
    return start, end


def _year_length(year):
    return 366 if (year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)) else 365


def _pct_delta(curr, prev):
    if prev <= 0:
        return 100.0 if curr > 0 else 0.0
    return round((curr - prev) / prev * 100.0, 1)


def _compute_streaks_all(active_days, min_day_str, max_day_str):
    ordered = sorted(d for d in active_days if min_day_str <= d <= max_day_str)
    if not ordered:
        return [], {"days": 0, "start": None, "end": None}
    runs = []
    run_start = prev = date.fromisoformat(ordered[0])
    for s in ordered[1:]:
        cur = date.fromisoformat(s)
        if (cur - prev).days == 1:
            prev = cur
        else:
            runs.append({"days": (prev - run_start).days + 1, "start": run_start.isoformat(), "end": prev.isoformat()})
            run_start = prev = cur
    runs.append({"days": (prev - run_start).days + 1, "start": run_start.isoformat(), "end": prev.isoformat()})
    best = max(runs, key=lambda r: (r["days"], r["end"]))
    return runs, best


def compute_character(sources_data, selected_year, today_str):
    """Compute independent 5-branch skill XP/levels and independent overall character level."""
    min_day = f"{MIN_YEAR}-01-01"
    year_prefix = f"{selected_year:04d}-"

    def active_entries(src):
        data = sources_data.get(src, {})
        days = data.get("days") or {}
        if src == "anki":
            mins = data.get("study_minutes") or {}
            keys = set(days) | set(mins)
            for d in keys:
                if min_day <= d <= today_str:
                    c = int(days.get(d, 0) or 0)
                    m = mins.get(d)
                    if c > 0 or (m or 0) > 0:
                        yield d, c, m
        elif src == "super_productivity":
            tasks = data.get("task_counts") or {}
            keys = set(days) | set(tasks)
            for d in keys:
                if min_day <= d <= today_str:
                    m = int(days.get(d, 0) or 0)
                    t = tasks.get(d)
                    if m > 0 or (t or 0) > 0:
                        yield d, m, t
        else:
            for d, c in days.items():
                if min_day <= d <= today_str and int(c or 0) > 0:
                    yield d, int(c), None

    raw_xp = {m["id"]: 0.0 for m in SKILL_META}
    year_xp = {m["id"]: 0.0 for m in SKILL_META}
    skill_stats = {m["id"]: {"active_days": 0, "metric_total": 0} for m in SKILL_META}

    # Strategy -> Chess
    for d, count, _ in active_entries("chess"):
        gain = 15.0 + 6.0 * count
        raw_xp["strategy"] += gain
        skill_stats["strategy"]["active_days"] += 1
        skill_stats["strategy"]["metric_total"] += count
        if d.startswith(year_prefix):
            year_xp["strategy"] += gain

    # Knowledge -> Anki + Readest
    knowledge_days = set()
    for d, count, mins in active_entries("anki"):
        gain = 20.0 + 0.45 * count + 0.5 * (mins or 0)
        raw_xp["knowledge"] += gain
        knowledge_days.add(d)
        skill_stats["knowledge"]["metric_total"] += count
        if d.startswith(year_prefix):
            year_xp["knowledge"] += gain
    for d, mins, _ in active_entries("readest"):
        gain = 20.0 + 1.8 * mins
        raw_xp["knowledge"] += gain
        knowledge_days.add(d)
        skill_stats["knowledge"]["metric_total"] += mins
        if d.startswith(year_prefix):
            year_xp["knowledge"] += gain
    skill_stats["knowledge"]["active_days"] = len(knowledge_days)

    # Reflection -> Journal
    for d, words, _ in active_entries("journal"):
        gain = 20.0 + 0.09 * words
        raw_xp["reflection"] += gain
        skill_stats["reflection"]["active_days"] += 1
        skill_stats["reflection"]["metric_total"] += words
        if d.startswith(year_prefix):
            year_xp["reflection"] += gain

    # Execution -> Super Productivity
    for d, mins, tasks in active_entries("super_productivity"):
        gain = 20.0 + 1.0 * mins + 6.0 * (tasks or 0)
        raw_xp["execution"] += gain
        skill_stats["execution"]["active_days"] += 1
        skill_stats["execution"]["metric_total"] += mins
        if d.startswith(year_prefix):
            year_xp["execution"] += gain

    # Creation -> GitHub + Local Git (max per day avoids double-counting pushed commits)
    gh_days = (sources_data.get("github", {}).get("days") or {})
    lg_days = (sources_data.get("local_git", {}).get("days") or {})
    has_local_git = any(min_day <= d <= today_str and int(c or 0) > 0 for d, c in lg_days.items())
    for d in sorted(set(gh_days) | set(lg_days)):
        if not (min_day <= d <= today_str):
            continue
        commits = max(int(gh_days.get(d, 0) or 0), int(lg_days.get(d, 0) or 0))
        if commits > 0:
            gain = 20.0 + 10.0 * commits
            raw_xp["creation"] += gain
            skill_stats["creation"]["active_days"] += 1
            skill_stats["creation"]["metric_total"] += commits
            if d.startswith(year_prefix):
                year_xp["creation"] += gain

    skills = []
    for meta in SKILL_META:
        sid = meta["id"]
        lvl = skill_level_from_xp(raw_xp[sid])
        if sid == "strategy":
            src_label = "Chess"
            summary = f"{skill_stats[sid]['metric_total']:,} games · {skill_stats[sid]['active_days']} active days"
        elif sid == "knowledge":
            src_label = "Anki + Readest"
            anki_rev = sum(int(v or 0) for d, v in (sources_data.get("anki", {}).get("days") or {}).items()
                           if min_day <= d <= today_str)
            read_min = sum(int(v or 0) for d, v in (sources_data.get("readest", {}).get("days") or {}).items()
                           if min_day <= d <= today_str)
            summary = f"{anki_rev:,} reviews · {read_min:,} read min"
        elif sid == "reflection":
            src_label = "Journal"
            summary = f"{skill_stats[sid]['metric_total']:,} words · {skill_stats[sid]['active_days']} entries"
        elif sid == "execution":
            src_label = "Super Productivity"
            summary = f"{skill_stats[sid]['metric_total']:,} focus min · {skill_stats[sid]['active_days']} days"
        else:
            src_label = "GitHub + Local Git" if has_local_git else "GitHub"
            summary = f"{skill_stats[sid]['metric_total']:,} commits · {skill_stats[sid]['active_days']} days"
        skills.append({
            **meta,
            "sources_label": src_label,
            "summary": summary,
            "year_xp": int(round(year_xp[sid])),
            "active_days": skill_stats[sid]["active_days"],
            **lvl,
        })

    # Independent character level with multi-habit synergy bonus
    core_active_per_day = Counter()
    for src in CORE:
        for d, _, _ in active_entries(src):
            core_active_per_day[d] += 1
    synergy_xp = 0
    year_synergy_xp = 0
    for d, k in core_active_per_day.items():
        if k >= 2:
            bonus = 12 * (k - 1) + (40 if k >= 5 else 0)
            synergy_xp += bonus
            if d.startswith(year_prefix):
                year_synergy_xp += bonus

    total_char_xp = sum(s["total_xp"] for s in skills) + synergy_xp
    char_year_xp = sum(s["year_xp"] for s in skills) + year_synergy_xp
    char_lvl = character_level_from_xp(total_char_xp)

    positive = sorted((s for s in skills if s["total_xp"] > 0), key=lambda x: x["total_xp"], reverse=True)
    if not positive:
        archetype = "New Adventurer"
    elif len(positive) == 1:
        archetype = SOLO_TITLES[positive[0]["id"]]
    else:
        pair = frozenset((positive[0]["id"], positive[1]["id"]))
        archetype = PAIR_TITLES.get(pair, "Polymath Explorer")

    return {
        "overall": {
            **char_lvl,
            "archetype": archetype,
            "synergy_xp": synergy_xp,
            "year_xp": char_year_xp,
        },
        "skills": skills,
    }


def _active_day_set(data, src):
    days = data.get("days") or {}
    if src == "anki":
        mins = data.get("study_minutes") or {}
        return {d for d in (set(days) | set(mins)) if int(days.get(d, 0) or 0) > 0 or (mins.get(d) or 0) > 0}
    if src == "super_productivity":
        tasks = data.get("task_counts") or {}
        return {d for d in (set(days) | set(tasks)) if int(days.get(d, 0) or 0) > 0 or (tasks.get(d) or 0) > 0}
    return {d for d, v in days.items() if int(v or 0) > 0}


def _demo_sources_and_details(selected_year, today_date, zone):
    """Deterministic rich synthetic data across 2023..current_year for Demo mode."""
    current_year = max(MIN_YEAR, today_date.year)
    today_str = today_date.isoformat()
    start_all = date(MIN_YEAR, 1, 1)
    scales = {"chess": 2, "anki": 19, "github": 3, "journal": 112, "readest": 12,
              "super_productivity": 15, "activitywatch": 65, "local_git": 1}
    sources = {}
    hourly_by_src = {s: [0] * 24 for s in (*SOURCES, "all")}
    punch_by_src = {s: [[0] * 24 for _ in range(7)] for s in (*SOURCES, "all")}

    for idx, src in enumerate(SOURCES):
        days = {}
        d = start_all
        i = 0
        while d <= today_date:
            s = d.isoformat()
            if ((i * (17 + idx) + (i // 9) * 5) % 13) > 4:
                val = (1 + (i * 3 + idx) % 7) * scales[src]
                days[s] = val
            d += timedelta(days=1)
            i += 1
        sources[src] = {"days": days, "status": "demo", "today": today_str}
        if src == "anki":
            sources[src]["study_minutes"] = {k: max(1, v // 4) for k, v in days.items()}
        elif src == "super_productivity":
            sources[src]["task_counts"] = {k: max(1, math.ceil(v / 30)) for k, v in days.items()}

    combined_days = {}
    for s in CORE:
        for d, v in sources[s]["days"].items():
            if v > 0:
                combined_days[d] = combined_days.get(d, 0) + 1
    sources["combined"] = {"days": combined_days, "status": "demo", "today": today_str}

    for src, data in sources.items():
        data["years"] = {}
        for y in range(MIN_YEAR, current_year + 1):
            yp = f"{y:04d}-"
            vals = [v for d, v in data["days"].items() if d.startswith(yp) and v > 0]
            if src == "combined":
                cuts = [1, 2, 3]
            elif src == "journal":
                cuts = [99, 299, 699]
            elif src == "activitywatch":
                cuts = COMPUTER_TIME_CUTS
            else:
                cuts = auto_cuts(vals)
            data["years"][str(y)] = {"cuts": cuts}

    # Build realistic hourly & punchcard distributions for selected_year
    yp = f"{selected_year:04d}-"
    demo_hours = {
        "chess": [20, 21, 22, 13, 19],
        "anki": [7, 8, 9, 21, 22],
        "github": [10, 11, 14, 15, 16, 22],
        "local_git": [10, 11, 15, 16, 21],
    }
    for src, hrs in demo_hours.items():
        for d_str, count in sources[src]["days"].items():
            if not d_str.startswith(yp) or count <= 0:
                continue
            wd = date.fromisoformat(d_str).weekday()
            for j in range(min(count, 12)):
                h = hrs[(wd + j) % len(hrs)]
                w = max(1, count // min(count, 12))
                hourly_by_src[src][h] += w
                hourly_by_src["all"][h] += w
                punch_by_src[src][wd][h] += w
                punch_by_src["all"][wd][h] += w

    # Build demo deep-dive details for selected_year
    chess_total = sum(v for d, v in sources["chess"]["days"].items() if d.startswith(yp))
    anki_total = sum(v for d, v in sources["anki"]["days"].items() if d.startswith(yp))
    anki_mins = sum(v for d, v in sources["anki"]["study_minutes"].items() if d.startswith(yp))
    gh_total = sum(v for d, v in sources["github"]["days"].items() if d.startswith(yp))
    lg_total = sum(v for d, v in sources["local_git"]["days"].items() if d.startswith(yp))
    read_total = sum(v for d, v in sources["readest"]["days"].items() if d.startswith(yp))

    details = {
        "chess": {
            "speeds": [
                {"name": "Rapid", "count": int(chess_total * 0.56)},
                {"name": "Blitz", "count": int(chess_total * 0.31)},
                {"name": "Bullet", "count": max(0, chess_total - int(chess_total * 0.56) - int(chess_total * 0.31))},
            ] if chess_total else [],
            "providers": [
                {"name": "Chess.com", "count": int(chess_total * 0.78)},
                {"name": "Lichess", "count": max(0, chess_total - int(chess_total * 0.78))},
            ] if chess_total else [],
            "avg_games_per_day": round(chess_total / max(1, sum(1 for d in sources["chess"]["days"] if d.startswith(yp))), 1),
            "max_day_games": max((v for d, v in sources["chess"]["days"].items() if d.startswith(yp)), default=0),
            "peak_hour": 21 if chess_total else None,
        },
        "anki": {
            "reviews_total": anki_total,
            "study_minutes_total": anki_mins,
            "avg_seconds_per_card": 6.4 if anki_total else 0.0,
            "unique_cards": int(anki_total * 0.34),
            "retention_pct": 91.4 if anki_total else 0.0,
            "ratings": [
                {"name": "Good", "count": int(anki_total * 0.68)},
                {"name": "Easy", "count": int(anki_total * 0.14)},
                {"name": "Hard", "count": int(anki_total * 0.09)},
                {"name": "Again", "count": max(0, anki_total - int(anki_total * 0.68) - int(anki_total * 0.14) - int(anki_total * 0.09))},
            ] if anki_total else [],
            "review_types": [
                {"name": "Review", "count": int(anki_total * 0.72)},
                {"name": "Learning", "count": int(anki_total * 0.21)},
                {"name": "Relearning", "count": max(0, anki_total - int(anki_total * 0.72) - int(anki_total * 0.21))},
            ] if anki_total else [],
            "top_decks": [
                {"name": "Japanese::Core 2k", "count": int(anki_total * 0.44)},
                {"name": "Computer Science::Systems", "count": int(anki_total * 0.33)},
                {"name": "Chess::Endgames", "count": max(0, anki_total - int(anki_total * 0.44) - int(anki_total * 0.33))},
            ] if anki_total else [],
        },
        "github": {
            "top_repos": [
                {"name": "phunguyen1006/lifeprint", "commits": int(gh_total * 0.52), "days": 45, "private": False},
                {"name": "phunguyen1006/notes-sync", "commits": int(gh_total * 0.28), "days": 24, "private": True},
                {"name": "phunguyen1006/dotfiles", "commits": max(0, gh_total - int(gh_total * 0.52) - int(gh_total * 0.28)), "days": 14, "private": False},
            ] if gh_total else [],
            "public_commits": int(gh_total * 0.72),
            "private_commits": max(0, gh_total - int(gh_total * 0.72)),
        },
        "local_git": {
            "top_repos": [
                {"name": "lifeprint", "commits": int(lg_total * 0.6), "days": 30, "private": True},
                {"name": "sandbox-lab", "commits": max(0, lg_total - int(lg_total * 0.6)), "days": 18, "private": True},
            ] if lg_total else [],
            "public_commits": 0,
            "private_commits": lg_total,
        },
        "readest": {
            "top_books": [
                {"title": "Fahrenheit 451 — Ray Bradbury", "minutes": int(read_total * 0.38), "days": 18},
                {"title": "Designing Data-Intensive Applications — Martin Kleppmann", "minutes": int(read_total * 0.35), "days": 22},
                {"title": "Thinking in Systems — Donella Meadows", "minutes": max(0, read_total - int(read_total * 0.38) - int(read_total * 0.35)), "days": 11},
            ] if read_total else [],
            "books_count": 3 if read_total else 0,
            "total_minutes": read_total,
            "avg_minutes_per_day": round(read_total / max(1, sum(1 for d in sources["readest"]["days"] if d.startswith(yp))), 1),
            "best_day": None,
        },
        "journal": _journal_details(sources["journal"]["days"], selected_year),
        "super_productivity": _super_prod_details(
            sources["super_productivity"]["days"],
            sources["super_productivity"]["task_counts"],
            selected_year,
        ),
    }
    return sources, hourly_by_src, punch_by_src, details


def _journal_details(days_map, year):
    yp = f"{year:04d}-"
    vals = [(d, int(v)) for d, v in days_map.items() if d.startswith(yp) and int(v) > 0]
    tiers = [
        {"label": "1–99 words", "days": sum(1 for _, v in vals if 1 <= v <= 99)},
        {"label": "100–299 words", "days": sum(1 for _, v in vals if 100 <= v <= 299)},
        {"label": "300–699 words", "days": sum(1 for _, v in vals if 300 <= v <= 699)},
        {"label": "700+ words", "days": sum(1 for _, v in vals if v >= 700)},
    ]
    nums = [v for _, v in vals]
    best_day, best_words = max(vals, key=lambda item: (item[1], item[0]), default=(None, 0))
    return {
        "tiers": tiers,
        "total_words": sum(nums),
        "avg_words": round(sum(nums) / len(nums), 1) if nums else 0.0,
        "median_words": round(py_stats.median(nums), 1) if nums else 0.0,
        "best_day": best_day,
        "best_words": best_words,
    }


def _super_prod_details(mins_map, tasks_map, year):
    yp = f"{year:04d}-"
    monthly_mins = [0] * 12
    monthly_tasks = [0] * 12
    total_mins = 0
    total_tasks = 0
    best_day = None
    best_mins = 0
    for d in sorted(set(mins_map) | set(tasks_map)):
        if not d.startswith(yp):
            continue
        m = int(mins_map.get(d, 0) or 0)
        t = int(tasks_map.get(d, 0) or 0)
        if m <= 0 and t <= 0:
            continue
        month_idx = int(d[5:7]) - 1
        monthly_mins[month_idx] += m
        monthly_tasks[month_idx] += t
        total_mins += m
        total_tasks += t
        if m > best_mins or (m == best_mins and best_day is None):
            best_mins = m
            best_day = d
    return {
        "total_minutes": total_mins,
        "total_tasks": total_tasks,
        "avg_minutes_per_task": round(total_mins / total_tasks, 1) if total_tasks else 0.0,
        "monthly_dual": [
            {"month": i + 1, "label": MONTH_NAMES[i], "minutes": monthly_mins[i], "tasks": monthly_tasks[i]}
            for i in range(12)
        ],
        "best_day": best_day,
        "best_minutes": best_mins,
    }


def _extract_real_events_analytics(db, sources_data, selected_year, zone):
    """Adapt the shared event scan to the annual CLI/Cairo response shape."""
    start, end = date(selected_year, 1, 1), date(selected_year, 12, 31)
    window = DateWindow("year", str(selected_year), start, end, (end-start).days+1,
                        None, None, None, selected_year)
    hours, by_source = extract_window_events_analytics(
        db, build_daily_matrix(sources_data, end), window, zone
    )

    def project(source, *fields):
        return {key: by_source[source][key] for key in fields}

    details = {
        "chess": project("chess", "speeds", "providers", "avg_games_per_day", "max_day_games", "peak_hour"),
        "anki": project("anki", "reviews_total", "study_minutes_total", "avg_seconds_per_card", "unique_cards",
                        "retention_pct", "ratings", "review_types", "top_decks"),
        "readest": project("readest", "top_books", "books_count", "total_minutes", "avg_minutes_per_day"),
        "journal": _journal_details(sources_data["journal"]["days"], selected_year),
        "super_productivity": _super_prod_details(
            sources_data["super_productivity"]["days"], sources_data["super_productivity"]["task_counts"], selected_year
        ),
    }
    for source in ("github", "local_git"):
        details[source] = project(source, "top_repos", "public_commits", "private_commits")
    for source, key in (("anki", "top_decks"), ("readest", "top_books"), ("github", "top_repos"), ("local_git", "top_repos")):
        details[source][key] = details[source][key][:8]
    # The annual report historically uses the first tied maximum in the daily map.
    days = {d: v for d, v in sources_data["readest"]["days"].items() if d.startswith(f"{selected_year:04d}-") and v}
    details["readest"]["best_day"] = max(days, key=days.get, default=None)
    return hours["hourly"], hours["punchcard"], details


def compute_analytics(db, paths, cfg, year=0, *, demo=False, moment=None):
    """Compute complete analytics payload for Statistics UI & CLI."""
    instant = moment or now()
    zone = get_zone(cfg["timezone"])
    today_date = instant.astimezone(zone).date()
    current_year = max(MIN_YEAR, today_date.year)
    prefs = read_desklet_prefs(paths)
    selected_year = clamp_year(year if year else prefs["display-year"], current_year)
    available_years = list(range(MIN_YEAR, current_year + 1))

    if demo:
        sources_data, hourly_by_src, punch_by_src, source_details = _demo_sources_and_details(selected_year, today_date, zone)
        sync_states = {s: {"status": "demo", "last_success": instant.isoformat()} for s in SOURCES}
    else:
        sources_data = heatmaps_snapshot(db, cfg, instant, zone=zone)["sources"]
        sync_states = {
            s: {"status": sources_data[s].get("status", "cached"), "last_success": sources_data[s].get("last_success")}
            for s in SOURCES
        }
        hourly_by_src, punch_by_src, source_details = _extract_real_events_analytics(db, sources_data, selected_year, zone)

    today_str = today_date.isoformat()
    start_date, end_date = _date_range_bounds(selected_year, today_date)
    source_details["activitywatch"] = activitywatch_details(sources_data["activitywatch"]["days"],
                                                          iter_dates(start_date, end_date))
    start_str, end_str = start_date.isoformat(), end_date.isoformat()
    elapsed_days = max(1, (end_date - start_date).days + 1)
    year_len = _year_length(selected_year)
    min_all_str = f"{MIN_YEAR}-01-01"

    character = compute_character(sources_data, selected_year, today_str)

    # Pre-compute per-source active day sets and summaries for selected_year
    all_sources = (*SOURCES, "combined")
    active_sets = {src: _active_day_set(sources_data.get(src, {}), src) for src in all_sources}

    def year_active_days(src, y):
        s_d, e_d = _date_range_bounds(y, today_date if y == current_year else date(y, 12, 31))
        s_str, e_str = s_d.isoformat(), e_d.isoformat()
        return {d for d in active_sets[src] if s_str <= d <= e_str}

    # Weekday counts elapsed within [start_date .. end_date]
    weekday_elapsed = [0] * 7
    cur = start_date
    while cur <= end_date:
        weekday_elapsed[cur.weekday()] += 1
        cur += timedelta(days=1)

    source_rows = []
    trends = {}
    weekday_patterns = {}
    all_streaks = []

    for src in all_sources:
        data = sources_data.get(src, {})
        days_map = data.get("days") or {}
        src_today = date.fromisoformat(data.get("today") or today_str)
        s_end = min(date(selected_year, 12, 31), src_today) if selected_year == current_year else date(selected_year, 12, 31)
        s_end_str = s_end.isoformat()
        s_elapsed = max(1, (s_end - start_date).days + 1)

        sel_active = sorted(d for d in active_sets[src] if start_str <= d <= s_end_str)
        sel_active_set = set(sel_active)
        sel_values = [int(days_map.get(d, 0) or 0) for d in sel_active]
        total = sum(sel_values)
        active_cnt = len(sel_active)
        consistency = round(active_cnt / s_elapsed * 100.0, 1)
        avg_active = round(total / active_cnt, 1) if active_cnt else 0.0
        avg_cal = round(total / s_elapsed, 2)
        med_active = round(py_stats.median(sel_values), 1) if sel_values else 0.0

        best_day = max(sel_active, key=lambda d: (int(days_map.get(d, 0) or 0), d), default=None)
        best_value = int(days_map.get(best_day, 0) or 0) if best_day else 0

        # Streaks in selected_year + current streak
        runs, longest_run = _compute_streaks_all(active_sets[src], start_str, s_end_str)
        for r in runs:
            all_streaks.append({"source": src, "label": SOURCE_LABELS[src], **r})

        current_streak = 0
        if selected_year <= src_today.year:
            anchor = s_end
            if anchor == src_today and anchor.isoformat() not in active_sets[src]:
                anchor -= timedelta(days=1)
            while anchor.isoformat() in active_sets[src] and anchor.year >= MIN_YEAR:
                current_streak += 1
                anchor -= timedelta(days=1)

        # Intensity levels (L0..L4)
        cuts = (data.get("years") or {}).get(str(selected_year), {}).get("cuts")
        if not cuts:
            cuts = [1, 2, 3] if src == "combined" else [99, 299, 699] if src == "journal" else auto_cuts(sel_values)
        level_counts = [max(0, s_elapsed - active_cnt), 0, 0, 0, 0]
        for d in sel_active:
            v = int(days_map.get(d, 0) or 0)
            eff_v = 1 if (v == 0 and d in sel_active_set) else v
            lvl = intensity(eff_v, cuts)
            level_counts[max(1, min(4, lvl))] += 1
        high_days = level_counts[3] + level_counts[4]
        high_pct = round(high_days / active_cnt * 100.0, 1) if active_cnt else 0.0

        source_rows.append({
            "source": src,
            "label": SOURCE_LABELS[src],
            "unit": SOURCE_UNITS[src],
            "color": prefs["colors"][src],
            "total": total,
            "active_days": active_cnt,
            "consistency_pct": consistency,
            "current_streak": current_streak,
            "longest_streak": longest_run["days"],
            "longest_start": longest_run["start"],
            "longest_end": longest_run["end"],
            "average_active": avg_active,
            "average_calendar": avg_cal,
            "median_active": med_active,
            "best_day": best_day,
            "best_value": best_value,
            "high_intensity_pct": high_pct,
            "level_counts": level_counts,
            "cuts": cuts,
        })

        # Monthly + YoY comparison
        m_totals = [0] * 12
        m_active = [0] * 12
        prev_m_totals = [0] * 12
        for d in sel_active:
            m_idx = int(d[5:7]) - 1
            m_totals[m_idx] += int(days_map.get(d, 0) or 0)
            m_active[m_idx] += 1
        if selected_year > MIN_YEAR:
            prev_prefix = f"{selected_year - 1:04d}-"
            for d in active_sets[src]:
                if d.startswith(prev_prefix):
                    m_idx = int(d[5:7]) - 1
                    prev_m_totals[m_idx] += int(days_map.get(d, 0) or 0)

        # Daily cumulative + 7-day rolling average across elapsed days of selected_year
        cumulative = []
        rolling_7d = []
        window_vals = []
        running_sum = 0
        for offset in range(s_elapsed):
            day_str = (start_date + timedelta(days=offset)).isoformat()
            val = int(days_map.get(day_str, 0) or 0) if day_str in sel_active_set else 0
            running_sum += val
            cumulative.append(running_sum)
            window_vals.append(val)
            if len(window_vals) > 7:
                window_vals.pop(0)
            rolling_7d.append(round(sum(window_vals) / len(window_vals), 2))

        prev_cumulative = []
        if selected_year > MIN_YEAR:
            prev_y = selected_year - 1
            prev_start = date(prev_y, 1, 1)
            prev_len = _year_length(prev_y)
            prev_run = 0
            for offset in range(prev_len):
                day_str = (prev_start + timedelta(days=offset)).isoformat()
                if day_str in active_sets[src]:
                    prev_run += int(days_map.get(day_str, 0) or 0)
                prev_cumulative.append(prev_run)

        projected_total = (
            int(round(running_sum / s_elapsed * year_len))
            if selected_year == current_year and s_elapsed > 0
            else running_sum
        )

        trends[src] = {
            "monthly": [
                {
                    "month": i + 1,
                    "label": MONTH_NAMES[i],
                    "total": m_totals[i],
                    "active_days": m_active[i],
                    "prev_total": prev_m_totals[i],
                }
                for i in range(12)
            ],
            "cumulative": cumulative,
            "prev_cumulative": prev_cumulative,
            "rolling_7d": rolling_7d,
            "projected_total": projected_total,
            "total": running_sum,
            "elapsed_days": s_elapsed,
            "year_length": year_len,
        }

        # Day-of-week distribution
        wd_totals = [0] * 7
        wd_active = [0] * 7
        for d in sel_active:
            wd = date.fromisoformat(d).weekday()
            wd_totals[wd] += int(days_map.get(d, 0) or 0)
            wd_active[wd] += 1
        weekday_patterns[src] = [
            {
                "weekday": i,
                "label": WEEKDAY_NAMES[i],
                "total": wd_totals[i],
                "active_days": wd_active[i],
                "elapsed": weekday_elapsed[i],
                "consistency_pct": round(wd_active[i] / weekday_elapsed[i] * 100.0, 1) if weekday_elapsed[i] else 0.0,
                "average_active": round(wd_totals[i] / wd_active[i], 1) if wd_active[i] else 0.0,
            }
            for i in range(7)
        ]

    # Overview KPIs, Momentum, All-Time Record Streak, Radar
    comb_row = next(r for r in source_rows if r["source"] == "combined")
    _, all_time_best = _compute_streaks_all(active_sets["combined"], min_all_str, today_str)

    core_day_counts = Counter()
    for src in CORE:
        for d in active_sets[src]:
            if start_str <= d <= end_str:
                core_day_counts[d] += 1
    multi_habit_days = sum(1 for c in core_day_counts.values() if c >= 3)
    perfect_days = sum(1 for c in core_day_counts.values() if c >= 5)
    avg_core_per_day = round(sum(core_day_counts.values()) / elapsed_days, 2)

    def window_habit_events(anchor_end, length_days):
        w_start = (anchor_end - timedelta(days=length_days - 1)).isoformat()
        w_end = anchor_end.isoformat()
        return sum(1 for src in CORE for d in active_sets[src] if w_start <= d <= w_end)

    m7_curr = window_habit_events(end_date, 7)
    m7_prev = window_habit_events(end_date - timedelta(days=7), 7)
    m30_curr = window_habit_events(end_date, 30)
    m30_prev = window_habit_events(end_date - timedelta(days=30), 30)

    yoy_ytd = None
    if selected_year > MIN_YEAR:
        prev_y = selected_year - 1
        try:
            prev_end = date(prev_y, end_date.month, end_date.day)
        except ValueError:
            prev_end = date(prev_y, end_date.month, 28)
        prev_start_str = f"{prev_y:04d}-01-01"
        prev_end_str = prev_end.isoformat()
        prev_active = sum(1 for d in active_sets["combined"] if prev_start_str <= d <= prev_end_str)
        yoy_ytd = {
            "current": comb_row["active_days"],
            "previous": prev_active,
            "delta": comb_row["active_days"] - prev_active,
            "delta_pct": _pct_delta(comb_row["active_days"], prev_active),
        }

    radar = []
    for src in CORE:
        row = next(r for r in source_rows if r["source"] == src)
        prev_pct = None
        if selected_year > MIN_YEAR:
            prev_y = selected_year - 1
            prev_days = len(year_active_days(src, prev_y))
            prev_pct = round(prev_days / _year_length(prev_y) * 100.0, 1)
        radar.append({
            "source": src,
            "label": SOURCE_LABELS[src],
            "color": prefs["colors"][src],
            "consistency_pct": row["consistency_pct"],
            "prev_consistency_pct": prev_pct,
        })

    # Co-occurrence matrix across CORE habits for selected_year
    core_year_sets = {
        src: {d for d in active_sets[src] if start_str <= d <= end_str}
        for src in CORE
    }
    cooccurrence_matrix = []
    for r_src in CORE:
        row_cells = []
        r_set = core_year_sets[r_src]
        for c_src in CORE:
            c_set = core_year_sets[c_src]
            shared = len(r_set & c_set)
            cond_pct = round(shared / len(r_set) * 100.0, 1) if r_set else 0.0
            row_cells.append({"shared": shared, "pct": cond_pct})
        cooccurrence_matrix.append(row_cells)

    top_streaks = sorted(all_streaks, key=lambda r: (-r["days"], -(r["source"] == "combined"), r["end"]))[:8]

    return {
        "schema_version": 1,
        "generated_at": instant.isoformat(),
        "timezone": str(zone),
        "today": today_str,
        "demo": bool(demo),
        "min_year": MIN_YEAR,
        "current_year": current_year,
        "selected_year": selected_year,
        "available_years": available_years,
        "preferences": prefs,
        "sync_states": sync_states,
        "character": character,
        "overview": {
            "elapsed_days": elapsed_days,
            "year_length": year_len,
            "active_days": comb_row["active_days"],
            "consistency_pct": comb_row["consistency_pct"],
            "current_streak": comb_row["current_streak"],
            "longest_streak": comb_row["longest_streak"],
            "longest_start": comb_row["longest_start"],
            "longest_end": comb_row["longest_end"],
            "all_time_longest": all_time_best,
            "multi_habit_days": multi_habit_days,
            "perfect_days": perfect_days,
            "avg_core_habits_per_day": avg_core_per_day,
            "momentum_7d": {"current": m7_curr, "previous": m7_prev, "delta_pct": _pct_delta(m7_curr, m7_prev)},
            "momentum_30d": {"current": m30_curr, "previous": m30_prev, "delta_pct": _pct_delta(m30_curr, m30_prev)},
            "yoy_ytd": yoy_ytd,
            "radar": radar,
            "source_rows": source_rows,
        },
        "trends": trends,
        "patterns": {
            "weekday": weekday_patterns,
            "hourly": hourly_by_src,
            "punchcard": punch_by_src,
            "cooccurrence": {
                "sources": list(CORE),
                "labels": [SOURCE_LABELS[s] for s in CORE],
                "matrix": cooccurrence_matrix,
            },
            "top_streaks": top_streaks,
        },
        "source_details": source_details,
    }


def _load_base_state(db, paths, cfg, *, demo=False, moment=None, zone=None):
    instant = moment or now()
    zone = zone or get_zone(cfg["timezone"])
    today_date = instant.astimezone(zone).date()
    fp = db_fingerprint(db, paths, cfg, bool(demo))

    def _build():
        if demo:
            s_data, _, _, _ = _demo_sources_and_details(max(MIN_YEAR, today_date.year), today_date, zone)
        else:
            s_data = heatmaps_snapshot(db, cfg, instant, zone=zone)["sources"]
        return s_data, build_daily_matrix(s_data, today_date, demo=demo)

    sources_data, daily_matrix = cached_call(("base_state", fp, today_date.isoformat()), _build)
    return fp, sources_data, daily_matrix


def _parse_filter_ids(raw) -> list[str] | None:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple, set)):
        return [str(x).strip() for x in raw if str(x).strip()]
    if isinstance(raw, str):
        txt = raw.strip()
        if not txt:
            return None
        if txt == "__none__":
            return []
        return [part.strip() for part in txt.split(",") if part.strip()]
    return None


def compute_dashboard_analytics(
    db,
    paths,
    cfg,
    *,
    preset="30d",
    year=0,
    start_date=None,
    end_date=None,
    sources=None,
    tab="heatmaps",
    calendars=None,
    projects=None,
    habits=None,
    include_inactive_habits=False,
    demo=False,
    moment=None,
    compact=False,
    week=None,
    details=False,
):
    """
    Compute the complete Personal Analytics Dashboard payload for any date preset,
    custom range, or activity source filter, backed by fingerprint memoization.
    """
    active_tab = tab if tab in ("heatmaps", "schedule", "tasks", "habits", "review", "life", "planner") else "heatmaps"
    full = not compact or active_tab == "life"
    calculate_heatmaps = full or active_tab == "heatmaps"
    # Life Overview, XP, comparisons and Languages only use daily measurements.
    # An explicit detail request enables timestamp and per-record scans in Heatmaps.
    event_details = not compact or (active_tab == "heatmaps" and details)
    instant = moment or now()
    zone = get_zone(cfg["timezone"])
    today_date = instant.astimezone(zone).date()
    today_iso = today_date.isoformat()
    prefs = read_desklet_prefs(paths)
    selected_sources = resolve_selected_sources(sources, prefs.get("visible"))
    if calculate_heatmaps:
        heat_fp, sources_data, daily_matrix = _load_base_state(
            db, paths, cfg, demo=demo, moment=instant, zone=zone
        )
    else:
        sources_data = {}
    # Reuse the same measurements across reports, even when WebKit opens a new
    # SQLite connection. Demo requests never access a live database or its cache.
    metrics = definitions = None
    if not demo and (full or active_tab in ("planner", "habits", "schedule", "review")):
        from .routines import Measurements
        identity = db_fingerprint(db, paths, cfg, False, domains=())
        metrics = Measurements(
            db, today_iso, zone, sources={k: v["days"] for k, v in sources_data.items()},
            reuse=lambda key, compute: cached_call(("measurement", identity, key), compute),
        )

    def habit_rows():
        nonlocal definitions
        if definitions is None and not demo:
            from .habits import rows
            definitions = rows(db, today_iso, zone=zone, metrics=metrics)
        return definitions

    window = resolve_date_window(
        today_date, preset=preset, year=year, start_str=start_date, end_str=end_date,
        latest_plan=date(today_date.year+1, 12, 31) if active_tab == "schedule" else None,
        sources_data=sources_data, selected_sources=selected_sources,
    )
    if window.preset == "all" and not demo and active_tab in ("schedule", "tasks", "habits", "life"):
        query = {
            "life": """SELECT min(day) FROM (
                SELECT min(start_date) AS day FROM calendar_events UNION ALL
                SELECT min(day) FROM focus_log UNION ALL SELECT min(day) FROM sp_task_work UNION ALL SELECT min(day) FROM sp_habit_days UNION ALL
                SELECT date(min(created)/1000, 'unixepoch') FROM sp_tasks WHERE created>0 UNION ALL
                SELECT date(min(done_on)/1000, 'unixepoch') FROM routine_history
                    WHERE done_on>0 AND id NOT LIKE 'pending:%' UNION ALL
                SELECT date(min(done_on)/1000, 'unixepoch') FROM sp_tasks WHERE done_on>0)""",
            "schedule": "SELECT min(start_date) FROM calendar_events",
            "tasks": """SELECT min(day) FROM (
                SELECT min(day) AS day FROM sp_task_work UNION ALL SELECT min(day) FROM focus_log UNION ALL
                SELECT date(min(done_on)/1000, 'unixepoch') FROM routine_history
                    WHERE done_on>0 AND id NOT LIKE 'pending:%' UNION ALL
                SELECT date(min(done_on)/1000, 'unixepoch') FROM sp_tasks WHERE done_on>0 UNION ALL
                SELECT date(min(created)/1000, 'unixepoch') FROM sp_tasks WHERE created>0)""",
            "habits": "SELECT min(day) FROM sp_habit_days",
        }[active_tab]
        earliest = db.execute(query).fetchone()[0]
        if active_tab == "life":
            from .languages import STREAM_FILTER, STREAMS
            first_practice = db.execute("SELECT min(date) FROM daily_counts WHERE " + STREAM_FILTER, STREAMS).fetchone()[0]
            if first_practice:
                earliest = min(earliest or first_practice, first_practice)
            earliest = min(earliest or window.start.isoformat(), window.start.isoformat())
        if active_tab in ("habits", "schedule", "life"):
            for habit in habit_rows():
                key = (min([*habit["values"], habit["prefs"].get("created") or today_iso]) if active_tab == "habits" else
                       habit["prefs"].get("block", {}).get("since"))
                if active_tab == "life":
                    key = min(key or earliest, min(habit["values"], default=earliest),
                              habit["prefs"].get("created") or earliest)
                if key and (not earliest or key < earliest):
                    earliest = key
        if earliest:
            from dataclasses import replace
            start = min(today_date, max(date(1970, 1, 1), date.fromisoformat(earliest)))
            window = replace(window, start=start, days=(today_date - start).days + 1)

    def domain_cache(domain, filters, compute):
        return cached_call(
            ("dashboard", domain, db_fingerprint(db, paths, cfg, demo, {
                 "habits": ("habits", "tasks", "heatmaps"),
                 "schedule": ("schedule", "habits", "tasks", "heatmaps"),
             }.get(domain, (domain,))),
             today_iso, window, filters),
            compute,
        )

    def _compute():
        curr_dates = iter_dates(window.start, window.end)
        if event_details:
            hourly_bundle, source_details = extract_window_events_analytics(
                db, daily_matrix, window, zone, demo=bool(demo)
            )
        else:
            hourly_bundle, source_details = {"hourly": {}, "punchcard": {}}, {}
        xp_analytics = build_xp_analytics(sources_data, daily_matrix, window, today_date)
        time_dist = build_time_distribution(daily_matrix, selected_sources, curr_dates, source_details)
        kpis = build_kpis(daily_matrix, time_dist, xp_analytics, selected_sources, window)
        timeline = build_unified_timeline(daily_matrix, selected_sources, window)
        contribution = build_contribution_overview(daily_matrix, selected_sources, window, today_date)
        period_comparisons = build_period_comparisons(daily_matrix, selected_sources, window.end)
        long_term = build_long_term_trends(daily_matrix, selected_sources, sources_data, today_date)
        comparison_table = build_activity_comparison_table(daily_matrix, selected_sources, window)
        patterns = build_patterns(daily_matrix, hourly_bundle, selected_sources, curr_dates)
        variability = build_variability(daily_matrix, selected_sources, curr_dates)
        correlations = build_correlations_and_scatter(daily_matrix, selected_sources, curr_dates)
        overlap = build_activity_overlap(daily_matrix, selected_sources, curr_dates)
        insights = build_descriptive_insights(
            daily_matrix, patterns, correlations, time_dist, overlap, selected_sources, window
        )
        records = build_personal_records(daily_matrix, selected_sources, window, today_date)
        all_source_meta = []
        for s in SOURCES:
            cap = get_capability(s)
            all_source_meta.append({
                "key": s,
                "label": cap.label,
                "short_label": cap.short_label,
                "unit": cap.unit,
                "plural_unit": cap.plural_unit,
                "has_duration": cap.has_duration,
                "has_intraday_timestamps": cap.has_intraday_timestamps,
                "configured": s in daily_matrix["configured_sources"],
                "selected": s in selected_sources,
                "total_active_days": len(daily_matrix["active_sets"][s]),

            })

        from .analytics_engine.metrics import compute_streaks
        # Count a day once across sources. Never add unlike units or invent hours.
        active_days = set().union(*(daily_matrix["active_sets"][s] for s in selected_sources))
        active = [d for d in curr_dates if d in active_days]
        streak = compute_streaks(active_days, curr_dates[0], curr_dates[-1], today_iso)
        end = min(window.end, today_date)
        month = end.replace(day=1)
        last = month - timedelta(days=1)
        previous = last.replace(day=1)
        span = min(end.day, last.day)
        def count_days(first, days):
            return sum((first + timedelta(days=i)).isoformat() in active_days for i in range(days))
        recent = iter_dates(end - timedelta(days=29), end)
        if end == today_date:
            first = end - timedelta(days=364)
            contribution = dict(contribution, rolling=True, calendar_range=[first.isoformat(), end.isoformat()])
            cells = []
            for day in iter_dates(first, end):
                names = [get_capability(src).short_label for src in selected_sources
                         if day in daily_matrix["active_sets"][src]]
                cells.append([day, len(names), ", ".join(names)])
            contribution["cells"] = cells
        weekdays = Counter(date.fromisoformat(d).weekday() for d in active)
        summary = {
            "active": len(active), "days": len(curr_dates),
            "current": streak["current"], "best": streak["longest"],
            "weekdays": [weekdays[i] for i in range(7)],
            "months": [previous.isoformat(), month.isoformat()],
            "span": span, "counts": [count_days(previous, span), count_days(month, span)],
            "recent": [[d, sum(d in daily_matrix["active_sets"][s] for s in selected_sources)] for d in recent],
        }
        for src, detail in source_details.items():
            active = daily_matrix["active_sets"].get(src, set())
            detail["best_streak"] = compute_streaks(active, curr_dates[0], curr_dates[-1], today_iso)["longest"]
            hours = hourly_bundle["hourly"].get(src, [])
            detail["peak_hour"] = hours.index(max(hours)) if any(hours) else None
        report = {
            "selected_sources": selected_sources,
            "event_details": event_details,
            "sources_catalog": all_source_meta,
            "has_any_data": len(daily_matrix["configured_sources"]) > 0 or any(
                len(daily_matrix["active_sets"][s]) > 0 for s in SOURCES
            ),
            "overview": {
                "kpis": kpis,
                "insights": insights,
                "timeline": timeline,
                "contribution": contribution,
                "summary": summary,
            },
            "trends": {
                "timeline": timeline,
                "period_comparisons": period_comparisons,
                "long_term": long_term,
            },
            "breakdown": {
                "time_distribution": time_dist,
                "comparison_table": comparison_table,
            },
            "patterns": {
                **patterns,
                "variability": variability,
            },
            "cross_activity": {
                "correlations": correlations,
                "overlap": overlap,
                "insights": insights,
            },
            "records": records,
            "source_analytics": source_details,
            "xp": xp_analytics,
        }
        if not event_details:
            # Omit unavailable detail fields instead of returning false zero measurements.
            del report["source_analytics"]
            del report["patterns"]["hourly_sources"]
        return report

    payload = {
        "schema_version": 2,
        "generated_at": instant.isoformat(),
        "timezone": str(zone),
        "today": today_iso,
        "demo": bool(demo),
        "min_year": MIN_YEAR,
        "current_year": max(MIN_YEAR, today_date.year),
        "available_years": list(range(MIN_YEAR, max(MIN_YEAR, today_date.year) + 1)),
        "window": window.to_dict(),
        "active_tab": active_tab,
    }
    if calculate_heatmaps:
        payload.update(cached_call(("dashboard_heatmaps", heat_fp, today_iso, window, tuple(selected_sources), event_details), _compute))
    if full or active_tab == "schedule":
        hidden = tuple(sorted(prefs.get("hidden_calendars") or ()))
        ids = _parse_filter_ids(calendars)
        enabled = cfg.get("gcal-enabled", True)
        schedule = domain_cache("schedule", (enabled, hidden, tuple(ids) if ids is not None else None),
                                lambda: build_schedule_analytics(db, window, today_iso, zone,
                                                                 hidden_calendars=hidden, selected_calendars=ids,
                                                                 schedule_enabled=enabled, demo=demo,
                                                                 definitions=habit_rows() if full else definitions))
        if not demo:
            latest = dict(db.execute("SELECT id,updated_at FROM calendar_sources"))
            schedule = {**schedule, "calendars_catalog": [
                {**c, "last_synced": latest.get(c["id"])} for c in schedule["calendars_catalog"]
            ]}
        payload["schedule_analytics"] = schedule
    if full or active_tab == "tasks":
        ids = _parse_filter_ids(projects)
        payload["tasks_analytics"] = domain_cache(
            "tasks", tuple(ids) if ids is not None else None,
            lambda: build_tasks_analytics(db, window, today_iso, zone, selected_projects=ids, demo=demo),
        )
    if full or active_tab == "habits":
        ids = _parse_filter_ids(habits)
        payload["habits_analytics"] = domain_cache(
            "habits", (tuple(ids) if ids is not None else None, bool(include_inactive_habits)),
            lambda: build_habits_analytics(db, window, today_iso, selected_habits=ids, zone=zone,
                                           include_inactive=include_inactive_habits, demo=demo,
                                           habit_rows=habit_rows()),
        )
    if active_tab == "planner":
        from .planner import dashboard, preview
        payload["planner"] = preview(today_date, zone) if demo else dashboard(
            db, cfg, today_date, zone, prefs, metrics=metrics, definitions=habit_rows()
        )
    if active_tab == "life":
        from .analytics_engine.overview import build_life
        from .languages import report
        payload["life"] = build_life(payload, daily_matrix)
        payload["languages"] = report(db, window, demo)
        if not demo:
            from .planner import insights
            from .routines import goals
            definitions = habit_rows()
            targets = goals(db, today_date, zone, definitions, metrics)
            payload["life"]["recommendations"] = insights(db,today_date,zone,definitions,targets)
    if active_tab == "review":
        from .analytics_engine.weekly import build_weekly_review
        payload["weekly_review"] = build_weekly_review(
            db, today_date, zone, week, prefs.get("hidden_calendars") or (), demo=demo,
            schedule_enabled=cfg.get("gcal-enabled", True), definitions=habit_rows(),
        )
    sync_states = {} if demo else {r["source"]: dict(r) for r in db.execute(
        """SELECT s.source,s.status,h.last_success FROM sync_state s
           LEFT JOIN source_config c USING(source) LEFT JOIN history h ON h.stream=c.stream"""
    )}
    payload["sync_states"] = sync_states
    if calculate_heatmaps:
        payload["sources_catalog"] = [
            {**src, "status": "demo" if demo else sync_states.get(src["key"], {}).get("status", "cached")}
            for src in payload["sources_catalog"]
        ]
    return {**payload, "preferences": {
        "colors": prefs["colors"],
        "theme": "light" if is_light_theme(prefs["theme"]) else "dark",
        "raw_theme": prefs["theme"],
        "demo": prefs["demo"],
        "display_year": prefs["display-year"],
        "visible": prefs["visible"],
        "order": prefs["order"],
        "hidden_calendars": sorted(prefs.get("hidden_calendars") or ()),
    }}


def inspect_day(db, paths, cfg, target_day: str, *, demo=False, moment=None) -> dict:
    """Return full Daily Detail View drill-down for a specific YYYY-MM-DD."""
    _, sources_data, daily_matrix = _load_base_state(
        db, paths, cfg, demo=demo, moment=moment
    )
    return build_day_inspector(db, sources_data, daily_matrix, target_day, demo=bool(demo))
