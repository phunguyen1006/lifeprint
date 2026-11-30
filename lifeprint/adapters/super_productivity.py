"""Read daily tracked minutes and task counts from Super Productivity desktop backups."""

import hashlib
import re
from collections import Counter, deque
from pathlib import Path

from ..database import Event, integer, valid_day
from ..inputs import decode_json, read_input
from .common import SyncError, name, signature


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


def daily_totals(backup, checkpoint):
    state = backup.get("data", backup)
    # A full backup contains both archive tiers. A partial export must not erase cached days.
    collections = (state["task"], state["archiveYoung"]["task"], state["archiveOld"]["task"])
    tasks = {}
    for collection in collections:
        entities = collection["entities"]
        ids = collection.get("ids")
        if not isinstance(entities, dict) or (ids is not None and
                (not isinstance(ids, list) or set(ids) != entities.keys())):
            raise ValueError("Invalid Super Productivity task collection.")
        pending = deque(entities.values())
        while pending:
            checkpoint()
            task = pending.popleft()
            # Active tasks take precedence over archived copies. Within each tier,
            # normalized entities precede subtask copies embedded in archived parents.
            tasks.setdefault(name(task["id"]), task)
            pending.extend(task.get("subTasks") or [])

    milliseconds = Counter()
    task_counts = Counter()
    for task in tasks.values():
        checkpoint()
        if task.get("subTaskIds") or task.get("subTasks"):
            continue
        for day, duration in (task.get("timeSpentOnDay") or {}).items():
            if integer(duration) > 0:
                day = valid_day(day)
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
