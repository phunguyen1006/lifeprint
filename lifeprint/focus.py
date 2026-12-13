"""Persistent focus clock. Only local work is added to provider totals."""

import json
import subprocess
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from .config import get_zone, now
from .database import productivity_days, transaction


def state(db, key, default=None):
    row = db.execute("SELECT value FROM app_state WHERE key=?", (key,)).fetchone()
    return json.loads(row[0]) if row else default


def save(db, key, value, *domains):
    db.execute("INSERT OR REPLACE INTO app_state VALUES (?,?)", (key, json.dumps(value)))
    db.executemany("UPDATE analytics_revisions SET revision=revision+1 WHERE domain=?", [(d,) for d in domains])


def work_days(db):
    totals = {d: v[0] for d, v in productivity_days(db).items()}
    totals.update(db.execute("SELECT day,sum(milliseconds)/60000.0 FROM sp_task_work GROUP BY day"))
    for day, ms in db.execute("SELECT day,sum(ms) FROM focus_log WHERE remote=0 GROUP BY day"):
        totals[day] = totals.get(day, 0) + ms / 60000
    return totals


def task_totals(db):
    """Include locally recorded time in estimates without modifying provider rows."""
    return dict(
        db.execute("SELECT target,sum(ms) FROM focus_log WHERE kind='task' AND remote=0 GROUP BY target")
    )


def selected(db, kind, target):
    if kind == "free":
        return "Focus", ""
    if kind == "task" and not target.startswith("pending:"):
        row = db.execute("SELECT title,project_id FROM sp_tasks WHERE id=? AND is_done=0", (target,)).fetchone()
        if row:
            return tuple(row)
    if kind == "habit":
        row = db.execute("SELECT title,type FROM sp_habits WHERE id=? AND is_enabled=1", (target,)).fetchone()
        prefs = state(db, "habit:" + target, {})
        if row and not prefs.get("archived"):
            return prefs.get("title", row[0]), ""
    raise ValueError("Choose an available habit or an open synced task.")


def record(db, clock, end, zone, completed):
    from .habits import add_progress

    habit = None
    if clock["kind"] == "habit":
        hid = clock["target"]
        prefs = state(db, "habit:" + hid, {})
        row = db.execute("SELECT type FROM sp_habits WHERE id=? AND is_enabled=1", (hid,)).fetchone()
        if row and not (prefs.get("archived") or prefs.get("auto") or prefs.get("rules")):
            habit = row[0]
    start = datetime.fromtimestamp(clock["started"], timezone.utc)
    finish = datetime.fromtimestamp(end, timezone.utc)
    while start < finish:
        day = start.astimezone(zone).date()
        midnight = datetime.combine(day + timedelta(days=1), datetime.min.time(), zone)
        stop = min(finish, midnight.astimezone(timezone.utc))
        ms = round((stop - start).total_seconds() * 1000)
        db.execute(
            "INSERT INTO focus_log VALUES(?,?,?,?,?,?,?,?)",
            (
                clock["id"],
                day.isoformat(),
                start.timestamp(),
                ms,
                clock["kind"],
                clock["target"],
                clock["project"],
                int(clock["remote"]),
            ),
        )
        if habit and day.isoformat() not in prefs.get("skips", []):
            if habit == "StopWatch":
                add_progress(db, hid, day.isoformat(), ms, finish)
            elif habit == "ClickCounter" and completed and stop == finish and clock.get("credit"):
                add_progress(db, hid, day.isoformat(), 1, finish)
        start = stop
    clock["elapsed"] += max(0, end - clock["started"])


