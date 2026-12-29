import contextlib
import json
import os
import sqlite3
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from itertools import groupby
from pathlib import Path

from .config import SOURCES, file_lock, get_zone, now
from .english_migration import migrate_text

VERSION = 11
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

SCHEDULE = """
CREATE TABLE IF NOT EXISTS calendar_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  backend TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT NOT NULL,
  calendar_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  all_day INTEGER NOT NULL DEFAULT 0,
  location TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (calendar_id, id, start_utc, start_date)
);
CREATE INDEX IF NOT EXISTS calendar_events_range ON calendar_events(start_date, end_date);
"""
TASKS_SCHEMA = """
CREATE TABLE IF NOT EXISTS sp_projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  task_order_json TEXT NOT NULL DEFAULT '[]',
  is_archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sp_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project_id TEXT NOT NULL DEFAULT '',
  parent_id TEXT NOT NULL DEFAULT '',
  due_day TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  is_done INTEGER NOT NULL DEFAULT 0,
  done_on INTEGER,
  time_spent INTEGER NOT NULL DEFAULT 0,
  time_estimate INTEGER NOT NULL DEFAULT 0,
  tag_ids_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0,
  modified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sp_tasks_proj_done ON sp_tasks(project_id, is_done, sort_order);
CREATE TABLE IF NOT EXISTS sp_pending_ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL,
  task_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
"""

HABITS_SCHEMA = """
CREATE TABLE IF NOT EXISTS sp_habits (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'ClickCounter',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  is_on INTEGER NOT NULL DEFAULT 0,
  is_track_streaks INTEGER NOT NULL DEFAULT 1,
  streak_min_value INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'super_productivity'
);
CREATE TABLE IF NOT EXISTS sp_habit_days (
  habit_id TEXT NOT NULL,
  day TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (habit_id, day)
);
CREATE INDEX IF NOT EXISTS sp_habit_days_day ON sp_habit_days(day);
CREATE TABLE IF NOT EXISTS sp_habit_overrides (
  habit_id TEXT NOT NULL,
  day TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  base_value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (habit_id, day)
);
"""

COLUMNS = "external_id,occurred_at_utc,local_date,activity_count,kind,title,url,metadata_json"
UPSERT = """ ON CONFLICT(stream,external_id) DO UPDATE SET
  occurred_at_utc=excluded.occurred_at_utc, local_date=excluded.local_date,
  activity_count=excluded.activity_count, kind=excluded.kind, title=excluded.title,
  url=excluded.url, metadata_json=excluded.metadata_json
  WHERE (occurred_at_utc,local_date,activity_count,kind,title,url,metadata_json)
  IS NOT (excluded.occurred_at_utc,excluded.local_date,excluded.activity_count,excluded.kind,
          excluded.title,excluded.url,excluded.metadata_json)"""


def _install_measurements(db):
    """Mark both sides of edits, including re-dating and retired Anki reviews."""
    db.execute("""CREATE TABLE stream_revisions (
        stream TEXT PRIMARY KEY, revision INTEGER NOT NULL) WITHOUT ROWID""")
    db.execute("""CREATE TABLE anki_dirty (
        stream TEXT, day TEXT, PRIMARY KEY(stream,day)) WITHOUT ROWID""")
    db.execute("""CREATE TABLE anki_daily (
        stream TEXT, day TEXT, kind TEXT, deck TEXT, reviews INTEGER,
        elapsed_ms INTEGER, study_minutes INTEGER, PRIMARY KEY(stream,day,kind,deck)
    ) WITHOUT ROWID""")
    for event, sides in (("INSERT", ("NEW",)), ("DELETE", ("OLD",)), ("UPDATE", ("OLD", "NEW"))):
        body = ""
        for side in sides:
            body += f"""
                INSERT INTO stream_revisions VALUES ({side}.stream,1)
                    ON CONFLICT(stream) DO UPDATE SET revision=revision+1;
                INSERT INTO anki_dirty SELECT {side}.stream,{side}.local_date
                    WHERE {side}.stream GLOB 'anki:*' OR {side}.stream='import:anki'
                    ON CONFLICT DO NOTHING;
            """
        db.execute(f"CREATE TRIGGER metrics_{event} AFTER {event} ON activity_events BEGIN {body} END")
        db.execute(f"""CREATE TRIGGER revision_history_{event} AFTER {event} ON routine_history
                    BEGIN UPDATE analytics_revisions SET revision=revision+1 WHERE domain='tasks'; END""")
    db.execute("""INSERT INTO anki_dirty SELECT DISTINCT stream,date FROM daily_counts
                  WHERE stream GLOB 'anki:*' OR stream='import:anki'""")


