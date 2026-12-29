"""Neutral period comparisons, duration-pure time distribution, and comparison tables."""

from datetime import date, timedelta

from .selectors import DateWindow, iter_dates
from .types import get_capability, tracked_time_sources


def fmt_minutes(minutes: int | float | None) -> str:
    if minutes is None:
        return "Unavailable"
    m = max(0, int(round(minutes)))
    if m < 60:
        return f"{m}m"
    h, rem = divmod(m, 60)
    return f"{h:,}h {rem:02d}m" if rem else f"{h:,}h"


def safe_comparison(current: float | int, previous: float | int | None) -> dict:
    """Compute neutral period-over-period delta without dividing by zero or fabricating +100%."""
    if previous is None:
        return {
            "current": current,
            "previous": None,
            "delta": None,
            "delta_pct": None,
            "status": "unavailable",
            "formatted": "No prior window",
        }
    delta = current - previous
    if isinstance(current, float) or isinstance(previous, float):
        delta = round(delta, 2)
    if previous == 0:
        if current == 0:
            return {
                "current": current,
                "previous": 0,
                "delta": 0,
                "delta_pct": 0.0,
                "status": "unchanged",
                "formatted": "0 (0%)",
            }
        sign = "+" if delta > 0 else ""
        val_txt = f"{delta:,.1f}" if isinstance(delta, float) and not delta.is_integer() else f"{int(delta):,}"
        return {
            "current": current,
            "previous": 0,
            "delta": delta,
            "delta_pct": None,
            "status": "new_from_zero",
            "formatted": f"{sign}{val_txt} (from 0)",
        }
    pct = round((current - previous) / previous * 100.0, 1)
    sign = "+" if delta > 0 else ""
    pct_sign = "+" if pct > 0 else ""
    val_txt = f"{delta:,.1f}" if isinstance(delta, float) and not delta.is_integer() else f"{int(delta):,}"
    return {
        "current": current,
        "previous": previous,
        "delta": delta,
        "delta_pct": pct,
        "status": "compared",
        "formatted": f"{sign}{val_txt} ({pct_sign}{pct:.1f}%)",
    }


def compare_covered(matrix, sources, curr_dates, prev_dates, current, previous, *, metrics=()):
    comp = safe_comparison(current, previous)
    if not prev_dates:
        return comp

    recorded = matrix["recorded"]

    def covered(day):
        for src in sources:
            if not recorded(src, day):
                return False
        for metric in metrics:
            if matrix["observed_metric"](metric, day) is None:
                return False
        return True

    curr_observed = sum(map(covered, curr_dates))
    prev_observed = sum(map(covered, prev_dates))
    return _with_coverage(comp, curr_observed, prev_observed, len(curr_dates), len(prev_dates))


def _with_coverage(comp, curr_observed, prev_observed, current_days, previous_days):
    if curr_observed != current_days or prev_observed != previous_days:
        comp = {
            **safe_comparison(comp["current"], None),
            "status": "insufficient_coverage",
            "formatted": f"Coverage {curr_observed}/{current_days}d · prior {prev_observed}/{previous_days}d",
        }
    return {**comp, "current_recorded_days": curr_observed, "previous_recorded_days": prev_observed}


def _bucket_sparkline(values: list[int | float], max_points: int = 24) -> list[float]:
    if not values:
        return []
    n = len(values)
    if n <= max_points:
        return [round(float(v), 2) for v in values]
    step = n / max_points
    out = []
    for i in range(max_points):
        lo = int(round(i * step))
        hi = max(lo + 1, int(round((i + 1) * step)))
        chunk = values[lo:hi]
        out.append(round(sum(chunk) / len(chunk), 2) if chunk else 0.0)
    return out


