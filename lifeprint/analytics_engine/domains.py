"""Domain-specific analytics builders for Calendar (Schedule), Tasks, and Habits."""

from __future__ import annotations

import json
import random
from collections import Counter, defaultdict
from datetime import date, datetime, time as dt_time, timedelta, timezone
from zoneinfo import ZoneInfo

from .comparisons import _bucket_sparkline, fmt_minutes, safe_comparison
from .metrics import compute_streaks
from .selectors import DateWindow, iter_dates
from .types import WEEKDAY_FULL, WEEKDAY_NAMES

_FALLBACK_COLORS = (
    "#7BA7E1",
    "#84B99B",
    "#D7AB74",
    "#AD98DC",
    "#E6A49B",
    "#549795",
    "#999FE7",
    "#9BADC2",
)


def _safe_json(raw: object, default):
    if isinstance(raw, type(default)):
        return raw
    if not isinstance(raw, str) or not raw.strip():
        return default
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, type(default)) else default
    except ValueError:
        return default


def _parse_hidden_list(raw: object) -> set[str]:
    if isinstance(raw, (list, tuple, set)):
        return {str(x).strip() for x in raw if str(x).strip()}
    if not isinstance(raw, str) or not raw.strip():
        return set()
    txt = raw.strip()
    if txt.startswith("["):
        parsed = _safe_json(txt, [])
        return {str(x).strip() for x in parsed if str(x).strip()}
    return {part.strip() for part in txt.split(",") if part.strip()}


def _ts_ms_to_local_day(ts: int | float | None, zone: ZoneInfo) -> str | None:
    if not ts or ts <= 0:
        return None
    sec = float(ts) / 1000.0 if ts >= 100_000_000_000 else float(ts)
    try:
        dt = datetime.fromtimestamp(sec, tz=timezone.utc).astimezone(zone)
        return dt.date().isoformat()
    except (OverflowError, OSError, ValueError):
        return None


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    txt = raw.strip()
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(txt)
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _fallback_color(index: int, raw: str | None = None) -> str:
    txt = str(raw or "").strip()
    if txt.startswith("#") and len(txt) in (4, 7):
        return txt
    return _FALLBACK_COLORS[index % len(_FALLBACK_COLORS)]


def _split_timed_minutes_by_day(
    start_utc: str,
    end_utc: str,
    start_date: str,
    end_date: str,
    start_time: str,
    end_time: str,
    zone: ZoneInfo,
    min_day: str,
    max_day: str,
) -> tuple[dict[str, float], int | None, float]:
    """Return ({local_day: minutes_in_day}, start_hour_0_23, total_duration_minutes)."""
    s_dt = _parse_iso_utc(start_utc)
    e_dt = _parse_iso_utc(end_utc)
    if s_dt is not None and e_dt is not None and e_dt >= s_dt:
        s_loc = s_dt.astimezone(zone)
        e_loc = e_dt.astimezone(zone)
        total_min = max(0.0, (e_loc - s_loc).total_seconds() / 60.0)
        per_day: dict[str, float] = {}
        cur_d = max(s_loc.date(), date.fromisoformat(min_day))
        last_d = min(e_loc.date(), date.fromisoformat(max_day))
        while cur_d <= last_d:
            day_start = datetime.combine(cur_d, dt_time.min, tzinfo=zone)
            day_end = day_start + timedelta(days=1)
            ov_start = max(s_loc, day_start)
            ov_end = min(e_loc, day_end)
            if ov_end > ov_start:
                mins = (ov_end - ov_start).total_seconds() / 60.0
                if mins > 0:
                    per_day[cur_d.isoformat()] = round(mins, 2)
            cur_d += timedelta(days=1)
        return per_day, s_loc.hour, round(total_min, 2)

    # Fallback using local start_date/start_time fields
    try:
        sh, sm = (int(x) for x in (start_time or "09:00").split(":")[:2])
        eh, em = (int(x) for x in (end_time or start_time or "10:00").split(":")[:2])
    except ValueError:
        return {}, None, 0.0
    total_min = float(max(0, (eh * 60 + em) - (sh * 60 + sm)))
    if start_date == end_date and min_day <= start_date <= max_day:
        return ({start_date: total_min} if total_min > 0 else {}), max(0, min(23, sh)), total_min
    return {}, max(0, min(23, sh)), total_min


def _demo_focus(day):
    return 15 + (date.fromisoformat(day).toordinal() * 17) % 60


def _demo_schedule_rows(overall_start: date, overall_end: date, today: date, zone: ZoneInfo):
    """Deterministic multi-calendar demo dataset isolated from SQLite."""
    calendars = [
        {"id": "work", "name": "Deep Work & Studio", "color": "#7BA7E1", "backend": "demo", "enabled": 1},
        {"id": "study", "name": "Languages & Reading", "color": "#AD98DC", "backend": "demo", "enabled": 1},
        {"id": "health", "name": "Training & Recovery", "color": "#84B99B", "backend": "demo", "enabled": 1},
        {"id": "life", "name": "Life & Logistics", "color": "#D7AB74", "backend": "demo", "enabled": 1},
        {"id": "milestones", "name": "Milestones", "color": "#E6A49B", "backend": "demo", "enabled": 1},
    ]
    rng = random.Random(20260711)
    events = []
    cur = overall_start
    idx = 0
    while cur <= overall_end:
        wd = cur.weekday()
        d_str = cur.isoformat()
        if wd < 5:
            # Morning deep work block on 85% of weekdays
            if rng.random() < 0.85:
                s_h = rng.choice((8, 9, 9, 10))
                dur = rng.choice((60, 90, 120))
                s_loc = datetime.combine(cur, dt_time(s_h, 30), tzinfo=zone)
                e_loc = s_loc + timedelta(minutes=dur)
                events.append({
                    "id": f"demo_dw_{idx}",
                    "calendar_id": "work",
                    "summary": rng.choice(("Architecture focus block", "Product engineering sprint", "Code review & planning")),
                    "start_utc": s_loc.astimezone(timezone.utc).isoformat(),
                    "end_utc": e_loc.astimezone(timezone.utc).isoformat(),
                    "start_date": d_str,
                    "end_date": d_str,
                    "start_time": s_loc.strftime("%H:%M"),
                    "end_time": e_loc.strftime("%H:%M"),
                    "all_day": 0,
                    "location": "",
                    "meta": {"recurrence": "Every weekday"},
                })
                idx += 1
            if wd in (0, 2, 4):
                s_loc = datetime.combine(cur, dt_time(14, 0), tzinfo=zone)
                e_loc = s_loc + timedelta(minutes=45)
                events.append({
                    "id": f"demo_sync_{idx}",
                    "calendar_id": "work",
                    "summary": "Design & engineering sync",
                    "start_utc": s_loc.astimezone(timezone.utc).isoformat(),
                    "end_utc": e_loc.astimezone(timezone.utc).isoformat(),
                    "start_date": d_str,
                    "end_date": d_str,
                    "start_time": "14:00",
                    "end_time": "14:45",
                    "all_day": 0,
                    "location": "Studio / Meet",
                    "meta": {"recurrence": "Weekly"},
                })
                idx += 1
            if wd in (1, 3):
                s_loc = datetime.combine(cur, dt_time(19, 30), tzinfo=zone)
                e_loc = s_loc + timedelta(minutes=75)
                events.append({
                    "id": f"demo_lang_{idx}",
                    "calendar_id": "study",
                    "summary": "Mandarin & SRS practice",
                    "start_utc": s_loc.astimezone(timezone.utc).isoformat(),
                    "end_utc": e_loc.astimezone(timezone.utc).isoformat(),
                    "start_date": d_str,
                    "end_date": d_str,
                    "start_time": "19:30",
                    "end_time": "20:45",
                    "all_day": 0,
                    "location": "",
                    "meta": {"recurrence": "Weekly"},
                })
                idx += 1
        if wd in (0, 2, 4, 5):
            s_loc = datetime.combine(cur, dt_time(17, 15 if wd < 5 else 8, 30 if wd == 5 else 0), tzinfo=zone)
            dur = 60 if wd == 5 else 45
            e_loc = s_loc + timedelta(minutes=dur)
            events.append({
                "id": f"demo_run_{idx}",
                "calendar_id": "health",
                "summary": "Tempo run & mobility" if wd == 5 else "Evening conditioning",
                "start_utc": s_loc.astimezone(timezone.utc).isoformat(),
                "end_utc": e_loc.astimezone(timezone.utc).isoformat(),
                "start_date": d_str,
                "end_date": d_str,
                "start_time": s_loc.strftime("%H:%M"),
                "end_time": e_loc.strftime("%H:%M"),
                "all_day": 0,
                "location": "Track",
                "meta": {"recurrence": "Weekly"},
            })
            idx += 1
        if cur.day in (1, 15):
            events.append({
                "id": f"demo_ms_{idx}",
                "calendar_id": "milestones",
                "summary": "Fortnightly review & release" if cur.day == 15 else "Monthly goals reset",
                "start_utc": f"{d_str}T00:00:00+00:00",
                "end_utc": f"{d_str}T23:59:59+00:00",
                "start_date": d_str,
                "end_date": d_str,
                "start_time": "",
                "end_time": "",
                "all_day": 1,
                "location": "",
                "meta": {},
            })
            idx += 1
        if wd == 6 and rng.random() < 0.65:
            s_loc = datetime.combine(cur, dt_time(10, 30), tzinfo=zone)
            e_loc = s_loc + timedelta(minutes=90)
            events.append({
                "id": f"demo_life_{idx}",
                "calendar_id": "life",
                "summary": "Family lunch & errands",
                "start_utc": s_loc.astimezone(timezone.utc).isoformat(),
                "end_utc": e_loc.astimezone(timezone.utc).isoformat(),
                "start_date": d_str,
                "end_date": d_str,
                "start_time": "10:30",
                "end_time": "12:00",
                "all_day": 0,
                "location": "",
                "meta": {},
            })
            idx += 1
        cur += timedelta(days=1)
    return calendars, events


