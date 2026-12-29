"""Normalized daily matrix, multi-granularity time-series aggregations, and calendar builders."""

from collections import Counter
from datetime import date, timedelta
import math

from ..config import CORE, SOURCES
from .selectors import DateWindow, earliest_recorded_date, iter_dates
from .types import DAILY_METRIC_DEFS, MIN_YEAR, MONTH_NAMES, get_capability


def build_daily_matrix(sources_data: dict, today: date, *, demo=False) -> dict:
    """
    Build normalized, deduplicated daily lookup tables across all registered sources.
    Explicitly separates 0 (inactive day) from None (metric unavailable, e.g. untimed summary).
    """
    today_str = today.isoformat()
    source_days: dict[str, dict[str, int]] = {}
    active_sets: dict[str, set[str]] = {}
    configured_sources: set[str] = set()

    anki_minutes: dict[str, int | None] = {}
    sp_tasks: dict[str, int | None] = {}

    for src in SOURCES:
        s_obj = sources_data.get(src) or {}
        raw_days = s_obj.get("days") or {}
        clean_days = {
            d: int(v or 0)
            for d, v in raw_days.items()
            if isinstance(d, str) and len(d) == 10 and d <= today_str and int(v or 0) >= 0
        }
        source_days[src] = clean_days

        if src == "anki":
            raw_mins = s_obj.get("study_minutes") or {}
            for d in set(clean_days) | set(raw_mins):
                if len(d) == 10 and d <= today_str:
                    mv = raw_mins.get(d)
                    anki_minutes[d] = int(mv) if (isinstance(mv, int) and mv >= 0) else None
            act = {
                d for d in (set(clean_days) | set(anki_minutes))
                if clean_days.get(d, 0) > 0 or (anki_minutes.get(d) or 0) > 0
            }
        elif src == "super_productivity":
            raw_tasks = s_obj.get("task_counts") or {}
            for d in set(clean_days) | set(raw_tasks):
                if len(d) == 10 and d <= today_str:
                    tv = raw_tasks.get(d)
                    sp_tasks[d] = int(tv) if (isinstance(tv, int) and tv >= 0) else None
            act = {
                d for d in (set(clean_days) | set(sp_tasks))
                if clean_days.get(d, 0) > 0 or (sp_tasks.get(d) or 0) > 0
            }
        else:
            act = {d for d, v in clean_days.items() if v > 0}

        active_sets[src] = act
        # Explicit zeroes count toward observation coverage, never toward activity streaks.
        has_recording = bool(clean_days) or bool(act)
        if has_recording or s_obj.get("last_success") or s_obj.get("status") in ("connected", "demo"):
            configured_sources.add(src)

    combined_days: dict[str, int] = {}
    for src in CORE:
        for d in active_sets[src]:
            combined_days[d] = combined_days.get(d, 0) + 1
    source_days["combined"] = combined_days
    active_sets["combined"] = set(combined_days.keys())

    # Metric-keyed accessors for correlations, scatter plots, cumulative, and variability
    def metric_value(metric_id: str, d: str) -> int | None:
        if metric_id == "activitywatch_minutes":
            return source_days["activitywatch"].get(d)
        if metric_id == "super_productivity_minutes":
            return source_days["super_productivity"].get(d, 0) if "super_productivity" in configured_sources else None
        if metric_id == "super_productivity_tasks":
            if "super_productivity" not in configured_sources:
                return None
            if d in sp_tasks:
                return sp_tasks[d]
            return 0 if d not in source_days["super_productivity"] else None
        if metric_id == "anki_reviews":
            return source_days["anki"].get(d, 0) if "anki" in configured_sources else None
        if metric_id == "anki_minutes":
            if "anki" not in configured_sources:
                return None
            if d in anki_minutes:
                return anki_minutes[d]
            return 0 if d not in source_days["anki"] else None
        if metric_id == "readest_minutes":
            return source_days["readest"].get(d, 0) if "readest" in configured_sources else None
        if metric_id == "journal_words":
            return source_days["journal"].get(d, 0) if "journal" in configured_sources else None
        if metric_id == "chess_games":
            return source_days["chess"].get(d, 0) if "chess" in configured_sources else None
        if metric_id == "github_commits":
            return source_days["github"].get(d, 0) if "github" in configured_sources else None
        if metric_id == "local_git_commits":
            return source_days["local_git"].get(d, 0) if "local_git" in configured_sources else None
        return None

    def recorded(src, day):
        return day in source_days[src] or (demo and src in configured_sources)

    def observed_metric(metric_id, day):
        src = metric_sources[metric_id]
        return metric_value(metric_id, day) if recorded(src, day) else None

    metric_sources = {metric["id"]: metric["source"] for metric in DAILY_METRIC_DEFS}

    return {
        "today": today_str,
        "source_days": source_days,
        "active_sets": active_sets,
        "configured_sources": configured_sources,
        "anki_minutes": anki_minutes,
        "sp_tasks": sp_tasks,
        "metric_value": metric_value,
        "recorded": recorded,
        "observed_metric": observed_metric,
    }


