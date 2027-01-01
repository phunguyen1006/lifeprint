"""Source-specific deep-dive analytics, monochrome XP analytics, and Daily Detail drill-down."""

from collections import Counter, defaultdict
from datetime import date
from functools import lru_cache
import json
import math
import statistics as py_stats

from ..config import CORE, SOURCES
from ..database import detail as db_day_detail, effective_event_rows, iso_time
from .aggregations import _aggregate_buckets, cumulative_series
from .comparisons import _bucket_sparkline, fmt_minutes
from .selectors import DateWindow, iter_dates
from .types import MIN_YEAR, get_capability

SKILL_META = (
    {"id": "strategy", "name": "Strategy", "color": "#171717", "icon": "strategy"},
    {"id": "knowledge", "name": "Knowledge", "color": "#404040", "icon": "knowledge"},
    {"id": "reflection", "name": "Reflection", "color": "#666666", "icon": "reflection"},
    {"id": "execution", "name": "Execution", "color": "#8C8C8C", "icon": "execution"},
    {"id": "creation", "name": "Creation", "color": "#B3B3B3", "icon": "creation"},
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


def _level_from_xp(xp: float, base: float, exponent: float) -> dict:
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


def skill_level_from_xp(xp: float) -> dict:
    return _level_from_xp(xp, base=120.0, exponent=1.35)


def character_level_from_xp(xp: float) -> dict:
    return _level_from_xp(xp, base=300.0, exponent=1.40)


def _event_time(event, zone):
    if event["kind"] == "event" and event["occurred_at_utc"]:
        try:
            return iso_time(event["occurred_at_utc"]).astimezone(zone)
        except ValueError:
            pass
    return None


def peak_hour(db, zone, start, end, sources):
    """Read only timed streams on demand for the desktop Insights view."""
    hours = [0] * 24
    for src in SOURCES:
        if src not in sources or not get_capability(src).has_intraday_timestamps:
            continue
        for event in effective_event_rows(db, src, start, end, analytics=True):
            count = int(event["activity_count"] or 0)
            local = _event_time(event, zone) if count > 0 else None
            if local is not None:
                hours[local.hour] += count
    peak = max(hours)
    return {"hour": hours.index(peak) if peak else None, "events": peak}


def extract_window_events_analytics(
    db,
    daily_matrix: dict,
    window: DateWindow,
    zone,
    *,
    demo: bool = False,
) -> tuple[dict, dict]:
    """
    Scan SQLite events strictly within [window.start, window.end] to build:
    1) Hourly & 7x24 punchcard distributions ONLY for sources with true intra-day timestamps
    2) Source-specific analytics payloads for every registered source
    """
    start_str = window.start.isoformat()
    end_str = window.end.isoformat()
    curr_dates = iter_dates(window.start, window.end)

    if demo:
        return _demo_window_events_analytics(daily_matrix, curr_dates, window)

    hourly_by_src = {s: [0] * 24 for s in (*SOURCES, "all")}
    punch_by_src = {s: [[0] * 24 for _ in range(7)] for s in (*SOURCES, "all")}

    chess_speeds = Counter()
    chess_providers = Counter()
    chess_day_counts = Counter()
    chess_wdl = Counter()
    chess_modes = {}
    chess_ratings_by_mode = defaultdict(list)

    anki_ratings = Counter()
    anki_types = Counter()
    anki_decks = Counter()
    anki_cards = set()
    anki_ms = 0
    anki_timed = 0
    anki_event_reviews = 0

    git_details = {}
    readest_books = {}
    journal_ratings = []

    ease_names = {1: "Again", 2: "Hard", 3: "Good", 4: "Easy"}
    type_names = {0: "Learning", 1: "Review", 2: "Relearning", 3: "Filtered", 4: "Manual"}

    @lru_cache(maxsize=64)
    def metadata(raw):
        # Shared summaries and imported rows often have the same metadata.
        # Scope this small decode cache to one report, never a user session.
        if not raw or raw == "{}":
            return {}
        try:
            value = json.loads(raw)
        except ValueError:
            return {}
        return value if isinstance(value, dict) else {}

    for src in SOURCES:
        if src in ("activitywatch", "super_productivity"):
            # Their detail panels consume daily totals only.
            continue
        cap = get_capability(src)
        events = effective_event_rows(db, src, start_str, end_str, analytics=True)
        repo_stats = {}
        pub_commits = 0
        priv_commits = 0

        for ev in events:
            cnt = int(ev["activity_count"] or 0)
            dt_local = _event_time(ev, zone) if cap.has_intraday_timestamps and cnt > 0 else None
            if dt_local is not None:
                h = dt_local.hour
                wd = dt_local.weekday()
                hourly_by_src[src][h] += cnt
                hourly_by_src["all"][h] += cnt
                punch_by_src[src][wd][h] += cnt
                punch_by_src["all"][wd][h] += cnt

            meta = metadata(ev["metadata_json"])

            if src == "chess" and cnt > 0:
                speed = str(meta.get("speed") or "Unknown").strip().title()
                provider = str(meta.get("provider") or "Chess").strip()
                provider = {"chesscom": "Chess.com", "lichess": "Lichess"}.get(provider, provider)
                chess_speeds[speed] += cnt
                chess_providers[provider] += cnt
                chess_day_counts[ev["local_date"]] += cnt
                res_val = str(meta.get("result") or "").strip().lower()
                group = chess_modes.setdefault((provider, speed), dict(
                    provider=provider, speed=speed, games=0, win=0, draw=0, loss=0, rating=None))
                group["games"] += cnt
                if res_val in ("win", "draw", "loss"):
                    group[res_val] += cnt
                    chess_wdl[res_val.title()] += cnt
                rating_val = meta.get("rating")
                if type(rating_val) is int and rating_val > 0:
                    # Rows are chronological. Ratings are specific to site and time control.
                    group["rating"] = rating_val
                    chess_ratings_by_mode[speed].append({"date": ev["local_date"], "rating": rating_val})

            elif src == "anki" and ev["kind"] == "event" and cnt > 0:
                anki_event_reviews += cnt
                card_id = meta.get("card_id")
                if card_id is not None:
                    anki_cards.add(card_id)
                elapsed = meta.get("elapsed_ms")
                if isinstance(elapsed, int) and elapsed > 0:
                    anki_ms += elapsed
                    anki_timed += 1
                rating = meta.get("rating")
                if isinstance(rating, str) and rating.strip():
                    anki_ratings[rating.strip().title()] += cnt
                elif isinstance(meta.get("ease"), int) and meta["ease"] in ease_names:
                    anki_ratings[ease_names[meta["ease"]]] += cnt
                rtype = meta.get("review_type")
                if isinstance(rtype, str) and rtype.strip():
                    anki_types[rtype.strip().title()] += cnt
                elif isinstance(rtype, int) and rtype in type_names:
                    anki_types[type_names[rtype]] += cnt
                deck = str(meta.get("deck") or "").strip()
                if deck:
                    anki_decks[deck] += cnt

            elif src in ("github", "local_git") and cnt > 0:
                repo = str(meta.get("repository") or meta.get("repo") or ev["title"] or "Repository").strip()
                is_priv = bool(meta.get("private", src == "local_git"))
                if is_priv:
                    priv_commits += cnt
                else:
                    pub_commits += cnt
                entry = repo_stats.setdefault(repo, {"name": repo, "commits": 0, "days": set(), "private": is_priv})
                entry["commits"] += cnt
                entry["days"].add(ev["local_date"])

            elif src == "readest" and cnt > 0:
                book_key = str(meta.get("book") or ev["title"] or "Untitled book")
                human_title = str(ev["title"] or "Untitled book").strip()
                entry = readest_books.setdefault(book_key, {"title": human_title, "minutes": 0, "days": set()})
                entry["minutes"] += cnt
                entry["days"].add(ev["local_date"])
                if len(human_title) > len(entry["title"]):
                    entry["title"] = human_title

            elif src == "journal" and cnt > 0:
                r_score = meta.get("rating")
                if isinstance(r_score, (int, float)):
                    journal_ratings.append({"date": ev["local_date"], "rating": float(r_score)})

        if src in ("github", "local_git"):
            top = sorted(
                ({"name": v["name"], "commits": v["commits"], "days": len(v["days"]), "private": v["private"]}
                 for v in repo_stats.values()),
                key=lambda x: (-x["commits"], x["name"]),
            )[:10]
            git_details[src] = {
                "top_repos": top,
                "repos_count": len(repo_stats),
                "public_commits": pub_commits,
                "private_commits": priv_commits,
            }

    details = _assemble_source_details(
        daily_matrix=daily_matrix,
        curr_dates=curr_dates,
        hourly_by_src=hourly_by_src,
        chess_speeds=chess_speeds,
        chess_providers=chess_providers,
        chess_day_counts=chess_day_counts,
        chess_wdl=chess_wdl,
        chess_ratings_by_mode=chess_ratings_by_mode,
        anki_event_reviews=anki_event_reviews,
        anki_cards_count=len(anki_cards),
        anki_ms=anki_ms,
        anki_timed=anki_timed,
        anki_ratings=anki_ratings,
        anki_types=anki_types,
        anki_decks=anki_decks,
        git_details=git_details,
        readest_books=readest_books,
        journal_ratings=journal_ratings,
    )
    details["chess"]["modes"] = sorted(chess_modes.values(), key=lambda r: (r["provider"], -r["games"], r["speed"]))
    totals = {}
    for group in details["chess"]["modes"]:
        provider = group["provider"]
        total = totals.setdefault(provider, dict(provider=provider, speed="All", games=0, win=0, draw=0,
                                                 loss=0, rating=None))
        for metric in ("games", "win", "draw", "loss"):
            total[metric] += group[metric]
    details["chess"]["platforms"] = list(totals.values())
    for group in [*details["chess"]["modes"], *totals.values()]:
        known = group["win"] + group["draw"] + group["loss"]
        group["win_pct"] = round(group["win"] * 100 / known, 1) if known else None
    return {"hourly": hourly_by_src, "punchcard": punch_by_src}, details


def _demo_window_events_analytics(daily_matrix: dict, curr_dates: list[str], window: DateWindow) -> tuple[dict, dict]:
    hourly_by_src = {s: [0] * 24 for s in (*SOURCES, "all")}
    punch_by_src = {s: [[0] * 24 for _ in range(7)] for s in (*SOURCES, "all")}

    demo_hours = {
        "chess": [20, 21, 22, 13, 19],
        "anki": [7, 8, 9, 21, 22],
        "local_git": [10, 11, 15, 16, 21],
    }
    for src, hrs in demo_hours.items():
        for d_str in curr_dates:
            cnt = int(daily_matrix["source_days"][src].get(d_str, 0) or 0)
            if cnt <= 0:
                continue
            wd = date.fromisoformat(d_str).weekday()
            k = min(cnt, 12)
            w = max(1, cnt // k)
            for j in range(k):
                h = hrs[(wd + j) % len(hrs)]
                hourly_by_src[src][h] += w
                hourly_by_src["all"][h] += w
                punch_by_src[src][wd][h] += w
                punch_by_src["all"][wd][h] += w

    chess_total = sum(int(daily_matrix["source_days"]["chess"].get(d, 0) or 0) for d in curr_dates)
    anki_total = sum(int(daily_matrix["source_days"]["anki"].get(d, 0) or 0) for d in curr_dates)
    gh_total = sum(int(daily_matrix["source_days"]["github"].get(d, 0) or 0) for d in curr_dates)
    lg_total = sum(int(daily_matrix["source_days"]["local_git"].get(d, 0) or 0) for d in curr_dates)
    read_total = sum(int(daily_matrix["source_days"]["readest"].get(d, 0) or 0) for d in curr_dates)

    chess_speeds = Counter()
    chess_providers = Counter()
    if chess_total > 0:
        r_cnt = int(chess_total * 0.56)
        b_cnt = int(chess_total * 0.31)
        chess_speeds["Rapid"] = r_cnt
        chess_speeds["Blitz"] = b_cnt
        chess_speeds["Bullet"] = max(0, chess_total - r_cnt - b_cnt)
        chess_providers["Chess.com"] = int(chess_total * 0.78)
        chess_providers["Lichess"] = max(0, chess_total - int(chess_total * 0.78))

    anki_ratings = Counter()
    anki_types = Counter()
    anki_decks = Counter()
    if anki_total > 0:
        g_c = int(anki_total * 0.68)
        e_c = int(anki_total * 0.14)
        h_c = int(anki_total * 0.09)
        anki_ratings["Good"] = g_c
        anki_ratings["Easy"] = e_c
        anki_ratings["Hard"] = h_c
        anki_ratings["Again"] = max(0, anki_total - g_c - e_c - h_c)
        rv_c = int(anki_total * 0.72)
        ln_c = int(anki_total * 0.21)
        anki_types["Review"] = rv_c
        anki_types["Learning"] = ln_c
        anki_types["Relearning"] = max(0, anki_total - rv_c - ln_c)
        d1 = int(anki_total * 0.44)
        d2 = int(anki_total * 0.33)
        anki_decks["Japanese::Core 2k"] = d1
        anki_decks["Computer Science::Systems"] = d2
        anki_decks["Chess::Endgames"] = max(0, anki_total - d1 - d2)

    git_details = {
        "github": {
            "top_repos": [
                {"name": "phunguyen1006/lifeprint", "commits": int(gh_total * 0.52), "days": max(1, gh_total // 6), "private": False},
                {"name": "phunguyen1006/notes-sync", "commits": int(gh_total * 0.28), "days": max(1, gh_total // 10), "private": True},
                {"name": "phunguyen1006/dotfiles", "commits": max(0, gh_total - int(gh_total * 0.52) - int(gh_total * 0.28)), "days": max(1, gh_total // 14), "private": False},
            ] if gh_total > 0 else [],
            "repos_count": 3 if gh_total > 0 else 0,
            "public_commits": int(gh_total * 0.72),
            "private_commits": max(0, gh_total - int(gh_total * 0.72)),
        },
        "local_git": {
            "top_repos": [
                {"name": "lifeprint", "commits": int(lg_total * 0.60), "days": max(1, lg_total // 4), "private": True},
                {"name": "sandbox-lab", "commits": max(0, lg_total - int(lg_total * 0.60)), "days": max(1, lg_total // 6), "private": True},
            ] if lg_total > 0 else [],
            "repos_count": 2 if lg_total > 0 else 0,
            "public_commits": 0,
            "private_commits": lg_total,
        },
    }

    readest_books = {}
    if read_total > 0:
        b1 = int(read_total * 0.38)
        b2 = int(read_total * 0.35)
        b3 = max(0, read_total - b1 - b2)
        readest_books = {
            "b1": {"title": "Fahrenheit 451 — Ray Bradbury", "minutes": b1, "days": set(curr_dates[:min(18, len(curr_dates))])},
            "b2": {"title": "Designing Data-Intensive Applications — Martin Kleppmann", "minutes": b2, "days": set(curr_dates[:min(22, len(curr_dates))])},
            "b3": {"title": "Thinking in Systems — Donella Meadows", "minutes": b3, "days": set(curr_dates[:min(11, len(curr_dates))])},
        }

    chess_day_counts = Counter({
        d: int(daily_matrix["source_days"]["chess"].get(d, 0) or 0)
        for d in curr_dates
        if int(daily_matrix["source_days"]["chess"].get(d, 0) or 0) > 0
    })

    details = _assemble_source_details(
        daily_matrix=daily_matrix,
        curr_dates=curr_dates,
        hourly_by_src=hourly_by_src,
        chess_speeds=chess_speeds,
        chess_providers=chess_providers,
        chess_day_counts=chess_day_counts,
        chess_wdl=Counter(),
        chess_ratings_by_mode={},
        anki_event_reviews=anki_total,
        anki_cards_count=int(anki_total * 0.34),
        anki_ms=anki_total * 6400,
        anki_timed=anki_total,
        anki_ratings=anki_ratings,
        anki_types=anki_types,
        anki_decks=anki_decks,
        git_details=git_details,
        readest_books=readest_books,
        journal_ratings=[],
    )
    return {"hourly": hourly_by_src, "punchcard": punch_by_src}, details


def _series_bundle_for_source(daily_matrix: dict, src: str, curr_dates: list[str]) -> dict:
    daily_vals = [int(daily_matrix["source_days"][src].get(d, 0) or 0) for d in curr_dates]
    m_labels, m_vals, _ = _aggregate_buckets(curr_dates, daily_vals, "monthly")
    w_labels, w_vals, _ = _aggregate_buckets(curr_dates, daily_vals, "weekly")
    act_days = sum(1 for d in curr_dates if d in daily_matrix["active_sets"][src])
    n_days = max(1, len(curr_dates))
    return {
        "dates": curr_dates,
        "daily": daily_vals,
        "cumulative": cumulative_series(daily_vals),
        "weekly": {"labels": w_labels, "values": w_vals},
        "monthly": {"labels": m_labels, "values": m_vals},
        "active_days": act_days,
        "period_days": n_days,
        "consistency_pct": round(act_days / n_days * 100.0, 1),
    }


def activitywatch_details(days, dates):
    recorded = {d: days[d] for d in dates if d in days}
    weekdays = [[] for _ in range(7)]
    for d, minutes in recorded.items():
        weekdays[date.fromisoformat(d).weekday()].append(minutes)
    total = sum(recorded.values())
    best = max((d for d in recorded if recorded[d] > 0), key=recorded.get, default=None)
    return {
        "source": "activitywatch",
        "label": "ActivityWatch",
        "total_minutes": total,
        "recorded_days": len(recorded),
        "active_days": sum(minutes > 0 for minutes in recorded.values()),
        "average_minutes": total / len(recorded) if recorded else None,
        "best_day": best,
        "best_minutes": recorded.get(best),
        "series": {"dates": dates, "daily": [recorded.get(d) for d in dates]},
        "weekday_average_minutes": [sum(values) / len(values) if values else None for values in weekdays],
    }


def _assemble_source_details(
    *,
    daily_matrix: dict,
    curr_dates: list[str],
    hourly_by_src: dict,
    chess_speeds: Counter,
    chess_providers: Counter,
    chess_day_counts: Counter,
    chess_wdl: Counter,
    chess_ratings_by_mode: dict,
    anki_event_reviews: int,
    anki_cards_count: int,
    anki_ms: int,
    anki_timed: int,
    anki_ratings: Counter,
    anki_types: Counter,
    anki_decks: Counter,
    git_details: dict,
    readest_books: dict,
    journal_ratings: list,
) -> dict:
    # 1. Anki
    anki_series = _series_bundle_for_source(daily_matrix, "anki", curr_dates)
    anki_day_reviews = sum(anki_series["daily"])
    anki_mins_vals = [daily_matrix["anki_minutes"].get(d) for d in curr_dates]
    anki_known_mins = [v for v in anki_mins_vals if v is not None]
    anki_total_mins = sum(anki_known_mins) if anki_known_mins else None
    rated_total = sum(anki_ratings.values())
    passed = anki_ratings["Good"] + anki_ratings["Easy"] + anki_ratings["Hard"]
    retention_pct = round(passed / rated_total * 100.0, 1) if rated_total > 0 else None

    anki_detail = {
        "source": "anki",
        "label": "Anki",
        "reviews_total": anki_event_reviews or anki_day_reviews,
        "study_minutes_total": anki_total_mins or 0,
        "study_time_available": anki_total_mins is not None,
        "study_time_formatted": fmt_minutes(anki_total_mins),
        "avg_seconds_per_card": round(anki_ms / 1000.0 / anki_timed, 2) if anki_timed > 0 else 0.0,
        "unique_cards": anki_cards_count,
        "retention_pct": retention_pct if retention_pct is not None else 0.0,
        "has_retention": retention_pct is not None,
        "ratings": [{"name": k, "count": anki_ratings[k]} for k in ("Good", "Easy", "Hard", "Again") if anki_ratings[k] > 0],
        "review_types": [{"name": k, "count": v} for k, v in anki_types.most_common()],
        "top_decks": [{"name": k, "count": v} for k, v in anki_decks.most_common(10)],
        "deck_note": (
            "" if anki_decks else
            "Unscoped AnkiConnect review-log sync reads all reviews in one stream without per-card deck names."
        ),
        "series": anki_series,
    }

    # 2. Chess
    chess_series = _series_bundle_for_source(daily_matrix, "chess", curr_dates)
    chess_total = sum(chess_series["daily"])
    chess_hrs = hourly_by_src["chess"]
    chess_peak_h = max(range(24), key=lambda h: chess_hrs[h]) if any(chess_hrs) else None
    chess_act = chess_series["active_days"]

    chess_detail = {
        "source": "chess",
        "label": "Chess",
        "games_total": chess_total,
        "speeds": [{"name": k, "count": v} for k, v in chess_speeds.most_common()],
        "providers": [{"name": k, "count": v} for k, v in chess_providers.most_common()],
        "avg_games_per_day": round(chess_total / chess_act, 1) if chess_act > 0 else 0.0,
        "max_day_games": max(chess_series["daily"], default=0),
        "peak_hour": chess_peak_h,
        "has_wdl": bool(chess_wdl),
        "wdl": [{"name": k, "count": chess_wdl[k]} for k in ("Win", "Draw", "Loss") if chess_wdl[k] > 0],
        "has_ratings": bool(chess_ratings_by_mode),
        "ratings_by_mode": dict(chess_ratings_by_mode),
        "schema_note": (
            "" if (chess_wdl and chess_ratings_by_mode) else
            "Results and ratings are shown only when reported for your account."
        ),
        "series": chess_series,
    }

    # 3. Obsidian Journal
    jour_series = _series_bundle_for_source(daily_matrix, "journal", curr_dates)
    jour_pairs = [(d, v) for d, v in zip(curr_dates, jour_series["daily"]) if v > 0]
    jour_nums = sorted(v for _, v in jour_pairs)
    best_j_day, best_j_words = max(jour_pairs, key=lambda item: (item[1], item[0]), default=(None, 0))
    longest_entries = [
        {"date": d, "words": v}
        for d, v in sorted(jour_pairs, key=lambda item: (-item[1], item[0]))[:8]
    ]
    tiers = [
        {"label": "1–99 words", "days": sum(1 for v in jour_nums if 1 <= v <= 99)},
        {"label": "100–299 words", "days": sum(1 for v in jour_nums if 100 <= v <= 299)},
        {"label": "300–699 words", "days": sum(1 for v in jour_nums if 300 <= v <= 699)},
        {"label": "700+ words", "days": sum(1 for v in jour_nums if v >= 700)},
    ]
    # Word count distribution histogram
    jour_hist = []
    if len(jour_nums) >= 3:
        vmin, vmax = jour_nums[0], jour_nums[-1]
        if vmin == vmax:
            jour_hist = [{"label": f"{vmin:,}w", "count": len(jour_nums)}]
        else:
            n_b = min(8, max(4, int(round(1 + math.log2(len(jour_nums))))))
            step = max(25, math.ceil((vmax - vmin) / n_b / 25) * 25)
            b0 = (vmin // 25) * 25
            while b0 <= vmax:
                b1 = b0 + step - 1
                jour_hist.append({"label": f"{b0:,}–{b1:,}", "count": sum(1 for v in jour_nums if b0 <= v <= b1)})
                b0 += step

    journal_detail = {
        "source": "journal",
        "label": "Obsidian Journal",
        "entries_count": len(jour_nums),
        "total_words": sum(jour_nums),
        "avg_words": round(sum(jour_nums) / len(jour_nums), 1) if jour_nums else 0.0,
        "median_words": round(float(py_stats.median(jour_nums)), 1) if jour_nums else 0.0,
        "best_day": best_j_day,
        "best_words": best_j_words,
        "tiers": tiers,
        "histogram": jour_hist,
        "longest_entries": longest_entries,
        "has_ratings": bool(journal_ratings),
        "rating_trends": journal_ratings,
        "privacy_note": "Word counts are computed locally in Lifeprint; note text is never stored in SQLite or sent anywhere.",
        "series": jour_series,
    }

    # 4. Super Productivity
    sp_series = _series_bundle_for_source(daily_matrix, "super_productivity", curr_dates)
    sp_tasks_daily = [int(daily_matrix["sp_tasks"].get(d) or 0) for d in curr_dates]
    _, sp_m_tasks, _ = _aggregate_buckets(curr_dates, sp_tasks_daily, "monthly")
    _, sp_w_tasks, _ = _aggregate_buckets(curr_dates, sp_tasks_daily, "weekly")
    sp_total_mins = sum(sp_series["daily"])
    sp_total_tasks = sum(sp_tasks_daily)
    sp_pairs = [(d, m) for d, m in zip(curr_dates, sp_series["daily"]) if m > 0]
    sp_best_day, sp_best_mins = max(sp_pairs, key=lambda item: (item[1], item[0]), default=(None, 0))

    # Keep 12-month legacy monthly_dual for backward-compat + dynamic window monthly_dual
    monthly_dual = [
        {"month": i + 1, "label": lbl, "minutes": mins, "tasks": tsk}
        for i, (lbl, mins, tsk) in enumerate(zip(sp_series["monthly"]["labels"], sp_series["monthly"]["values"], sp_m_tasks))
    ]
    weekly_dual = [
        {"label": lbl, "minutes": mins, "tasks": tsk}
        for lbl, mins, tsk in zip(sp_series["weekly"]["labels"], sp_series["weekly"]["values"], sp_w_tasks)
    ]

    sp_detail = {
        "source": "super_productivity",
        "label": "Super Productivity",
        "total_minutes": sp_total_mins,
        "total_formatted": fmt_minutes(sp_total_mins),
        "total_tasks": sp_total_tasks,
        "avg_daily_focus_minutes": round(sp_total_mins / max(1, len(curr_dates)), 1),
        "avg_active_focus_minutes": round(sp_total_mins / sp_series["active_days"], 1) if sp_series["active_days"] > 0 else 0.0,
        "avg_minutes_per_task": round(sp_total_mins / sp_total_tasks, 1) if sp_total_tasks > 0 else 0.0,
        "best_day": sp_best_day,
        "best_minutes": sp_best_mins,
        "monthly_dual": monthly_dual,
        "weekly_dual": weekly_dual,
        "tasks_daily": sp_tasks_daily,
        "schema_note": (
            "Tasks Tracked counts each leaf task with positive logged time once per day (not Tasks Completed). "
            "Desktop backup summaries store daily totals without project, tag, or intra-day session timestamps."
        ),
        "series": sp_series,
    }

    # 5. Readest
    read_series = _series_bundle_for_source(daily_matrix, "readest", curr_dates)
    read_pairs = [(d, m) for d, m in zip(curr_dates, read_series["daily"]) if m > 0]
    read_best_day, read_best_mins = max(read_pairs, key=lambda item: (item[1], item[0]), default=(None, 0))
    top_books = sorted(
        ({"title": v["title"], "minutes": v["minutes"], "days": len(v["days"])} for v in readest_books.values()),
        key=lambda x: (-x["minutes"], x["title"]),
    )[:10]
    read_total = sum(read_series["daily"])

    readest_detail = {
        "source": "readest",
        "label": "Readest",
        "total_minutes": read_total,
        "total_formatted": fmt_minutes(read_total),
        "books_count": len(readest_books),
        "avg_minutes_per_day": round(read_total / read_series["active_days"], 1) if read_series["active_days"] > 0 else 0.0,
        "best_day": read_best_day,
        "best_minutes": read_best_mins,
        "top_books": top_books,
        "series": read_series,
    }

    # 6. GitHub & 7. Local Git
    gh_series = _series_bundle_for_source(daily_matrix, "github", curr_dates)
    lg_series = _series_bundle_for_source(daily_matrix, "local_git", curr_dates)
    gh_meta = git_details.get("github", {"top_repos": [], "repos_count": 0, "public_commits": 0, "private_commits": 0})
    lg_meta = git_details.get("local_git", {"top_repos": [], "repos_count": 0, "public_commits": 0, "private_commits": 0})

    out = {
        "activitywatch": activitywatch_details(daily_matrix["source_days"]["activitywatch"], curr_dates),
        "anki": anki_detail,
        "chess": chess_detail,
        "journal": journal_detail,
        "super_productivity": sp_detail,
        "readest": readest_detail,
        "github": {
            "source": "github",
            "label": "GitHub",
            "total_commits": sum(gh_series["daily"]),
            **gh_meta,
            "series": gh_series,
        },
        "local_git": {
            "source": "local_git",
            "label": "Local Git",
            "total_commits": sum(lg_series["daily"]),
            **lg_meta,
            "hourly": hourly_by_src["local_git"],
            "series": lg_series,
        },
    }

    # Dynamic fallback for any additional future source in SOURCES
    for src in SOURCES:
        if src not in out:
            cap = get_capability(src)
            ser = _series_bundle_for_source(daily_matrix, src, curr_dates)
            out[src] = {
                "source": src,
                "label": cap.label,
                "unit": cap.unit,
                "total": sum(ser["daily"]),
                "series": ser,
            }
    return out


def compute_character(sources_data: dict, selected_year: int, today_str: str) -> dict:
    """
    Exact backward-compatible XP & 5-branch Character calculation from Lifeprint's existing system.
    Preserves every coefficient, level curve, Creation deduplication, and synergy bonus unchanged.
    """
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

    for d, count, _ in active_entries("chess"):
        gain = 15.0 + 6.0 * count
        raw_xp["strategy"] += gain
        skill_stats["strategy"]["active_days"] += 1
        skill_stats["strategy"]["metric_total"] += count
        if d.startswith(year_prefix):
            year_xp["strategy"] += gain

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

    for d, words, _ in active_entries("journal"):
        gain = 20.0 + 0.09 * words
        raw_xp["reflection"] += gain
        skill_stats["reflection"]["active_days"] += 1
        skill_stats["reflection"]["metric_total"] += words
        if d.startswith(year_prefix):
            year_xp["reflection"] += gain

    for d, mins, tasks in active_entries("super_productivity"):
        gain = 20.0 + 1.0 * mins + 6.0 * (tasks or 0)
        raw_xp["execution"] += gain
        skill_stats["execution"]["active_days"] += 1
        skill_stats["execution"]["metric_total"] += mins
        if d.startswith(year_prefix):
            year_xp["execution"] += gain

    gh_days = sources_data.get("github", {}).get("days") or {}
    lg_days = sources_data.get("local_git", {}).get("days") or {}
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


def compute_daily_xp_map(daily_matrix: dict, today_str: str) -> dict[str, dict[str, float]]:
    """
    Compute per-day XP contributions by source/branch using Lifeprint's exact XP equations
    from MIN_YEAR-01-01 through today_str, without altering any coefficient.
    """
    min_day = f"{MIN_YEAR}-01-01"
    all_days = set()
    for s in SOURCES:
        all_days.update(d for d in daily_matrix["active_sets"][s] if min_day <= d <= today_str)

    day_xp: dict[str, dict[str, float]] = {}
    for d in sorted(all_days):
        entry = {
            "chess": 0.0,
            "anki": 0.0,
            "readest": 0.0,
            "journal": 0.0,
            "super_productivity": 0.0,
            "git": 0.0,
            "synergy": 0.0,
        }
        if d in daily_matrix["active_sets"]["chess"]:
            c = daily_matrix["source_days"]["chess"].get(d, 0)
            entry["chess"] = 15.0 + 6.0 * c
        if d in daily_matrix["active_sets"]["anki"]:
            c = daily_matrix["source_days"]["anki"].get(d, 0)
            m = daily_matrix["anki_minutes"].get(d) or 0
            entry["anki"] = 20.0 + 0.45 * c + 0.5 * m
        if d in daily_matrix["active_sets"]["readest"]:
            m = daily_matrix["source_days"]["readest"].get(d, 0)
            entry["readest"] = 20.0 + 1.8 * m
        if d in daily_matrix["active_sets"]["journal"]:
            w = daily_matrix["source_days"]["journal"].get(d, 0)
            entry["journal"] = 20.0 + 0.09 * w
        if d in daily_matrix["active_sets"]["super_productivity"]:
            m = daily_matrix["source_days"]["super_productivity"].get(d, 0)
            t = daily_matrix["sp_tasks"].get(d) or 0
            entry["super_productivity"] = 20.0 + 1.0 * m + 6.0 * t

        gh_c = daily_matrix["source_days"]["github"].get(d, 0)
        lg_c = daily_matrix["source_days"]["local_git"].get(d, 0)
        commits = max(gh_c, lg_c)
        if commits > 0:
            entry["git"] = 20.0 + 10.0 * commits

        k_core = sum(1 for s in CORE if d in daily_matrix["active_sets"][s])
        if k_core >= 2:
            entry["synergy"] = float(12 * (k_core - 1) + (40 if k_core >= 5 else 0))

        entry["total"] = sum(entry.values())
        day_xp[d] = entry
    return day_xp


def build_xp_analytics(
    sources_data: dict,
    daily_matrix: dict,
    window: DateWindow,
    today: date,
) -> dict:
    """Build monochrome XP analytics (Daily, Weekly, Monthly, Cumulative, By Activity, Level History)."""
    today_str = today.isoformat()
    character = compute_character(sources_data, window.year_context, today_str)
    day_xp = compute_daily_xp_map(daily_matrix, today_str)

    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []

    daily_totals = [int(round(day_xp.get(d, {}).get("total", 0.0))) for d in curr_dates]
    period_xp = sum(daily_totals)
    prev_period_xp = (
        sum(int(round(day_xp.get(d, {}).get("total", 0.0))) for d in prev_dates)
        if prev_dates else None
    )

    w_labels, w_vals, _ = _aggregate_buckets(curr_dates, daily_totals, "weekly")
    m_labels, m_vals, _ = _aggregate_buckets(curr_dates, daily_totals, "monthly")

    by_activity_keys = (
        ("chess", "Chess · Strategy"),
        ("anki", "Anki · Knowledge"),
        ("readest", "Readest · Knowledge"),
        ("journal", "Journal · Reflection"),
        ("super_productivity", "Super Prod. · Execution"),
        ("git", "Git · Creation"),
        ("synergy", "Multi-Habit Synergy"),
    )
    by_activity = []
    for k, lbl in by_activity_keys:
        val = int(round(sum(day_xp.get(d, {}).get(k, 0.0) for d in curr_dates)))
        all_val = int(round(sum(v.get(k, 0.0) for v in day_xp.values())))
        by_activity.append({
            "id": k,
            "label": lbl,
            "period_xp": val,
            "all_time_xp": all_val,
            "share_pct": round(val / period_xp * 100.0, 1) if period_xp > 0 else 0.0,
        })
    by_activity.sort(key=lambda x: (-x["period_xp"], -x["all_time_xp"]))

    # Level History across all-time sorted XP days
    level_history = []
    running_xp = 0.0
    last_lvl = 1
    next_level = character_level_from_xp(0)["next_xp"]
    for d in sorted(day_xp):
        running_xp += day_xp[d]["total"]
        if round(running_xp) < next_level:
            continue
        lvl_info = character_level_from_xp(running_xp)
        next_level = lvl_info["total_xp"] - lvl_info["level_xp"] + lvl_info["next_xp"]
        if lvl_info["level"] > last_lvl:
            last_lvl = lvl_info["level"]
            level_history.append({
                "date": d,
                "level": last_lvl,
                "rank": lvl_info["rank"],
                "cumulative_xp": int(round(running_xp)),
            })

    return {
        "overall": character["overall"],
        "skills": character["skills"],
        "period_xp": period_xp,
        "prev_period_xp": prev_period_xp,
        "dates": curr_dates,
        "daily_xp": daily_totals,
        "cumulative_xp": cumulative_series(daily_totals),
        "weekly": {"labels": w_labels, "values": w_vals},
        "monthly": {"labels": m_labels, "values": m_vals},
        "by_activity": by_activity,
        "level_history": level_history[-24:],
        "sparkline": _bucket_sparkline(daily_totals, 20),
    }


def build_day_inspector(
    db,
    sources_data: dict,
    daily_matrix: dict,
    target_day: str,
    *,
    demo: bool = False,
) -> dict:
    """Build complete Daily Detail drill-down payload for any clicked date."""
    today_str = daily_matrix["today"]
    day_xp_map = compute_daily_xp_map(daily_matrix, max(today_str, target_day))
    xp_entry = day_xp_map.get(target_day, {})
    xp_earned = int(round(xp_entry.get("total", 0.0)))

    per_source = []
    total_tracked_mins = 0
    for src in SOURCES:
        cap = get_capability(src)
        count = int(daily_matrix["source_days"][src].get(target_day, 0) or 0)
        is_active = target_day in daily_matrix["active_sets"][src]

        extra = {}
        events = []
        if not demo and db is not None:
            raw_det = db_day_detail(db, src, target_day, limit=16)
            events = raw_det.get("events", [])
        elif demo and is_active and src != "activitywatch":
            events = [{"at": None, "title": f"Demo {cap.label} activity", "url": "", "count": count}]

        if src == "anki":
            mins = daily_matrix["anki_minutes"].get(target_day)
            extra["study_minutes"] = mins
            if mins:
                total_tracked_mins += mins
            value_display = f"{count:,} reviews" + (f" · {fmt_minutes(mins)}" if mins is not None else "")
        elif src == "super_productivity":
            tasks = daily_matrix["sp_tasks"].get(target_day)
            extra["task_count"] = tasks
            total_tracked_mins += count
            value_display = f"{fmt_minutes(count)}" + (f" · {tasks:,} task{'s' if tasks != 1 else ''}" if tasks is not None else "")
        elif src == "activitywatch":
            recorded = target_day in daily_matrix["source_days"][src]
            extra["recorded"] = recorded
            value_display = fmt_minutes(count) if recorded else "No recording"
        elif src == "readest":
            total_tracked_mins += count
            value_display = fmt_minutes(count)
        else:
            unit_lbl = cap.unit if count == 1 else cap.plural_unit
            value_display = f"{count:,} {unit_lbl}"

        per_source.append({
            "source": src,
            "label": cap.label,
            "active": is_active,
            "count": count,
            "unit": cap.unit,
            "value_display": value_display,
            "extra": extra,
            "events": events,
        })

    return {
        "date": target_day,
        "active_sources_count": sum(1 for item in per_source if item["active"]),
        "tracked_minutes": total_tracked_mins,
        "tracked_formatted": fmt_minutes(total_tracked_mins),
        "xp_earned": xp_earned,
        "sources": per_source,
    }
