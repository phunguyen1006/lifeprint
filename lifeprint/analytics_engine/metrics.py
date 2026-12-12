"""KPI metrics, variability distributions (boxplot + histogram), temporal patterns, and personal records."""

import math
import statistics as py_stats
from datetime import date, timedelta

from .comparisons import _bucket_sparkline, compare_covered, fmt_minutes, safe_comparison
from .selectors import DateWindow, iter_dates
from .types import DAILY_METRIC_DEFS, MIN_YEAR, WEEKDAY_NAMES, get_capability, tracked_time_sources


def _percentile(sorted_vals: list[float], p: float) -> float:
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


def compute_streaks(active_days: set[str], min_day: str, max_day: str, today_str: str) -> dict:
    ordered = sorted(d for d in active_days if min_day <= d <= max_day)
    if not ordered:
        return {"current": 0, "longest": 0, "longest_start": None, "longest_end": None, "runs": []}
    runs = []
    run_start = prev = date.fromisoformat(ordered[0])
    for s in ordered[1:]:
        cur = date.fromisoformat(s)
        if (cur - prev).days == 1:
            prev = cur
        else:
            runs.append({
                "days": (prev - run_start).days + 1,
                "start": run_start.isoformat(),
                "end": prev.isoformat(),
            })
            run_start = prev = cur
    runs.append({
        "days": (prev - run_start).days + 1,
        "start": run_start.isoformat(),
        "end": prev.isoformat(),
    })
    best = max(runs, key=lambda r: (r["days"], r["end"]))

    current = 0
    anchor = date.fromisoformat(min(max_day, today_str))
    if anchor.isoformat() == today_str and anchor.isoformat() not in active_days:
        anchor -= timedelta(days=1)
    while anchor.isoformat() in active_days and anchor.isoformat() >= min_day:
        current += 1
        anchor -= timedelta(days=1)

    return {
        "current": current,
        "longest": best["days"],
        "longest_start": best["start"],
        "longest_end": best["end"],
        "runs": runs,
    }


