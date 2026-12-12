"""Cross-activity correlations (Pearson & Spearman), scatter explorer datasets, and daily overlap."""

from collections import Counter
import math

from .types import DAILY_METRIC_DEFS, get_capability

MIN_CORR_SAMPLE = 7


def _average_ranks(values: list[float]) -> list[float]:
    """Assign 1-based average ranks for ties (required for exact Spearman's rho)."""
    n = len(values)
    indexed = sorted(enumerate(values), key=lambda item: item[1])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and indexed[j + 1][1] == indexed[i][1]:
            j += 1
        avg_rank = (i + j + 2) / 2.0
        for k in range(i, j + 1):
            ranks[indexed[k][0]] = avg_rank
        i = j + 1
    return ranks


def pearson_r(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < MIN_CORR_SAMPLE or len(ys) != n:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    dx = [x - mx for x in xs]
    dy = [y - my for y in ys]
    vx = sum(a * a for a in dx)
    vy = sum(b * b for b in dy)
    if vx <= 1e-12 or vy <= 1e-12:
        return None
    cov = sum(a * b for a, b in zip(dx, dy))
    r = cov / math.sqrt(vx * vy)
    return round(max(-1.0, min(1.0, r)), 3)


def spearman_rho(xs: list[float], ys: list[float]) -> float | None:
    if len(xs) < MIN_CORR_SAMPLE or len(ys) != len(xs):
        return None
    return pearson_r(_average_ranks(xs), _average_ranks(ys))


def _classify_r(r: float | None) -> str:
    if r is None:
        return "insufficient"
    if r >= 0.15:
        return "positive"
    if r <= -0.15:
        return "negative"
    return "neutral"


def _strength_label(r: float | None) -> str:
    if r is None:
        return "Insufficient data / zero variance"
    ar = abs(r)
    dir_txt = "positive" if r > 0 else ("negative" if r < 0 else "zero")
    if ar < 0.15:
        return "Negligible / neutral association"
    if ar < 0.35:
        return f"Weak {dir_txt} association"
    if ar < 0.60:
        return f"Moderate {dir_txt} association"
    return f"Strong {dir_txt} association"


def build_correlations_and_scatter(
    daily_matrix: dict,
    selected_sources: list[str],
    dates: list[str],
) -> dict:
    """
    Compute Spearman & Pearson correlation matrices across active daily metrics,
    plus aligned daily vectors so the Scatter Plot Explorer can plot any (X, Y) metric pair cleanly.
    """
    # Include only metrics whose source is selected AND has at least 2 positive days in range
    eligible_metrics = []
    metric_vectors: dict[str, dict[str, int | None]] = {}

    for m in DAILY_METRIC_DEFS:
        if m["source"] not in selected_sources:
            continue
        vec = {d: daily_matrix["observed_metric"](m["id"], d) for d in dates}
        pos_days = sum(1 for v in vec.values() if v is not None and v > 0)
        if pos_days >= 2:
            eligible_metrics.append({
                "id": m["id"],
                "source": m["source"],
                "label": m["label"],
                "short_label": m["short_label"],
                "unit": m["unit"],
                "plural_unit": m["plural_unit"],
                "active_days": pos_days,
            })
            metric_vectors[m["id"]] = vec

    k = len(eligible_metrics)
    spearman_cells = []
    pearson_cells = []
    notable_pairs = []
    paired_sample_exists = False

    for i in range(k):
        mi = eligible_metrics[i]
        vi = metric_vectors[mi["id"]]
        for j in range(k):
            mj = eligible_metrics[j]
            vj = metric_vectors[mj["id"]]

            paired_x = []
            paired_y = []
            both_active = 0
            for d in dates:
                xv = vi.get(d)
                yv = vj.get(d)
                if xv is None or yv is None:
                    continue
                paired_x.append(float(xv))
                paired_y.append(float(yv))
                if xv > 0 and yv > 0:
                    both_active += 1

            n_obs = len(paired_x)
            if i < j and n_obs >= MIN_CORR_SAMPLE:
                paired_sample_exists = True
            if i == j:
                sp_r = 1.0 if n_obs >= MIN_CORR_SAMPLE else None
                pe_r = 1.0 if n_obs >= MIN_CORR_SAMPLE else None
            else:
                sp_r = spearman_rho(paired_x, paired_y)
                pe_r = pearson_r(paired_x, paired_y)

            spearman_cells.append({
                "x": j,
                "y": i,
                "x_id": mj["id"],
                "y_id": mi["id"],
                "r": sp_r,
                "n": n_obs,
                "both_active": both_active,
                "direction": "identity" if i == j else _classify_r(sp_r),
                "interpretation": "Identity (same metric)" if i == j else _strength_label(sp_r),
            })
            pearson_cells.append({
                "x": j,
                "y": i,
                "x_id": mj["id"],
                "y_id": mi["id"],
                "r": pe_r,
                "n": n_obs,
                "both_active": both_active,
                "direction": "identity" if i == j else _classify_r(pe_r),
                "interpretation": "Identity (same metric)" if i == j else _strength_label(pe_r),
            })

            if i < j and sp_r is not None and mi["source"] != mj["source"]:
                notable_pairs.append({
                    "metric_a": mi["label"],
                    "metric_b": mj["label"],
                    "id_a": mi["id"],
                    "id_b": mj["id"],
                    "spearman": sp_r,
                    "pearson": pe_r,
                    "n": n_obs,
                    "both_active": both_active,
                    "interpretation": _strength_label(sp_r),
                })

    notable_pairs.sort(key=lambda p: (-abs(p["spearman"]), -p["n"]))

    # Compact aligned daily table for client-side Scatter Plot Explorer
    scatter_series = {
        m["id"]: [metric_vectors[m["id"]].get(d) for d in dates]
        for m in eligible_metrics
    }

    return {
        "sufficient": paired_sample_exists,
        "min_sample": MIN_CORR_SAMPLE,
        "dates": dates,
        "metrics": eligible_metrics,
        "spearman": spearman_cells,
        "pearson": pearson_cells,
        "notable_pairs": notable_pairs[:8],
        "scatter_vectors": scatter_series,
        "methodology_note": (
            f"Computed across jointly recorded days in the selected window (minimum n = {MIN_CORR_SAMPLE} paired days "
            "with non-zero variance). Spearman rank correlation (ρ) is robust to skewed daily counts; "
            "Pearson (r) measures linear co-movement. Correlation never implies causation."
        ),
    }


def build_activity_overlap(
    daily_matrix: dict,
    selected_sources: list[str],
    dates: list[str],
) -> dict:
    """
    Compute cross-source co-occurrence matrix P(Column active | Row active)
    and UpSet-style daily multi-habit combination frequencies.
    """
    active_in_range = {
        s: {d for d in dates if d in daily_matrix["active_sets"][s]}
        for s in selected_sources
    }
    present_sources = [s for s in selected_sources if len(active_in_range[s]) > 0]
    labels = [get_capability(s).short_label for s in present_sources]
    full_labels = [get_capability(s).label for s in present_sources]

    matrix = []
    for r_idx, r_src in enumerate(present_sources):
        r_set = active_in_range[r_src]
        for c_idx, c_src in enumerate(present_sources):
            c_set = active_in_range[c_src]
            shared = len(r_set & c_set)
            pct = round(shared / len(r_set) * 100.0, 1) if r_set else 0.0
            matrix.append({
                "x": c_idx,
                "y": r_idx,
                "row_source": r_src,
                "col_source": c_src,
                "row_days": len(r_set),
                "shared": shared,
                "pct": pct,
            })

    # UpSet-style daily combination signature frequencies
    combo_counter: Counter[tuple[str, ...]] = Counter()
    for d in dates:
        combo = tuple(s for s in present_sources if d in active_in_range[s])
        if combo:
            combo_counter[combo] += 1

    total_active_days = sum(combo_counter.values())
    combinations = []
    for combo, cnt in combo_counter.most_common(8):
        combinations.append({
            "sources": list(combo),
            "labels": [get_capability(s).short_label for s in combo],
            "title": " + ".join(get_capability(s).short_label for s in combo),
            "size": len(combo),
            "days": cnt,
            "share_of_active_pct": round(cnt / total_active_days * 100.0, 1) if total_active_days > 0 else 0.0,
        })

    multi_source_days = sum(cnt for combo, cnt in combo_counter.items() if len(combo) >= 2)

    return {
        "sources": present_sources,
        "labels": labels,
        "full_labels": full_labels,
        "matrix": matrix,
        "combinations": combinations,
        "total_active_days": total_active_days,
        "multi_source_days": multi_source_days,
        "multi_source_pct": round(multi_source_days / total_active_days * 100.0, 1) if total_active_days > 0 else 0.0,
    }