def _refresh_anki(db):
    # Keep JSON functions out of triggers for older SQLite with trusted_schema=OFF.
    if not db.execute("SELECT 1 FROM anki_dirty LIMIT 1").fetchone():
        return
    db.execute("DELETE FROM anki_daily WHERE (stream,day) IN (SELECT stream,day FROM anki_dirty)")
    db.execute("""INSERT INTO anki_daily
        SELECT e.stream,e.local_date,e.kind,coalesce(json_extract(e.metadata_json,'$.deck'),''),
               sum(e.activity_count),sum(json_extract(e.metadata_json,'$.elapsed_ms')),
               max(json_extract(e.metadata_json,'$.study_minutes'))
        FROM anki_dirty d CROSS JOIN activity_events e
        WHERE e.stream=d.stream AND e.local_date=d.day
        GROUP BY 1,2,3,4""")
    db.execute("DELETE FROM anki_dirty")


def anki_rows(db, stream, day=None):
    """Read daily deck totals. Direct SQL edits outside transaction() can leave dirty days."""
    where = "stream=?" + (" AND day=?" if day is not None else "")
    params = (stream, day) if day is not None else (stream,)
    if ((stream.startswith("anki:") or stream == "import:anki")
            and not db.execute(f"SELECT 1 FROM anki_dirty WHERE {where} LIMIT 1", params).fetchone()):
        return db.execute(f"""SELECT day,kind,deck,reviews,elapsed_ms,study_minutes
                              FROM anki_daily WHERE {where} ORDER BY day,kind DESC""", params)
    where = "stream=?" + (" AND local_date=?" if day is not None else "")
    return db.execute(f"""SELECT local_date AS day,kind,coalesce(json_extract(metadata_json,'$.deck'),''),
                          sum(activity_count),sum(json_extract(metadata_json,'$.elapsed_ms')),
                          max(json_extract(metadata_json,'$.study_minutes'))
                          FROM activity_events WHERE {where} GROUP BY 1,2,3 ORDER BY 1,2 DESC""", params)


def anki_decks(db):
    """Catalog uses the selected live stream, including names hidden by event precedence."""
    row = db.execute("SELECT stream FROM source_config WHERE source='anki'").fetchone()
    if not row or not row[0]:
        return []
    return sorted({r[2] for r in anki_rows(db, row[0]) if r[2]})


