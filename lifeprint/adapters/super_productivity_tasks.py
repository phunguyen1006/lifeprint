"""Two-way Super Productivity TodoList sync via Local REST API and offline backup + write queue."""

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from .common import NoRedirect, SyncError
from .super_productivity import MAX_BACKUP_BYTES, backup_tasks, file_stamp, latest_backup, task_work, valid_task_id
from ..sp_activity import forget_completion, remember_completion, tag_ids
from ..sp_scope import (PENDING, TIMER_EXPIRED, activate_provider, active_scope, provider_scope,
                        queue_change, remove_change, retire)
from ..config import file_lock, get_zone, now
from ..sp_credentials import lookup
from ..database import transaction, valid_day
from ..task_details import link_shortcuts
from ..inputs import decode_json, read_input

DEFAULT_PROJECT_COLOR = "#90BBA5"
RGB_RE = re.compile(r"rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})", re.IGNORECASE)
MAX_API_BYTES = 16 * 1024 * 1024


def normalize_sp_color(raw, fallback=DEFAULT_PROJECT_COLOR):
    """Normalize #rgb, #rrggbb, and rgb(r, g, b) theme strings to #RRGGBB."""
    if not isinstance(raw, str):
        return fallback
    s = raw.strip()
    if s.startswith("#"):
        body = s[1:]
        if len(body) == 3 and all(c in "0123456789abcdefABCDEF" for c in body):
            return "#" + "".join(c * 2 for c in body).upper()
        if len(body) in (6, 8) and all(c in "0123456789abcdefABCDEF" for c in body):
            return "#" + body[:6].upper()
        return fallback
    m = RGB_RE.match(s)
    if m:
        r, g, b = (max(0, min(255, int(m.group(i)))) for i in (1, 2, 3))
        return f"#{r:02X}{g:02X}{b:02X}"
    return fallback


class RequestError(SyncError):
    def __init__(self, status, message, *, permanent=False, uncertain=False):
        super().__init__(status, message)
        self.permanent = permanent
        self.uncertain = uncertain


class SpRestClient:
    """Loopback-only HTTP client for Super Productivity v20+ Local REST API."""

    def __init__(self, base_url, token, opener=None):
        u = urllib.parse.urlsplit(base_url or "http://127.0.0.1:3876")
        if u.scheme.lower() != "http" or (u.hostname or "").lower() not in ("127.0.0.1", "localhost"):
            raise SyncError("error", "Super Productivity REST API must target 127.0.0.1.")
        self.base_url = f"http://{u.hostname}:{u.port or 3876}"
        self.token = (token or "").strip()
        self.opener = opener or urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))

    def request(self, method, path, body=None, timeout=4.0):
        if not self.token:
            raise SyncError("authentication_required", "Enter your Super Productivity Access Token in Settings.")
        url = self.base_url + path
        raw_body = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            url,
            data=raw_body,
            method=method,
            headers={
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/json",
                "Content-Type": "application/json",
            },
        )
        try:
            with self.opener.open(req, timeout=timeout) as resp:
                raw = resp.read(MAX_API_BYTES + 1)
                if len(raw) > MAX_API_BYTES:
                    raise RequestError("error", "Super Productivity response exceeded limit.", uncertain=True)
                payload = json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            with exc:
                if exc.code in (401, 403):
                    raise RequestError("authentication_required", "Check the Super Productivity Access Token.") from None
                if exc.code == 429:
                    raise RequestError("disconnected", "Super Productivity is temporarily unavailable.") from None
                raise RequestError(
                    "error", f"Super Productivity API error ({exc.code}).",
                    permanent=400 <= exc.code < 500,
                    uncertain=exc.code >= 500,
                ) from None
        except urllib.error.URLError as exc:
            refused = isinstance(exc.reason, ConnectionRefusedError)
            raise RequestError("disconnected", "Open Super Productivity to sync live tasks.",
                               uncertain=not refused) from None
        except (OSError, ValueError):
            raise RequestError("disconnected", "Super Productivity did not return a confirmed response.",
                               uncertain=True) from None
        if not isinstance(payload, dict) or not payload.get("ok"):
            raise RequestError("error", "Super Productivity did not confirm the request.", uncertain=True)
        return payload.get("data")


def _normalize_project_row(proj, stamp_iso):
    pid = str(proj.get("id") or "")
    if not pid:
        return None
    theme = proj.get("theme") if isinstance(proj.get("theme"), dict) else {}
    color = normalize_sp_color(theme.get("primary") or proj.get("color"))
    task_ids = [str(x) for x in (proj.get("taskIds") or []) if isinstance(x, str)]
    return (
        pid[:128],
        (str(proj.get("title") or "Untitled")[:200]).strip() or "Untitled",
        color,
        json.dumps(task_ids, ensure_ascii=False),
        1 if proj.get("isArchived") else 0,
        stamp_iso,
    )


def _normalize_task_row(task, order_index):
    tid = task.get("id")
    if not valid_task_id(tid):
        return None
    raw_due = task.get("dueDay") or ""
    due_day = ""
    if isinstance(raw_due, str) and len(raw_due) >= 10:
        try:
            due_day = valid_day(raw_due[:10])
        except ValueError:
            due_day = ""
    return (
        tid,
        (str(task.get("title") or "Untitled task")[:400]).strip() or "Untitled task",
        str(task.get("projectId") or "")[:128],
        str(task.get("parentId") or "")[:128],
        due_day,
        "",  # Private task notes are never copied into Lifeprint's SQLite store.
        1 if task.get("isDone") else 0,
        int(task["doneOn"]) if isinstance(task.get("doneOn"), int) else None,
        max(0, int(task.get("timeSpent") or 0)),
        max(0, int(task.get("timeEstimate") or 0)),
        json.dumps(tag_ids(task.get("tagIds")), ensure_ascii=False),
        int(order_index),
        int(task.get("created") or 0),
        int(task.get("modified") or 0),
    )


