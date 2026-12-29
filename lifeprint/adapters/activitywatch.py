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
    last_day = None
    for start, end, status in records:
        checkpoint()
        if status not in ("afk", "not-afk"):
            raise ValueError("Unknown ActivityWatch AFK status.")
        if end > until:
            end = until
            complete = False
        while start < end:
            day = start.astimezone(zone).date()
            if day != last_day:
                last_day = day
                day_key = day.isoformat()
                midnight = datetime.combine(day + timedelta(days=1), time.min, zone).astimezone(timezone.utc)
            stop = min(end, midnight)
            spans = by_day[day_key]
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


def read_minutes(path, host, zone, checkpoint, filters=(), watch=None):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise SyncError("disconnected", "ActivityWatch requires a regular database file.")
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        if filters:
            watch.update(filtered_minutes(db, host, zone, filters, checkpoint))
        return daily_minutes(intervals(db, host), zone, now(), checkpoint)


def sync(cfg, history, add, checkpoint, *, paths, stage):
    configured = cfg["activitywatch-path"]
    path = resolve_database(configured, paths).resolve()
    host = local_host()
    stream = stream_for(configured, host)
    files = sqlite_source_stamp(path, "ActivityWatch")
    filters = watch_filters(stage.db)
    stamp = [signature(str(path), str(stage.zone)), files, filters]
    previous = history(stream)
    if previous.get("stamp") == stamp and previous.get("days") == stage.count_existing(stream):
        stage.unchanged = True
        return stream, previous, NOTE

    watch = {}

    def read(path):
        if filters:
            return read_minutes(path, host, stage.zone, checkpoint, filters, watch)
        return read_minutes(path, host, stage.zone, checkpoint)

    try:
        totals, complete = read(path)
    except sqlite3.OperationalError as exc:
        # A checkpointed WAL database may still need a -shm file to open. On a read-only
        # volume SQLite cannot create it. Read a stable private copy in that case.
        if os.access(path.parent, os.W_OK) or files[2] is not None:
            raise SyncError(
                "disconnected", "Could not read the ActivityWatch database. Lifeprint will retry."
            ) from exc
        with tempfile.TemporaryDirectory(prefix="lifeprint-activitywatch-") as tmp:
            copied = Path(tmp) / "activitywatch.db"
            try:
                if not copy_sqlite_part(path, copied, files[0], checkpoint):
                    raise SyncError(
                        "disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry."
                    ) from exc
                if files[1] is not None and not copy_sqlite_part(
                    Path(str(path) + "-wal"), Path(str(copied) + "-wal"), files[1], checkpoint
                ):
                    raise SyncError(
                        "disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry."
                    ) from exc
                if sqlite_source_stamp(path, "ActivityWatch") != files:
                    raise SyncError(
                        "disconnected", "ActivityWatch data changed during the copy. Lifeprint will retry."
                    ) from exc
                totals, complete = read(copied)
            except (sqlite3.DatabaseError, FileNotFoundError) as copy_exc:
                raise SyncError(
                    "disconnected", "Could not read the ActivityWatch database. Lifeprint will retry."
                ) from copy_exc
    for day, minutes in totals.items():
        add(
            Event(
                "day:" + day,
                day=day,
                count=minutes,
                kind="summary",
                title="Active computer time",
                meta={"watch": watch[day]} if day in watch else {},
            )
        )
    return stream, {"stamp": stamp if complete else None, "days": len(totals)}, NOTE


def watch_filters(db):
    from ..routines import active_filters

    return sorted({metric + ":" + name for metric, name in active_filters(db, "app", "site")})


def filtered_minutes(db, host, zone, wanted, checkpoint):
    """Intersect selected application/domain intervals with local non-AFK periods."""
    import json
    from urllib.parse import urlsplit
    from bisect import bisect_right

    active = []
    for start, end, status in sorted(intervals(db, host)):
        if status != "not-afk":
            continue
        if active and active[-1][1] >= start:
            active[-1] = (active[-1][0], max(end, active[-1][1]))
        else:
            active.append((start, end))
    ends = [b for _, b in active]
    classic = db.execute("SELECT 1 FROM sqlite_master WHERE name='eventmodel'").fetchone()
    if classic:
        buckets = "SELECT key,type FROM bucketmodel WHERE hostname=? COLLATE NOCASE"
        records = "SELECT timestamp,duration,datastr FROM eventmodel WHERE bucket_id=?"
    else:
        buckets = "SELECT id,type FROM buckets WHERE hostname=? COLLATE NOCASE"
        records = "SELECT starttime,endtime,data FROM events WHERE bucketrow=?"
    matches = defaultdict(list)
    coverage = defaultdict(set)
    until = now()
    for bid, kind in db.execute(buckets, (host,)):
        prefix = {"currentwindow": "app:", "web.tab.current": "site:"}.get(kind)
        filters = [k for k in wanted if prefix and k.startswith(prefix)]
        if not filters:
            continue
        for first, second, raw in db.execute(records, (bid,)):
            checkpoint()
            if classic:
                a = datetime.fromisoformat(first.replace("Z", "+00:00"))
                a = a.astimezone(timezone.utc) if a.tzinfo else a.replace(tzinfo=timezone.utc)
                b = a + timedelta(seconds=second)
            else:
                a, b = (EPOCH + timedelta(microseconds=t // 1000) for t in (first, second))
            try:
                data = json.loads(raw)
                name = (data.get("app") if prefix == "app:" else urlsplit(data.get("url", "")).hostname) or ""
                name = name.casefold()
            except (AttributeError, TypeError, ValueError):
                continue
            b = min(b, until)
            i = bisect_right(ends, a)
            while i < len(active) and active[i][0] < b:
                start, end = active[i]
                left, right = max(start, a), min(end, b)
                if left >= right:
                    i += 1
                    continue
                current = left.astimezone(zone).date()
                last = (right - timedelta(microseconds=1)).astimezone(zone).date()
                while current <= last:
                    coverage[prefix].add(current.isoformat())
                    current += timedelta(days=1)
                for key in filters:
                    term = key[len(prefix) :]
                    hit = name == term or (prefix == "site:" and name.endswith("." + term))
                    if hit:
                        matches[key].append((left, right, "not-afk"))
                i += 1
    result = defaultdict(dict)
    for key in wanted:
        totals = daily_minutes(matches[key], zone, until, checkpoint)[0]
        for day in coverage[key.split(":", 1)[0] + ":"]:
            result[day][key] = totals.get(day, 0)
    return result
