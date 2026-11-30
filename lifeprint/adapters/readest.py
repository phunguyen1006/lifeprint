"""Read Readest's local statistics.db (including active WAL frames) and fold reading minutes by local day."""

import os
import sqlite3
import stat
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from ..config import Paths, get_zone
from ..database import Event
from ..inputs import decode_json, read_input
from .common import SyncError, copy_sqlite_part, signature, sqlite_source_stamp


def stream_for(configured=""):
    return "readest:" + (signature(configured) if configured else "default")


def _regular_file(path):
    try:
        info = path.stat()
    except OSError:
        return None
    return info if stat.S_ISREG(info.st_mode) else None


def _candidate_paths(paths):
    candidates = []
    settings_path = paths.config.parent / "com.bilingify.readest/settings.json"
    if _regular_file(settings_path):
        try:
            settings = decode_json(read_input(settings_path, 4 * 1024 * 1024))
        except (OSError, ValueError):
            settings = None
        if isinstance(settings, dict):
            custom = settings.get("customRootDir")
            if isinstance(custom, str) and custom.strip():
                root = Path(custom.strip()).expanduser()
                if root.is_absolute():
                    candidates.extend((root / "Readest/statistics.db", root / "statistics.db"))
            books_dir = settings.get("localBooksDir")
            if isinstance(books_dir, str) and books_dir.strip():
                books = Path(books_dir.strip()).expanduser()
                if books.is_absolute():
                    candidates.append(books.parent / "statistics.db")
    share = paths.data.parent / "com.bilingify.readest"
    candidates.extend((share / "Readest/statistics.db", share / "statistics.db"))
    if not os.environ.get("XDG_DATA_HOME"):
        candidates.append(
            Path.home() / ".var/app/com.bilingify.readest/data/com.bilingify.readest/Readest/statistics.db"
        )
    return candidates


def resolve_database(cfg, paths=None):
    paths = paths or Paths.current()
    configured = cfg["readest-path"].strip()
    if configured:
        target = Path(configured).expanduser().resolve()
        if target.is_dir():
            for child in (target / "statistics.db", target / "Readest/statistics.db"):
                if _regular_file(child):
                    return child.resolve()
            raise SyncError("disconnected", "The Readest statistics database is unavailable.")
        if _regular_file(target):
            return target
        raise SyncError("disconnected", "The Readest statistics database is unavailable.")
    for candidate in _candidate_paths(paths):
        if _regular_file(candidate):
            return candidate.resolve()
    raise SyncError("needs_configuration", "Open Readest or set the statistics.db path in Settings.")


def _source_stamp(path):
    return sqlite_source_stamp(path, "Readest")


def _copy_part(source, dest, expected, checkpoint):
    return copy_sqlite_part(source, dest, expected, checkpoint)


def _read_quarters(db_path, checkpoint):
    for attempt in range(2):
        checkpoint()
        with tempfile.TemporaryDirectory(prefix="lifeprint-readest-") as tmp:
            copied = Path(tmp) / "statistics.db"
            try:
                before = _source_stamp(db_path)
                if not _copy_part(db_path, copied, before[0], checkpoint):
                    continue
                if before[1] and not _copy_part(str(db_path) + "-wal", Path(str(copied) + "-wal"),
                                                before[1], checkpoint):
                    continue
                checkpoint()
                if before != _source_stamp(db_path):
                    continue
                with closing(sqlite3.connect(copied)) as db:
                    db.execute("PRAGMA trusted_schema=OFF")
                    db.execute("PRAGMA query_only=ON")
                    tables = {
                        row[0]
                        for row in db.execute(
                            "SELECT name FROM sqlite_master WHERE type IN ('table','view')"
                        )
                    }
                    if "page_stat_data" not in tables:
                        raise SyncError(
                            "needs_configuration",
                            "Choose a Readest or KOReader statistics.db file.",
                        )
                    has_books = "book" in tables
                    if has_books:
                        rows = db.execute(
                            """
                            SELECT coalesce(nullif(trim(b.md5), ''), 'book:' || coalesce(p.id_book, 0)) AS book_key,
                                   coalesce(nullif(trim(b.title), ''), 'Untitled book') AS title,
                                   coalesce(trim(b.authors), '') AS authors,
                                   p.start_time / 900 AS quarter,
                                   SUM(p.duration) AS seconds
                            FROM page_stat_data p
                            LEFT JOIN book b ON b.id = p.id_book
                            WHERE typeof(p.start_time) = 'integer' AND p.start_time > 0
                              AND typeof(p.duration) = 'integer' AND p.duration > 0
                            GROUP BY book_key, title, authors, quarter
                            ORDER BY quarter, book_key
                            """
                        ).fetchall()
                    else:
                        rows = db.execute(
                            """
                            SELECT 'book:' || coalesce(id_book, 0) AS book_key,
                                   'Untitled book' AS title,
                                   '' AS authors,
                                   start_time / 900 AS quarter,
                                   SUM(duration) AS seconds
                            FROM page_stat_data
                            WHERE typeof(start_time) = 'integer' AND start_time > 0
                              AND typeof(duration) = 'integer' AND duration > 0
                            GROUP BY book_key, quarter
                            ORDER BY quarter, book_key
                            """
                        ).fetchall()
                    books = db.execute(
                        "SELECT COUNT(DISTINCT id_book) FROM page_stat_data "
                        "WHERE typeof(start_time) = 'integer' AND start_time > 0 "
                        "AND typeof(duration) = 'integer' AND duration > 0"
                    ).fetchone()[0]
                    return rows, int(books or 0), before
            except (sqlite3.DatabaseError, FileNotFoundError):
                if attempt == 0:
                    time.sleep(0.05)
    raise SyncError("disconnected", "Readest is updating statistics.db. Lifeprint will retry.")