def build_time_distribution(
    daily_matrix: dict,
    selected_sources: list[str],
    dates: list[str],
    source_details: dict | None = None,
) -> dict:
    """
    Aggregate ONLY sources with genuine recorded duration (minutes).
    Never estimate duration from journal words, chess games, or untimed Anki summaries.
    """
    duration_sources = tracked_time_sources(selected_sources)
    excluded_sources = [get_capability(s).label for s in selected_sources if not get_capability(s).has_duration]

    entries = []
    overlap_days = 0
    extreme_overlap_days = 0

    for d in dates:
        active_timers = 0
        day_sum = 0
        for s in duration_sources:
            if s == "anki":
                m = daily_matrix["anki_minutes"].get(d)
                if m is not None and m > 0:
                    active_timers += 1
                    day_sum += m
            elif s == "super_productivity":
                m = daily_matrix["source_days"]["super_productivity"].get(d, 0)
                if m > 0:
                    active_timers += 1
                    day_sum += m
            elif s == "readest":
                m = daily_matrix["source_days"]["readest"].get(d, 0)
                if m > 0:
                    active_timers += 1
                    day_sum += m
        if active_timers >= 2:
            overlap_days += 1
        if day_sum > 1440:
            extreme_overlap_days += 1

    for s in duration_sources:
        cap = get_capability(s)
        if s == "anki":
            known_vals = [daily_matrix["anki_minutes"].get(d) for d in dates]
            valid = [v for v in known_vals if v is not None]
            has_any_anki_reviews = sum(daily_matrix["source_days"]["anki"].get(d, 0) for d in dates) > 0
            if not valid and has_any_anki_reviews:
                entries.append({
                    "source": s,
                    "label": cap.label,
                    "minutes": 0,
                    "formatted": "Unavailable",
                    "active_days": 0,
                    "share_pct": 0.0,
                    "status": "summary_without_duration",
                    "note": "Synced Anki summary lacks per-card elapsed_ms duration.",
                    "children": [],
                })
                continue
            mins = sum(v for v in valid if v > 0)
            act = sum(1 for v in valid if v > 0)
            children = []
            if source_details and source_details.get("anki", {}).get("top_decks") and mins > 0:
                decks = source_details["anki"]["top_decks"]
                rev_sum = sum(x["count"] for x in decks) or 1
                for dk in decks[:6]:
                    est = int(round(mins * (dk["count"] / rev_sum)))
                    if est > 0:
                        children.append({"name": dk["name"], "value": est})
            entries.append({
                "source": s,
                "label": cap.label,
                "minutes": mins,
                "formatted": fmt_minutes(mins),
                "active_days": act,
                "share_pct": 0.0,
                "status": "ok",
                "note": cap.duration_note,
                "children": children,
            })
        else:
            vals = [daily_matrix["source_days"][s].get(d, 0) for d in dates]
            mins = sum(v for v in vals if v > 0)
            act = sum(1 for v in vals if v > 0)
            children = []
            if s == "readest" and source_details and source_details.get("readest", {}).get("top_books"):
                for b in source_details["readest"]["top_books"][:6]:
                    if b["minutes"] > 0:
                        children.append({"name": b["title"], "value": b["minutes"]})
            entries.append({
                "source": s,
                "label": cap.label,
                "minutes": mins,
                "formatted": fmt_minutes(mins),
                "active_days": act,
                "share_pct": 0.0,
                "status": "ok",
                "note": cap.duration_note,
                "children": children,
            })

    total_minutes = sum(e["minutes"] for e in entries)
    for e in entries:
        e["share_pct"] = round(e["minutes"] / total_minutes * 100.0, 1) if total_minutes > 0 else 0.0

    entries.sort(key=lambda x: (-x["minutes"], x["label"]))

    overlap_note = (
        "Only sources with recorded duration telemetry (Super Productivity, Anki review timers, Readest) "
        "are included. Non-timed sources (" + (", ".join(excluded_sources) if excluded_sources else "none") + ") "
        "are never estimated."
    )
    if overlap_days > 0:
        overlap_note += (
            f" {overlap_days} day(s) have multiple duration sources active; if you also track Anki or reading "
            "inside Super Productivity tasks, each source's own timer is shown without cross-source subtraction."
        )
    if "activitywatch" in selected_sources:
        overlap_note += " ActivityWatch computer time is shown separately because activity timers can run during it."

    return {
        "has_duration_sources": bool(duration_sources),
        "total_minutes": total_minutes,
        "total_formatted": fmt_minutes(total_minutes),
        "overlap_days": overlap_days,
        "extreme_overlap_days": extreme_overlap_days,
        "entries": entries,
        "excluded_sources": excluded_sources,
        "note": overlap_note,
    }