def _calendar_window_metrics(
    events: list[dict],
    dates: list[str],
    zone: ZoneInfo,
    cal_map: dict[str, dict],
) -> dict:
    date_set = set(dates)
    min_d, max_d = dates[0], dates[-1]
    daily_events: dict[str, int] = defaultdict(int)
    daily_minutes: dict[str, float] = defaultdict(float)
    daily_all_day: dict[str, int] = defaultdict(int)
    hourly_starts = [0] * 24
    wd_events = [0] * 7
    wd_minutes = [0.0] * 7
    dur_buckets = Counter()
    cal_stats: dict[str, dict] = {
        cid: {
            "id": cid,
            "name": meta["name"],
            "color": meta["color"],
            "events": 0,
            "timed_events": 0,
            "all_day_events": 0,
            "timed_minutes": 0.0,
        }
        for cid, meta in cal_map.items()
    }
    day_summaries: dict[str, list[str]] = defaultdict(list)

    total_events = 0
    timed_events = 0
    all_day_events = 0
    recurring_events = 0
    timed_durations: list[float] = []

    for ev in events:
        if (ev.get("meta") or {}).get("status") == "cancelled":
            continue
        if ev["end_date"] < min_d or ev["start_date"] > max_d:
            continue
        cid = ev["calendar_id"]
        c_stat = cal_stats.setdefault(
            cid,
            {"id": cid, "name": cid, "color": _fallback_color(len(cal_stats)), "events": 0, "timed_events": 0, "all_day_events": 0, "timed_minutes": 0.0},
        )
        total_events += 1
        c_stat["events"] += 1
        meta = ev.get("meta") or {}
        if meta.get("recurrence"):
            recurring_events += 1

        if ev.get("all_day"):
            all_day_events += 1
            c_stat["all_day_events"] += 1
            dur_buckets["All-day"] += 1
            cur_d = max(date.fromisoformat(ev["start_date"]), date.fromisoformat(min_d))
            end_d = min(date.fromisoformat(ev["end_date"]), date.fromisoformat(max_d))
            while cur_d <= end_d:
                ds = cur_d.isoformat()
                if ds in date_set:
                    daily_events[ds] += 1
                    daily_all_day[ds] += 1
                    wd_events[cur_d.weekday()] += 1
                    day_summaries[ds].append(ev["summary"])
                cur_d += timedelta(days=1)
        else:
            timed_events += 1
            c_stat["timed_events"] += 1
            per_day, start_hour, dur_min = _split_timed_minutes_by_day(
                ev["start_utc"],
                ev["end_utc"],
                ev["start_date"],
                ev["end_date"],
                ev["start_time"],
                ev["end_time"],
                zone,
                min_d,
                max_d,
            )
            timed_durations.append(dur_min)
            c_stat["timed_minutes"] += sum(per_day.values())
            if start_hour is not None and min_d <= ev["start_date"] <= max_d:
                hourly_starts[start_hour] += 1
            if dur_min < 30:
                dur_buckets["< 30m"] += 1
            elif dur_min < 60:
                dur_buckets["30-60m"] += 1
            elif dur_min <= 120:
                dur_buckets["1-2h"] += 1
            else:
                dur_buckets["2h+"] += 1

            if per_day:
                for ds, mins in per_day.items():
                    if ds in date_set:
                        daily_events[ds] += 1
                        daily_minutes[ds] += mins
                        wd = date.fromisoformat(ds).weekday()
                        wd_events[wd] += 1
                        wd_minutes[wd] += mins
                        day_summaries[ds].append(ev["summary"])
            elif ev["start_date"] in date_set:
                ds = ev["start_date"]
                daily_events[ds] += 1
                wd_events[date.fromisoformat(ds).weekday()] += 1
                day_summaries[ds].append(ev["summary"])

    total_timed_minutes = round(sum(daily_minutes.values()), 1)
    avg_len = round(sum(timed_durations) / len(timed_durations), 1) if timed_durations else 0.0
    busy_days = sum(1 for d in dates if daily_events.get(d, 0) > 0)
    return {
        "total_events": total_events,
        "timed_events": timed_events,
        "all_day_events": all_day_events,
        "recurring_events": recurring_events,
        "total_timed_minutes": total_timed_minutes,
        "avg_event_minutes": avg_len,
        "busy_days": busy_days,
        "daily_events": daily_events,
        "daily_minutes": daily_minutes,
        "daily_all_day": daily_all_day,
        "hourly_starts": hourly_starts,
        "wd_events": wd_events,
        "wd_minutes": wd_minutes,
        "dur_buckets": dur_buckets,
        "cal_stats": cal_stats,
        "day_summaries": day_summaries,
    }