def fold_reading_days(rows, zone):
    day_totals = {}
    day_books = {}
    for book_key, title, authors, quarter, seconds in rows:
        sec = int(seconds)
        if sec <= 0:
            continue
        day = datetime.fromtimestamp(int(quarter) * 900, timezone.utc).astimezone(zone).date().isoformat()
        day_totals[day] = day_totals.get(day, 0) + sec
        books = day_books.setdefault(day, {})
        prev = books.get(book_key)
        books[book_key] = {
            "title": title or (prev["title"] if prev else "Untitled book"),
            "authors": authors or (prev["authors"] if prev else ""),
            "seconds": (prev["seconds"] if prev else 0) + sec,
        }

    events = []
    for day, total_seconds in sorted(day_totals.items()):
        total_minutes = total_seconds // 60
        if total_minutes <= 0:
            continue
        entries = [
            (key, info["title"], info["authors"], info["seconds"])
            for key, info in day_books[day].items()
        ]
        allocations = {key: sec // 60 for key, _, _, sec in entries}
        remainder = total_minutes - sum(allocations.values())
        for key, _, _, _ in sorted(entries, key=lambda item: (-(item[3] % 60), -item[3], item[0]))[:remainder]:
            allocations[key] += 1
        # Insert ascending so ORDER BY id DESC in day details lists the longest-read book first.
        for key, title, authors, sec in sorted(entries, key=lambda item: (allocations[item[0]], item[3], item[0])):
            minutes = allocations[key]
            if minutes <= 0:
                continue
            label = f"{title} — {authors}" if authors and authors.casefold() != title.casefold() else title
            events.append(
                Event(
                    f"{day}:{key}",
                    day=day,
                    count=minutes,
                    kind="event",
                    title=label,
                    meta={"book": key, "authors": authors, "seconds": sec},
                )
            )
    return events


def sync(cfg, history, add, checkpoint, *, paths=None, stage=None):
    db_path = resolve_database(cfg, paths)
    zone = get_zone(cfg["timezone"])
    stream = stream_for(cfg["readest-path"].strip())
    previous = history(stream)
    location = signature(str(db_path), str(zone))
    stamp = [location, _source_stamp(db_path)]
    if (
        stage is not None
        and previous.get("rules") == 2
        and previous.get("stamp") == stamp
        and stage.count_existing(stream) == previous.get("events", -1)
    ):
        stage.unchanged = True
        note = previous.get("note") or "Readest · daily reading minutes"
        return stream, previous, note

    rows, books, copied_stamp = _read_quarters(db_path, checkpoint)
    events = fold_reading_days(rows, zone)
    for event in events:
        add(event)
    noun = "book" if books == 1 else "books"
    note = f"Readest · {books} {noun} · daily reading minutes"
    cursor = {"rules": 2, "stamp": [location, copied_stamp], "events": len(events), "note": note}
    return stream, cursor, note