def build_activity_comparison_table(
    daily_matrix: dict,
    selected_sources: list[str],
    window: DateWindow,
) -> list[dict]:
    """Build compact, unit-accurate rows for the sortable Activity Comparison Table."""
    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []
    n_days = max(1, len(curr_dates))

    rows = []
    for src in selected_sources:
        cap = get_capability(src)
        s_days = daily_matrix["source_days"][src]
        s_active = daily_matrix["active_sets"][src]

        daily_seq = [int(s_days.get(d, 0) or 0) for d in curr_dates]
        total = sum(daily_seq)
        active_days = sum(1 for d in curr_dates if d in s_active)
        daily_avg = round(total / n_days, 2)
        active_avg = round(total / active_days, 1) if active_days > 0 else 0.0
        consistency_pct = round(active_days / n_days * 100.0, 1)

        prev_total = sum(int(s_days.get(d, 0) or 0) for d in prev_dates) if prev_dates else None
        comp = compare_covered(daily_matrix, [src], curr_dates, prev_dates, total, prev_total)

        unit_lbl = cap.unit if total == 1 else cap.plural_unit
        if cap.unit == "minute":
            total_display = f"{fmt_minutes(total)} ({total:,} min)" if total >= 60 else f"{total:,} {unit_lbl}"
        else:
            total_display = f"{total:,} {unit_lbl}"

        extra_meta = None
        if src == "anki":
            m_vals = [daily_matrix["anki_minutes"].get(d) for d in curr_dates]
            valid_m = [v for v in m_vals if v is not None]
            if valid_m:
                extra_meta = f"{fmt_minutes(sum(valid_m))} timed"
        elif src == "super_productivity":
            t_vals = [daily_matrix["sp_tasks"].get(d) for d in curr_dates]
            valid_t = [v for v in t_vals if v is not None]
            if valid_t:
                extra_meta = f"{sum(valid_t):,} task-days"

        rows.append({
            "source": src,
            "label": cap.label,
            "short_label": cap.short_label,
            "unit": cap.unit,
            "plural_unit": cap.plural_unit,
            "total": total,
            "total_display": total_display,
            "extra_meta": extra_meta,
            "daily_avg": daily_avg,
            "active_avg": active_avg,
            "active_days": active_days,
            "period_days": n_days,
            "consistency_pct": consistency_pct,
            "prev_total": prev_total,
            "comparison": comp,
            "sparkline": _bucket_sparkline(daily_seq, 24),
        })
    return rows


def _quarter_bounds(d: date) -> tuple[date, date]:
    q_idx = (d.month - 1) // 3
    q_month = q_idx * 3 + 1
    start = date(d.year, q_month, 1)
    return start, d


def _prev_quarter_same_span(q_start: date, span_days: int) -> tuple[date, date]:
    if q_start.month == 1:
        p_start = date(q_start.year - 1, 10, 1)
        p_max = date(q_start.year - 1, 12, 31)
    else:
        p_month = q_start.month - 3
        p_start = date(q_start.year, p_month, 1)
        p_max = q_start - timedelta(days=1)
    p_end = min(p_max, p_start + timedelta(days=max(0, span_days - 1)))
    return p_start, p_end