def deck_days(db, query, today):
    """Keep unknown days absent, including when live data masks an imported deck."""
    active = db.execute("SELECT stream FROM source_config WHERE source='anki'").fetchone()
    totals = {}
    query = query.casefold()
    for stream in ("import:anki", active[0] if active else ""):
        if not stream:
            continue
        previous = None
        for day, kind, deck, count, _, _ in anki_rows(db, stream):
            if not "1970-01-01" <= day <= today:
                continue
            if previous != (day, kind):
                totals.pop(day, None)
                previous = (day, kind)
            if deck:
                name = deck.casefold()
                match = name == query or name.startswith(query + "::")
                totals[day] = totals.get(day, 0) + (count if match else 0)
    return totals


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
            if version < 4:
                db.executescript(f"BEGIN IMMEDIATE;\n{SCHEDULE}\nPRAGMA user_version=4;\nCOMMIT;")
            if version < 5:
                db.executescript(f"BEGIN IMMEDIATE;\n{TASKS_SCHEMA}\nPRAGMA user_version=5;\nCOMMIT;")
            if version < 6:
                db.executescript(f"BEGIN IMMEDIATE;\n{HABITS_SCHEMA}\nPRAGMA user_version=6;\nCOMMIT;")
            if version < 7:
                with transaction(db):
                    cols = {r[1] for r in db.execute("PRAGMA table_info(calendar_events)")}
                    if "description" not in cols:
                        db.execute("ALTER TABLE calendar_events ADD COLUMN description TEXT NOT NULL DEFAULT ''")
                    if "meta_json" not in cols:
                        db.execute("ALTER TABLE calendar_events ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'")
                    db.execute("PRAGMA user_version=7")
            if version < 8:
                with transaction(db):
                    h_cols = {r[1] for r in db.execute("PRAGMA table_info(sp_habits)")}
                    if "source" not in h_cols:
                        db.execute("ALTER TABLE sp_habits ADD COLUMN source TEXT NOT NULL DEFAULT 'super_productivity'")
                    db.execute(
                        """CREATE TABLE IF NOT EXISTS sp_habit_overrides (
                             habit_id TEXT NOT NULL,
                             day TEXT NOT NULL,
                             value INTEGER NOT NULL DEFAULT 0,
                             base_value INTEGER NOT NULL DEFAULT 0,
                             updated_at TEXT NOT NULL,
                             PRIMARY KEY (habit_id, day)
                           )"""
                    )
                    db.execute("PRAGMA user_version=8")
            if version < 9:
                with transaction(db):
                    db.execute("ALTER TABLE sp_pending_ops ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'")
                    db.execute("ALTER TABLE sp_pending_ops ADD COLUMN target_url TEXT NOT NULL DEFAULT ''")
                    db.execute("ALTER TABLE sp_pending_ops ADD COLUMN error TEXT NOT NULL DEFAULT ''")
                    db.execute("ALTER TABLE sp_pending_ops ADD COLUMN baseline_json TEXT NOT NULL DEFAULT '[]'")
                    db.execute("""CREATE TABLE sp_task_id_map (
                        local_id TEXT PRIMARY KEY, remote_id TEXT NOT NULL, target_url TEXT NOT NULL
                    )""")
                    db.execute("ALTER TABLE calendar_sources ADD COLUMN sync_error TEXT NOT NULL DEFAULT ''")
                    db.execute("ALTER TABLE calendar_sources ADD COLUMN covered_from TEXT NOT NULL DEFAULT ''")
                    db.execute("ALTER TABLE calendar_sources ADD COLUMN covered_through TEXT NOT NULL DEFAULT ''")
                    db.execute("""CREATE TABLE sp_task_work (
                        task_id TEXT NOT NULL, day TEXT NOT NULL, milliseconds INTEGER NOT NULL,
                        project_id TEXT NOT NULL,
                        PRIMARY KEY(task_id, day)
                    )""")
                    db.execute("CREATE INDEX sp_task_work_day ON sp_task_work(day)")
                    db.execute("""CREATE TABLE calendar_task_links (
                        calendar_id TEXT NOT NULL, event_id TEXT NOT NULL, start_utc TEXT NOT NULL,
                        task_id TEXT NOT NULL,
                        PRIMARY KEY(calendar_id, event_id, start_utc)
                    )""")
                    db.execute("CREATE TABLE analytics_revisions(domain TEXT PRIMARY KEY, revision INTEGER NOT NULL)")
                    for domain, tables in {
                        "heatmaps": ("activity_events", "source_config"),
                        "schedule": ("calendar_events", "calendar_sources"),
                        "tasks": ("sp_tasks", "sp_projects", "sp_task_work"),
                        "habits": ("sp_habits", "sp_habit_days"),
                    }.items():
                        db.execute("INSERT INTO analytics_revisions VALUES (?,0)", (domain,))
                        for table in tables:
                            for event in ("INSERT", "UPDATE", "DELETE"):
                                condition = ""
                                if table == "calendar_sources" and event == "UPDATE":
                                    columns = ("name", "color", "enabled", "sync_error", "covered_from", "covered_through")
                                    condition = "WHEN " + " OR ".join(f"OLD.{c} IS NOT NEW.{c}" for c in columns)
                                db.execute(f"""CREATE TRIGGER revision_{table}_{event} AFTER {event} ON {table} {condition}
                                    BEGIN UPDATE analytics_revisions SET revision=revision+1 WHERE domain='{domain}'; END""")
                    db.execute("PRAGMA user_version=9")
            if version < 10:
                with transaction(db):
                    db.execute("""CREATE TABLE focus_log (
                        session TEXT, day TEXT, started REAL, ms INTEGER, kind TEXT,
                        target TEXT, project TEXT, remote INTEGER)""")
                    db.execute("CREATE INDEX focus_day ON focus_log(day)")
                    db.execute("""CREATE TABLE routine_history (
                        id TEXT PRIMARY KEY, done_on INTEGER, title TEXT, tags TEXT, parent_id TEXT)""")
                    db.execute("PRAGMA user_version=10")
            if version < 11:
                with transaction(db):
                    _install_measurements(db)
                    db.execute("PRAGMA user_version=11")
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
        if db.execute("PRAGMA user_version").fetchone()[0] >= 11:
            _refresh_anki(db)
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