def build_kpis(
    daily_matrix: dict,
    time_dist: dict,
    xp_analytics: dict | None,
    selected_sources: list[str],
    window: DateWindow,
) -> list[dict]:
    """
    Build unit-pure KPI metrics backed by real recorded data.
    Never sums incompatible units (e.g., words + chess games).
    """
    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []
    n_days = max(1, len(curr_dates))

    kpis = []

    def compare(current, previous, sources=selected_sources, *, metrics=()):
        return compare_covered(daily_matrix, sources, curr_dates, prev_dates, current, previous, metrics=metrics)

    # 1. Active Days
    curr_act_seq = [1 if any(d in daily_matrix["active_sets"][s] for s in selected_sources) else 0 for d in curr_dates]
    curr_active = sum(curr_act_seq)
    prev_active = (
        sum(1 for d in prev_dates if any(d in daily_matrix["active_sets"][s] for s in selected_sources))
        if prev_dates else None
    )
    kpis.append({
        "id": "active_days",
        "label": "Active Days",
        "value": curr_active,
        "formatted": f"{curr_active:,}",
        "unit": f"of {n_days:,}d ({round(curr_active / n_days * 100.0, 1)}%)",
        "comparison": compare(curr_active, prev_active),
        "sparkline": _bucket_sparkline(
            [sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s]) for d in curr_dates], 20
        ),
        "tooltip": "Calendar days in the selected range with at least one active selected source.",
    })

    # 2. Total Tracked Time (strictly duration-capable sources)
    dur_sources = tracked_time_sources(selected_sources)
    if dur_sources:
        def _day_mins(d_str: str) -> int:
            tot = 0
            for s in dur_sources:
                if s == "anki":
                    tot += int(daily_matrix["anki_minutes"].get(d_str) or 0)
                else:
                    tot += int(daily_matrix["source_days"][s].get(d_str, 0) or 0)
            return tot

        curr_min_seq = [_day_mins(d) for d in curr_dates]
        curr_mins = sum(curr_min_seq)
        prev_mins = sum(_day_mins(d) for d in prev_dates) if prev_dates else None
        time_comp = compare(curr_mins, prev_mins, dur_sources, metrics=("anki_minutes",) if "anki" in dur_sources else ())
        if time_comp["status"] == "new_from_zero":
            time_comp = {**time_comp, "formatted": f"+{fmt_minutes(curr_mins)} (from 0m)"}
        elif time_comp["status"] == "compared" and time_comp["delta"] is not None:
            d_val = int(time_comp["delta"])
            sign = "+" if d_val > 0 else ("−" if d_val < 0 else "")
            pct_s = "+" if (time_comp["delta_pct"] or 0) > 0 else ""
            time_comp = {
                **time_comp,
                "formatted": f"{sign}{fmt_minutes(abs(d_val))} ({pct_s}{time_comp['delta_pct']:.1f}%)",
            }
        kpis.append({
            "id": "tracked_time",
            "label": "Total Tracked Time",
            "value": curr_mins,
            "formatted": fmt_minutes(curr_mins),
            "unit": f"{round(curr_mins / n_days, 1)}m / day",
            "comparison": time_comp,
            "sparkline": _bucket_sparkline(curr_min_seq, 20),
            "tooltip": time_dist.get("note", "Sum of recorded durations from timed sources only."),
        })

    if "activitywatch" in selected_sources:
        days = daily_matrix["source_days"]["activitywatch"]
        recorded = [days[d] for d in curr_dates if d in days]
        previous = [days[d] for d in prev_dates if d in days]
        if recorded:
            total = sum(recorded)
            kpis.append({
                "id": "computer_time",
                "label": "Active Computer Time",
                "value": total,
                "formatted": fmt_minutes(total),
                "unit": f"{len(recorded)} recorded day{'s' if len(recorded) != 1 else ''}",
                "comparison": compare(total, sum(previous) if previous else None, ["activitywatch"]),
                "sparkline": _bucket_sparkline(recorded, 20),
                "tooltip": "ActivityWatch active minutes on this computer. Comparisons use minutes.",
            })

    # 3. Tasks Tracked (Super Productivity)
    if "super_productivity" in selected_sources and (
        "super_productivity" in daily_matrix["configured_sources"] or any(daily_matrix["sp_tasks"].values())
    ):
        t_seq = [int(daily_matrix["sp_tasks"].get(d) or 0) for d in curr_dates]
        has_known_tasks = any(daily_matrix["sp_tasks"].get(d) is not None for d in curr_dates) or not any(
            daily_matrix["source_days"]["super_productivity"].get(d, 0) > 0 for d in curr_dates
        )
        t_tot = sum(t_seq)
        p_tot = sum(int(daily_matrix["sp_tasks"].get(d) or 0) for d in prev_dates) if prev_dates else None
        kpis.append({
            "id": "tasks_tracked",
            "label": "Tasks Tracked",
            "value": t_tot,
            "formatted": f"{t_tot:,}" if has_known_tasks else "Unavailable",
            "unit": "task-days",
            "comparison": compare(t_tot, p_tot, ["super_productivity"], metrics=("super_productivity_tasks",)) if has_known_tasks else safe_comparison(0, None),
            "sparkline": _bucket_sparkline(t_seq, 20),
            "tooltip": "Distinct leaf tasks with positive logged time per day (counted at most once per task per day; not Tasks Completed).",
        })

    # 4. Anki Reviews
    if "anki" in selected_sources:
        a_seq = [int(daily_matrix["source_days"]["anki"].get(d, 0) or 0) for d in curr_dates]
        a_tot = sum(a_seq)
        pa_tot = sum(int(daily_matrix["source_days"]["anki"].get(d, 0) or 0) for d in prev_dates) if prev_dates else None
        kpis.append({
            "id": "anki_reviews",
            "label": "Anki Reviews",
            "value": a_tot,
            "formatted": f"{a_tot:,}",
            "unit": f"{round(a_tot / n_days, 1)} / day",
            "comparison": compare(a_tot, pa_tot, ["anki"]),
            "sparkline": _bucket_sparkline(a_seq, 20),
            "tooltip": "Total card review events recorded in Anki (respecting configured rollover hour).",
        })

    # 5. Chess Games
    if "chess" in selected_sources:
        c_seq = [int(daily_matrix["source_days"]["chess"].get(d, 0) or 0) for d in curr_dates]
        c_tot = sum(c_seq)
        pc_tot = sum(int(daily_matrix["source_days"]["chess"].get(d, 0) or 0) for d in prev_dates) if prev_dates else None
        kpis.append({
            "id": "chess_games",
            "label": "Chess Games",
            "value": c_tot,
            "formatted": f"{c_tot:,}",
            "unit": f"{round(c_tot / n_days, 2)} / day",
            "comparison": compare(c_tot, pc_tot, ["chess"]),
            "sparkline": _bucket_sparkline(c_seq, 20),
            "tooltip": "Finished games recorded from your active Chess.com or Lichess account.",
        })

    # 6. Journal Entries & 7. Words Written
    if "journal" in selected_sources:
        j_seq = [int(daily_matrix["source_days"]["journal"].get(d, 0) or 0) for d in curr_dates]
        j_words = sum(j_seq)
        j_entries = sum(1 for v in j_seq if v > 0)
        pj_words = sum(int(daily_matrix["source_days"]["journal"].get(d, 0) or 0) for d in prev_dates) if prev_dates else None
        pj_entries = sum(1 for d in prev_dates if int(daily_matrix["source_days"]["journal"].get(d, 0) or 0) > 0) if prev_dates else None
        kpis.append({
            "id": "journal_entries",
            "label": "Journal Entries",
            "value": j_entries,
            "formatted": f"{j_entries:,}",
            "unit": f"{round(j_words / j_entries):,}w avg" if j_entries > 0 else "0 entries",
            "comparison": compare(j_entries, pj_entries, ["journal"]),
            "sparkline": _bucket_sparkline([1 if v > 0 else 0 for v in j_seq], 20),
            "tooltip": "Daily notes in your Obsidian Journal Insights folder with positive word count.",
        })
        kpis.append({
            "id": "words_written",
            "label": "Words Written",
            "value": j_words,
            "formatted": f"{j_words:,}",
            "unit": f"{round(j_words / n_days, 1)} / day",
            "comparison": compare(j_words, pj_words, ["journal"]),
            "sparkline": _bucket_sparkline(j_seq, 20),
            "tooltip": "Total cleaned prose words counted across daily Obsidian journal notes.",
        })

    # 8. Average Daily Activity (unit-pure!)
    if len(selected_sources) == 1:
        only = selected_sources[0]
        cap = get_capability(only)
        seq = [int(daily_matrix["source_days"][only].get(d, 0) or 0) for d in curr_dates]
        avg_curr = round(sum(seq) / n_days, 2)
        avg_prev = (
            round(sum(int(daily_matrix["source_days"][only].get(d, 0) or 0) for d in prev_dates) / len(prev_dates), 2)
            if prev_dates else None
        )
        kpis.append({
            "id": "avg_daily_activity",
            "label": "Avg Daily Activity",
            "value": avg_curr,
            "formatted": f"{avg_curr:,.2f}",
            "unit": f"{cap.plural_unit} / day",
            "comparison": compare(avg_curr, avg_prev),
            "sparkline": _bucket_sparkline(seq, 20),
            "tooltip": f"Mean daily {cap.plural_unit} across all {n_days:,} calendar days in the selected window.",
        })
    else:
        breadth_seq = [sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s]) for d in curr_dates]
        avg_breadth = round(sum(breadth_seq) / n_days, 2)
        prev_breadth = (
            round(sum(sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s]) for d in prev_dates) / len(prev_dates), 2)
            if prev_dates else None
        )
        kpis.append({
            "id": "avg_daily_activity",
            "label": "Avg Daily Breadth",
            "value": avg_breadth,
            "formatted": f"{avg_breadth:.2f}",
            "unit": f"of {len(selected_sources)} sources / day",
            "comparison": compare(avg_breadth, prev_breadth),
            "sparkline": _bucket_sparkline(breadth_seq, 20),
            "tooltip": "Mean number of distinct selected activity sources active per calendar day (avoids adding incompatible units).",
        })

    # 9. Total XP (existing Lifeprint XP system)
    if xp_analytics:
        p_xp = xp_analytics["period_xp"]
        prev_xp = xp_analytics["prev_period_xp"]
        kpis.append({
            "id": "total_xp",
            "label": "Period XP",
            "value": p_xp,
            "formatted": f"{p_xp:,}",
            "unit": f"Lv. {xp_analytics['overall']['level']} ({xp_analytics['overall']['total_xp']:,} all-time)",
            "comparison": compare(p_xp, prev_xp, [src for src in selected_sources if src in daily_matrix["configured_sources"]]),
            "sparkline": xp_analytics["sparkline"],
            "tooltip": "Experience points earned during the selected range using Lifeprint's existing 5-branch + synergy XP formula.",
        })

    return kpis