def control(db, paths, cfg, request, instant=None):
    instant = instant or now()
    stamp = instant.timestamp()
    zone = get_zone(cfg["timezone"])
    op = request["op"]
    notify = remote_op = None
    with transaction(db):
        clock = state(db, "focus")
        if op == "start":
            if clock:
                raise ValueError("Finish the active session first.")
            kind, target = request["kind"], request.get("target", "")
            title, project = selected(db, kind, target)
            work, rest = int(request["work"]), int(request["rest"])
            if not 0 <= work <= 720 or not 1 <= rest <= 120:
                raise ValueError("Choose 0–720 focus minutes and 1–120 break minutes.")
            if kind == "habit":
                prefs = state(db, "habit:" + target, {})
                if prefs.get("timer") or instant.astimezone(zone).date().isoformat() in prefs.get("skips", []):
                    raise ValueError("Stop the habit timer or resume this day first.")
            clock = dict(
                id=uuid4().hex,
                kind=kind,
                target=target,
                title=title,
                project=project,
                work=work,
                rest=rest,
                remote=kind == "task" and bool(request.get("remote")),
                phase="work",
                started=stamp,
                elapsed=0,
                round=1,
                paused=False,
                credit=bool(work and request.get("credit")),
            )
        elif not clock or request.get("id") != clock["id"]:
            raise ValueError("This session changed. Refresh and try again.")
        phase = clock["phase"]
        limit = clock.get(phase, 0) * 60
        deadline = clock["started"] + limit - clock["elapsed"]
        expired = limit and stamp >= deadline and not clock["paused"]
        if op == "tick" and not expired:
            return
        if op in ("start", "resume", "next"):
            if op == "resume" and (not clock["paused"] or phase == "ready"):
                raise ValueError("The clock is already running.")
            if op == "next":
                if phase != "ready":
                    raise ValueError("Wait for the next session.")
                clock.update(phase="work", elapsed=0, round=clock["round"] + 1, id=uuid4().hex)
            clock.update(started=stamp, paused=False)
            api = state(db, "sp_api_state", {})
            if clock["phase"] == "work":
                if op != "start":
                    clock["title"], clock["project"] = selected(db, clock["kind"], clock["target"])
                if not clock["remote"] and api.get("connected") and api.get("current_task_id"):
                    raise ValueError("Stop the Super Productivity timer before recording local time.")
            if clock["remote"] and clock["phase"] == "work":
                if (
                    not cfg["enabled"]
                    or not api.get("connected")
                    or api.get("current_task_id") not in ("", None, clock["target"])
                ):
                    raise ValueError("Connect Super Productivity and stop other tasks first.")
                remote_op = "track"
        elif op in ("tick", "pause", "stop", "skip"):
            if op == "skip" and phase != "rest":
                raise ValueError("Only breaks can be skipped.")
            if op == "pause" and (clock["paused"] or phase == "ready"):
                raise ValueError("The clock is already paused.")
            if not clock["paused"] and phase == "work":
                record(db, clock, deadline if expired else stamp, zone, expired)
                if clock["remote"]:
                    remote_op = "stop"
            if op == "stop":
                clock = None
            elif expired or op == "skip":
                on_break = phase == "work"
                clock.update(
                    phase="rest" if on_break else "ready", started=stamp, elapsed=0, paused=not on_break
                )
                notify = "Time for a break." if on_break else "Ready for your next focus session."
            else:
                if phase == "rest":
                    clock["elapsed"] += max(0, stamp - clock["started"])
                clock["paused"] = True
        else:
            raise ValueError("Unknown focus action.")
        if remote_op:
            task = (clock or state(db, "focus"))["target"]
            db.execute(
                """INSERT INTO sp_pending_ops(op,task_id,payload_json,created_at,target_url)
                          VALUES(?,?,?,?,?)""",
                (remote_op, task, json.dumps({"focus": task}), instant.isoformat(), cfg["sp-api-url"]),
            )
        save(db, "focus", clock, "tasks", "habits", "schedule")
    if remote_op:
        from .service import enqueue

        enqueue(paths, "sp_tasks")
    if notify:
        try:
            subprocess.Popen(
                ["notify-send", "Lifeprint", notify], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
            )
        except OSError:
            pass
    return True


def tick(db, paths, cfg, instant):
    clock = state(db, "focus")
    if clock and not clock["paused"] and clock[clock["phase"]]:
        if instant.timestamp() - clock["started"] + clock["elapsed"] >= clock[clock["phase"]] * 60:
            try:
                return control(db, paths, cfg, {"op": "tick", "id": clock["id"]}, instant)
            except ValueError:
                return False