def build_schedule_analytics(
    db,
    window: DateWindow,
    today_str: str,
    zone: ZoneInfo,
    *,
    hidden_calendars: object = None,
    selected_calendars: list[str] | None = None,
    schedule_enabled: bool = True,
    demo: bool = False,
) -> dict:
    """Compute Calendar / Schedule analytics for active window and upcoming focus."""
    today = date.fromisoformat(today_str)
    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []
    overall_start = window.prev_start or window.start
    upcoming_end = today + timedelta(days=14)
    overall_end = max(window.end, upcoming_end)

    hidden_set = {k.casefold() for k in _parse_hidden_list(hidden_calendars)}

    if demo:
        raw_cals, all_events = _demo_schedule_rows(overall_start, overall_end, today, zone)
    else:
        raw_cals = [
            dict(r)
            for r in db.execute(
                "SELECT * FROM calendar_sources ORDER BY lower(name)"
            )
        ]
        all_events = []
        for r in db.execute(
            """SELECT id, calendar_id, summary, start_utc, end_utc, start_date, end_date,
                      start_time, end_time, all_day, location, meta_json
               FROM calendar_events
               WHERE end_date >= ? AND start_date <= ?
               ORDER BY start_date ASC, start_time ASC""",
            (overall_start.isoformat(), overall_end.isoformat()),
        ):
            ev = dict(r)
            ev["meta"] = _safe_json(ev.pop("meta_json", "{}"), {})
            all_events.append(ev)
        from ..workspace import local_calendar
        blocks, local_events = local_calendar(db, overall_start, overall_end, today, zone)
        if not schedule_enabled:
            raw_cals, all_events = [], []
        raw_cals.extend(blocks)
        all_events.extend(local_events)

    cal_map: dict[str, dict] = {}
    for idx, c in enumerate(raw_cals):
        cid = str(c["id"])
        cal_map[cid] = {
            "id": cid,
            "name": c.get("name") or cid,
            "color": _fallback_color(idx, c.get("color")),
            "enabled": bool(c.get("enabled", 1)),
            "hidden_in_desklet": cid.casefold() in hidden_set or (c.get("name") or "").casefold() in hidden_set,
            "last_synced": c.get("updated_at"),
            "sync_error": c.get("sync_error", ""),
            "covered_from": c.get("covered_from", ""),
            "covered_through": c.get("covered_through", ""),
        }
    for ev in all_events:
        cid = str(ev.get("calendar_id") or "primary")
        if cid not in cal_map:
            cal_map[cid] = {
                "id": cid,
                "name": cid,
                "color": _fallback_color(len(cal_map)),
                "enabled": True,
                "hidden_in_desklet": cid.casefold() in hidden_set,
            }

    if selected_calendars is not None:
        sel_set = {c for c in selected_calendars if c in cal_map}
        active_cals = [cid for cid in cal_map if cid in sel_set]
    else:
        active_cals = [cid for cid, m in cal_map.items() if m["enabled"] and not m["hidden_in_desklet"]]
    active_set = set(active_cals)

    calendars_catalog = [
        {
            **m,
            "selected": cid in active_set,
        }
        for cid, m in cal_map.items()
    ]

    filtered_events = [ev for ev in all_events if str(ev.get("calendar_id") or "") in active_set]
    curr_m = _calendar_window_metrics(filtered_events, curr_dates, zone, {cid: cal_map[cid] for cid in active_cals})
    prev_m = (
        _calendar_window_metrics(filtered_events, prev_dates, zone, {cid: cal_map[cid] for cid in active_cals})
        if prev_dates and (demo or (active_cals and all(
            not cal_map[cid].get("sync_error") and
            cal_map[cid].get("covered_from", "") and cal_map[cid]["covered_from"] <= prev_dates[0] and
            cal_map[cid].get("covered_through", "") >= curr_dates[-1] for cid in active_cals
        )))
        else None
    )

    n_days = max(1, len(curr_dates))
    daily_events_seq = [curr_m["daily_events"].get(d, 0) for d in curr_dates]
    daily_mins_seq = [round(curr_m["daily_minutes"].get(d, 0.0), 1) for d in curr_dates]
    daily_hours_seq = [round(m / 60.0, 2) for m in daily_mins_seq]
    daily_all_day_seq = [curr_m["daily_all_day"].get(d, 0) for d in curr_dates]

    rolling_hours = []
    win_buf = 0.0
    for idx, hrs in enumerate(daily_hours_seq):
        win_buf += hrs
        if idx >= 7:
            win_buf -= daily_hours_seq[idx - 7]
        denom = min(7, idx + 1)
        rolling_hours.append(round(win_buf / denom, 2))

    # Weekly & monthly buckets
    weekly_labels, weekly_events, weekly_hours = [], [], []
    w_ev_acc, w_min_acc, w_lbl = 0, 0.0, None
    for i, d_str in enumerate(curr_dates):
        dt_obj = date.fromisoformat(d_str)
        if w_lbl is None:
            w_lbl = d_str
        w_ev_acc += daily_events_seq[i]
        w_min_acc += daily_mins_seq[i]
        if dt_obj.weekday() == 6 or i == len(curr_dates) - 1:
            weekly_labels.append(w_lbl)
            weekly_events.append(w_ev_acc)
            weekly_hours.append(round(w_min_acc / 60.0, 2))
            w_ev_acc, w_min_acc, w_lbl = 0, 0.0, None

    curr_hours = round(curr_m["total_timed_minutes"] / 60.0, 1)
    prev_hours = round(prev_m["total_timed_minutes"] / 60.0, 1) if prev_m else None
    recurring_pct = round(curr_m["recurring_events"] / max(1, curr_m["total_events"]) * 100.0, 1) if curr_m["total_events"] else 0.0

    kpis = [
        {
            "id": "events_total",
            "label": "Scheduled Events",
            "value": curr_m["total_events"],
            "formatted": f"{curr_m['total_events']:,}",
            "unit": f"{curr_m['timed_events']:,} timed · {curr_m['all_day_events']:,} all-day",
            "comparison": safe_comparison(curr_m["total_events"], prev_m["total_events"] if prev_m else None),
            "sparkline": _bucket_sparkline(daily_events_seq, 20),
        },
        {
            "id": "scheduled_hours",
            "label": "Event duration",
            "value": curr_m["total_timed_minutes"],
            "formatted": fmt_minutes(curr_m["total_timed_minutes"]),
            "unit": f"{round(curr_m['total_timed_minutes'] / max(1, curr_m['busy_days']))}m / busy day · includes overlaps" if curr_m["busy_days"] else "Timed blocks",
            "comparison": safe_comparison(curr_hours, prev_hours),
            "sparkline": _bucket_sparkline(daily_hours_seq, 20),
        },
        {
            "id": "busy_days",
            "label": "Scheduled Days",
            "value": curr_m["busy_days"],
            "formatted": f"{curr_m['busy_days']:,}",
            "unit": f"of {n_days:,}d ({round(curr_m['busy_days'] / n_days * 100.0, 1)}%)",
            "comparison": safe_comparison(curr_m["busy_days"], prev_m["busy_days"] if prev_m else None),
            "sparkline": _bucket_sparkline([1 if x > 0 else 0 for x in daily_events_seq], 20),
        },
        {
            "id": "avg_duration",
            "label": "Avg Block Length",
            "value": curr_m["avg_event_minutes"],
            "formatted": fmt_minutes(curr_m["avg_event_minutes"]) if curr_m["timed_events"] else "0m",
            "unit": f"across {curr_m['timed_events']:,} timed events",
            "comparison": safe_comparison(
                round(curr_m["avg_event_minutes"]),
                round(prev_m["avg_event_minutes"]) if (prev_m and prev_m["timed_events"]) else None,
            ),
            "sparkline": [],
        },
        {
            "id": "recurring_share",
            "label": "Recurring Cadence",
            "value": recurring_pct,
            "formatted": f"{recurring_pct:.0f}%",
            "unit": f"{curr_m['recurring_events']:,} recurring · {curr_m['total_events'] - curr_m['recurring_events']:,} one-off",
            "comparison": safe_comparison(
                curr_m["recurring_events"],
                prev_m["recurring_events"] if prev_m else None,
            ),
            "sparkline": [],
        },
    ]

    wd_counts = [sum(1 for d in curr_dates if date.fromisoformat(d).weekday() == wd) for wd in range(7)]
    weekday_load = [
        {
            "weekday": i,
            "name": WEEKDAY_NAMES[i],
            "full_name": WEEKDAY_FULL[i],
            "events": curr_m["wd_events"][i],
            "timed_minutes": round(curr_m["wd_minutes"][i], 1),
            "avg_hours": round(curr_m["wd_minutes"][i] / 60.0 / max(1, wd_counts[i]), 2),
        }
        for i in range(7)
    ]

    cal_rows = sorted(
        curr_m["cal_stats"].values(),
        key=lambda c: (-c["timed_minutes"], -c["events"], c["name"].lower()),
    )
    total_ev_denom = max(1, curr_m["total_events"])
    calendars_breakdown = [
        {
            **c,
            "timed_minutes": round(c["timed_minutes"], 1),
            "timed_formatted": fmt_minutes(c["timed_minutes"]),
            "share_pct": round(c["events"] / total_ev_denom * 100.0, 1),
        }
        for c in cal_rows
        if c["events"] > 0 or c["id"] in active_set
    ]

    busiest_days = []
    for d_str in sorted(
        (d for d in curr_dates if curr_m["daily_events"].get(d, 0) > 0),
        key=lambda d: (-curr_m["daily_minutes"].get(d, 0.0), -curr_m["daily_events"].get(d, 0), d),
    )[:8]:
        sums = curr_m["day_summaries"].get(d_str, [])
        busiest_days.append({
            "date": d_str,
            "events": curr_m["daily_events"][d_str],
            "timed_minutes": round(curr_m["daily_minutes"].get(d_str, 0.0), 1),
            "timed_formatted": fmt_minutes(curr_m["daily_minutes"].get(d_str, 0.0)),
            "preview": ", ".join(sums[:2]) + (f" (+{len(sums) - 2})" if len(sums) > 2 else ""),
        })

    upcoming_events = []
    up_max = upcoming_end.isoformat()
    for ev in filtered_events:
        if ev["end_date"] >= today_str and ev["start_date"] <= up_max:
            cm = cal_map.get(str(ev["calendar_id"]), {})
            upcoming_events.append({
                "date": max(ev["start_date"], today_str) if ev.get("all_day") else ev["start_date"],
                "end_date": ev["end_date"],
                "start_time": ev.get("start_time") or "",
                "end_time": ev.get("end_time") or "",
                "all_day": bool(ev.get("all_day")),
                "summary": ev["summary"],
                "calendar_id": ev["calendar_id"],
                "calendar_name": cm.get("name", ev["calendar_id"]),
                "calendar_color": cm.get("color", "#7BA7E1"),
                "recurrence": (ev.get("meta") or {}).get("recurrence", ""),
                "location": ev.get("location") or "",
            })
            if len(upcoming_events) >= 14:
                break

    insights = []
    if curr_m["total_events"] > 0:
        peak_wd = max(weekday_load, key=lambda r: (r["timed_minutes"], r["events"]))
        if peak_wd["events"] > 0:
            insights.append({
                "id": "sched_peak_weekday",
                "icon": "calendar",
                "text": f"{peak_wd['full_name']} carries the heaviest calendar load ({fmt_minutes(peak_wd['timed_minutes'])} across {peak_wd['events']:,} events).",
                "meta": f"Averages {peak_wd['avg_hours']:.1f}h scheduled per {peak_wd['name']} in this period.",
            })
        if any(curr_m["hourly_starts"]):
            peak_hr = max(range(24), key=lambda h: curr_m["hourly_starts"][h])
            insights.append({
                "id": "sched_peak_hour",
                "icon": "clock",
                "text": f"Most timed blocks begin around {peak_hr:02d}:00 ({curr_m['hourly_starts'][peak_hr]:,} starts).",
                "meta": f"Average timed block length is {fmt_minutes(curr_m['avg_event_minutes'])}.",
            })
        if calendars_breakdown and calendars_breakdown[0]["events"] > 0:
            top_c = calendars_breakdown[0]
            insights.append({
                "id": "sched_top_cal",
                "icon": "layers",
                "text": f"{top_c['name']} accounts for {top_c['share_pct']:.0f}% of scheduled events ({top_c['timed_formatted']}).",
                "meta": f"{len(active_cals)} calendar{'s' if len(active_cals) != 1 else ''} included in view.",
            })

    from .overview import calendar_load
    load = calendar_load(filtered_events, [cal_map[c] for c in active_cals], curr_dates, zone, demo)
    if demo:
        work = {k: _demo_focus(k) for k in curr_dates if k <= today_str}
    else:
        from ..focus import work_days
        work = work_days(db)
    for day in load:
        day["focus"] = work.get(day["date"]) if day["date"] <= today_str else None
    dur_order = ("< 30m", "30-60m", "1-2h", "2h+", "All-day")
    return {
        "load": load,
        "has_data": bool(all_events),
        "kpis": kpis,
        "calendars_catalog": calendars_catalog,
        "selected_calendars": active_cals,
        "daily_series": {
            "dates": curr_dates,
            "events": daily_events_seq,
            "timed_minutes": daily_mins_seq,
            "timed_hours": daily_hours_seq,
            "all_day": daily_all_day_seq,
            "rolling_hours": rolling_hours,
        },
        "weekly_series": {
            "labels": weekly_labels,
            "events": weekly_events,
            "hours": weekly_hours,
        },
        "hourly_starts": curr_m["hourly_starts"],
        "weekday_load": weekday_load,
        "duration_buckets": [{"name": k, "count": curr_m["dur_buckets"].get(k, 0)} for k in dur_order],
        "calendars_breakdown": calendars_breakdown,
        "busiest_days": busiest_days,
        "upcoming_events": upcoming_events,
        "insights": insights,
    }


