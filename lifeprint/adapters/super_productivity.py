"""Read daily tracked minutes and task counts from Super Productivity desktop backups."""

import hashlib
import re
from collections import Counter, deque
from pathlib import Path

from ..database import Event, integer, valid_day
from ..inputs import decode_json, read_input
from .common import SyncError, signature


BACKUP_NAME = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{6}\.json")
NOTE = "Super Productivity · daily tracked minutes and tasks"
MAX_BACKUP_BYTES = 128 * 1024 * 1024


def stream_for(configured):
    return "super_productivity:" + (signature(configured) if configured else "default")


def latest_backup(configured, paths):
    if configured:
        target = Path(configured).expanduser()
        if target.is_file():
            return target
        if not target.is_dir():
            raise SyncError("disconnected", "The Super Productivity backup path is unavailable.")
        folders = [target / "backups" if (target / "backups").is_dir() else target]
    else:
        flatpak = Path.home() / ".var/app/com.super_productivity.SuperProductivity/config"
        folders = [paths.config.parent / "superProductivity/backups", flatpak / "superProductivity/backups"]
    for folder in folders:
        if folder.is_dir():
            files = (p for p in folder.iterdir() if BACKUP_NAME.fullmatch(p.name) and p.is_file())
            newest = max(files, key=lambda p: p.name, default=None)
            if newest:
                return newest
    raise SyncError("needs_configuration", "Select a Super Productivity backups folder or a full JSON export.")


def valid_task_id(value):
    return (isinstance(value, str) and 0 < len(value) <= 128 and value.strip() == value
            and value.isprintable() and not value.casefold().startswith("pending:"))


def task_work(task):
    """None means no timeline was supplied. An explicit empty map clears the timeline."""
    if task.get("subTaskIds") or task.get("subTasks"):
        return []
    if "timeSpentOnDay" not in task:
        return None
    durations = task["timeSpentOnDay"]
    if not isinstance(durations, dict):
        raise ValueError("Invalid Super Productivity timeline.")
    project = str(task.get("projectId") or "INBOX_PROJECT")
    rows = []
    for day, duration in durations.items():
        if integer(duration) > 86_400_000:
            raise ValueError("Invalid Super Productivity duration.")
        rows.append((task["id"], valid_day(day), duration, project))
    return rows


def backup_tasks(backup, checkpoint=lambda: None):
    """Validate all supplied tiers before reconciliation. Prefer active, normalized copies."""
    state = backup.get("data", backup) if isinstance(backup, dict) else None
    if not isinstance(state, dict):
        raise ValueError("Invalid Super Productivity backup.")
    tasks = {}
    complete = True
    for tier in (None, "archiveYoung", "archiveOld"):
        if tier and tier not in state:
            complete = False
            continue
        group = state[tier] if tier else state
        collection = group.get("task") if isinstance(group, dict) else None
        entities = collection.get("entities") if isinstance(collection, dict) else None
        ids = collection.get("ids") if isinstance(collection, dict) else None
        if (not isinstance(entities, dict) or (ids is not None and (
                not isinstance(ids, list) or len(ids) != len(entities) or set(ids) != entities.keys()))):
            raise ValueError("Invalid Super Productivity task collection.")
        pending = deque((tid, task, None) for tid, task in entities.items())
        while pending:
            checkpoint()
            tid, task, parent = pending.popleft()
            if (not isinstance(task, dict) or not valid_task_id(task.get("id"))
                    or (parent is None and task["id"] != tid)):
                raise ValueError("Invalid Super Productivity task ID.")
            if parent:
                task = {**task, "parentId": task.get("parentId") or parent["id"],
                        "projectId": task.get("projectId") or parent.get("projectId")}
            tasks.setdefault(task["id"], task)
            children = task.get("subTasks", [])
            if not isinstance(children, list) or not isinstance(task.get("subTaskIds", []), list):
                raise ValueError("Invalid Super Productivity subtasks.")
            pending.extend((None, child, task) for child in children)

    for task in tasks.values():
        if not task.get("projectId") and task.get("parentId"):
            task["projectId"] = tasks.get(task["parentId"], {}).get("projectId")
    return list(tasks.values()), complete


def daily_totals(backup, checkpoint):
    tasks, complete = backup_tasks(backup, checkpoint)
    if not complete:
        raise ValueError("A full Super Productivity backup is required.")
    milliseconds = Counter()
    task_counts = Counter()
    for task in tasks:
        checkpoint()
        for _, day, duration, _ in task_work(task) or ():
            if duration > 0:
                milliseconds[day] += duration
                task_counts[day] += 1
    return {day: (total // 60_000, task_counts[day]) for day, total in milliseconds.items()}


def file_stamp(path):
    info = path.stat()
    return [signature(str(path)), info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size]


def sync(cfg, history, add, checkpoint, *, paths, stage):
    configured = cfg["super-productivity-path"]
    stream = stream_for(configured)
    backup = latest_backup(configured, paths)
    previous = history(stream)
    stamp = file_stamp(backup)
    cached = previous.get("rules") == 1 and stage.count_existing(stream) == previous.get("days")
    if cached and previous.get("stamp") == stamp:
        stage.unchanged = True
        return stream, previous, NOTE

    raw = read_input(backup, MAX_BACKUP_BYTES)
    if file_stamp(backup) != stamp:
        raise SyncError("disconnected", "Super Productivity is writing a backup. Lifeprint will retry.")
    digest = hashlib.sha256(raw).hexdigest()
    if cached and previous.get("digest") == digest:
        stage.unchanged = True
        return stream, {**previous, "stamp": stamp}, NOTE

    totals = daily_totals(decode_json(raw), checkpoint)
    for day, (minutes, task_count) in totals.items():
        add(Event("day:" + day, day=day, count=minutes, kind="summary", title="Tracked work",
                  meta={"task_count": task_count}))
    return stream, {"rules": 1, "stamp": stamp, "digest": digest, "days": len(totals)}, NOTE
