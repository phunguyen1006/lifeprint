"""Two-way Super Productivity TodoList sync via Local REST API and offline backup + write queue."""

import json
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path

from .common import NoRedirect, SyncError, signature
from .super_productivity import MAX_BACKUP_BYTES, file_stamp, latest_backup
from ..config import file_lock, now
from ..sp_credentials import lookup
from ..database import transaction, valid_day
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
    tid = str(task.get("id") or "")
    if not tid:
        return None
    raw_due = task.get("dueDay") or ""
    due_day = ""
    if isinstance(raw_due, str) and len(raw_due) >= 10:
        try:
            due_day = valid_day(raw_due[:10])
        except ValueError:
            due_day = ""
    return (
        tid[:128],
        (str(task.get("title") or "Untitled task")[:400]).strip() or "Untitled task",
        str(task.get("projectId") or "")[:128],
        str(task.get("parentId") or "")[:128],
        due_day,
        "",  # Private task notes are never copied into Lifeprint's SQLite store.
        1 if task.get("isDone") else 0,
        int(task["doneOn"]) if isinstance(task.get("doneOn"), int) else None,
        max(0, int(task.get("timeSpent") or 0)),
        max(0, int(task.get("timeEstimate") or 0)),
        json.dumps([str(x) for x in (task.get("tagIds") or []) if isinstance(x, str)], ensure_ascii=False),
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


def extract_tasks_from_rest(client, *, db=None):
    """Fetch live active projects, active tasks (including done), and current tracking ID."""
    status_data = client.request("GET", "/status")
    proj_list = client.request("GET", "/projects")
    task_list = client.request("GET", "/tasks?source=active&includeDone=true")
    if (not isinstance(proj_list, list) or not isinstance(task_list, list)
            or any(not isinstance(item, dict) or not item.get("id") for item in (*proj_list, *task_list))):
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

    if db is not None:
        from ..routines import task_sources
        task_sources(db, task_list)
        record_task_work(db, task_list)
    current_id = (status_data or {}).get("currentTaskId") if isinstance(status_data, dict) else None
    return projects, tasks, (str(current_id) if current_id else "")


def _set_api_state(db, *, connected, configured=False, error="", current_task_id="", source_mode="backup"):
    payload = json.dumps(
        {
            "connected": bool(connected),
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


def _replace_tasks_cache(db, projects, tasks):
    old_projects = {tuple(r)[:-1] for r in db.execute("SELECT * FROM sp_projects")}
    if old_projects != {p[:-1] for p in projects}:
        db.execute("DELETE FROM sp_projects")
        db.executemany("INSERT INTO sp_projects VALUES (?,?,?,?,?,?)", projects)
    old_tasks = {r[0]: tuple(r) for r in db.execute("SELECT * FROM sp_tasks")}
    incoming = {task[0]: task for task in tasks}
    removed = old_tasks.keys() - incoming.keys()
    if incoming.keys() - old_tasks.keys():
        db.executemany("DELETE FROM routine_history WHERE id=?", [(i,) for i in incoming.keys() - old_tasks.keys()])
    if removed:
        db.executemany("INSERT OR REPLACE INTO routine_history VALUES (?,?,?,?,?)",
                       [(tid, t[7], t[1], t[10], t[3]) for tid in removed if (t := old_tasks[tid])[6] and t[7]])
        from ..workspace import retain_completions
        retain_completions(db, {tid: {"is_done": old_tasks[tid][6], "done_on": old_tasks[tid][7]} for tid in removed})
        db.executemany("DELETE FROM sp_tasks WHERE id=?", [(tid,) for tid in removed])
    db.executemany(
        """INSERT OR REPLACE INTO sp_tasks
           (id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        [task for tid, task in incoming.items() if old_tasks.get(tid) != task],
    )


def _apply_pending_overlay(db):
    """Re-apply offline queued operations over a fresh backup snapshot so pending local edits stay visible."""
    ops = db.execute("SELECT seq,op,task_id,payload_json,created_at FROM sp_pending_ops ORDER BY seq").fetchall()
    for row in ops:
        op, tid = row["op"], row["task_id"]
        payload = json.loads(row["payload_json"])
        stamp = int(datetime.fromisoformat(row["created_at"]).timestamp() * 1000)
        if op == "add":
            cur_min = db.execute("SELECT coalesce(min(sort_order), 0) FROM sp_tasks WHERE id NOT LIKE 'pending:%'").fetchone()[0]
            db.execute(
                """INSERT OR REPLACE INTO sp_tasks
                   (id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
                   VALUES (?,?,?,?,?,'',0,NULL,0,0,'[]',?,?,?)""",
                (
                    tid,
                    payload.get("title", "Untitled task"),
                    payload.get("projectId", "INBOX_PROJECT"),
                    payload.get("parentId", ""),
                    payload.get("dueDay") or "",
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
            if "dueDay" in payload:
                db.execute("UPDATE sp_tasks SET due_day=? WHERE id=?", (payload["dueDay"] or "", tid))


def record_task_work(db, tasks):
    """Keep actual per-day telemetry for active and archived tasks."""
    with transaction(db):
        for task in tasks:
            if not isinstance(task, dict) or not task.get("id"):
                continue
            if task.get("subTaskIds") or task.get("subTasks"):
                db.execute("DELETE FROM sp_task_work WHERE task_id=?", (str(task["id"])[:128],))
                continue
            durations = task.get("timeSpentOnDay")
            if not isinstance(durations, dict):
                continue
            tid = str(task["id"])[:128]
            rows = []
            try:
                for day, value in durations.items():
                    if type(value) is not int or not 0 <= value <= 86_400_000:
                        raise ValueError("Invalid duration")
                    rows.append((tid, valid_day(day), value, str(task.get("projectId") or "INBOX_PROJECT")))
            except (ValueError, TypeError):
                continue  # Keep the last complete timeline for this task.
            old = [tuple(r) for r in db.execute("SELECT * FROM sp_task_work WHERE task_id=? ORDER BY day", (tid,))]
            if old != sorted(rows):
                db.execute("DELETE FROM sp_task_work WHERE task_id=?", (tid,))
                db.executemany("INSERT INTO sp_task_work VALUES (?,?,?,?)", rows)


def _validate_backup(backup_data):
    if not isinstance(backup_data, dict):
        raise ValueError("Invalid Super Productivity backup.")
    state = backup_data.get("data", backup_data)
    collection = state.get("task") if isinstance(state, dict) else None
    entities = collection.get("entities") if isinstance(collection, dict) else None
    ids = collection.get("ids") if isinstance(collection, dict) else None
    if (not isinstance(entities, dict)
            or (ids is not None and (not isinstance(ids, list) or set(ids) != entities.keys()))
            or any(not isinstance(task, dict) or task.get("id") != tid for tid, task in entities.items())):
        raise ValueError("Super Productivity backup has no complete task collection.")


def _backup_work(backup_data):
    state = backup_data.get("data", backup_data)
    active = (state.get("task") or {}).get("entities") or {}
    tasks = list(active.values())
    seen = set(active)
    for archive in ("archiveYoung", "archiveOld"):
        entries = ((state.get(archive) or {}).get("task") or {}).get("entities") or {}
        pending = deque(entries.values())
        while pending:
            task = pending.popleft()
            if not isinstance(task, dict) or not task.get("id"):
                continue
            tid = task["id"]
            if tid not in seen:
                seen.add(tid)
                tasks.append(task)
            pending.extend(task.get("subTasks") or [])
    return tasks


def _matching_tasks(client, body):
    tasks = client.request("GET", "/tasks?source=active&includeDone=true")
    if not isinstance(tasks, list):
        raise SyncError("error", "Could not verify the current remote task list.")
    return {str(t["id"]) for t in tasks if isinstance(t, dict) and t.get("id")
            and str(t.get("title") or "").strip() == body["title"]
            and (t.get("projectId") or "INBOX_PROJECT") == body.get("projectId", "INBOX_PROJECT")
            and (t.get("dueDay") or "") == body.get("dueDay", "")}


def _finish_operation(db, row, real_id=""):
    if real_id and row["op"] == "add":
        db.execute("INSERT OR REPLACE INTO sp_task_id_map VALUES (?,?,?)",
                   (row["task_id"], real_id, row["target_url"]))
        db.execute("UPDATE OR IGNORE sp_tasks SET id=? WHERE id=?", (real_id, row["task_id"]))
        db.execute("DELETE FROM sp_tasks WHERE id=?", (row["task_id"],))
        db.execute("UPDATE sp_pending_ops SET task_id=? WHERE task_id=? AND seq>?",
                   (real_id, row["task_id"], row["seq"]))
    db.execute("DELETE FROM sp_pending_ops WHERE seq=?", (row["seq"],))


def _mark(db, seq, state, message="", baseline=None):
    if baseline is None:
        db.execute("UPDATE sp_pending_ops SET state=?,error=? WHERE seq=?", (state, message, seq))
    else:
        db.execute("UPDATE sp_pending_ops SET state=?,error=?,baseline_json=? WHERE seq=?",
                   (state, message, json.dumps(sorted(baseline)), seq))


def _flush_pending_ops(db, client, target_url):
    rows = db.execute("SELECT seq FROM sp_pending_ops ORDER BY seq").fetchall()
    processed = 0
    for (seq,) in rows:
        row = db.execute("SELECT * FROM sp_pending_ops WHERE seq=?", (seq,)).fetchone()
        if row is None:
            continue
        op, target = row["op"], row["task_id"]
        if row["target_url"] and target_url != row["target_url"]:
            continue
        payload = json.loads(row["payload_json"])
        if row["state"] == "sending":
            _mark(db, seq, "attention", "An earlier request may have reached Super Productivity.")
            row = db.execute("SELECT * FROM sp_pending_ops WHERE seq=?", (seq,)).fetchone()
        if row["state"] == "attention":
            if op == "add" and row["error"].startswith(("An earlier", "Creation unconfirmed")):
                matches = _matching_tasks(client, payload) - set(json.loads(row["baseline_json"]))
                if matches:
                    db.execute("UPDATE sp_pending_ops SET error=? WHERE seq=? AND state='attention'",
                               ("Creation unconfirmed. Check matching remote tasks: "
                                + ", ".join(sorted(matches)[:3]), seq))
            continue
        if target.startswith("pending:") and op != "add":
            continue
        if db.execute("SELECT 1 FROM sp_pending_ops WHERE task_id=? AND seq<? AND state='attention'",
                      (target, seq)).fetchone():
            continue
        if op in ("track", "stop") and (now() - datetime.fromisoformat(row["created_at"])).total_seconds() > 60:
            _mark(db, seq, "attention", "The focus timer request expired. Start or stop the timer again.")
            continue
        real_id = ""
        try:
            if op == "add":
                before = _matching_tasks(client, payload)
                if row["state"] == "recheck" and before - set(json.loads(row["baseline_json"])):
                    _mark(db, seq, "attention", "Creation unconfirmed. Check matching remote tasks before retrying.")
                    continue
                _mark(db, seq, "sending", baseline=before)
                created = client.request("POST", "/tasks", body=payload)
                real_id = str(created.get("id") or "") if isinstance(created, dict) else ""
                if not real_id or real_id in before:
                    raise RequestError("error", "Unconfirmed task creation.", uncertain=True)
            elif op == "patch":
                client.request("PATCH", f"/tasks/{urllib.parse.quote(target, safe='')}", body=payload)
            elif op in ("track", "stop"):
                if payload.get("focus"):
                    status = client.request("GET", "/status")
                    if not isinstance(status, dict):
                        raise SyncError("error", "Could not verify the active task.")
                    active = status.get("currentTaskId")
                    if (op == "stop" and not active) or (op == "track" and active == target):
                        _finish_operation(db, row, "")
                        processed += 1
                        continue
                    if (op == "stop" and active != target) or (op == "track" and active and active != target):
                        _mark(db, seq, "attention", "Focus changed in Super Productivity. Check the active timer.")
                        continue
                endpoint = "/task-control/stop" if op == "stop" else "/task-control/current"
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
            _finish_operation(db, row, real_id)
        processed += 1
    return processed


def flush_pending_ops(db, client, target_url="http://127.0.0.1:3876"):
    """Serialize replay across processes, including direct sync invocations."""
    path = next(row[2] for row in db.execute("PRAGMA database_list") if row[1] == "main")
    if not path:
        return _flush_pending_ops(db, client, target_url)
    with file_lock(Path(path).with_suffix(".task-replay.lock")):
        return _flush_pending_ops(db, client, target_url)


def resolve_operation(db, seq, remote_id, retry, *, target_url="http://127.0.0.1:3876"):
    with transaction(db):
        row = db.execute("SELECT * FROM sp_pending_ops WHERE seq=?", (seq,)).fetchone()
        if row is None or (row["state"] != "attention" and row["target_url"] in ("", target_url)):
            raise ValueError("This change does not need attention.")
        if row["target_url"] not in ("", target_url) and (remote_id or retry):
            raise ValueError("Reconnect the original Super Productivity URL to resolve this change.")
        if remote_id and (row["op"] != "add" or remote_id.startswith("pending:") or not db.execute(
                "SELECT 1 FROM sp_tasks WHERE id=?", (remote_id,)).fetchone()):
            raise ValueError("Choose a synced task to link.")
        if retry:
            if row["op"] in ("track", "stop"):
                raise ValueError("Use the focus timer controls to send a new request.")
            ambiguous = row["op"] == "add" and row["error"].startswith(("An earlier", "Creation unconfirmed"))
            _mark(db, seq, "recheck" if ambiguous else "pending")
        else:
            if row["op"] == "add" and not remote_id:
                db.execute("DELETE FROM sp_pending_ops WHERE task_id=?", (row["task_id"],))
                db.execute("DELETE FROM sp_tasks WHERE id=?", (row["task_id"],))
            _finish_operation(db, row, remote_id or "")
            if remote_id:
                _apply_pending_overlay(db)
    return {"ok": True, "seq": seq}


def sync_tasks_state(db, paths, cfg, *, backup_data=None, rest_client=None):
    """Refresh the cache and drain offline operations from the service."""
    token = lookup(paths) if rest_client is None else ""
    client = rest_client or (SpRestClient(cfg["sp-api-url"], token) if token else None)
    api_err = ""
    scope = signature(cfg["sp-api-url"], cfg["super-productivity-path"])
    previous_scope = db.execute("SELECT value FROM app_state WHERE key='sp_tasks_scope'").fetchone()
    changed_scope = bool(previous_scope and previous_scope[0] != scope)
    if backup_data is None:
        try:
            backup_path = latest_backup(cfg.get("super-productivity-path", ""), paths)
            stamp = json.dumps(file_stamp(backup_path))
            previous = db.execute("SELECT value FROM app_state WHERE key='sp_tasks_backup'").fetchone()
            if not previous or previous[0] != stamp:
                backup_data = decode_json(read_input(backup_path, MAX_BACKUP_BYTES))
                if json.dumps(file_stamp(backup_path)) != stamp:
                    backup_data = None
                if backup_data is not None:
                    _validate_backup(backup_data)
                    record_task_work(db, _backup_work(backup_data))
                    db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_tasks_backup',?)", (stamp,))
        except (SyncError, OSError, ValueError, AttributeError, TypeError):
            backup_data = None
    else:
        _validate_backup(backup_data)
        record_task_work(db, _backup_work(backup_data))

    if backup_data is not None:
        from ..routines import task_sources
        tags = (backup_data.get("data", backup_data).get("tag") or {}).get("entities", {})
        records = _backup_work(backup_data)
        task_sources(db, records, tags)
        # Backup archives include occurrences which predate the first live sync.
        db.executemany("INSERT OR IGNORE INTO routine_history VALUES (?,?,?,?,?)",
                       [(t[0], t[7], t[1], t[10], t[3]) for raw in records
                        if isinstance(raw, dict) and raw.get("isDone") and raw.get("doneOn")
                        and (t := _normalize_task_row(raw, 0)) and t[7]])
    if client is not None:
        try:
            flush_pending_ops(db, client, cfg["sp-api-url"])
            projects, tasks, current_id = extract_tasks_from_rest(client, db=db)
            with transaction(db):
                _replace_tasks_cache(db, projects, tasks)
                _apply_pending_overlay(db)
                _set_api_state(db, connected=True, error="", current_task_id=current_id, source_mode="live")
                db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_tasks_scope',?)", (scope,))
            return {"connected": True, "mode": "live", "projects": len(projects), "tasks": len(tasks)}
        except SyncError as exc:
            api_err = str(exc)

    with transaction(db):
        prior = _get_api_state(db)
        if backup_data is not None and (changed_scope or prior.get("mode") != "live"):
            projects, tasks = extract_tasks_from_backup(backup_data)
            _replace_tasks_cache(db, projects, tasks)
            _apply_pending_overlay(db)
            mode = "backup"
            db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_tasks_scope',?)", (scope,))
        else:
            mode = "live" if prior.get("mode") == "live" else "cached"
        _set_api_state(db, connected=False, configured=bool(token), error=api_err, source_mode=mode)
    return {"connected": False, "mode": mode, "error": api_err}


def perform_task_action(db, paths, cfg, action, *, task_id=None, title=None, project_id=None,
                        due_day=None, done=None):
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
        if clean_due:
            payload["dueDay"] = clean_due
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
        if op != "add" and target_id.startswith("pending:"):
            mapping = db.execute("SELECT remote_id FROM sp_task_id_map WHERE local_id=? AND target_url IN ('',?)",
                                 (target_id, cfg["sp-api-url"])).fetchone()
            if mapping:
                target_id = mapping[0]
            elif not db.execute("SELECT 1 FROM sp_pending_ops WHERE task_id=? AND op='add'", (target_id,)).fetchone():
                raise ValueError("This queued task is no longer available. Refresh Tasks and try again.")
        db.execute("INSERT INTO sp_pending_ops(op,task_id,payload_json,created_at,target_url) VALUES (?,?,?,?,?)",
                   (op, target_id, json.dumps(payload, ensure_ascii=False), now().isoformat(), cfg["sp-api-url"]))
        _apply_pending_overlay(db)
        pending_count = db.execute("SELECT count(*) FROM sp_pending_ops").fetchone()[0]
    from ..service import enqueue
    enqueue(paths, "sp_tasks")
    return {"ok": True, "mode": "queued", "queued": True, "pending": pending_count}