def _demo_tasks_rows(overall_start: date, today: date, zone: ZoneInfo):
    projects = [
        {"id": "INBOX_PROJECT", "title": "Inbox", "color": "#90BBA5"},
        {"id": "proj_lifeprint", "title": "Lifeprint & Tooling", "color": "#7BA7E1"},
        {"id": "proj_chinese", "title": "Chinese HSK", "color": "#EC407A"},
        {"id": "proj_health", "title": "Chess & Reading", "color": "#66BB6A"},
    ]
    rng = random.Random(20260722)
    tasks = []
    cur = overall_start
    idx = 0
    titles_by_proj = {
        "INBOX_PROJECT": ("Review weekly inbox", "Reply to studio email", "Book health check", "Organize study notes"),
        "proj_lifeprint": ("Refine analytics module", "Audit theme tokens", "Ship task charts", "Write regression tests"),
        "proj_chinese": ("HSK vocabulary drill", "Listening comprehension", "Character writing set", "Tutor prep sheet"),
        "proj_health": ("Analyze tournament games", "Endgame tactical puzzles", "Evening reading session"),
    }
    while cur <= today:
        n_done = 0 if cur.weekday() == 6 and rng.random() < 0.4 else rng.choice((1, 2, 2, 3))
        for j in range(n_done):
            pid = rng.choice(("INBOX_PROJECT", "proj_lifeprint", "proj_chinese", "proj_health"))
            done_dt = datetime.combine(cur, dt_time(rng.randint(9, 21), rng.choice((10, 25, 45))), tzinfo=zone)
            created_dt = done_dt - timedelta(days=rng.randint(0, 6))
            est_m = rng.choice((25, 30, 45, 60, 90))
            spent_m = max(10, int(est_m * rng.uniform(0.7, 1.3)))
            tasks.append({
                "id": f"demo_done_{idx}",
                "title": rng.choice(titles_by_proj[pid]),
                "project_id": pid,
                "parent_id": "",
                "due_day": cur.isoformat() if rng.random() < 0.7 else "",
                "is_done": 1,
                "done_on": int(done_dt.timestamp() * 1000),
                "time_spent": spent_m * 60_000,
                "time_estimate": est_m * 60_000,
                "created": int(created_dt.timestamp() * 1000),
                "modified": int(done_dt.timestamp() * 1000),
            })
            idx += 1
        cur += timedelta(days=1)

    open_specs = [
        ("proj_lifeprint", "Verify dark & pastel themes", today.isoformat(), 1, 45, 20),
        ("proj_chinese", "Complete HSK4 reading pack", today.isoformat(), 0, 60, 15),
        ("INBOX_PROJECT", "Prepare weekly summary", (today - timedelta(days=2)).isoformat(), 5, 30, 0),
        ("proj_health", "Review Rook endgame notes", (today - timedelta(days=5)).isoformat(), 12, 40, 10),
        ("proj_lifeprint", "Document UI shortcuts", (today + timedelta(days=2)).isoformat(), 3, 30, 0),
        ("proj_chinese", "Record speaking shadow drills", "", 18, 45, 0),
        ("INBOX_PROJECT", "Clean old project archive", "", 42, 0, 0),
    ]
    for k, (pid, title, due, age_d, est_m, spent_m) in enumerate(open_specs):
        created_dt = datetime.combine(today - timedelta(days=age_d), dt_time(10, 0), tzinfo=zone)
        tasks.append({
            "id": f"demo_open_{k}",
            "title": title,
            "project_id": pid,
            "parent_id": "",
            "due_day": due,
            "is_done": 0,
            "done_on": None,
            "time_spent": spent_m * 60_000,
            "time_estimate": est_m * 60_000,
            "created": int(created_dt.timestamp() * 1000),
            "modified": int(created_dt.timestamp() * 1000),
        })
    return projects, tasks