def build_period_comparisons(
    daily_matrix: dict,
    selected_sources: list[str],
    anchor: date,
) -> dict:
    """
    Build comparable Equal-Span Period Comparisons:
    - Week vs Previous Week (ISO week-to-date or last 7d vs prior 7d)
    - Month vs Previous Month (same day-of-month span)
    - Quarter vs Previous Quarter (same elapsed day span)
    - Year vs Previous Year (YTD vs prior YTD)
    """
    # 1. Week (7-day rolling ending at anchor vs prior 7 days)
    w_end = anchor
    w_start = anchor - timedelta(days=6)
    pw_end = w_start - timedelta(days=1)
    pw_start = pw_end - timedelta(days=6)

    # 2. Month-to-date vs Previous Month same elapsed days
    m_start = date(anchor.year, anchor.month, 1)
    m_end = anchor
    m_span = (m_end - m_start).days + 1
    pm_last = m_start - timedelta(days=1)
    pm_start = date(pm_last.year, pm_last.month, 1)
    pm_end = min(pm_last, pm_start + timedelta(days=m_span - 1))

    # 3. Quarter-to-date vs Previous Quarter same elapsed days
    q_start, q_end = _quarter_bounds(anchor)
    q_span = (q_end - q_start).days + 1
    pq_start, pq_end = _prev_quarter_same_span(q_start, q_span)

    # 4. Year-to-date vs Previous Year same elapsed days
    y_start = date(anchor.year, 1, 1)
    y_end = anchor
    y_span = (y_end - y_start).days + 1
    py_start = date(anchor.year - 1, 1, 1)
    py_end = min(date(anchor.year - 1, 12, 31), py_start + timedelta(days=y_span - 1))

    specs = {
        "week": ("Last 7 Days vs Prior 7 Days", w_start, w_end, pw_start, pw_end),
        "month": (
            f"{m_start.strftime('%b %Y')} ({m_span}d) vs {pm_start.strftime('%b %Y')}",
            m_start, m_end, pm_start, pm_end,
        ),
        "quarter": (
            f"Q{(q_start.month - 1)//3 + 1} {q_start.year} ({q_span}d) vs Q{(pq_start.month - 1)//3 + 1} {pq_start.year}",
            q_start, q_end, pq_start, pq_end,
        ),
        "year": (
            f"{anchor.year} YTD ({y_span}d) vs {anchor.year - 1} YTD",
            y_start, y_end, py_start, py_end,
        ),
    }

    result = {}
    for key, (title, cs, ce, ps, pe) in specs.items():
        c_dates = iter_dates(cs, ce)
        p_dates = iter_dates(ps, pe)
        items = []
        for src in selected_sources:
            cap = get_capability(src)
            s_days = daily_matrix["source_days"][src]
            s_act = daily_matrix["active_sets"][src]
            curr_val = sum(int(s_days.get(d, 0) or 0) for d in c_dates)
            prev_val = sum(int(s_days.get(d, 0) or 0) for d in p_dates)
            curr_act = sum(1 for d in c_dates if d in s_act)
            prev_act = sum(1 for d in p_dates if d in s_act)
            # Values and active days have exactly the same observation window.
            coverage = (sum(daily_matrix["recorded"](src, d) for d in c_dates),
                        sum(daily_matrix["recorded"](src, d) for d in p_dates), len(c_dates), len(p_dates))
            items.append({
                "source": src,
                "label": cap.label,
                "short_label": cap.short_label,
                "unit": cap.unit,
                "plural_unit": cap.plural_unit,
                "current": curr_val,
                "previous": prev_val,
                "current_active_days": curr_act,
                "previous_active_days": prev_act,
                "comparison": _with_coverage(safe_comparison(curr_val, prev_val), *coverage),
                "active_comparison": _with_coverage(safe_comparison(curr_act, prev_act), *coverage),
            })
        # Also include unified Active Days comparison across selected sources
        c_any = sum(1 for d in c_dates if any(d in daily_matrix["active_sets"][s] for s in selected_sources))
        p_any = sum(1 for d in p_dates if any(d in daily_matrix["active_sets"][s] for s in selected_sources))
        result[key] = {
            "key": key,
            "title": title,
            "current_range": f"{cs.isoformat()} → {ce.isoformat()}",
            "previous_range": f"{ps.isoformat()} → {pe.isoformat()}",
            "active_days": compare_covered(daily_matrix, selected_sources, c_dates, p_dates, c_any, p_any),
            "items": items,
        }
    return result
