"""Read the local computer's ActivityWatch AFK intervals from a SQLite snapshot."""

import os
import socket
import sqlite3
import stat
import tempfile
from collections import defaultdict
from contextlib import closing
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

from ..config import now
from ..database import Event
from .common import SyncError, copy_sqlite_part, signature, sqlite_source_stamp


NOTE = "ActivityWatch · active computer time"
MINUTE = timedelta(minutes=1)
EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def local_host():
    return socket.gethostname().lower()


def stream_for(configured, host):
    return "activitywatch:" + signature(configured, host)


def file_stamp(path):
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    return [info.st_mtime_ns, info.st_ctime_ns, info.st_size, info.st_ino]


def database_stamp(path):
    return [file_stamp(path), file_stamp(Path(str(path) + "-wal"))]


def resolve_database(configured, paths):
    if configured:
        path = Path(configured)
        if not path.is_file():
            raise SyncError("disconnected", "The selected ActivityWatch database is unavailable.")
        return path
    root = paths.data.parent / "activitywatch"
    candidates = [root / "aw-server/peewee-sqlite.v2.db", root / "aw-server-rust/sqlite.db"]
    available = [p for p in candidates if p.is_file()]
    if not available:
        raise SyncError("needs_configuration", "Start ActivityWatch or choose its database in Sources.")
    # A migration to the other server can leave the old database in place.
    return max(available, key=lambda p: max((s[0] for s in database_stamp(p) if s), default=0))


def intervals(db, host):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    classic = {"bucketmodel", "eventmodel"} <= tables
    if classic:
        buckets = "SELECT key FROM bucketmodel WHERE type='afkstatus' AND hostname=? COLLATE NOCASE"
        events = """SELECT timestamp, duration, json_extract(datastr, '$.status')
                    FROM eventmodel WHERE bucket_id=?"""
    elif {"buckets", "events"} <= tables:
        buckets = "SELECT id FROM buckets WHERE type='afkstatus' AND hostname=? COLLATE NOCASE"
        events = """SELECT starttime, endtime, json_extract(data, '$.status')
                    FROM events WHERE bucketrow=?"""
    else:
        raise SyncError("needs_configuration", "Choose an ActivityWatch server database.")
    keys = db.execute(buckets, (host,)).fetchall()
    if not keys:
        raise SyncError("needs_configuration", "Start the ActivityWatch AFK watcher on this computer.")
    for key in keys:
        for first, second, status in db.execute(events, key):
            if classic:
                start = datetime.fromisoformat(first.replace("Z", "+00:00"))
                start = start.astimezone(timezone.utc) if start.tzinfo else start.replace(tzinfo=timezone.utc)
                end = start + timedelta(seconds=second)
            else:
                start = EPOCH + timedelta(microseconds=first // 1000)
                end = EPOCH + timedelta(microseconds=second // 1000)
            yield start, end, status


def daily_minutes(records, zone, until, checkpoint):
    by_day = defaultdict(list)
    complete = True
    for start, end, status in records:
        checkpoint()
        if status not in ("afk", "not-afk"):
            raise ValueError("Unknown ActivityWatch AFK status.")
        if end > until:
            end = until
            complete = False
        while start < end:
            day = start.astimezone(zone).date()
            midnight = datetime.combine(day + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
            stop = min(end, midnight)
            spans = by_day[day.isoformat()]
            if status == "not-afk":
                spans.append((start, stop))
            start = stop

    minutes = {}
    for day, spans in by_day.items():
        elapsed = timedelta()
        covered_until = None
        for start, end in sorted(spans):
            if covered_until is not None:
                start = max(start, covered_until)
            if end > start:
                elapsed += end - start
                covered_until = end
        minutes[day] = elapsed // MINUTE
    return minutes, complete


def read_minutes(path, host, zone, checkpoint):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise SyncError("disconnected", "ActivityWatch requires a regular database file.")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        return daily_minutes(intervals(db, host), zone, now(), checkpoint)


def sync(cfg, history, add, checkpoint, *, paths, stage):
    configured = cfg["activitywatch-path"]
    path = resolve_database(configured, paths).resolve()
    host = local_host()
    stream = stream_for(configured, host)
    files = sqlite_source_stamp(path, "ActivityWatch")
    stamp = [signature(str(path), str(stage.zone)), files]
    previous = history(stream)
    if previous.get("stamp") == stamp and previous.get("days") == stage.count_existing(stream):
        stage.unchanged = True
        return stream, previous, NOTE

    try:
        totals, complete = read_minutes(path, host, stage.zone, checkpoint)
    except sqlite3.OperationalError as exc:
        # A checkpointed WAL database may still need a -shm file to open. On a read-only
        # volume SQLite cannot create it. Read a stable private copy in that case.
        if os.access(path.parent, os.W_OK) or files[2] is not None:
            raise SyncError("disconnected", "Could not read the ActivityWatch database. Lifeprint will retry.") from exc
        with tempfile.TemporaryDirectory(prefix="lifeprint-activitywatch-") as tmp:
            copied = Path(tmp) / "activitywatch.db"
            try:
                if not copy_sqlite_part(path, copied, files[0], checkpoint):
                    raise SyncError("disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry.") from exc
                if files[1] is not None and not copy_sqlite_part(
                    Path(str(path) + "-wal"), Path(str(copied) + "-wal"), files[1], checkpoint
                ):
                    raise SyncError("disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry.") from exc
                if sqlite_source_stamp(path, "ActivityWatch") != files:
                    raise SyncError("disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry.") from exc
                totals, complete = read_minutes(copied, host, stage.zone, checkpoint)
            except (sqlite3.DatabaseError, FileNotFoundError) as copy_exc:
                raise SyncError("disconnected", "Could not read the ActivityWatch database. Lifeprint will retry.") from copy_exc
    for day, minutes in totals.items():
        add(Event("day:" + day, day=day, count=minutes, kind="summary", title="Active computer time"))
    return stream, {"stamp": stamp if complete else None, "days": len(totals)}, NOTE
