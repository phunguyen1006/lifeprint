"""Global date range resolution, equal-length previous-period windows, and source filters."""

from dataclasses import dataclass
from datetime import date, timedelta

from ..config import SOURCES
from .types import MIN_YEAR

PRESET_KEYS = ("7d", "30d", "90d", "1y", "all", "custom", "year")


def clamp_year(year, current_year):
    max_y = max(MIN_YEAR, int(current_year or MIN_YEAR))
    try:
        y = int(year or 0)
    except (TypeError, ValueError):
        y = 0
    return max(MIN_YEAR, min(max_y, y)) if y > 0 else max_y


def _parse_iso_date(val) -> date | None:
    if not isinstance(val, str) or len(val) != 10:
        return None
    try:
        d = date.fromisoformat(val)
        return d if d.isoformat() == val else None
    except ValueError:
        return None


@dataclass(frozen=True)
class DateWindow:
    preset: str
    label: str
    start: date
    end: date
    days: int
    prev_start: date | None
    prev_end: date | None
    prev_label: str | None
    year_context: int

    def to_dict(self) -> dict:
        return {
            "preset": self.preset,
            "label": self.label,
            "start": self.start.isoformat(),
            "end": self.end.isoformat(),
            "days": self.days,
            "prev_start": self.prev_start.isoformat() if self.prev_start else None,
            "prev_end": self.prev_end.isoformat() if self.prev_end else None,
            "prev_label": self.prev_label,
            "year_context": self.year_context,
        }


def resolve_selected_sources(raw_sources, visible_prefs: dict | None = None) -> list[str]:
    """Normalize selected activity sources while preserving canonical order."""
    if raw_sources:
        if isinstance(raw_sources, str):
            items = [s.strip() for s in raw_sources.split(",") if s.strip()]
        else:
            items = [str(s).strip() for s in raw_sources if s]
        chosen = [s for s in SOURCES if s in items]
        if chosen:
            return chosen
    if visible_prefs:
        vis = [s for s in SOURCES if visible_prefs.get(s, s != "local_git")]
        if vis:
            return vis
    return [s for s in SOURCES if s != "local_git"]


def earliest_recorded_date(sources_data: dict, selected_sources: list[str], today: date) -> date:
    earliest = None
    floor = date(MIN_YEAR, 1, 1)
    for src in selected_sources:
        days_map = (sources_data.get(src) or {}).get("days") or {}
        for d_str, val in days_map.items():
            if int(val or 0) <= 0 and src != "activitywatch":
                continue
            d = _parse_iso_date(d_str)
            if d and d <= today:
                if earliest is None or d < earliest:
                    earliest = d
        if src == "anki":
            for d_str, val in ((sources_data.get("anki") or {}).get("study_minutes") or {}).items():
                if (val or 0) > 0:
                    d = _parse_iso_date(d_str)
                    if d and d <= today and (earliest is None or d < earliest):
                        earliest = d
        elif src == "super_productivity":
            for d_str, val in ((sources_data.get("super_productivity") or {}).get("task_counts") or {}).items():
                if (val or 0) > 0:
                    d = _parse_iso_date(d_str)
                    if d and d <= today and (earliest is None or d < earliest):
                        earliest = d
    if earliest is None:
        return max(floor, date(today.year, 1, 1))
    return max(date(1970, 1, 1), earliest)


def resolve_date_window(
    today: date,
    preset: str = "30d",
    *,
    year: int = 0,
    start_str: str | None = None,
    end_str: str | None = None,
    latest_plan: date | None = None,
    sources_data: dict | None = None,
    selected_sources: list[str] | None = None,
) -> DateWindow:
    """Resolve global date filter and equal-length preceding comparison window."""
    p = (preset or "").strip().lower()
    if year and not preset:
        p = "year"
    if p not in PRESET_KEYS:
        p = "30d"

    if p in ("7d", "30d", "90d", "1y"):
        length = {"7d": 7, "30d": 30, "90d": 90, "1y": 365}[p]
        label = {"7d": "Last 7 Days", "30d": "Last 30 Days", "90d": "Last 90 Days", "1y": "Last 365 Days"}[p]
        end = today
        start = today - timedelta(days=length - 1)
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - timedelta(days=length - 1)
        return DateWindow(
            preset=p,
            label=label,
            start=start,
            end=end,
            days=length,
            prev_start=prev_start,
            prev_end=prev_end,
            prev_label=f"Previous {length} days ({prev_start.isoformat()} → {prev_end.isoformat()})",
            year_context=end.year,
        )

    if p == "year":
        sel_y = clamp_year(year, today.year)
        start = date(sel_y, 1, 1)
        end = min(date(sel_y, 12, 31), today)
        length = max(1, (end - start).days + 1)
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - timedelta(days=length - 1)
        return DateWindow(
            preset="year",
            label=f"Year {sel_y}" + (" (YTD)" if sel_y == today.year and end < date(sel_y, 12, 31) else ""),
            start=start,
            end=end,
            days=length,
            prev_start=prev_start,
            prev_end=prev_end,
            prev_label=f"Prior {length} days ({prev_start.isoformat()} → {prev_end.isoformat()})",
            year_context=sel_y,
        )

    if p == "custom":
        c_start = _parse_iso_date(start_str)
        c_end = _parse_iso_date(end_str)
        if not c_start or not c_end:
            end = today
            start = today - timedelta(days=29)
        else:
            if c_start > c_end:
                c_start, c_end = c_end, c_start
            end = max(date(1970, 1, 1), min(c_end, latest_plan or today))
            start = min(max(date(1970, 1, 1), c_start), end)
        length = max(1, (end - start).days + 1)
        prev_end = start - timedelta(days=1)
        prev_start = prev_end - timedelta(days=length - 1)
        return DateWindow(
            preset="custom",
            label="Custom Range",
            start=start,
            end=end,
            days=length,
            prev_start=prev_start,
            prev_end=prev_end,
            prev_label=f"Prior {length} days ({prev_start.isoformat()} → {prev_end.isoformat()})",
            year_context=end.year,
        )

    # All Time: starts at earliest active date; no artificial pre-history comparison window
    srcs = selected_sources or list(SOURCES)
    start = earliest_recorded_date(sources_data or {}, srcs, today)
    end = today
    length = max(1, (end - start).days + 1)
    return DateWindow(
        preset="all",
        label="All Time",
        start=start,
        end=end,
        days=length,
        prev_start=None,
        prev_end=None,
        prev_label=None,
        year_context=end.year,
    )


def iter_dates(start: date, end: date) -> list[str]:
    count = (end - start).days + 1
    if count <= 0:
        return []
    return [(start + timedelta(days=i)).isoformat() for i in range(count)]
