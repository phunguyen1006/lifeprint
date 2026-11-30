import contextlib
import json
import os
import sqlite3
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from .config import file_lock, get_zone, now
from .english_migration import migrate_text

VERSION = 3
BASE = """
CREATE TABLE activity_events (
  id INTEGER PRIMARY KEY, stream TEXT NOT NULL, external_id TEXT NOT NULL,
  occurred_at_utc TEXT, local_date TEXT NOT NULL, activity_count INTEGER NOT NULL CHECK(activity_count >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('event','summary')), title TEXT NOT NULL, url TEXT NOT NULL,
  metadata_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(stream, external_id));
CREATE INDEX events_by_day ON activity_events(stream,local_date,occurred_at_utc);
CREATE TABLE history (stream TEXT PRIMARY KEY, cursor TEXT NOT NULL, last_success TEXT NOT NULL);
CREATE TABLE source_config (source TEXT PRIMARY KEY, selector TEXT NOT NULL, stream TEXT NOT NULL DEFAULT '');
CREATE TABLE sync_state (source TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'cached',
  last_sync_started TEXT, last_sync_completed TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', retry_at REAL NOT NULL DEFAULT 0);
CREATE TABLE import_history (source TEXT NOT NULL, digest TEXT NOT NULL, filename TEXT NOT NULL,
  nrows INTEGER NOT NULL, imported_at TEXT NOT NULL, PRIMARY KEY(source,digest));
CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""
CACHE = """
CREATE TABLE daily_counts (stream TEXT NOT NULL, date TEXT NOT NULL, kind TEXT NOT NULL,
  count INTEGER NOT NULL, entries INTEGER NOT NULL, PRIMARY KEY(stream,date,kind));
INSERT INTO daily_counts SELECT stream,local_date,kind,sum(activity_count),count(*)
  FROM activity_events GROUP BY stream,local_date,kind;
CREATE VIEW daily_activity AS SELECT stream,date,
  coalesce(max(CASE WHEN kind='event' THEN count END),max(count)) AS count
  FROM daily_counts GROUP BY stream,date;
"""
ADD = """
INSERT INTO daily_counts VALUES (NEW.stream,NEW.local_date,NEW.kind,NEW.activity_count,1)
  ON CONFLICT(stream,date,kind) DO UPDATE SET count=count+excluded.count,entries=entries+1;
"""
SUB = """
UPDATE daily_counts SET count=count-OLD.activity_count,entries=entries-1
  WHERE stream=OLD.stream AND date=OLD.local_date AND kind=OLD.kind;