def moving_average(values: list[int | float | None], window: int) -> list[float | None]:
    window = max(1, window)
    out = []
    running = 0.0
    observed = 0
    for i, v in enumerate(values):
        if v is not None:
            running += v
            observed += 1
        if i >= window:
            prior = values[i - window]
            if prior is not None:
                running -= prior
                observed -= 1
        out.append(round(running / observed, 2) if v is not None else None)
    return out


def cumulative_series(values: list[int | float]) -> list[int | float]:
    out = []
    total = 0
    for v in values:
        total += v
        out.append(total)
    return out


def _percentile_sorted(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    if len(sorted_vals) == 1:
        return float(sorted_vals[0])
    idx = (len(sorted_vals) - 1) * p
    lo = int(math.floor(idx))
    hi = int(math.ceil(idx))
    if lo == hi:
        return float(sorted_vals[lo])
    frac = idx - lo
    return float(sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac)


def _aggregate_buckets(dates: list[str], values: list[int | None], granularity: str) -> tuple[list[str], list[int | None], list[str]]:
    """Return (bucket_labels, bucket_sums, representative_dates) for daily / weekly / monthly."""
    if granularity == "daily" or not dates:
        return dates, list(values), dates

    buckets = OrderedDictBuckets()
    for d_str, v in zip(dates, values):
        d = date.fromisoformat(d_str)
        if granularity == "weekly":
            mon = d - timedelta(days=d.weekday())
            key = mon.isoformat()
            lbl = mon.isoformat()
        else:
            key = d_str[:7]
            lbl = f"{MONTH_NAMES[d.month - 1]} {d.year}"
        buckets.add(key, lbl, v, d_str)
    return buckets.export()


class OrderedDictBuckets:
    def __init__(self):
        self.keys = []
        self.labels = {}
        self.sums = {}
        self.rep_date = {}

    def add(self, key: str, label: str, val: int | None, day_str: str):
        if key not in self.sums:
            self.keys.append(key)
            self.labels[key] = label
            self.sums[key] = None
            self.rep_date[key] = day_str
        if val is None:
            return
        self.sums[key] = (self.sums[key] or 0) + val
        if val > 0:
            self.rep_date[key] = day_str

    def export(self):
        return (
            [self.labels[k] for k in self.keys],
            [self.sums[k] for k in self.keys],
            [self.rep_date[k] for k in self.keys],
        )


def build_unified_timeline(
    daily_matrix: dict,
    selected_sources: list[str],
    window: DateWindow,
) -> dict:
    """
    Build Daily, Weekly, and Monthly synchronized timeline series across selected sources,
    plus 7-period & 30-period moving averages, previous-period daily overlays, and P95-normalized index.
    """
    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []

    granularities = {}
    for gran in ("daily", "weekly", "monthly"):
        labels = []
        rep_dates = []
        per_source = {}
        for src in selected_sources:
            cap = get_capability(src)
            days = daily_matrix["source_days"][src]
            missing = None if src == "activitywatch" else 0
            raw_daily = [days.get(d, missing) for d in curr_dates]
            b_labels, b_vals, b_reps = _aggregate_buckets(curr_dates, raw_daily, gran)
            if not labels:
                labels = b_labels
                rep_dates = b_reps
            pos_sorted = sorted(v for v in b_vals if v is not None and v > 0)
            p95 = max(1.0, _percentile_sorted(pos_sorted, 0.95)) if pos_sorted else 1.0
            norm_vals = [round(min(100.0, (v / p95) * 100.0), 1) if v is not None else None for v in b_vals]

            ma_short_win = 7 if gran == "daily" else (4 if gran == "weekly" else 3)
            ma_long_win = 30 if gran == "daily" else (12 if gran == "weekly" else 6)

            prev_seq = None
            if gran == "daily" and prev_dates:
                prev_seq = [days.get(d, missing) for d in prev_dates]

            per_source[src] = {
                "source": src,
                "label": cap.label,
                "short_label": cap.short_label,
                "unit": cap.unit,
                "plural_unit": cap.plural_unit,
                "total": sum(v for v in b_vals if v is not None),
                "values": b_vals,
                "ma_short": moving_average(b_vals, ma_short_win),
                "ma_long": moving_average(b_vals, ma_long_win),
                "ma_short_label": f"{ma_short_win}{'d' if gran == 'daily' else ('w' if gran == 'weekly' else 'm')} MA",
                "ma_long_label": f"{ma_long_win}{'d' if gran == 'daily' else ('w' if gran == 'weekly' else 'm')} MA",
                "normalized_pct": norm_vals,
                "p95_reference": round(p95, 1),
                "prev_values": prev_seq,
            }

        # Active-source count series (how many selected sources were active on each day/bucket)
        active_daily = [
            sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s])
            for d in curr_dates
        ]
        _, active_b_vals, _ = _aggregate_buckets(curr_dates, active_daily, gran)
        prev_active_daily = (
            [sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s]) for d in prev_dates]
            if (gran == "daily" and prev_dates) else None
        )

        granularities[gran] = {
            "granularity": gran,
            "labels": labels,
            "representative_dates": rep_dates,
            "active_breadth": {
                "label": "Active Sources" if gran == "daily" else "Habit-Days",
                "unit": "source" if gran == "daily" else "habit-day",
                "values": active_b_vals,
                "ma_7": moving_average(active_b_vals, 7 if gran == "daily" else 4),
                "ma_30": moving_average(active_b_vals, 30 if gran == "daily" else 12),
                "prev_values": prev_active_daily,
            },
            "sources": per_source,
        }

    # Build cumulative series for each metric in DAILY_METRIC_DEFS + XP
    cumulative_metrics = {}
    for m in DAILY_METRIC_DEFS:
        if m["source"] not in selected_sources and m["source"] not in daily_matrix["configured_sources"]:
            continue
        vals = []
        has_any = False
        for d in curr_dates:
            mv = daily_matrix["metric_value"](m["id"], d)
            if mv is not None:
                has_any = True
                vals.append(int(mv))
            else:
                vals.append(0)
        if not has_any and sum(vals) == 0:
            continue
        prev_cum = None
        if prev_dates:
            p_vals = [int(daily_matrix["metric_value"](m["id"], d) or 0) for d in prev_dates]
            prev_cum = cumulative_series(p_vals)
        cumulative_metrics[m["id"]] = {
            "id": m["id"],
            "source": m["source"],
            "label": m["label"],
            "unit": m["unit"],
            "plural_unit": m["plural_unit"],
            "dates": curr_dates,
            "daily": vals,
            "cumulative": cumulative_series(vals),
            "prev_cumulative": prev_cum,
            "total": sum(vals),
        }

    return {
        "dates": curr_dates,
        "prev_dates": prev_dates,
        "granularities": granularities,
        "cumulative_metrics": cumulative_metrics,
        "normalization_note": (
            "Normalized view scales each source to its own 95th-percentile active bucket (0–100%) "
            "so habits with different units can be visually compared without adding incompatible units."
        ),
    }


