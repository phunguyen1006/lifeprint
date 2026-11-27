"""Deterministic, evidence-backed statistical insights with strict sample-size guards."""

from .comparisons import fmt_minutes
from .selectors import DateWindow
from .types import WEEKDAY_FULL, get_capability


def build_descriptive_insights(
    daily_matrix: dict,
    patterns: dict,
    correlations: dict,
    time_dist: dict,
    overlap: dict,
    selected_sources: list[str],
    window: DateWindow,
) -> list[dict]:
    """
    Generate neutral, deterministic observations from actual recorded data.
    - No external LLM calls
    - No psychological, health, or personality claims
    - Suppressed automatically when sample size is too small
    """
    insights = []
    n_days = window.days

    # 1. Active coverage observation
    total_active = overlap.get("total_active_days", 0)
    if n_days >= 3 and total_active > 0:
        pct = round(total_active / n_days * 100.0, 1)
        multi = overlap.get("multi_source_days", 0)
        sub = (
            f"{multi:,} of those days ({overlap.get('multi_source_pct', 0.0):.0f}%) included 2 or more sources."
            if len(selected_sources) >= 2 and multi > 0
            else f"Spanning {window.start.isoformat()} to {window.end.isoformat()}."
        )
        insights.append({
            "id": "coverage",
            "icon": "calendar",
            "text": f"You recorded {total_active:,} active day{'s' if total_active != 1 else ''} ({pct:.1f}% of {n_days:,} days) during this period.",
            "meta": sub,
        })

    # 2. Weekend vs Weekday tendency (e.g. Journal length or reading/focus rhythm)
    if n_days >= 14:
        for src in ("journal", "anki", "chess", "super_productivity", "readest"):
            if src not in selected_sources:
                continue
            wd_block = patterns["weekday"].get(src)
            if not wd_block:
                continue
            wvw = wd_block["weekday_vs_weekend"]
            act_total = sum(r["active_days"] for r in wd_block["days"])
            if act_total < 8:
                continue
            wd_m = wvw["weekday_mean"]
            we_m = wvw["weekend_mean"]
            cap = get_capability(src)
            if wd_m > 0 and we_m >= wd_m * 1.28:
                ratio = we_m / wd_m
                insights.append({
                    "id": f"weekend_higher_{src}",
                    "icon": "trend",
                    "text": f"{cap.label} volume averages {ratio:.1f}× higher on weekends ({we_m:,.1f} vs {wd_m:,.1f} {cap.plural_unit}/day on weekdays).",
                    "meta": f"Based on {wvw['weekday_days']} weekdays and {wvw['weekend_days']} weekend days.",
                })
                break
            if we_m > 0 and wd_m >= we_m * 1.28:
                ratio = wd_m / we_m
                insights.append({
                    "id": f"weekday_higher_{src}",
                    "icon": "trend",
                    "text": f"{cap.label} activity concentrates on weekdays ({ratio:.1f}× weekend daily average: {wd_m:,.1f} vs {we_m:,.1f} {cap.plural_unit}/day).",
                    "meta": f"Based on {wvw['weekday_days']} weekdays and {wvw['weekend_days']} weekend days.",
                })
                break

    # 3. Peak day-of-week pattern for a high-sample source
    if n_days >= 14:
        for src in ("anki", "chess", "journal", "super_productivity", "github"):
            if src not in selected_sources:
                continue
            wd_block = patterns["weekday"].get(src)
            if not wd_block:
                continue
            days_rows = wd_block["days"]
            act_total = sum(r["active_days"] for r in days_rows)
            if act_total < 10:
                continue
            overall_avg = sum(r["avg_calendar"] for r in days_rows) / 7.0
            best_row = max(days_rows, key=lambda r: r["avg_calendar"])
            if overall_avg > 0 and best_row["elapsed"] >= 2 and best_row["avg_calendar"] >= overall_avg * 1.25:
                cap = get_capability(src)
                insights.append({
                    "id": f"peak_weekday_{src}",
                    "icon": "layers",
                    "text": f"{WEEKDAY_FULL[best_row['weekday']]} has the highest average {cap.label} output ({best_row['avg_calendar']:,.1f} {cap.plural_unit}/day, {best_row['consistency_pct']:.0f}% active).",
                    "meta": f"Observed across {best_row['elapsed']} {WEEKDAY_FULL[best_row['weekday']]}s in range.",
                })
                break

    # 4. Cross-activity correlation observation (strictly statistical phrasing, n >= 14, |rho| >= 0.30)
    for pair in correlations.get("notable_pairs", []):
        rho = pair["spearman"]
        if pair["n"] >= 14 and abs(rho) >= 0.30 and pair["both_active"] >= 5:
            strength = "moderate" if abs(rho) < 0.60 else "strong"
            direction = "positive" if rho > 0 else "negative"
            sign = "+" if rho > 0 else ""
            insights.append({
                "id": "notable_correlation",
                "icon": "insight",
                "text": f"{pair['metric_a']} and {pair['metric_b']} show a {strength} {direction} rank correlation (ρ = {sign}{rho:.2f}).",
                "meta": f"Sample size n = {pair['n']} days ({pair['both_active']} days with both active); statistical association only.",
            })
            break

    # 5. Recorded duration mix observation
    if time_dist.get("total_minutes", 0) >= 60:
        top_entry = time_dist["entries"][0]
        insights.append({
            "id": "duration_summary",
            "icon": "clock",
            "text": f"Recorded timers total {time_dist['total_formatted']}, with {top_entry['label']} accounting for {fmt_minutes(top_entry['minutes'])} ({top_entry['share_pct']:.0f}%).",
            "meta": "Computed strictly from sources with native duration telemetry.",
        })

    return insights[:6]