def build_variability(
    daily_matrix: dict,
    selected_sources: list[str],
    dates: list[str],
) -> dict:
    """
    Compute statistical variability (Box Plot, Histogram, Median, IQR, P10/P25/P75/P90, Range)
    for active days of each available metric. Requires n >= 5 active observations.
    """
    metrics_out = {}
    for m in DAILY_METRIC_DEFS:
        if m["source"] not in selected_sources:
            continue
        raw = [daily_matrix["metric_value"](m["id"], d) for d in dates]
        known = [int(v) for v in raw if v is not None]
        active_vals = sorted(v for v in known if v > 0)
        n_active = len(active_vals)
        n_days = len(known)

        if n_active < 5:
            metrics_out[m["id"]] = {
                "id": m["id"],
                "source": m["source"],
                "label": m["label"],
                "unit": m["unit"],
                "plural_unit": m["plural_unit"],
                "sufficient": False,
                "n_active": n_active,
                "n_days": n_days,
                "reason": "Not enough data to calculate this metric (requires at least 5 active days in range).",
            }
            continue

        vmin = float(active_vals[0])
        vmax = float(active_vals[-1])
        p10 = round(_percentile(active_vals, 0.10), 2)
        q1 = round(_percentile(active_vals, 0.25), 2)
        med = round(_percentile(active_vals, 0.50), 2)
        q3 = round(_percentile(active_vals, 0.75), 2)
        p90 = round(_percentile(active_vals, 0.90), 2)
        iqr = round(q3 - q1, 2)
        mean_v = round(sum(active_vals) / n_active, 2)
        sd_v = round(py_stats.stdev(active_vals), 2) if n_active >= 2 else 0.0

        # Tukey 1.5 * IQR whiskers for clean boxplot + explicit outliers
        low_fence = q1 - 1.5 * iqr
        high_fence = q3 + 1.5 * iqr
        inliers = [v for v in active_vals if low_fence <= v <= high_fence]
        whisker_low = float(inliers[0]) if inliers else vmin
        whisker_high = float(inliers[-1]) if inliers else vmax
        outliers = [v for v in active_vals if v < whisker_low or v > whisker_high]

        # Sturges / Freedman-Diaconis inspired clean histogram bins (6..12 bins)
        if vmin == vmax:
            bins = [{"label": f"{int(vmin):,}", "min": vmin, "max": vmax, "count": n_active}]
        else:
            n_bins = min(10, max(5, int(round(1 + math.log2(n_active)))))
            span = vmax - vmin
            step = max(1, math.ceil(span / n_bins))
            bins = []
            b_start = int(vmin)
            while b_start <= int(vmax):
                b_end = b_start + step - 1
                cnt = sum(1 for v in active_vals if b_start <= v <= b_end)
                lbl = f"{b_start:,}" if step == 1 else f"{b_start:,}–{b_end:,}"
                bins.append({"label": lbl, "min": b_start, "max": b_end, "count": cnt})
                b_start += step

        metrics_out[m["id"]] = {
            "id": m["id"],
            "source": m["source"],
            "label": m["label"],
            "unit": m["unit"],
            "plural_unit": m["plural_unit"],
            "sufficient": True,
            "n_active": n_active,
            "n_days": n_days,
            "stats": {
                "min": vmin,
                "p10": p10,
                "q1": q1,
                "median": med,
                "mean": mean_v,
                "q3": q3,
                "p90": p90,
                "max": vmax,
                "iqr": iqr,
                "range": round(vmax - vmin, 2),
                "stdev": sd_v,
            },
            "boxplot": [whisker_low, q1, med, q3, whisker_high],
            "outliers": outliers[:24],
            "histogram": bins,
        }
    return metrics_out