def build_contribution_overview(
    daily_matrix: dict,
    selected_sources: list[str],
    window: DateWindow,
    today: date,
) -> dict:
    """
    Build Contribution Overview & Calendar Patterns:
    - Full selected/current calendar year cells + quarterly/monthly slices
    - Active-source breadth distribution (0, 1, 2, 3, 4, 5+ sources)
    - Monthly summary & Year-over-year active-day comparison when multi-year history exists
    """
    cal_year = window.year_context
    y_start = date(cal_year, 1, 1)
    y_end = min(date(cal_year, 12, 31), today)
    year_dates = iter_dates(y_start, y_end)

    calendar_cells = []
    for d in year_dates:
        active_srcs = [get_capability(s).short_label for s in selected_sources if d in daily_matrix["active_sets"][s]]
        calendar_cells.append([d, len(active_srcs), ", ".join(active_srcs)])

    # Range breadth distribution
    range_dates = iter_dates(window.start, window.end)
    breadth_counter = Counter()
    for d in range_dates:
        k = sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s])
        breadth_counter[min(k, 5)] += 1

    max_k = max(1, min(len(selected_sources), 5))
    breadth_dist = []
    for k in range(0, max_k + 1):
        lbl = "0 sources (rest)" if k == 0 else (f"{k}+ sources" if k == 5 and len(selected_sources) > 5 else f"{k} source{'s' if k != 1 else ''}")
        cnt = breadth_counter[k]
        breadth_dist.append({
            "count_bucket": k,
            "label": lbl,
            "days": cnt,
            "pct": round(cnt / max(1, len(range_dates)) * 100.0, 1),
        })

    # Monthly summary across cal_year + previous year YoY
    monthly_summary = []
    prev_year = cal_year - 1
    has_prev_year = False
    for m_idx in range(12):
        m_prefix = f"{cal_year:04d}-{m_idx + 1:02d}-"
        pm_prefix = f"{prev_year:04d}-{m_idx + 1:02d}-"
        cur_m_days = [d for d in year_dates if d.startswith(m_prefix)]
        act_m = sum(1 for d in cur_m_days if any(d in daily_matrix["active_sets"][s] for s in selected_sources))

        # Check previous year active days in that month
        p_start = date(prev_year, m_idx + 1, 1)
        if m_idx == 11:
            p_end = date(prev_year, 12, 31)
        else:
            p_end = date(prev_year, m_idx + 2, 1) - timedelta(days=1)
        p_days = iter_dates(p_start, p_end)
        prev_act_m = sum(1 for d in p_days if d.startswith(pm_prefix) and any(d in daily_matrix["active_sets"][s] for s in selected_sources))
        if prev_act_m > 0:
            has_prev_year = True

        monthly_summary.append({
            "month": m_idx + 1,
            "label": MONTH_NAMES[m_idx],
            "active_days": act_m,
            "elapsed_days": len(cur_m_days),
            "prev_year_active_days": prev_act_m,
        })

    # Available calendar years from MIN_YEAR..today.year
    available_years = list(range(MIN_YEAR, max(MIN_YEAR, today.year) + 1))

    return {
        "calendar_year": cal_year,
        "calendar_range": [f"{cal_year:04d}-01-01", f"{cal_year:04d}-12-31"],
        "available_years": available_years,
        "max_sources": max(1, len(selected_sources)),
        "cells": calendar_cells,
        "breadth_distribution": breadth_dist,
        "monthly_summary": monthly_summary,
        "has_prev_year": has_prev_year,
        "prev_year": prev_year,
    }