DELETE FROM daily_counts WHERE stream=OLD.stream AND date=OLD.local_date AND kind=OLD.kind AND entries=0;
"""
for op, body in (("INSERT", ADD), ("UPDATE", SUB + ADD), ("DELETE", SUB)):
    CACHE += f"CREATE TRIGGER daily_{op} AFTER {op} ON activity_events BEGIN {body} END;\n"

COLUMNS = "external_id,occurred_at_utc,local_date,activity_count,kind,title,url,metadata_json"
UPSERT = """ ON CONFLICT(stream,external_id) DO UPDATE SET
  occurred_at_utc=excluded.occurred_at_utc, local_date=excluded.local_date,
  activity_count=excluded.activity_count, kind=excluded.kind, title=excluded.title,
  url=excluded.url, metadata_json=excluded.metadata_json
  WHERE (occurred_at_utc,local_date,activity_count,kind,title,url,metadata_json)
  IS NOT (excluded.occurred_at_utc,excluded.local_date,excluded.activity_count,excluded.kind,
          excluded.title,excluded.url,excluded.metadata_json)"""


def connect(path):
    db = sqlite3.connect(path, timeout=15, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA trusted_schema=OFF")
    try:
        with file_lock(Path(path).with_suffix(".migration.lock")):
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > VERSION:
                raise ValueError("This database requires a newer version of Lifeprint.")
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' "
                                               "AND name NOT LIKE 'sqlite_%'")}
            known = {"activity_events", "history", "source_config", "sync_state", "import_history", "app_state"}
            if (not version and tables) or (version and not known.issubset(tables)):
                raise ValueError("The SQLite file has an unrecognized Lifeprint schema. Choose a Lifeprint backup.")
            db.execute("PRAGMA journal_mode=WAL")
            if version and version < VERSION:
                backup(db, Path(path).with_name(f"pre-v{VERSION}-{now().strftime('%Y%m%dT%H%M%S%f')}.sqlite3"))
            for n, sql in enumerate((BASE, CACHE), 1):
                if n > version:
                    db.executescript(f"BEGIN IMMEDIATE;\n{sql}\nPRAGMA user_version={n};\nCOMMIT;")
            if version < 3:
                with transaction(db):
                    migrate_text(db)
                    db.execute("PRAGMA user_version=3")
        return db
    except BaseException:
        db.close()
        raise


def backup(db, path):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    os.close(fd)
    try:
        with contextlib.closing(sqlite3.connect(path)) as other:
            db.backup(other)
    except BaseException:
        path.unlink(missing_ok=True)
        raise


@contextlib.contextmanager
def transaction(db):
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def valid_day(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use YYYY-MM-DD for dates.")
    return value


def integer(value, minimum=0):
    if type(value) is not int or not minimum <= value <= 2**53 - 1:
        raise ValueError("Integer out of range.")
    return value


def stamp(value, milliseconds=False):
    value = integer(value, 1)
    return datetime.fromtimestamp(value / (1000 if milliseconds else 1), timezone.utc)


def iso_time(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        raise ValueError("A time zone is required.")
    return dt.astimezone(timezone.utc)


def local_day(dt, zone, rollover):
    local = dt.astimezone(zone)
    return (local.date() - timedelta(days=int(local.hour < rollover))).isoformat()


@dataclass(frozen=True)
class Event:
    uid: str
    at: datetime | None = None
    day: str | None = None
    count: int = 1
    title: str = ""
    url: str = ""
    meta: dict = field(default_factory=dict)
    kind: str = "event"

    def row(self, zone, rollover):
        if not isinstance(self.uid, str) or not self.uid or len(self.uid) > 600:
            raise ValueError("A valid activity ID is required.")
        if (self.at is None) == (self.day is None):
            raise ValueError("Provide a timestamp or a fixed date.")
        if self.at:
            if self.at.tzinfo is None:
                raise ValueError("The timestamp is missing a time zone.")
            day = local_day(self.at, zone, rollover)
            at = self.at.astimezone(timezone.utc).isoformat()
        else:
            day, at = valid_day(self.day), None
        if self.kind not in ("event", "summary"):
            raise ValueError("Invalid activity type.")
        return (self.uid, at, day, integer(self.count), self.kind, self.title[:300],
                self.url[:2000], json.dumps(self.meta, ensure_ascii=False, allow_nan=False))


def redate(db, cfg):
    zone = get_zone(cfg["timezone"])
    key = json.dumps([str(zone), cfg["anki-rollover"]])
    old = db.execute("SELECT value FROM app_state WHERE key='dates'").fetchone()
    if old and old[0] == key:
        return
    with transaction(db):
        for r in db.execute("SELECT id,stream,occurred_at_utc,local_date FROM activity_events "
                            "WHERE occurred_at_utc IS NOT NULL ORDER BY id"):
            roll = cfg["anki-rollover"] if r["stream"].startswith(("anki:", "import:anki")) else 0
            day = local_day(iso_time(r["occurred_at_utc"]), zone, roll)
            if day != r["local_date"]:
                db.execute("UPDATE activity_events SET local_date=? WHERE id=?", (day, r["id"]))
        db.execute("INSERT OR REPLACE INTO app_state VALUES ('dates',?)", (key,))


def cursor_for(db, stream):
    value = db.execute("SELECT cursor FROM history WHERE stream=?", (stream,)).fetchone()
    return json.loads(value[0]) if value else {}


class Stage:
    """Stage network records in a private temporary table; publish only a complete result."""

    def __init__(self, db, cfg, source):
        self.db = db
        self.zone = get_zone(cfg["timezone"])
        self.rollover = cfg["anki-rollover"] if source == "anki" else 0
        self.unchanged = False
        db.execute("DROP TABLE IF EXISTS temp.incoming")
        db.execute("CREATE TEMP TABLE incoming AS SELECT " + COLUMNS + " FROM activity_events LIMIT 0")

    def count_existing(self, stream):
        return self.db.execute("SELECT count(*) FROM activity_events WHERE stream=?", (stream,)).fetchone()[0]

    def add(self, event):
        self.db.execute("INSERT INTO incoming VALUES (?,?,?,?,?,?,?,?)",
                        event.row(self.zone, self.rollover))

    def publish(self, stream):
        if self.unchanged:
            return
        self.db.execute(f"INSERT INTO activity_events(stream,{COLUMNS}) SELECT ?,{COLUMNS} "
                        "FROM incoming WHERE 1 " + UPSERT, (stream,))

    def remove_missing(self, stream):
        if self.unchanged:
            return
        self.db.execute("DELETE FROM activity_events WHERE stream=? AND external_id NOT IN "
                        "(SELECT external_id FROM incoming)", (stream,))


def effective_event_rows(db, source, start, end):
    """Select the same stream and record kind that supply each displayed daily count."""
    scope = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    active = scope[0] if scope else ""
    return db.execute(
        """SELECT e.* FROM activity_events e
           WHERE e.stream IN (?, ?) AND e.local_date BETWEEN ? AND ?
             AND (e.stream=? OR NOT EXISTS (
                 SELECT 1 FROM daily_counts WHERE stream=? AND date=e.local_date))
             AND (e.kind='event' OR NOT EXISTS (
                 SELECT 1 FROM daily_counts WHERE stream=e.stream AND date=e.local_date AND kind='event'))
           ORDER BY e.local_date,e.occurred_at_utc,e.id""",
        (active, "import:" + source, start, end, active, active),
    )


def effective(db, source):
    conf = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    active = conf[0] if conf else ""
    counts = {}
    # An explicitly imported daily total fills holes in the selected live source.
    for stream in ("import:" + source, active):
        if stream:
            counts.update(dict(db.execute("SELECT date,count FROM daily_activity WHERE stream=?", (stream,))))
    return counts


def anki_days(db, day=None):
    """Get review counts and study minutes per day, preferring live events over summaries and imports."""
    conf = db.execute("SELECT stream FROM source_config WHERE source='anki'").fetchone()
    active = conf[0] if conf else ""
    totals = {}
    for stream in ("import:anki", active):
        if not stream:
            continue
        sql = """SELECT local_date, kind, sum(activity_count),
                        sum(coalesce(json_extract(metadata_json, '$.elapsed_ms'), 0)),
                        count(json_extract(metadata_json, '$.elapsed_ms')),
                        max(json_extract(metadata_json, '$.study_minutes'))
                 FROM activity_events WHERE stream=?"""
        params = [stream]
        if day is not None:
            sql += " AND local_date=?"
            params.append(day)
        sql += " GROUP BY local_date, kind ORDER BY local_date, kind DESC"
        for d, kind, count, ms, ms_count, summary_minutes in db.execute(sql, params):
            if kind == "event":
                minutes = ms // 60_000 if ms_count else None
            else:
                minutes = summary_minutes if (
                    type(summary_minutes) is int and summary_minutes >= 0
                ) else None
            totals[d] = (count, minutes)
    return totals


def productivity_days(db, day=None):
    """Get minutes and task counts from the same summary, preferring the selected live stream."""
    sql = """SELECT local_date, activity_count, json_extract(metadata_json, '$.task_count')
             FROM activity_events WHERE kind='summary' AND stream IN ('import:super_productivity',
                 (SELECT stream FROM source_config WHERE source='super_productivity'))"""
    if day is not None:
        sql += " AND local_date=?"
    sql += " ORDER BY stream='import:super_productivity' DESC"
    return {date: (minutes, tasks) for date, minutes, tasks in db.execute(sql, () if day is None else (day,))}


def detail(db, source, day, limit=24):
    valid_day(day)
    if source == "super_productivity":
        minutes, tasks = productivity_days(db, day).get(day, (0, 0))
        return {"count": minutes, "task_count": tasks, "entries": 0, "events": []}
    scope = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    for stream in (scope[0] if scope else "", "import:" + source):
        rows = db.execute("SELECT kind,count,entries FROM daily_counts WHERE stream=? AND date=? "
                          "ORDER BY kind LIMIT 1", (stream, day)).fetchone()
        if rows:
            if source == "activitywatch":
                return {"count": rows[1], "recorded": True, "entries": 0, "events": []}
            events = db.execute("SELECT occurred_at_utc AS at,title,url,activity_count AS count FROM "
                                "activity_events WHERE stream=? AND local_date=? AND kind=? "
                                "ORDER BY occurred_at_utc DESC, id DESC LIMIT ?",
                                (stream, day, rows[0], limit))
            result = {"count": rows[1], "entries": rows[2], "events": [dict(r) for r in events]}
            if source == "anki":
                result["study_minutes"] = anki_days(db, day).get(day, (0, 0))[1]
            return result
    if source == "anki":
        return {"count": 0, "study_minutes": 0, "entries": 0, "events": []}
    if source == "activitywatch":
        return {"count": 0, "recorded": False, "entries": 0, "events": []}
    return {"count": 0, "entries": 0, "events": []}