def build_patterns(
    daily_matrix: dict,
    hourly_bundle: dict,
    selected_sources: list[str],
    dates: list[str],
) -> dict:
    """
    Build Temporal Patterns:
    - 7x24 Hourly Activity Heatmap (strictly true timestamped sources; honest empty state otherwise)
    - Day-of-Week Analysis (Average, Median, Weekday vs Weekend, Total Tracked Time by Weekday)
    """
    # Elapsed occurrences of each weekday Mon(0)..Sun(6) in selected dates
    wd_elapsed = [0] * 7
    wd_dates: list[list[str]] = [[] for _ in range(7)]
    for d_str in dates:
        wd = date.fromisoformat(d_str).weekday()
        wd_elapsed[wd] += 1
        wd_dates[wd].append(d_str)

    # Tracked duration per weekday across duration-capable selected sources
    dur_sources = tracked_time_sources(selected_sources)
    wd_tracked_minutes = [0] * 7
    for wd in range(7):
        for d_str in wd_dates[wd]:
            for s in dur_sources:
                if s == "anki":
                    wd_tracked_minutes[wd] += int(daily_matrix["anki_minutes"].get(d_str) or 0)
                else:
                    wd_tracked_minutes[wd] += int(daily_matrix["source_days"][s].get(d_str, 0) or 0)

    weekday_by_source = {}
    all_keys = ["combined", *selected_sources]
    for src in all_keys:
        cap = get_capability(src)
        rows = []
        weekday_vals_all = []
        weekend_vals_all = []
        for wd in range(7):
            if src == "combined":
                vals = [
                    sum(1 for s in selected_sources if d in daily_matrix["active_sets"][s])
                    for d in wd_dates[wd]
                ]
                act_cnt = sum(1 for v in vals if v > 0)
            else:
                vals = [int(daily_matrix["source_days"][src].get(d, 0) or 0) for d in wd_dates[wd]]
                act_cnt = sum(1 for d in wd_dates[wd] if d in daily_matrix["active_sets"][src])

            if wd < 5:
                weekday_vals_all.extend(vals)
            else:
                weekend_vals_all.extend(vals)

            tot = sum(vals)
            el = wd_elapsed[wd]
            avg_all = round(tot / el, 2) if el > 0 else 0.0
            med_all = round(float(py_stats.median(vals)), 2) if vals else 0.0
            pos_vals = [v for v in vals if v > 0]
            med_act = round(float(py_stats.median(pos_vals)), 2) if pos_vals else 0.0
            avg_act = round(tot / act_cnt, 2) if act_cnt > 0 else 0.0
            rows.append({
                "weekday": wd,
                "label": WEEKDAY_NAMES[wd],
                "total": tot,
                "active_days": act_cnt,
                "elapsed": el,
                "consistency_pct": round(act_cnt / el * 100.0, 1) if el > 0 else 0.0,
                "avg_calendar": avg_all,
                "avg_active": avg_act,
                "median_calendar": med_all,
                "median_active": med_act,
                "tracked_minutes": wd_tracked_minutes[wd],
            })

        wd_mean = round(sum(weekday_vals_all) / len(weekday_vals_all), 2) if weekday_vals_all else 0.0
        we_mean = round(sum(weekend_vals_all) / len(weekend_vals_all), 2) if weekend_vals_all else 0.0
        wd_med = round(float(py_stats.median(weekday_vals_all)), 2) if weekday_vals_all else 0.0
        we_med = round(float(py_stats.median(weekend_vals_all)), 2) if weekend_vals_all else 0.0

        weekday_by_source[src] = {
            "source": src,
            "label": "Active Sources / Day" if src == "combined" else cap.label,
            "unit": "source" if src == "combined" else cap.unit,
            "plural_unit": "sources" if src == "combined" else cap.plural_unit,
            "days": rows,
            "weekday_vs_weekend": {
                "weekday_mean": wd_mean,
                "weekend_mean": we_mean,
                "weekday_median": wd_med,
                "weekend_median": we_med,
                "weekday_days": len(weekday_vals_all),
                "weekend_days": len(weekend_vals_all),
            },
        }

    # Hourly capabilities & matrices
    hourly_sources = {}
    ts_selected = [s for s in selected_sources if get_capability(s).has_intraday_timestamps]
    all_matrix = [[0] * 24 for _ in range(7)]
    all_hourly = [0] * 24
    for s in ts_selected:
        m = hourly_bundle["punchcard"].get(s) or [[0] * 24 for _ in range(7)]
        for wd in range(7):
            for h in range(24):
                all_matrix[wd][h] += m[wd][h]
                all_hourly[h] += m[wd][h]

    hourly_sources["all_timestamped"] = {
        "key": "all_timestamped",
        "label": "All Timestamped",
        "supports_hourly": bool(ts_selected),
        "has_events": sum(all_hourly) > 0,
        "total_events": sum(all_hourly),
        "hourly": all_hourly,
        "matrix_7x24": all_matrix,
        "unit": "recorded event",
        "note": (
            "Aggregates intra-day timestamped events ("
            + (", ".join(get_capability(s).label for s in ts_selected) or "none selected")
            + ") in your local timezone. Date-only sources are never assigned artificial hours."
        ),
    }

    for s in selected_sources:
        cap = get_capability(s)
        h_arr = hourly_bundle["hourly"].get(s) or [0] * 24
        m_arr = hourly_bundle["punchcard"].get(s) or [[0] * 24 for _ in range(7)]
        tot_ev = sum(h_arr)
        # Note: Anki in summary fallback mode has supports_hourly=True by capability,
        # but if daily counts > 0 and timestamped events == 0, explain summary mode cleanly.
        s_range_tot = sum(int(daily_matrix["source_days"][s].get(d, 0) or 0) for d in dates)
        if not cap.has_intraday_timestamps:
            reason = "This source does not provide time-based data."
            detail = cap.timestamp_note
            supported = False
        elif tot_ev == 0 and s_range_tot > 0:
            reason = "This source does not provide time-based data for the synced summary stream."
            detail = "Records in this range were imported or synced as daily totals without intra-day timestamps."
            supported = False
        else:
            reason = ""
            detail = cap.timestamp_note
            supported = True

        hourly_sources[s] = {
            "key": s,
            "label": cap.label,
            "supports_hourly": supported,
            "has_events": tot_ev > 0,
            "total_events": tot_ev,
            "hourly": h_arr,
            "matrix_7x24": m_arr,
            "unit": cap.unit,
            "empty_title": reason or "No data available.",
            "note": detail,
        }

    return {
        "weekday": weekday_by_source,
        "tracked_minutes_by_weekday": [
            {"weekday": i, "label": WEEKDAY_NAMES[i], "minutes": wd_tracked_minutes[i], "formatted": fmt_minutes(wd_tracked_minutes[i])}
            for i in range(7)
        ],
        "hourly_sources": hourly_sources,
    }