def build_long_term_trends(
    daily_matrix: dict,
    selected_sources: list[str],
    sources_data: dict,
    today: date,
) -> dict:
    """
    Analyze multi-month and multi-year historical presence & consistency across all recorded data.
    Presented neutrally without productivity pressure.
    """
    earliest = earliest_recorded_date(sources_data, selected_sources, today)
    start_month = date(earliest.year, earliest.month, 1)

    months = []
    cur = start_month
    while cur <= today:
        if cur.month == 12:
            nxt = date(cur.year + 1, 1, 1)
        else:
            nxt = date(cur.year, cur.month + 1, 1)
        m_end = min(today, nxt - timedelta(days=1))
        length = (m_end - cur).days + 1
        months.append((f"{cur.year:04d}-{cur.month:02d}", f"{MONTH_NAMES[cur.month - 1]} '{str(cur.year)[2:]}", length))
        cur = nxt

    month_labels = [m[1] for m in months]
    month_keys = [m[0] for m in months]
    matrix_cells = []  # [month_idx, source_idx, consistency_pct, active_days, total_val]
    source_labels = [get_capability(s).short_label for s in selected_sources]

    # The matrix already excludes future dates. Aggregate recorded days once
    # instead of building complete ISO date lists for every month and year.
    annual = {}
    active_days = set()
    for s_idx, src in enumerate(selected_sources):
        act_set = daily_matrix["active_sets"][src]
        active_days.update(act_set)
        annual[src] = Counter(d[:4] for d in act_set)
        monthly = Counter(d[:7] for d in act_set)
        totals = Counter()
        for day, amount in daily_matrix["source_days"][src].items():
            totals[day[:7]] += amount
        for m_idx, (month, _, n_d) in enumerate(months):
            act, tot = monthly[month], totals[month]
            pct = round(act / n_d * 100.0, 1)
            matrix_cells.append([m_idx, s_idx, pct, act, tot])

    # Yearly high-level rollup
    years_summary = []
    active_years = Counter(d[:4] for d in active_days)
    for y in range(max(MIN_YEAR, earliest.year), today.year + 1):
        ys = date(y, 1, 1)
        ye = min(date(y, 12, 31), today)
        elapsed = (ye - ys).days + 1
        any_act = active_years[str(y)]
        per_src = {s: annual[s][str(y)] for s in selected_sources}
        years_summary.append({
            "year": y,
            "elapsed_days": elapsed,
            "active_days": any_act,
            "consistency_pct": round(any_act / elapsed * 100.0, 1),
            "per_source_active_days": per_src,
        })

    return {
        "earliest_date": earliest.isoformat(),
        "month_keys": month_keys,
        "month_labels": month_labels,
        "sources": list(selected_sources),
        "source_labels": source_labels,
        "presence_matrix": matrix_cells,
        "years_summary": years_summary,
    }