def source_status(db, cfg, instant=None, zone=None):
    instant = instant or now()
    zone = zone or get_zone(cfg["timezone"])
    today = instant.astimezone(zone).date().isoformat()
    rows = {r["source"]: dict(r) for r in db.execute("""
        SELECT s.*, h.last_success FROM sync_state s
        LEFT JOIN source_config c USING(source) LEFT JOIN history h ON h.stream=c.stream""")}
    result = {}
    for src in SOURCES:
        data = rows.get(src, {"status": "cached", "last_success": None})
        data["today"] = local_day(instant, zone, cfg["anki-rollover"]) if src == "anki" else today
        result[src] = data
    return result


def calendar_status(db):
    row = db.execute("SELECT status,last_sync_completed,last_error,note FROM sync_state WHERE source='gcal'").fetchone()
    return dict(row) if row else {"status": "pending", "last_sync_completed": None, "last_error": "", "note": ""}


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


def local_schedule_bounds(start_utc, end_utc, zone):
    start_local = iso_time(start_utc).astimezone(zone)
    end_local = iso_time(end_utc).astimezone(zone)
    start_date = start_local.date().isoformat()
    start_time = start_local.strftime("%H:%M")
    if end_local > start_local and end_local.hour == 0 and end_local.minute == 0 and end_local.second == 0:
        end_date = (end_local.date() - timedelta(days=1)).isoformat()
        end_time = "24:00"
    else:
        end_date = max(start_date, end_local.date().isoformat())
        end_time = end_local.strftime("%H:%M")
    return start_date, end_date, start_time, end_time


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
        for r in db.execute("SELECT rowid,start_utc,end_utc,start_date,end_date,start_time,end_time FROM calendar_events WHERE all_day=0"):
            sd, ed, st, et = local_schedule_bounds(r["start_utc"], r["end_utc"], zone)
            if (sd, ed, st, et) != (r["start_date"], r["end_date"], r["start_time"], r["end_time"]):
                db.execute(
                    "UPDATE calendar_events SET start_date=?,end_date=?,start_time=?,end_time=? WHERE rowid=?",
                    (sd, ed, st, et, r["rowid"]),
                )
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


def selected_streams(active):
    if active.startswith("chess:both:"):
        _, _, first, second = active.split(":")
        return ("chess:chess.com:" + first, "chess:lichess:" + second)
    return (active,)


def source_revisions(db, source=None):
    """Provider and import revisions for the same two streams used in effective()."""
    query = """SELECT c.source,c.stream,l.revision,i.revision FROM source_config c
               LEFT JOIN stream_revisions l ON l.stream=c.stream
               LEFT JOIN stream_revisions i ON i.stream='import:'||c.source"""
    rows = db.execute(query) if source is None else db.execute(query+" WHERE c.source=?", (source,))
    result = {name: (stream, live, imported) for name, stream, live, imported in rows}
    if "chess" in result:
        active, _, imported = result["chess"]
        if active.startswith("chess:both:"):
            revisions = tuple(db.execute("SELECT stream,revision FROM stream_revisions WHERE stream IN (?,?) ORDER BY stream",
                                         selected_streams(active)))
            result["chess"] = (active, tuple(map(tuple, revisions)), imported)
    return result