def extract_tasks_from_backup(backup_obj):
    """Extract active projects and tasks from a Super Productivity backup JSON export."""
    state = backup_obj.get("data", backup_obj)
    stamp_iso = now().isoformat()

    proj_entities = (state.get("project") or {}).get("entities") or {}
    proj_ids = (state.get("project") or {}).get("ids") or list(proj_entities.keys())
    projects = []
    archived_proj_ids = set()
    order_lookup = {}
    for pid in proj_ids:
        proj = proj_entities.get(pid)
        if not isinstance(proj, dict):
            continue
        if proj.get("isArchived") or proj.get("isHiddenFromMenu"):
            if proj.get("isArchived"):
                archived_proj_ids.add(str(pid))
            continue
        row = _normalize_project_row(proj, stamp_iso)
        if row:
            projects.append(row)
            for idx, tid in enumerate(proj.get("taskIds") or []):
                order_lookup.setdefault(tid, idx)

    task_entities = (state.get("task") or {}).get("entities") or {}
    task_ids = (state.get("task") or {}).get("ids") or list(task_entities.keys())
    tasks = []
    for fallback_idx, tid in enumerate(task_ids):
        task = task_entities.get(tid)
        if not isinstance(task, dict):
            continue
        pid = str(task.get("projectId") or "")
        if pid in archived_proj_ids:
            continue
        row = _normalize_task_row(task, order_lookup.get(tid, fallback_idx + 10_000))
        if row:
            tasks.append(row)
    return projects, tasks


def extract_tasks_from_rest(client):
    """Fetch live active projects, active tasks (including done), and current tracking ID."""
    status_data = client.request("GET", "/status")
    if not isinstance(status_data, dict) or "currentTaskId" not in status_data:
        raise SyncError("error", "Could not verify the current Super Productivity timer.")
    proj_list = client.request("GET", "/projects")
    task_list = client.request("GET", "/tasks?source=active&includeDone=true")
    if (not isinstance(proj_list, list) or not isinstance(task_list, list)
            or any(not isinstance(item, dict) or not valid_task_id(item.get("id")) for item in (*proj_list, *task_list))
            or len({t["id"] for t in task_list}) != len(task_list)):
        raise SyncError("error", "Super Productivity returned an incomplete task snapshot.")
    stamp_iso = now().isoformat()

    projects = []
    order_lookup = {}
    for proj in proj_list:
        if not isinstance(proj, dict) or proj.get("isArchived") or proj.get("isHiddenFromMenu"):
            continue
        row = _normalize_project_row(proj, stamp_iso)
        if row:
            projects.append(row)
            for idx, tid in enumerate(proj.get("taskIds") or []):
                order_lookup.setdefault(tid, idx)

    tasks = []
    for fallback_idx, task in enumerate(task_list):
        if not isinstance(task, dict):
            continue
        row = _normalize_task_row(task, order_lookup.get(task.get("id"), fallback_idx + 10_000))
        if row:
            tasks.append(row)

    current_id = (status_data or {}).get("currentTaskId") if isinstance(status_data, dict) else None
    return projects, tasks, (str(current_id) if current_id else ""), task_list, bool(status_data.get("trackingOnOtherDevice"))


def _set_api_state(db, *, connected, configured=False, error="", current_task_id="", source_mode="backup", other_device=False, inbox_excluded=(), link_sources=None):
    payload = json.dumps(
        {
            "connected": bool(connected),
            "sampled": now().timestamp(),
            "other_device": other_device,
            "link_sources": link_sources or {},
            "inbox_excluded": inbox_excluded,
            "configured": bool(configured or connected),
            "error": str(error or "")[:240],
            "current_task_id": str(current_task_id or ""),
            "mode": source_mode,
        },
        ensure_ascii=False,
    )
    db.execute("INSERT OR REPLACE INTO app_state(key,value) VALUES ('sp_api_state',?)", (payload,))


def _get_api_state(db):
    row = db.execute("SELECT value FROM app_state WHERE key='sp_api_state'").fetchone()
    if not row:
        return {"connected": False, "error": "", "current_task_id": "", "mode": "backup"}
    try:
        obj = json.loads(row[0])
        if isinstance(obj, dict):
            return obj
    except ValueError:
        pass
    return {"connected": False, "error": "", "current_task_id": "", "mode": "backup"}