def build_tasks_analytics(
    db,
    window: DateWindow,
    today_str: str,
    zone: ZoneInfo,
    *,
    selected_projects: list[str] | None = None,
    demo: bool = False,
) -> dict:
    """Compute Tasks & Focus Time analytics for Super Productivity cache."""
    today = date.fromisoformat(today_str)
    curr_dates = iter_dates(window.start, window.end)
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []
    overall_start = window.prev_start or window.start

    if demo:
        raw_projects, raw_tasks = _demo_tasks_rows(overall_start, today, zone)
    else:
        raw_projects = [
            dict(r)
            for r in db.execute(
                "SELECT id, title, color, is_archived FROM sp_projects WHERE is_archived=0 ORDER BY lower(title)"
            )
        ]
        raw_tasks = [
            dict(r)
            for r in db.execute(
                """SELECT id, title, project_id, parent_id, due_day, is_done, done_on,
                          time_spent, time_estimate, created, modified
                   FROM sp_tasks"""
            )
        ]

        from ..focus import task_totals
        local = task_totals(db)
        for task in raw_tasks:
            task["time_spent"] += local.get(task["id"], 0)

    proj_map: dict[str, dict] = {}
    for idx, p in enumerate(raw_projects):
        pid = str(p["id"])
        proj_map[pid] = {
            "id": pid,
            "title": p.get("title") or ("Inbox" if pid == "INBOX_PROJECT" else pid),
            "color": _fallback_color(idx, p.get("color")),
        }
    if "INBOX_PROJECT" not in proj_map and any((t.get("project_id") in ("", "INBOX_PROJECT", None)) for t in raw_tasks):
        proj_map["INBOX_PROJECT"] = {"id": "INBOX_PROJECT", "title": "Inbox", "color": "#90BBA5"}
    for t in raw_tasks:
        pid = str(t.get("project_id") or "INBOX_PROJECT")
        if pid not in proj_map:
            proj_map[pid] = {"id": pid, "title": pid, "color": _fallback_color(len(proj_map))}

    if selected_projects is not None:
        sel_set = {p for p in selected_projects if p in proj_map}
        active_projs = [pid for pid in proj_map if pid in sel_set]
    else:
        active_projs = list(proj_map.keys())
    active_set = set(active_projs)
    projects_catalog = [{**m, "selected": pid in active_set} for pid, m in proj_map.items()]

    # Filter to root tasks for primary counts & time totals (prevents SP parent time double-count)
    root_tasks = [
        t for t in raw_tasks
        if not (t.get("parent_id") or "") and (str(t.get("project_id") or "INBOX_PROJECT") in active_set)
    ]
    subtask_count = sum(
        1 for t in raw_tasks
        if (t.get("parent_id") or "") and (str(t.get("project_id") or "INBOX_PROJECT") in active_set)
    )

    curr_set = set(curr_dates)
    prev_set = set(prev_dates)

    curr_done_by_day: dict[str, int] = defaultdict(int)
    curr_created_by_day: dict[str, int] = defaultdict(int)
    curr_focus_by_day: dict[str, float] = defaultdict(float)
    prev_done_count = 0
    prev_created_count = 0
    prev_focus_min = 0.0

    open_due_today = 0
    open_overdue = 0
    open_scheduled = 0
    open_backlog = 0
    age_buckets = Counter()
    wd_completed = [0] * 7
    wd_focus_min = [0.0] * 7

    proj_stats = {
        pid: {
            "id": pid,
            "title": m["title"],
            "color": m["color"],
            "open_count": 0,
            "overdue_count": 0,
            "due_today_count": 0,
            "completed_count": 0,
            "focus_minutes": 0.0, "recorded": False,
            "estimated_minutes": 0.0, "actual_minutes": 0.0,
        }
        for pid, m in proj_map.items()
        if pid in active_set
    }

    recent_completed = []
    overdue_focus = []
    est_vs_actual = []
    est_sum_min = 0.0
    actual_for_est_sum_min = 0.0

    for t in root_tasks:
        pid = str(t.get("project_id") or "INBOX_PROJECT")
        ps = proj_stats[pid]
        spent_min = round(max(0, int(t.get("time_spent") or 0)) / 60_000.0, 1)
        est_min = round(max(0, int(t.get("time_estimate") or 0)) / 60_000.0, 1)
        created_day = _ts_ms_to_local_day(t.get("created"), zone)

        if created_day in curr_set:
            curr_created_by_day[created_day] += 1
        elif created_day in prev_set:
            prev_created_count += 1

        if t.get("is_done"):
            done_day = _ts_ms_to_local_day(t.get("done_on"), zone)
            if done_day in curr_set:
                curr_done_by_day[done_day] += 1
                ps["completed_count"] += 1
                wd = date.fromisoformat(done_day).weekday()
                wd_completed[wd] += 1
                recent_completed.append({
                    "title": t["title"],
                    "project_id": pid,
                    "project_title": ps["title"],
                    "project_color": ps["color"],
                    "done_day": done_day,
                    "due_day": t.get("due_day") or "",
                    "time_spent_min": spent_min,
                    "time_estimate_min": est_min,
                    "_sort_ts": int(t.get("done_on") or t.get("modified") or 0),
                })
                if est_min > 0 and spent_min > 0:
                    ps["estimated_minutes"] += est_min
                    ps["actual_minutes"] += spent_min
                    est_sum_min += est_min
                    actual_for_est_sum_min += spent_min
                    if len(est_vs_actual) < 40:
                        est_vs_actual.append({
                            "title": t["title"],
                            "project_title": ps["title"],
                            "color": ps["color"],
                            "estimated_min": est_min,
                            "actual_min": spent_min,
                        })
            elif done_day in prev_set:
                prev_done_count += 1
        else:
            ps["open_count"] += 1
            due = t.get("due_day") or ""
            if due == today_str:
                open_due_today += 1
                ps["due_today_count"] += 1
            elif due and due < today_str:
                open_overdue += 1
                ps["overdue_count"] += 1
            elif due:
                open_scheduled += 1
            else:
                open_backlog += 1

            age_days = None
            if created_day:
                try:
                    age_days = max(0, (today - date.fromisoformat(created_day)).days)
                except ValueError:
                    age_days = None
            if age_days is None or age_days < 7:
                age_buckets["< 7d"] += 1
            elif age_days < 30:
                age_buckets["7-30d"] += 1
            elif age_days < 90:
                age_buckets["30-90d"] += 1
            else:
                age_buckets["90d+"] += 1

            if due and due <= today_str:
                overdue_focus.append({
                    "title": t["title"],
                    "project_id": pid,
                    "project_title": ps["title"],
                    "project_color": ps["color"],
                    "due_day": due,
                    "is_overdue": due < today_str,
                    "age_days": age_days,
                    "time_estimate_min": est_min,
                })

    if demo:
        # Demo timers are seeded independently of the task completion dates.
        ids = [p["id"] for p in raw_projects]
        work = [(d, pid, _demo_focus(d)) for d in [*prev_dates, *curr_dates]
                if (pid := ids[date.fromisoformat(d).toordinal() % len(ids)]) in active_set]
    else:
        work = [(row["day"], row["project_id"], row["milliseconds"] / 60_000)
                for row in db.execute(
                    "SELECT day,project_id,sum(milliseconds) AS milliseconds FROM sp_task_work "
                    "WHERE day BETWEEN ? AND ? GROUP BY day,project_id",
                    (overall_start.isoformat(), window.end.isoformat()),
                ) if selected_projects is None or row["project_id"] in active_set]
        if selected_projects is None:
            # Summary-only days have no reliable project allocation.
            from ..database import productivity_days
            detailed = {d for d, _, _ in work}
            summaries = productivity_days(db, start=overall_start.isoformat(), end=window.end.isoformat())
            work.extend((day, "", value[0]) for day, value in summaries.items() if day not in detailed)
        work.extend((day, pid, ms / 60000) for day, pid, ms in db.execute(
            "SELECT day,project,sum(ms) FROM focus_log WHERE remote=0 AND day BETWEEN ? AND ? GROUP BY day,project",
            (overall_start.isoformat(), window.end.isoformat())) if selected_projects is None or pid in active_set)
    prev_focus_days = set()
    for day, pid, minutes in work:
        if day in curr_set:
            curr_focus_by_day[day] += minutes
            wd_focus_min[date.fromisoformat(day).weekday()] += minutes
            if pid in proj_stats:
                proj_stats[pid]["recorded"] = True
                proj_stats[pid]["focus_minutes"] += minutes
        elif day in prev_set:
            prev_focus_min += minutes
            prev_focus_days.add(day)

    completed_total = sum(curr_done_by_day.values())
    created_total = sum(curr_created_by_day.values())
    focus_total_min = round(sum(curr_focus_by_day.values()), 1)
    open_total = open_due_today + open_overdue + open_scheduled + open_backlog

    daily_done_seq = [curr_done_by_day.get(d, 0) for d in curr_dates]
    daily_created_seq = [curr_created_by_day.get(d, 0) for d in curr_dates]
    daily_focus_seq = [round(curr_focus_by_day[d], 1) if d in curr_focus_by_day else None for d in curr_dates]
    cum_done_seq = []
    acc = 0
    for v in daily_done_seq:
        acc += v
        cum_done_seq.append(acc)

    backlog_change = created_total - completed_total
    prev_net = (prev_created_count - prev_done_count) if prev_dates else None
    flow_comparison = safe_comparison(backlog_change, prev_net)
    if prev_net is not None:
        # Signed net flow can cross zero. Compare it in tasks, not percentages.
        flow_comparison.update(delta_pct=None, formatted=f"{backlog_change - prev_net:+,} vs prior")

    if est_sum_min > 0:
        acc_pct = round(actual_for_est_sum_min / est_sum_min * 100.0, 1)
        fifth_kpi = {
            "id": "estimate_accuracy",
            "label": "Actual / Estimate",
            "value": acc_pct,
            "formatted": f"{acc_pct:.0f}%",
            "unit": f"{fmt_minutes(actual_for_est_sum_min)} vs {fmt_minutes(est_sum_min)} est.",
            "comparison": safe_comparison(100, None),
            "sparkline": [],
        }
    else:
        timed_cnt = sum(1 for r in recent_completed if r["time_spent_min"] > 0)
        avg_focus = round(sum(r["time_spent_min"] for r in recent_completed) / timed_cnt, 1) if timed_cnt else 0.0
        fifth_kpi = {
            "id": "avg_task_focus",
            "label": "Avg Timed Task",
            "value": avg_focus,
            "formatted": fmt_minutes(avg_focus) if timed_cnt else "0m",
            "unit": f"across {timed_cnt:,} timed completions",
            "comparison": safe_comparison(round(avg_focus), None),
            "sparkline": [],
        }

    kpis = [
        {
            "id": "tasks_completed",
            "label": "Completed Tasks",
            "value": completed_total,
            "formatted": f"{completed_total:,}",
            "unit": f"{created_total:,} created in window",
            "comparison": safe_comparison(completed_total, prev_done_count if prev_dates else None),
            "sparkline": _bucket_sparkline(daily_done_seq, 20),
        },
        {
            "id": "tasks_focus_time",
            "label": "Task Focus Time",
            "value": focus_total_min,
            "formatted": fmt_minutes(focus_total_min if curr_focus_by_day else None),
            "unit": f"recorded on {len(curr_focus_by_day)} of {len(curr_dates)} days",
            "comparison": safe_comparison(focus_total_min, round(prev_focus_min, 1)
                                          if prev_dates and len(prev_focus_days) == len(prev_dates)
                                          and len(curr_focus_by_day) == len(curr_dates) else None),
            "sparkline": _bucket_sparkline([v for v in daily_focus_seq if v is not None], 20),
        },
        {
            "id": "tasks_open_backlog",
            "label": "Open Backlog",
            "value": open_total,
            "formatted": f"{open_total:,}",
            "unit": f"{open_overdue:,} overdue · {open_due_today:,} today",
            "comparison": safe_comparison(open_total, None),
            "sparkline": [],
        },
        {
            "id": "tasks_net_flow",
            "label": "Backlog Change",
            "value": backlog_change,
            "formatted": f"{'+' if backlog_change > 0 else ''}{backlog_change:,}",
            "unit": "created minus completed",
            "comparison": flow_comparison,
            "sparkline": [],
        },
        fifth_kpi,
    ]

    projects_breakdown = sorted(
        (
            {
                **p,
                "focus_minutes": round(p["focus_minutes"], 1),
                "focus_formatted": fmt_minutes(p["focus_minutes"]) if p["recorded"] else "—",
                "estimate_pair": (fmt_minutes(p["estimated_minutes"]) + " / " + fmt_minutes(p["actual_minutes"])
                                  if p["estimated_minutes"] else "—"),
                "completion_share_pct": round(p["completed_count"] / max(1, completed_total) * 100.0, 1),
            }
            for p in proj_stats.values()
        ),
        key=lambda p: (-p["completed_count"], -p["open_count"], p["title"].lower()),
    )

    recent_completed.sort(key=lambda r: (r["done_day"], r["_sort_ts"]), reverse=True)
    for r in recent_completed:
        r.pop("_sort_ts", None)

    overdue_focus.sort(key=lambda r: (r["due_day"], r["title"].lower()))

    weekday_series = [
        {
            "weekday": i,
            "name": WEEKDAY_NAMES[i],
            "full_name": WEEKDAY_FULL[i],
            "completed": wd_completed[i],
            "focus_minutes": round(wd_focus_min[i], 1),
        }
        for i in range(7)
    ]

    insights = []
    if completed_total > 0:
        peak_wd = max(weekday_series, key=lambda r: (r["completed"], r["focus_minutes"]))
        if peak_wd["completed"] > 0:
            insights.append({
                "id": "tasks_peak_day",
                "icon": "trend",
                "text": f"{peak_wd['full_name']} sees your highest completion rate ({peak_wd['completed']:,} tasks · {fmt_minutes(peak_wd['focus_minutes'])} focus).",
                "meta": f"{completed_total:,} tasks completed over the active period.",
            })
        top_proj = max(projects_breakdown, key=lambda p: (p["completed_count"], p["focus_minutes"]), default=None)
        if top_proj and top_proj["completed_count"] > 0:
            insights.append({
                "id": "tasks_top_project",
                "icon": "layers",
                "text": f"{top_proj['title']} leads output with {top_proj['completed_count']:,} completions ({top_proj['completion_share_pct']:.0f}% share).",
                "meta": f"{top_proj['open_count']:,} open tasks remain in {top_proj['title']}.",
            })
    if open_overdue > 0:
        insights.append({
            "id": "tasks_overdue_note",
            "icon": "clock",
            "text": f"{open_overdue:,} open task{'s are' if open_overdue != 1 else ' is'} currently overdue out of {open_total:,} open tasks.",
            "meta": f"{open_due_today:,} scheduled for today ({today_str}).",
        })

    return {
        "flow": {"open": open_total, "overdue": open_overdue, "due": sum(t.get("due_day") in curr_set for t in root_tasks),
                 "due_done": sum(bool(t.get("is_done")) and t.get("due_day") in curr_set for t in root_tasks),
                 "on_time": sum(r["done_day"] <= r["due_day"] for r in recent_completed if r["due_day"]),
                 "dated": sum(bool(r["due_day"]) for r in recent_completed),
                 "daily_focus": round(focus_total_min / len(curr_focus_by_day)) if curr_focus_by_day else None},
        "has_data": bool(root_tasks or curr_focus_by_day),
        "subtask_count": subtask_count,
        "kpis": kpis,
        "projects_catalog": projects_catalog,
        "selected_projects": active_projs,
        "daily_series": {
            "dates": curr_dates,
            "completed": daily_done_seq,
            "created": daily_created_seq,
            "focus_minutes": daily_focus_seq,
            "cumulative_completed": cum_done_seq,
        },
        "weekday_series": weekday_series,
        "backlog_status": [
            {"name": "Overdue", "count": open_overdue},
            {"name": "Due Today", "count": open_due_today},
            {"name": "Scheduled", "count": open_scheduled},
            {"name": "Unscheduled", "count": open_backlog},
        ],
        "backlog_age": [
            {"name": k, "count": age_buckets.get(k, 0)}
            for k in ("< 7d", "7-30d", "30-90d", "90d+")
        ],
        "projects_breakdown": projects_breakdown,
        "recent_completed": recent_completed[:15],
        "overdue_focus": overdue_focus[:12],
        "estimate_vs_actual": est_vs_actual,
        "insights": insights,
    }