def effective_event_rows(db, source, start, end, *, analytics=False):
    """Select the same stream and record kind that supply each displayed daily count."""
    scope = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    active = scope[0] if scope else ""
    # Most reports have just one source. Let events_by_day supply the order
    # directly in that case instead of sorting a merged stream on disk.
    imported = "import:" + source
    has_imports = db.execute("SELECT 1 FROM daily_counts WHERE stream=? AND date BETWEEN ? AND ? LIMIT 1",
                             (imported, start, end)).fetchone()
    live = selected_streams(active)
    streams = (*live, imported) if has_imports else live
    selection = "e.stream IN (" + ",".join("?" for _ in streams) + ")"
    providers = ",".join("?" for _ in live)
    columns = ("e.activity_count,e.occurred_at_utc,e.kind,e.metadata_json,e.title,e.local_date"
               if analytics else "e.*")
    return db.execute(
        f"""SELECT {columns} FROM activity_events e
           WHERE {selection} AND e.local_date BETWEEN ? AND ?
             AND (e.stream IN ({providers}) OR NOT EXISTS (
                 SELECT 1 FROM daily_counts WHERE stream IN ({providers}) AND date=e.local_date))
             AND (e.kind='event' OR NOT EXISTS (
                 SELECT 1 FROM daily_counts WHERE stream=e.stream AND date=e.local_date AND kind='event'))
           ORDER BY e.local_date,e.occurred_at_utc,e.id""",
        (*streams, start, end, *live, *live),
    )


def effective(db, source):
    conf = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    active = conf[0] if conf else ""
    if active.startswith("chess:both:"):
        counts = dict(db.execute("SELECT date,count FROM daily_activity WHERE stream='import:chess'"))
        counts.update(db.execute("SELECT date,sum(count) FROM daily_activity WHERE stream IN (?,?) GROUP BY date",
                                 selected_streams(active)))
        return counts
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
        for (d, kind), group in groupby(anki_rows(db, stream, day), key=lambda r: (r[0], r[1])):
            count = 0
            ms = summary = None
            for _, _, _, reviews, elapsed, minutes in group:
                count += reviews
                if elapsed is not None:
                    ms = (ms or 0) + elapsed
                if type(minutes) is int and minutes >= 0:
                    summary = max(summary or 0, minutes)
            study = ms // 60_000 if ms is not None else None
            totals[d] = (count, study if kind == "event" else summary)
    return totals


def productivity_days(db, day=None, *, start=None, end=None):
    """Get minutes and task counts from the same summary, preferring the selected live stream."""
    sql = """SELECT local_date, activity_count, json_extract(metadata_json, '$.task_count')
             FROM activity_events WHERE kind='summary' AND stream IN ('import:super_productivity',
                 (SELECT stream FROM source_config WHERE source='super_productivity'))"""
    params = ()
    if day is not None:
        sql += " AND local_date=?"
        params = (day,)
    elif start and end:
        sql += " AND local_date BETWEEN ? AND ?"
        params = (start, end)
    sql += " ORDER BY stream='import:super_productivity' DESC"
    return {date: (minutes, tasks) for date, minutes, tasks in db.execute(sql, params)}


def detail(db, source, day, limit=24):
    valid_day(day)
    if source == "super_productivity":
        minutes, tasks = productivity_days(db, day).get(day, (0, 0))
        return {"count": minutes, "task_count": tasks, "entries": 0, "events": []}
    scope = db.execute("SELECT stream FROM source_config WHERE source=?", (source,)).fetchone()
    if scope and scope[0].startswith("chess:both:"):
        rows = list(effective_event_rows(db, source, day, day))
        events = [dict(at=r["occurred_at_utc"], title=r["title"], url=r["url"], count=r["activity_count"])
                  for r in reversed(rows[-limit:])] if limit else []
        return {"count": sum(r["activity_count"] for r in rows), "entries": len(rows), "events": events}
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