def _replace_tasks_cache(db, projects, tasks, *, partial=False):
    old_projects = {tuple(r)[:-1] for r in db.execute("SELECT * FROM sp_projects")}
    if old_projects != {p[:-1] for p in projects}:
        if not partial:
            db.execute("DELETE FROM sp_projects")
        db.executemany("INSERT OR REPLACE INTO sp_projects VALUES (?,?,?,?,?,?)", projects)
    old_tasks = {r[0]: tuple(r) for r in db.execute("SELECT * FROM sp_tasks")}
    incoming = {task[0]: task for task in tasks}
    removed = set() if partial else old_tasks.keys() - incoming.keys()
    for tid in incoming.keys() - old_tasks.keys():
        forget_completion(db, tid)
    if removed:
        for tid in removed:
            remember_completion(db, old_tasks[tid])
        from ..workspace import retain_completions
        retain_completions(db, {tid: {"is_done": old_tasks[tid][6], "done_on": old_tasks[tid][7]} for tid in removed})
        db.executemany("DELETE FROM sp_tasks WHERE id=?", [(tid,) for tid in removed])
    db.executemany(
        """INSERT OR REPLACE INTO sp_tasks
           (id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        [task for tid, task in incoming.items() if old_tasks.get(tid) != task],
    )


def _apply_pending_overlay(db, target_url):
    """Re-apply offline queued operations over a fresh backup snapshot so pending local edits stay visible."""
    ops = db.execute(PENDING + " WHERE s.value=? AND o.target_url=? ORDER BY o.seq",
                     (active_scope(db), target_url)).fetchall()
    for row in ops:
        op, tid = row["op"], row["task_id"]
        payload = json.loads(row["payload_json"])
        stamp = int(datetime.fromisoformat(row["created_at"]).timestamp() * 1000)
        if op == "add":
            cur_min = db.execute("SELECT coalesce(min(sort_order), 0) FROM sp_tasks WHERE id NOT LIKE 'pending:%'").fetchone()[0]
            db.execute(
                """INSERT OR REPLACE INTO sp_tasks
                   (id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
                   VALUES (?,?,?,?,?,'',0,NULL,0,?,'[]',?,?,?)""",
                (
                    tid,
                    payload.get("title", "Untitled task"),
                    payload.get("projectId", "INBOX_PROJECT"),
                    payload.get("parentId", ""),
                    payload.get("dueDay") or "",
                    payload.get("timeEstimate", 0),
                    cur_min - row["seq"],
                    stamp,
                    stamp,
                ),
            )
        elif op == "patch":
            if "isDone" in payload:
                done = 1 if payload["isDone"] else 0
                done_on = stamp if done else None
                db.execute("UPDATE sp_tasks SET is_done=?, done_on=? WHERE id=?", (done, done_on, tid))
            if "projectId" in payload:
                db.execute("UPDATE sp_tasks SET project_id=? WHERE id=?", (payload["projectId"], tid))
            if "title" in payload:
                db.execute("UPDATE sp_tasks SET title=? WHERE id=?", (payload["title"], tid))
            if "dueDay" in payload and not ("expectedDay" in payload and row["state"] == "attention"):
                db.execute("UPDATE sp_tasks SET due_day=? WHERE id=?", (payload["dueDay"] or "", tid))


def _write_work(db, timelines, *, complete=False):
    """Replace only observed timelines, or reconcile all IDs on a verified full backup."""
    if complete:
        old = defaultdict(list)
        for row in db.execute("SELECT * FROM sp_task_work ORDER BY task_id,day"):
            old[row[0]].append(tuple(row))
        for tid in old.keys() - timelines.keys():
            timelines[tid] = []
    for tid, rows in timelines.items():
        if rows is None:
            continue
        prior = old[tid] if complete else [tuple(r) for r in db.execute(
            "SELECT * FROM sp_task_work WHERE task_id=? ORDER BY day", (tid,))]
        if prior == sorted(rows):
            continue
        kept_days = {r[1] for r in rows}
        retire(db, "work", (r for r in prior if r[1] not in kept_days))
        db.execute("DELETE FROM sp_task_work WHERE task_id=?", (tid,))
        db.executemany("INSERT INTO sp_task_work VALUES (?,?,?,?)", rows)


def _timelines(tasks, *, strict=False):
    result = {}
    for task in tasks:
        if not isinstance(task, dict) or not valid_task_id(task.get("id")):
            continue
        try:
            result[task["id"]] = task_work(task)
        except (ValueError, TypeError):
            if strict:
                raise
            # An incomplete live task must leave its last valid timeline intact.
    return result


def record_task_work(db, tasks):
    """Apply a partial observation, such as an active-only REST response."""
    with transaction(db):
        _write_work(db, _timelines(tasks))


def _validate_backup(backup_data):
    records, complete = backup_tasks(backup_data)
    return records, complete, _timelines(records, strict=True)


def _matching_tasks(client, body):
    tasks = client.request("GET", "/tasks?source=active&includeDone=true")
    if not isinstance(tasks, list) or any(not isinstance(t, dict) or not valid_task_id(t.get("id")) for t in tasks):
        raise SyncError("error", "Could not verify the current remote task list.")
    matches = {t["id"] for t in tasks if str(t.get("title") or "").strip() == body["title"]
               and (t.get("projectId") or "INBOX_PROJECT") == body.get("projectId", "INBOX_PROJECT")
               and (t.get("dueDay") or "") == body.get("dueDay", "")}
    return {t["id"] for t in tasks}, matches


def _confirm_task(db, row, real_id):
    """Resolve a provisional identity and dependent edits in the caller's transaction."""
    local_id = row["task_id"]
    if not valid_task_id(real_id) or not local_id.startswith("pending:") or row["scope"] != active_scope(db):
        raise ValueError("Cannot confirm this task in the selected Super Productivity source.")
    db.execute("INSERT INTO sp_task_id_map VALUES (?,?,?)", (local_id, real_id, row["target_url"]))
    # Explicit linking can choose an existing provider task. Its current fields win.
    db.execute("UPDATE OR IGNORE sp_tasks SET id=? WHERE id=?", (real_id, local_id))
    db.execute("DELETE FROM sp_tasks WHERE id=?", (local_id,))
    db.execute("UPDATE sp_tasks SET parent_id=? WHERE parent_id=?", (real_id, local_id))
    db.execute("UPDATE routine_history SET parent_id=? WHERE parent_id=?", (real_id, local_id))
    # A past release accidentally archived optimistic completions. Never turn one
    # into a real completion, especially after the provider has reopened the task.
    forget_completion(db, local_id)
    db.execute("UPDATE OR IGNORE sp_task_work SET task_id=? WHERE task_id=?", (real_id, local_id))
    retire(db, "work", db.execute("SELECT * FROM sp_task_work WHERE task_id=?", (local_id,)).fetchall())
    db.execute("DELETE FROM sp_task_work WHERE task_id=?", (local_id,))
    db.execute("UPDATE calendar_task_links SET task_id=? WHERE task_id=?", (real_id, local_id))
    db.execute("UPDATE focus_log SET target=? WHERE kind='task' AND target=?", (real_id, local_id))
    dependents = db.execute(PENDING + """
        WHERE s.value=? AND o.target_url=? AND seq>? AND task_id=?""",
        (row["scope"], row["target_url"], row["seq"], local_id)).fetchall()
    for change in dependents:
        payload = json.loads(change["payload_json"])
        for key in ("taskId", "focus", "parentId"):
            if payload.get(key) == local_id:
                payload[key] = real_id
        db.execute("UPDATE sp_pending_ops SET task_id=?,payload_json=? WHERE seq=?",
                   (real_id, json.dumps(payload), change["seq"]))


def _finish_operation(db, row, real_id=""):
    if real_id and row["op"] == "add":
        _confirm_task(db, row, real_id)
    remove_change(db, row["seq"])


def _mark(db, seq, state, message="", baseline=None):
    if baseline is None:
        db.execute("UPDATE sp_pending_ops SET state=?,error=? WHERE seq=?", (state, message, seq))
    else:
        db.execute("UPDATE sp_pending_ops SET state=?,error=?,baseline_json=? WHERE seq=?",
                   (state, message, json.dumps(sorted(baseline)), seq))


def _timed(task):
    return any(task.get(key) for key in ("dueWithTime", "plannedAt", "hasPlannedTime", "reminderId"))


def _dated_tasks(db, tasks, *, authoritative=False):
    """Apply a local day only to the exact remote completion it was saved for."""
    from ..focus import state
    dates = state(db, "completion_dates", {})
    if not dates:
        return tasks
    result = []
    dirty = False
    for task in tasks:
        tid = task[0]
        if tid in dates:
            stamp, local = dates[tid]
            if task[6] and task[7] == stamp:
                task = (*task[:7], local, *task[8:])
            elif authoritative:
                del dates[tid]
                dirty = True
        result.append(task)
    if dirty:
        db.execute("UPDATE app_state SET value=? WHERE key='completion_dates'", (json.dumps(dates),))
    return result


def _inbox_patch(client, path, target, payload, created):
    # Never replay a day change over a newer schedule, reminder or active timer.
    task = client.request("GET", path)
    if (not isinstance(task, dict) or task.get("id") != target or task.get("isDone")
            or task.get("parentId") or task.get("subTaskIds") or _timed(task)):
        return False
    day = task.get("dueDay") or ""
    backdate = "completionDate" in payload
    if not backdate and day == (payload["dueDay"] or ""):
        return True
    status = client.request("GET", "/status")
    if (now().astimezone(get_zone(payload["zone"])).date().isoformat() != payload["inboxDay"]
            or day != payload["expectedDay"] or not isinstance(status, dict) or "currentTaskId" not in status
            or status["currentTaskId"] == target or status.get("trackingOnOtherDevice")
            or not 0 <= (now() - datetime.fromisoformat(created)).total_seconds() <= 150):
        return False
    # v20.1 filters doneOn out of PATCH. Bind the correction only after a
    # read-back, never to a speculative timestamp or an unrelated completion.
    client.request("PATCH", path, body={"isDone": True} if backdate else {"dueDay": payload["dueDay"]})
    updated = client.request("GET", path)
    if not isinstance(updated, dict) or updated.get("id") != target:
        return False
    if backdate:
        stamp = updated.get("doneOn")
        return stamp if updated.get("isDone") and type(stamp) is int and stamp > 0 else False
    return (updated.get("dueDay") or "") == (payload["dueDay"] or "")


def _flush_pending_ops(db, client, target_url, scope):
    rows = db.execute(PENDING + " WHERE s.value=? AND o.target_url=? ORDER BY o.seq",
                      (scope, target_url)).fetchall()
    processed = 0
    for original in rows:
        seq = original["seq"]
        if active_scope(db) != scope:
            break
        # A preceding add may just have remapped this dependent change.
        row = db.execute(PENDING + " WHERE o.seq=?", (seq,)).fetchone()
        if row is None:
            continue
        op, target = row["op"], row["task_id"]
        payload = json.loads(row["payload_json"])
        if row["state"] == "sending":
            _mark(db, seq, "attention", "An earlier request may have reached Super Productivity.")
            row = db.execute("SELECT * FROM sp_pending_ops WHERE seq=?", (seq,)).fetchone()
        if row["state"] == "attention":
            if op == "add" and row["error"].startswith(("An earlier", "Creation unconfirmed")):
                matches = _matching_tasks(client, payload)[1] - set(json.loads(row["baseline_json"]))
                if matches:
                    db.execute("UPDATE sp_pending_ops SET error=? WHERE seq=? AND state='attention'",
                               ("Creation unconfirmed. Check matching remote tasks: "
                                + ", ".join(sorted(matches)[:3]), seq))
            continue
        if target.startswith("pending:") and op != "add":
            continue
        if db.execute(PENDING + """ WHERE s.value=? AND o.target_url=? AND task_id=? AND seq<?
                  AND state='attention' AND NOT (op IN ('track','stop') AND error=?)""",
                      (scope, target_url, target, seq, TIMER_EXPIRED)).fetchone():
            continue
        if op in ("track", "stop") and (now() - datetime.fromisoformat(row["created_at"])).total_seconds() > 60:
            _mark(db, seq, "attention", TIMER_EXPIRED)
            continue
        real_id = ""
        try:
            if op == "add":
                existing, before = _matching_tasks(client, payload)
                if row["state"] == "recheck" and before - set(json.loads(row["baseline_json"])):
                    _mark(db, seq, "attention", "Creation unconfirmed. Check matching remote tasks before retrying.")
                    continue
                _mark(db, seq, "sending", baseline=before)
                created = client.request("POST", "/tasks", body=payload)
                real_id = created.get("id") if isinstance(created, dict) else None
                if (not valid_task_id(real_id) or real_id in existing
                        or db.execute("""SELECT 1 FROM sp_tasks WHERE id=? UNION ALL
                                         SELECT 1 FROM routine_history WHERE id=? UNION ALL
                                         SELECT 1 FROM sp_task_id_map WHERE remote_id=?""", (real_id,) * 3).fetchone()):
                    raise RequestError("error", "Unconfirmed task creation.", uncertain=True)
            elif op == "patch":
                path = f"/tasks/{urllib.parse.quote(target, safe='')}"
                if "guard" in payload:
                    if not _guarded_patch(client, path, target, payload, row["created_at"]):
                        _mark(db, seq, "attention", "Task changed or edit expired. Check Super Productivity.")
                        continue
                elif "expectedDay" in payload:
                    confirmed = _inbox_patch(client, path, target, payload, row["created_at"])
                    if not confirmed:
                        _mark(db, seq, "attention", "Schedule changed or request expired. Check Super Productivity.")
                        continue
                else:
                    client.request("PATCH", path, body=payload)
            elif op in ("track", "stop"):
                if payload.get("focus") or "expected" in payload:
                    status = client.request("GET", "/status")
                    if not isinstance(status, dict) or "currentTaskId" not in status:
                        raise SyncError("error", "Could not verify the active task.")
                    active = status.get("currentTaskId")
                    if (op == "stop" and not active) or (op == "track" and active == target):
                        with transaction(db):
                            _finish_operation(db, row)
                        processed += 1
                        continue
                    if "expected" in payload:
                        conflict = (active or "") != payload["expected"] or status.get("trackingOnOtherDevice")
                        clock = db.execute("SELECT value FROM app_state WHERE key='focus'").fetchone()
                        conflict = conflict or (clock and json.loads(clock[0]))
                    else:
                        conflict = (op == "stop" and active != target) or (op == "track" and active and active != target)
                    if conflict:
                        _mark(db, seq, "attention", "Focus changed in Super Productivity. Check the active timer.")
                        continue
                endpoint = "/task-control/stop" if op == "stop" else "/task-control/current"
                _mark(db, seq, "sending")
                client.request("POST", endpoint, body={"taskId": target} if op == "track" else {})
        except SyncError as exc:
            permanent = getattr(exc, "permanent", exc.status == "error")
            uncertain = getattr(exc, "uncertain", not permanent)
            sent = op == "add" and db.execute(
                "SELECT state FROM sp_pending_ops WHERE seq=?", (seq,)
            ).fetchone()[0] == "sending"
            if sent and uncertain:
                _mark(db, seq, "attention", "Creation unconfirmed. Check Super Productivity before retrying.")
            elif uncertain and op in ("track", "stop"):
                _mark(db, seq, "attention", "The focus timer response was unconfirmed. Check Super Productivity.")
            elif permanent:
                _mark(db, seq, "attention", "Super Productivity rejected this change.")
            else:
                state = "recheck" if row["state"] == "recheck" else "retrying"
                _mark(db, seq, state, "Waiting for Super Productivity.")
                raise
            continue
        with transaction(db):
            if op == "patch" and "expectedDay" in payload and "completionDate" in payload:
                if active_scope(db) != scope:
                    _mark(db, seq, "attention", "Source changed. Verify completion in Super Productivity.")
                    break
                from ..focus import state
                dates = state(db, "completion_dates", {})
                dates[target] = [confirmed, payload["completionDate"]]
                db.execute("INSERT OR REPLACE INTO app_state VALUES ('completion_dates',?)", (json.dumps(dates),))
                db.execute("UPDATE sp_tasks SET is_done=1,done_on=? WHERE id=?", (payload["completionDate"], target))
            if active_scope(db) != scope and op == "add":
                _mark(db, seq, "attention", "Creation unconfirmed. Check the original Super Productivity source.")
                break
            _finish_operation(db, row, real_id)
        processed += 1
    return processed


def flush_pending_ops(db, client, target_url="http://127.0.0.1:3876", *, scope=None):
    """Serialize replay across processes, including direct sync invocations."""
    scope = scope or active_scope(db)
    path = next(row[2] for row in db.execute("PRAGMA database_list") if row[1] == "main")
    if not path:
        return _flush_pending_ops(db, client, target_url, scope)
    with file_lock(Path(path).with_suffix(".task-replay.lock")):
        return _flush_pending_ops(db, client, target_url, scope)


def resolve_operation(db, seq, remote_id, retry, *, target_url="http://127.0.0.1:3876"):
    with transaction(db):
        row = db.execute(PENDING + " WHERE o.seq=?", (seq,)).fetchone()
        if row is None:
            raise ValueError("This change does not need attention.")
        if row["scope"] and (row["target_url"] != target_url or row["scope"] != active_scope(db)):
            raise ValueError("Reconnect the original Super Productivity source to resolve this change.")
        if not row["scope"] and (remote_id or retry):
            raise ValueError("The original source is unknown. Review this change before discarding it.")
        if row["scope"] and row["state"] != "attention":
            raise ValueError("This change does not need attention.")
        if remote_id and (row["op"] != "add" or not valid_task_id(remote_id) or not db.execute(
                "SELECT 1 FROM sp_tasks WHERE id=?", (remote_id,)).fetchone()):
            raise ValueError("Choose a synced task to link.")
        if retry:
            if row["op"] in ("track", "stop"):
                raise ValueError("Use the focus timer controls to send a new request.")
            ambiguous = row["op"] == "add" and row["error"].startswith(("An earlier", "Creation unconfirmed"))
            _mark(db, seq, "recheck" if ambiguous else "pending")
        else:
            if row["op"] == "add" and not remote_id:
                for dependent in db.execute(PENDING + " WHERE task_id=? AND s.value IS ? AND target_url=?",
                                            (row["task_id"], row["scope"], row["target_url"])).fetchall():
                    remove_change(db, dependent["seq"])
                if row["scope"]:
                    db.execute("DELETE FROM sp_tasks WHERE id=?", (row["task_id"],))
                    forget_completion(db, row["task_id"])
            _finish_operation(db, row, remote_id or "")
            if remote_id:
                _apply_pending_overlay(db, target_url)
    return {"ok": True, "seq": seq}


@dataclass
class _Backup:
    records: list
    complete: bool
    timelines: dict
    projects: list
    tasks: list
    tags: dict | None
    stamp: str | None


def _read_backup(db, paths, cfg, backup_data):
    stamp = None
    if backup_data is None:
        path = latest_backup(cfg.get("super-productivity-path", ""), paths)
        before = file_stamp(path)
        stamp = json.dumps([2, before])
        previous = db.execute("SELECT value FROM app_state WHERE key='sp_tasks_backup'").fetchone()
        if previous and previous[0] == stamp:
            return None
        backup_data = decode_json(read_input(path, MAX_BACKUP_BYTES))
        if file_stamp(path) != before:
            return None
    records, complete, timelines = _validate_backup(backup_data)
    projects, tasks = extract_tasks_from_backup(backup_data)
    tags = backup_data.get("data", backup_data).get("tag")
    names = tags.get("entities", {}) if isinstance(tags, dict) else None
    return _Backup(records, complete, timelines, projects, tasks, names, stamp)


def _reconcile_backup(db, backup, active):
    from ..routines import task_sources

    task_sources(db, backup.records, backup.tags)
    _write_work(db, backup.timelines, complete=backup.complete)
    # Full exports include both archive tiers. Active-only responses cannot
    # establish that work or a previously archived completion was removed.
    archived = {}
    for raw in backup.records:
        if raw["id"] not in active and raw.get("isDone") and raw.get("doneOn"):
            task = _normalize_task_row(raw, 0)
            if task and task[7]:
                archived[task[0]] = task
    if backup.complete:
        previous = {r[0]: tuple(r) for r in db.execute("SELECT * FROM routine_history")}
        removed = previous.keys() - archived.keys() - active
        if removed:
            retire(db, "history", (previous[tid] for tid in removed))
            for tid in removed:
                extra = db.execute("SELECT value FROM app_state WHERE key=?", ("sp_history:" + tid,)).fetchone()
                if extra:
                    retire(db, "details", [(tid, extra[0])])
                forget_completion(db, tid)
    for task in _dated_tasks(db, archived.values()):
        remember_completion(db, task)
    if backup.stamp:
        db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_tasks_backup',?)", (backup.stamp,))


def sync_tasks_state(db, paths, cfg, *, backup_data=None, rest_client=None):
    """Fetch outside the write lock, then publish the validated projection as one unit."""
    from ..routines import task_sources

    scope = activate_provider(db, cfg)
    token = lookup(paths) if rest_client is None else ""
    client = rest_client or (SpRestClient(cfg["sp-api-url"], token) if token else None)
    try:
        backup = _read_backup(db, paths, cfg, backup_data)
    except (SyncError, OSError, ValueError, AttributeError, TypeError, OverflowError):
        if backup_data is not None:
            raise
        backup = None

    api_err = ""
    live = None
    if client is not None:
        try:
            flush_pending_ops(db, client, cfg["sp-api-url"], scope=scope)
            live = extract_tasks_from_rest(client)
        except SyncError as exc:
            api_err = str(exc)

    # Only a UI hint crosses the snapshot boundary. Verify again on click.
    shortcuts = link_shortcuts(live[3]) if live else {}
    with transaction(db):
        if active_scope(db) != scope:
            raise SyncError("disconnected", "The Super Productivity source changed during sync.")
        prior_live = _get_api_state(db).get("mode") == "live"
        mode = "live" if prior_live else "cached"
        current_id = ""
        if live:
            projects, tasks, current_id, records, other_device = live
            _replace_tasks_cache(db, projects, _dated_tasks(db, tasks, authoritative=True))
            mode = "live"
        elif backup and not prior_live:
            _replace_tasks_cache(db, backup.projects, _dated_tasks(db, backup.tasks), partial=not backup.complete)
            mode = "backup"
        if backup:
            active = {r[0] for r in db.execute("SELECT id FROM sp_tasks")}
            _reconcile_backup(db, backup, active)
        if live:
            task_sources(db, records)
            _write_work(db, _timelines(records))
        _apply_pending_overlay(db, cfg["sp-api-url"])
        _set_api_state(db, connected=bool(live), configured=bool(token), error=api_err,
                       current_task_id=current_id, source_mode=mode, other_device=bool(live and other_device),
                       link_sources=shortcuts,
                       inbox_excluded=[r["id"] for r in records if _timed(r) or r.get("subTaskIds")]
                       if live else _get_api_state(db).get("inbox_excluded", []))
    if live:
        return {"connected": True, "mode": "live", "projects": len(projects), "tasks": len(tasks)}
    return {"connected": False, "mode": mode, "error": api_err}


def _check_sample(db, cfg, pulse, op, target_id):
    # Validate the displayed sample under the same lock used to enqueue the action.
    from ..focus import state
    api = _get_api_state(db)
    current = api.get("current_task_id", "")
    sampled = api.get("sampled", 0)
    if (not cfg["enabled"] or not api.get("connected") or api.get("other_device")
            or sampled != pulse.get("sampled") or not 0 <= now().timestamp() - sampled <= 150
            or active_scope(db) != provider_scope(cfg) or state(db, "focus")
            or current != pulse.get("current") or (op == "stop" and current != target_id)):
        raise ValueError("Timer changed or offline. Refresh Lifeprint first.")
    if db.execute(PENDING + """ WHERE s.value=? AND (o.task_id=? OR
            (o.op IN ('track','stop') AND o.state!='attention'))""",
            (provider_scope(cfg), target_id)).fetchone():
        raise ValueError("Wait for the previous change or check the Tasks queue.")
    return api, current


def _estimate(value):
    if type(value) is not int or not 0 <= value <= 99999 * 60000:
        raise ValueError("Invalid estimate.")
    return value


def _guarded_patch(client, path, target, payload, created):
    before, changes = payload["guard"], payload["changes"]

    def matches(task, expected):
        return (isinstance(task, dict) and task.get("id") == target
                and not task.get("parentId") and not task.get("subTaskIds")
                and all(task.get(k, 0 if k == "timeEstimate" else None) == v for k, v in expected.items()))

    task = client.request("GET", path)
    status = client.request("GET", "/status")
    if (not matches(task, before) or not isinstance(status, dict) or "currentTaskId" not in status
            or status["currentTaskId"] == target or status.get("trackingOnOtherDevice")
            or not 0 <= (now() - datetime.fromisoformat(created)).total_seconds() <= 150):
        return False
    client.request("PATCH", path, body=changes)
    return matches(client.request("GET", path), changes)


def manage_tasks(db, paths, cfg, pulse):
    from ..config import enqueue
    from ..focus import state
    action, day = pulse["action"], pulse["day"]
    batch = action == "bulk"
    items = pulse["items"] if batch else [pulse]
    if not isinstance(items, list) or not 1 <= len(items) <= 100 or len({x["id"] for x in items}) != len(items):
        raise ValueError("Select up to 100 different tasks.")
    with transaction(db):
        dates = state(db, "completion_dates", {})
        for item in items:
            tid = item["id"]
            api, current = _check_sample(db, cfg, pulse, "patch", tid)
            task = db.execute("SELECT * FROM sp_tasks WHERE id=?", (tid,)).fetchone()
            completed = action in ("reopen", "correct")
            if (pulse.get("source") != provider_scope(cfg) or not task or tid == current
                    or task["parent_id"] or bool(task["is_done"]) != completed
                    or db.execute("SELECT 1 FROM sp_tasks WHERE parent_id=?", (tid,)).fetchone()):
                raise ValueError("Task changed. Refresh first.")
            if completed:
                stamp = task["done_on"]
                if not stamp or stamp != pulse["doneOn"]:
                    raise ValueError("Completion changed.")
                remote = dates.get(tid, [stamp])[0]
                if action == "correct":
                    selected = valid_day(pulse["date"])
                    if not "1974-01-01" <= selected <= day:
                        raise ValueError("Invalid completion day.")
                    zone = get_zone(cfg["timezone"])
                    anchor = datetime.fromisoformat(selected + "T12:00").replace(tzinfo=zone)
                    if datetime.fromtimestamp(anchor.timestamp(), zone).date() != anchor.date():
                        raise ValueError("Invalid local day.")
                    local = int(anchor.timestamp()*1000)
                    dates[tid] = [remote, local]
                    db.execute("INSERT OR REPLACE INTO app_state VALUES ('completion_dates',?)", (json.dumps(dates),))
                    db.execute("UPDATE sp_tasks SET done_on=? WHERE id=?", (local, tid))
                    return
                payload = {"guard": {"isDone": True, "doneOn": remote}, "changes": {"isDone": False}}
            elif batch:
                target = valid_day(pulse["date"])
                due = task["due_day"]
                if (not due or due != item["expected"] or due >= day or not day <= target <= "9998-12-31"
                        or tid in api.get("inbox_excluded", ())):
                    raise ValueError("Overdue selection changed.")
                payload = dict(expectedDay=due, dueDay=target, inboxDay=day, zone=cfg["timezone"])
            else:
                old = dict(title=task["title"], timeEstimate=task["time_estimate"], projectId=task["project_id"])
                new = dict(title=pulse["title"].strip(), timeEstimate=_estimate(pulse["estimate"]),
                           projectId=pulse["projectId"])
                if (old != pulse["expected"] or not 1 <= len(new["title"]) <= 400
                        or (new["projectId"] != old["projectId"] and not db.execute(
                            "SELECT 1 FROM sp_projects WHERE id=? AND is_archived=0", (new["projectId"],)).fetchone())):
                    raise ValueError("Invalid edit or task changed.")
                changes = {k: v for k, v in new.items() if v != old[k]}
                if not changes:
                    return
                payload = {"guard": dict(old, isDone=False), "changes": changes}
            queue_change(db, cfg, "patch", tid, payload, now().isoformat())
        _apply_pending_overlay(db, cfg["sp-api-url"])
    enqueue(paths, "sp_tasks")


def perform_task_action(db, paths, cfg, action, *, task_id=None, title=None, project_id=None,
                        due_day=None, done=None, pulse=None, estimate=0):
    """Apply the local projection and schedule the service to send the change."""
    if action in ("track", "stop"):
        if not _get_api_state(db).get("connected"):
            return {"ok": False, "error": "Open Super Productivity and sync before using the focus timer."}
        op, target_id = action, str(task_id or "")
        if op == "track" and not target_id:
            raise ValueError("Missing task ID.")
        payload = {"taskId": target_id} if op == "track" else {}
    elif action == "add":
        clean_title = str(title or "").strip()[:400]
        if not clean_title:
            raise ValueError("Task title cannot be empty.")
        clean_proj = str(project_id or "").strip() or "INBOX_PROJECT"
        clean_due = valid_day(due_day) if due_day else ""
        op, target_id = "add", "pending:" + uuid.uuid4().hex[:12]
        payload = {"title": clean_title, "projectId": clean_proj}
        if _estimate(estimate):
            payload["timeEstimate"] = estimate
        if clean_due:
            payload["dueDay"] = clean_due
    elif pulse is not None and action in ("schedule", "backlog", "reschedule", "completed_on"):
        op, target_id = "patch", str(task_id)
        payload = {"expectedDay": pulse.get("expected"), "inboxDay": pulse["day"], "zone": cfg["timezone"]}
        if action in ("reschedule", "completed_on"):
            selected = valid_day(pulse.get("date"))
            if not "1974-01-01" <= selected <= "9998-12-31":
                raise ValueError("Invalid date.")
            if action == "completed_on":
                if selected >= pulse["day"]:
                    raise ValueError("Choose a past completion date.")
                # Use local noon as the day anchor, never as logged work.
                zone = get_zone(cfg["timezone"])
                anchor = datetime.fromisoformat(selected + "T12:00").replace(tzinfo=zone)
                if datetime.fromtimestamp(anchor.timestamp(), zone).date() != anchor.date():
                    raise ValueError("This day does not exist in your time zone.")
                payload["completionDate"] = int(anchor.timestamp()*1000)
            else:
                payload["dueDay"] = selected
        else:
            payload["dueDay"] = pulse["day"] if action == "schedule" else None
    elif action == "toggle":
        if not task_id:
            raise ValueError("Missing task ID.")
        op, target_id = "patch", str(task_id)
        payload = {"isDone": bool(done)}
    elif action == "move":
        if not task_id or not project_id:
            raise ValueError("Task ID and destination project are required.")
        op, target_id = "patch", str(task_id)
        payload = {"projectId": str(project_id).strip()}
    else:
        raise ValueError("Unsupported task action.")

    with transaction(db):
        if pulse is not None:
            api, current = _check_sample(db, cfg, pulse, op, target_id)
            if not target_id or target_id.startswith("pending:") or not db.execute(
                    "SELECT 1 FROM sp_tasks WHERE id=? AND is_done=0", (target_id,)).fetchone():
                raise ValueError("Task changed. Refresh Lifeprint first.")
            if op != "stop" and db.execute(
                    "SELECT 1 FROM sp_tasks WHERE parent_id=? AND is_done=0", (target_id,)).fetchone():
                raise ValueError("Choose an unfinished subtask first.")
            if "expectedDay" in payload:
                task = db.execute("SELECT due_day,parent_id FROM sp_tasks WHERE id=?", (target_id,)).fetchone()
                due = task["due_day"] or ""
                if (pulse.get("source") != provider_scope(cfg) or target_id == current or task["parent_id"]
                        or target_id in api.get("inbox_excluded", ()) or due != payload["expectedDay"]
                        or (action == "backlog" and not due) or (action == "schedule" and due)):
                    raise ValueError("Task changed. Refresh Task Inbox first.")
            if op == "patch" and current == target_id:
                # Operations for one ID are sent in sequence. A failed stop blocks completion.
                queue_change(db, cfg, "stop", target_id, {"expected": current}, now().isoformat())
            if op in ("track", "stop"):
                payload["expected"] = current
        if op != "add" and target_id.startswith("pending:"):
            mapping = db.execute("SELECT remote_id FROM sp_task_id_map WHERE local_id=? AND target_url=?",
                                 (target_id, cfg["sp-api-url"])).fetchone()
            if mapping:
                target_id = mapping[0]
            elif not db.execute(PENDING + " WHERE task_id=? AND op='add' AND s.value=? AND target_url=?",
                                (target_id, provider_scope(cfg), cfg["sp-api-url"])).fetchone():
                raise ValueError("This queued task is no longer available. Refresh Tasks and try again.")
        queue_change(db, cfg, op, target_id, payload, now().isoformat())
        _apply_pending_overlay(db, cfg["sp-api-url"])
        pending_count = db.execute("SELECT count(*) FROM (" + PENDING + ") WHERE scope=? AND target_url=?",
                                   (provider_scope(cfg), cfg["sp-api-url"])).fetchone()[0]
    from ..config import enqueue
    enqueue(paths, "sp_tasks")
    return {"ok": True, "mode": "queued", "queued": True, "pending": pending_count}