def _habit_unit_kind(h_type: str, threshold: int, max_val: int) -> str:
    if h_type == "StopWatch":
        return "duration_ms"
    if h_type == "RepeatedCountdownReminder" and (threshold >= 60_000 or max_val >= 60_000):
        return "duration_ms"
    return "count"


def _fmt_habit_val(val: int, unit_kind: str) -> str:
    if unit_kind == "duration_ms":
        return fmt_minutes(round(max(0, val) / 60_000.0))
    return f"{max(0, int(val)):,}"


def _demo_habits_rows(overall_start: date, today: date):
    habits = [
        {"id": "demo_read", "title": "Daily Reading", "type": "ClickCounter", "is_enabled": 1, "is_track_streaks": 1, "streak_min_value": 1, "sort_order": 0},
        {"id": "demo_stretch", "title": "Stretching", "type": "ClickCounter", "is_enabled": 1, "is_track_streaks": 1, "streak_min_value": 1, "sort_order": 4},
        {"id": "demo_run", "title": "Running & Cardio", "type": "ClickCounter", "is_enabled": 1, "is_track_streaks": 1, "streak_min_value": 1, "sort_order": 1},
        {"id": "demo_stand", "title": "Deep Focus Posture", "type": "StopWatch", "is_enabled": 1, "is_track_streaks": 1, "streak_min_value": 1800_000, "sort_order": 2},
        {"id": "demo_coffee", "title": "Hydration Check", "type": "ClickCounter", "is_enabled": 0, "is_track_streaks": 1, "streak_min_value": 3, "sort_order": 3},
    ]
    rng = random.Random(20260733)
    days = []
    cur = overall_start
    while cur <= today:
        d_str = cur.isoformat()
        wd = cur.weekday()
        if cur.toordinal() % 3:
            days.append({"habit_id": "demo_stretch", "day": d_str, "value": 1})
        if rng.random() < 0.84:
            days.append({"habit_id": "demo_read", "day": d_str, "value": rng.choice((1, 1, 2))})
        if (wd in (0, 2, 4, 5) and rng.random() < 0.82) or rng.random() < 0.2:
            days.append({"habit_id": "demo_run", "day": d_str, "value": 1})
        if wd < 5 and rng.random() < 0.72:
            days.append({"habit_id": "demo_stand", "day": d_str, "value": rng.choice((1800_000, 2400_000, 3000_000))})
        if rng.random() < 0.4:
            days.append({"habit_id": "demo_coffee", "day": d_str, "value": rng.choice((2, 3, 4))})
        cur += timedelta(days=1)
    return habits, days