def build_personal_records(
    daily_matrix: dict,
    selected_sources: list[str],
    window: DateWindow,
    today: date,
) -> dict:
    """
    Build Personal Records ledger for both All-Time History and Selected Period.
    Editorial minimalist context, zero celebratory pressure.
    """
    today_str = today.isoformat()
    range_start, range_end = window.start.isoformat(), window.end.isoformat()

    def _milestone_for(scope_min: str, scope_max: str) -> list[dict]:
        records = []

        def add_peak(rec_id: str, title: str, src: str, values_map: dict, fmt_fn, unit_txt: str):
            if src not in selected_sources and src != "combined":
                return
            candidates = [
                (d, int(v))
                for d, v in values_map.items()
                if v is not None and scope_min <= d <= scope_max and int(v) > 0
            ]
            if not candidates:
                return
            best_d, best_v = max(candidates, key=lambda item: (item[1], item[0]))
            med = float(py_stats.median([v for _, v in candidates]))
            ratio_txt = f"{best_v / med:.1f}× active-day median ({fmt_fn(int(round(med)))})" if med > 0 else ""
            records.append({
                "id": rec_id,
                "title": title,
                "source": src,
                "source_label": get_capability(src).label,
                "value": best_v,
                "formatted": fmt_fn(best_v),
                "unit": unit_txt,
                "date": best_d,
                "sample_days": len(candidates),
                "context": f"{ratio_txt} · {len(candidates):,} active days" if ratio_txt else f"{len(candidates):,} active days",
            })

        add_peak(
            "peak_anki_reviews",
            "Highest Daily Anki Reviews",
            "anki",
            daily_matrix["source_days"]["anki"],
            lambda v: f"{v:,} reviews",
            "reviews",
        )
        add_peak(
            "longest_journal",
            "Longest Journal Entry",
            "journal",
            daily_matrix["source_days"]["journal"],
            lambda v: f"{v:,} words",
            "words",
        )
        add_peak(
            "most_chess_games",
            "Most Chess Games in a Day",
            "chess",
            daily_matrix["source_days"]["chess"],
            lambda v: f"{v:,} games",
            "games",
        )
        add_peak("peak_computer_time", "Highest Daily Computer Time", "activitywatch",
                 daily_matrix["source_days"]["activitywatch"], fmt_minutes, "minutes")
        add_peak(
            "highest_focus_time",
            "Highest Recorded Focus Time",
            "super_productivity",
            daily_matrix["source_days"]["super_productivity"],
            fmt_minutes,
            "minutes",
        )
        add_peak(
            "most_tracked_tasks",
            "Most Tracked Tasks in a Day",
            "super_productivity",
            daily_matrix["sp_tasks"],
            lambda v: f"{v:,} tasks",
            "tasks",
        )
        add_peak(
            "longest_reading_day",
            "Highest Daily Reading Time",
            "readest",
            daily_matrix["source_days"]["readest"],
            fmt_minutes,
            "minutes",
        )
        add_peak(
            "most_github_commits",
            "Highest Daily GitHub Commits",
            "github",
            daily_matrix["source_days"]["github"],
            lambda v: f"{v:,} commits",
            "commits",
        )
        add_peak(
            "most_local_commits",
            "Highest Daily Local Git Commits",
            "local_git",
            daily_matrix["source_days"]["local_git"],
            lambda v: f"{v:,} commits",
            "commits",
        )

        # Longest recorded activity streak across selected sources
        any_active = {
            d
            for s in selected_sources
            for d in daily_matrix["active_sets"][s]
            if scope_min <= d <= scope_max
        }
        if any_active:
            st = compute_streaks(any_active, scope_min, scope_max, today_str)
            if st["longest"] > 0:
                records.append({
                    "id": "longest_overall_streak",
                    "title": "Longest Multi-Source Streak",
                    "source": "combined",
                    "source_label": "Selected Sources",
                    "value": st["longest"],
                    "formatted": f"{st['longest']:,} days",
                    "unit": "days",
                    "date": st["longest_end"],
                    "sample_days": len(any_active),
                    "context": f"{st['longest_start']} → {st['longest_end']} · current: {st['current']}d",
                })

        # Top individual source streak
        best_src_streak = None
        for s in selected_sources:
            st = compute_streaks(daily_matrix["active_sets"][s], scope_min, scope_max, today_str)
            if st["longest"] >= 2 and (best_src_streak is None or st["longest"] > best_src_streak["days"]):
                best_src_streak = {"source": s, **st, "days": st["longest"]}
        if best_src_streak:
            cap = get_capability(best_src_streak["source"])
            records.append({
                "id": "longest_single_source_streak",
                "title": f"Longest {cap.label} Streak",
                "source": best_src_streak["source"],
                "source_label": cap.label,
                "value": best_src_streak["days"],
                "formatted": f"{best_src_streak['days']:,} days",
                "unit": "days",
                "date": best_src_streak["longest_end"],
                "sample_days": best_src_streak["days"],
                "context": f"{best_src_streak['longest_start']} → {best_src_streak['longest_end']}",
            })

        return records

    return {
        "all_time": _milestone_for(f"{MIN_YEAR}-01-01", today_str),
        "period": _milestone_for(range_start, range_end),
    }