def build_habits_analytics(
    db,
    window: DateWindow,
    today_str: str,
    *,
    selected_habits: list[str] | None = None,
    zone: ZoneInfo | None = None,
    include_inactive: bool = False,
    demo: bool = False,
) -> dict:
    """Compute Habits adherence, streaks, heatmap, and per-habit breakdown."""
    today = date.fromisoformat(today_str)
    curr_dates = iter_dates(window.start, window.end)
    elapsed_curr = [d for d in curr_dates if d <= today_str]
    prev_dates = iter_dates(window.prev_start, window.prev_end) if (window.prev_start and window.prev_end) else []
    elapsed_prev = [d for d in prev_dates if d <= today_str]

    if demo:
        overall_start = window.prev_start or window.start
        raw_habits, raw_days = _demo_habits_rows(min(overall_start, window.end-timedelta(days=89)), today)
    else:
        from ..habits import rows, due, opportunities as scheduled_slots, streaks
        raw_habits = rows(db, today_str, zone=zone)
        raw_days = [{"habit_id": h["id"], "day": k, "value": v} for h in raw_habits for k,v in h["values"].items()]
    definitions = {h["id"]: h for h in raw_habits}

    def eligible(hid, day):
        if demo:
            return True
        h = definitions[hid]
        prefs = h["prefs"]
        return day in counted[hid] and (
            not prefs.get("auto") or day < prefs["since"] or day in h["values"]
        )

    def status(hid, key):
        p = definitions[hid].get("prefs", {})
        if key in p.get("skips", ()):
            return "Skipped"
        if p.get("auto") and key >= p["since"]:
            return "Automatic" if key in definitions[hid]["values"] else "No data"
        h = definitions[hid]
        if h.get("linked", {}).get(key, 0) >= h["streak_min_value"]:
            return "Linked tasks"
        if p.get("timer"):
            return "Timer running"
        return ""

    def possible(day):
        return sum(eligible(hid, day) for hid in active_ids)

    day_vals: dict[str, dict[str, int]] = defaultdict(dict)
    max_val_by_habit: dict[str, int] = defaultdict(int)
    min_logged_day: str | None = None
    for row in raw_days:
        hid = str(row["habit_id"])
        d_str = str(row["day"])
        val = int(row.get("value") or 0)
        day_vals[hid][d_str] = val
        if val > max_val_by_habit[hid]:
            max_val_by_habit[hid] = val
        if min_logged_day is None or d_str < min_logged_day:
            min_logged_day = d_str

    habit_map: dict[str, dict] = {}
    for h in raw_habits:
        hid = str(h["id"])
        h_type = str(h.get("type") or "ClickCounter")
        thresh = max(1, int(h.get("streak_min_value") or 1))
        unit_kind = _habit_unit_kind(h_type, thresh, max_val_by_habit.get(hid, 0))
        habit_map[hid] = {
            "id": hid,
            "title": h.get("title") or hid,
            "type": h_type,
            "source": "demo" if demo else str(h.get("source") or "super_productivity"),
            "color": h.get("prefs", {}).get("color"),
            "auto": h.get("prefs", {}).get("auto", ""),
            "weekly": h.get("prefs", {}).get("weekly", 0),
            "unit_kind": unit_kind,
            "is_enabled": bool(h.get("is_enabled")),
            "is_track_streaks": bool(h.get("is_track_streaks")),
            "streak_min_value": thresh,
            "step_delta": (60_000 if thresh % 900_000 else 900_000) if unit_kind == "duration_ms" else 1,
            "today_status": status(hid, today_str),
            "unit": h.get("prefs", {}).get("unit", ""),
            "goal_formatted": _fmt_habit_val(thresh, unit_kind),
        }

    candidate_ids = [
        hid for hid, m in habit_map.items()
        if include_inactive or m["is_enabled"]
    ]

    if selected_habits is not None:
        sel_set = {hid for hid in selected_habits if hid in habit_map}
        active_ids = [hid for hid in candidate_ids if hid in sel_set]
        if not active_ids:
            active_ids = [hid for hid in habit_map if hid in sel_set]
    else:
        active_ids = candidate_ids

    active_set = set(active_ids)
    habits_catalog = [{**m, "selected": hid in active_set} for hid, m in habit_map.items()]

    # Calculate active history floor (so multi-year adherence isn't skewed if logs start later, while exposing full elapsed window too)
    elapsed_curr_eff = elapsed_curr or ([curr_dates[-1]] if curr_dates else [today_str])
    counted = {} if demo else {
        hid: scheduled_slots(definitions[hid], elapsed_curr_eff) | scheduled_slots(definitions[hid], elapsed_prev)
        for hid in active_ids}
    opportunities = [possible(d) for d in elapsed_curr_eff]

    daily_done_counts = []
    daily_adherence_pct = []
    perfect_days = 0
    for d_str, slots in zip(elapsed_curr_eff, opportunities):
        done_cnt = sum(
            1 for hid in active_ids
            if eligible(hid, d_str) and day_vals[hid].get(d_str, 0) >= habit_map[hid]["streak_min_value"]
        )
        daily_done_counts.append(done_cnt)
        pct = round(done_cnt / slots * 100.0, 1) if slots else 0.0
        daily_adherence_pct.append(pct)
        if slots and done_cnt == slots:
            perfect_days += 1

    def rolling(done, slots):
        result = []
        for i in range(len(done)):
            period = slice(max(0, i - 6), i + 1)
            result.append(round(100 * sum(done[period]) / max(1, sum(slots[period])), 1))
        return result

    adherence_ma7 = rolling(daily_done_counts, opportunities)

    total_checkins = sum(daily_done_counts)
    total_possible = sum(opportunities)
    adherence_pct = round(total_checkins / max(1, total_possible) * 100.0, 1) if total_possible else 0.0

    # Prior window comparisons
    prev_total_checkins = None
    prev_adherence_pct = None
    prev_perfect_days = None
    if elapsed_prev and active_ids:
        prev_cnts = [
            sum(1 for hid in active_ids if eligible(hid, d_str) and day_vals[hid].get(d_str, 0) >= habit_map[hid]["streak_min_value"])
            for d_str in elapsed_prev
        ]
        prev_total_checkins = sum(prev_cnts)
        prev_possible = sum(map(possible, elapsed_prev))
        prev_adherence_pct = round(prev_total_checkins / prev_possible * 100.0, 1) if prev_possible else None
        prev_perfect_days = sum(1 for c, d in zip(prev_cnts, elapsed_prev) if c and c == possible(d))

    # Recent 14 days ending on today (for compact per-habit ribbon)
    recent_14_dates = [(today - timedelta(days=13 - i)).isoformat() for i in range(14)]

    habits_breakdown = []
    all_completed_sets = set()
    min_streak_bound = min(min_logged_day or today_str, window.start.isoformat())
    for hid in active_ids:
        hm = habit_map[hid]
        vals = day_vals[hid]
        thresh = hm["streak_min_value"]
        completed_days = {d for d, v in vals.items() if v >= thresh and d <= today_str}
        all_completed_sets |= completed_days
        streak = compute_streaks(completed_days, min_streak_bound, today_str, today_str)
        if not demo:
            current, best, _ = streaks(definitions[hid], today)
            streak.update(current=current, longest=best)
        expected = [d for d in elapsed_curr_eff if eligible(hid, d)]
        win_done = sum(1 for d in expected if d in completed_days)
        win_logged = sum(1 for d in elapsed_curr_eff if vals.get(d, 0) > 0)
        win_val_sum = sum(vals.get(d, 0) for d in elapsed_curr_eff)
        today_val = vals.get(today_str, 0)
        from .overview import habit_progress
        habits_breakdown.append({
            "progress": habit_progress(definitions[hid], vals, expected, elapsed_curr_eff, today_str, demo),
            **hm,
            "today_value": today_val,
            "today_formatted": _fmt_habit_val(today_val, hm["unit_kind"]),
            "today_done": today_val >= thresh,
            "current_streak": streak["current"],
            "longest_streak": streak["longest"],
            "longest_start": streak["longest_start"],
            "longest_end": streak["longest_end"],
            "opportunities": len(expected),
            "window_completed_days": win_done,
            "window_logged_days": win_logged,
            "window_adherence_pct": round(win_done / max(1, len(expected)) * 100.0, 1),
            "window_total_value": win_val_sum,
            "window_total_formatted": _fmt_habit_val(win_val_sum, hm["unit_kind"]),
            "recent_14d": [
                {
                    "date": rd,
                    "status": status(hid, rd),
                    "value": vals.get(rd, 0),
                    "formatted": _fmt_habit_val(vals.get(rd, 0), hm["unit_kind"]),
                    "done": vals.get(rd, 0) >= thresh,
                }
                for rd in recent_14_dates
            ],
        })

    today_items = [h for h in habits_breakdown if demo or due(definitions[h["id"]], today_str)]
    today_done_count = sum(h["today_done"] for h in today_items)
    best_streak_item = max(habits_breakdown, key=lambda h: (h["current_streak"], h["longest_streak"]), default=None)
    streak_unit = "w" if best_streak_item and best_streak_item["weekly"] else "d"

    kpis = [
        {
            "id": "habit_adherence",
            "label": "Period Adherence",
            "value": adherence_pct,
            "formatted": f"{adherence_pct:.1f}%" if total_possible else "—",
            "unit": f"{total_checkins:,} / {total_possible:,} check-ins" if total_possible else "No observed goals",
            "comparison": safe_comparison(adherence_pct, prev_adherence_pct if total_possible else None),
            "sparkline": _bucket_sparkline(daily_adherence_pct, 20),
        },
        {
            "id": "habit_today",
            "label": "Today's Completion",
            "value": today_done_count,
            "formatted": f"{today_done_count}/{len(today_items)}" if today_items else "—",
            "unit": f"goals met on {today_str}",
            "comparison": safe_comparison(today_done_count, None),
            "sparkline": [],
        },
        {
            "id": "habit_best_streak",
            "label": "Top Active Streak",
            "value": best_streak_item["current_streak"] if best_streak_item else 0,
            "formatted": f"{best_streak_item['current_streak']:,}{streak_unit}" if best_streak_item else "0d",
            "unit": (
                f"{best_streak_item['title']} (best {best_streak_item['longest_streak']}{streak_unit})"
                if best_streak_item
                else "No active streaks"
            ),
            "comparison": safe_comparison(best_streak_item["current_streak"] if best_streak_item else 0, None),
            "sparkline": [],
        },
        {
            "id": "habit_checkins",
            "label": "Total Check-ins",
            "value": total_checkins,
            "formatted": f"{total_checkins:,}",
            "unit": f"across {len(habits_breakdown)} habit{'s' if len(habits_breakdown) != 1 else ''}",
            "comparison": safe_comparison(total_checkins, prev_total_checkins),
            "sparkline": _bucket_sparkline(daily_done_counts, 20),
        },
        {
            "id": "habit_perfect_days",
            "label": "All-Goal Days",
            "value": perfect_days,
            "formatted": f"{perfect_days:,}",
            "unit": f"of {len(elapsed_curr_eff):,} elapsed days",
            "comparison": safe_comparison(perfect_days, prev_perfect_days),
            "sparkline": [],
        },
    ]

    wd_possible = [0] * 7
    wd_done = [0] * 7
    for idx, d_str in enumerate(elapsed_curr_eff):
        wd = date.fromisoformat(d_str).weekday()
        wd_possible[wd] += opportunities[idx]
        wd_done[wd] += daily_done_counts[idx]

    weekday_adherence = [
        {
            "weekday": i,
            "name": WEEKDAY_NAMES[i],
            "full_name": WEEKDAY_FULL[i],
            "done": wd_done[i],
            "possible": wd_possible[i],
            "adherence_pct": round(wd_done[i] / max(1, wd_possible[i]) * 100.0, 1) if wd_possible[i] else 0.0,
        }
        for i in range(7)
    ]

    # Calendar year heatmap points for current window's end year (or span)
    calendar_heatmap = [
        [d_str, daily_adherence_pct[idx], daily_done_counts[idx]]
        for idx, d_str in enumerate(elapsed_curr_eff)
    ]

    # Weekly cadence & adherence
    w_labels, w_done, w_missed, w_adh, w_perfect = [], [], [], [], []
    acc_done, acc_poss, acc_perf, acc_lbl = 0, 0, 0, None
    for idx, d_str in enumerate(elapsed_curr_eff):
        if acc_lbl is None:
            acc_lbl = d_str
        acc_done += daily_done_counts[idx]
        acc_poss += opportunities[idx]
        if opportunities[idx] and daily_done_counts[idx] == opportunities[idx]:
            acc_perf += 1
        if date.fromisoformat(d_str).weekday() == 6 or idx == len(elapsed_curr_eff) - 1:
            w_labels.append(acc_lbl)
            w_done.append(acc_done)
            w_missed.append(max(0, acc_poss - acc_done))
            w_adh.append(round(acc_done / max(1, acc_poss) * 100.0, 1) if acc_poss else 0.0)
            w_perfect.append(acc_perf)
            acc_done, acc_poss, acc_perf, acc_lbl = 0, 0, 0, None

    # Per-habit 7d rolling adherence trajectories (up to 6 habits cleanly)
    per_habit_rolling = []
    for hid in active_ids[:6]:
        hm = habit_map[hid]
        vals = day_vals[hid]
        thresh = hm["streak_min_value"]
        slots = [eligible(hid, d) for d in elapsed_curr_eff]
        ma7 = rolling([slot and vals.get(d, 0) >= thresh for slot, d in zip(slots, elapsed_curr_eff)], slots)
        per_habit_rolling.append({"id": hid, "title": hm["title"], "ma7": ma7})

    # Habit x Day completion matrix (trailing up to 35 elapsed days)
    matrix_dates = elapsed_curr_eff[-35:]
    matrix_cells = []
    for h_idx, hid in enumerate(active_ids):
        hm = habit_map[hid]
        vals = day_vals[hid]
        thresh = hm["streak_min_value"]
        for d_idx, d_str in enumerate(matrix_dates):
            v = vals.get(d_str, 0)
            tier = 2 if v >= thresh else (1 if v > 0 else 0)
            matrix_cells.append([d_idx, h_idx, tier, v, _fmt_habit_val(v, hm["unit_kind"]), d_str, status(hid, d_str)])

    insights = []
    if habits_breakdown and total_checkins > 0:
        leader = max(habits_breakdown, key=lambda h: (h["window_adherence_pct"], h["window_completed_days"]))
        unit = "w" if leader["weekly"] else "d"
        insights.append({
            "id": "habits_leader",
            "icon": "trophy",
            "text": f"{leader['title']} has the highest consistency in this window ({leader['window_adherence_pct']:.1f}% across {leader['window_completed_days']:,} days).",
            "meta": f"Current streak: {leader['current_streak']}{unit} · Best streak: {leader['longest_streak']}{unit}.",
        })
        peak_wd = max(weekday_adherence, key=lambda r: (r["adherence_pct"], r["done"]))
        if peak_wd["done"] > 0:
            insights.append({
                "id": "habits_peak_weekday",
                "icon": "calendar",
                "text": f"Habit completion peaks on {peak_wd['full_name']} ({peak_wd['adherence_pct']:.0f}% adherence).",
                "meta": f"{peak_wd['done']:,} check-ins out of {peak_wd['possible']:,} possible.",
            })
        if min_logged_day and min_logged_day > window.start.isoformat():
            insights.append({
                "id": "habits_history_floor",
                "icon": "info",
                "text": f"Recorded habit check-ins begin on {min_logged_day}; earlier days in this window have no habit logs.",
                "meta": f"{len(raw_habits)} configured habits ({sum(1 for h in raw_habits if h.get('is_enabled'))} active by default).",
            })
    elif raw_habits:
        insights.append({
            "id": "habits_sparse_history",
            "icon": "info",
            "text": f"{len(habits_breakdown)} habit{'s' if len(habits_breakdown) != 1 else ''} active with {total_checkins:,} recorded check-ins in this window.",
            "meta": "Use the check-in buttons above or sync Super Productivity to start logging daily streaks.",
        })

    if not demo and active_ids:
        from ..workspace import activity_comparisons
        comparisons = activity_comparisons(db, [definitions[k] for k in active_ids], elapsed_curr_eff)
        for item in habits_breakdown:
            item["activity"] = comparisons.get(item["id"], [])

    return {
        "has_data": bool(raw_habits),
        "has_checkins": total_checkins > 0 or bool(raw_days),
        "include_inactive": include_inactive,
        "kpis": kpis,
        "habits_catalog": habits_catalog,
        "selected_habits": active_ids,
        "daily_series": {
            "dates": elapsed_curr_eff,
            "completed": daily_done_counts,
            "possible": opportunities,
            "adherence_pct": daily_adherence_pct,
            "adherence_ma7": adherence_ma7,
        },
        "weekly_series": {
            "labels": w_labels,
            "done": w_done,
            "missed": w_missed,
            "adherence_pct": w_adh,
            "perfect_days": w_perfect,
        },
        "per_habit_rolling": per_habit_rolling,
        "matrix_series": {
            "dates": matrix_dates,
            "habits": [habit_map[hid]["title"] for hid in active_ids],
            "habit_ids": active_ids,
            "cells": matrix_cells,
        },
        "weekday_adherence": weekday_adherence,
        "calendar_heatmap": calendar_heatmap,
        "habits_breakdown": habits_breakdown,
        "insights": insights,
    }
