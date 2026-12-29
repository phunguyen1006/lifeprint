"""Correctness and SQL work bounds for the daily measurement cache."""

import contextlib
import sqlite3
from datetime import timedelta
from unittest.mock import patch

from lifeprint import routines
from lifeprint.analytics_engine import clear_analytics_cache
from lifeprint.database import Event, anki_days, connect, redate, transaction
from lifeprint.statistics import snapshot
from test_core import Store
import test_planner as planner


class RoutineCacheTests(Store):
    def setUp(self):
        super().setUp()
        clear_analytics_cache()
        self.addCleanup(clear_analytics_cache)
        self.cache = {}
        self.day = planner.DAY
        self.now = planner.NOW
        self.zone = planner.get_zone(self.cfg["timezone"])
        self.hid = planner.Planning.habit(self)
        clock = patch("lifeprint.planner.now", return_value=self.now)
        clock.start()
        self.addCleanup(clock.stop)

    change = planner.Planning.change
    report = planner.Planning.report

    def setup_filter(self, metric="deck", query="Study"):
        self.change("rule", id=self.hid, mode="all", conditions=[
            dict(metric=metric, query=query, target=2)
        ])
        self.change("goal", metric=metric, query=query, target=10, period="week", title="Test")

    def read(self):
        return snapshot(self.db, self.cfg, self.now, cache=self.cache)

    def check(self, value, hit):
        snap = self.read()
        self.assertEqual(snap, snapshot(self.db, self.cfg, self.now))
        self.assertEqual(snap["habits"]["items"][0]["days"].get(self.day), hit)
        self.assertEqual(snap["planner"]["goals"][0]["values"][-1], value)
        report = self.report()["planner"]
        self.assertEqual(report["goals"], snap["planner"]["goals"])
        self.assertEqual(report["habits"], snap["habits"]["items"])

    def test_shared_filters_across_polls_domains_and_source_switches(self):
        self.setup_filter()
        self.change("goal", metric="deck", query="STUDY", target=9, period="month", title="Second")
        self.change("block", kind="habit", target=self.hid, at="09:00", minutes=30, day=self.day)
        self.ingest("anki", [Event("1", day=self.day, count=4, meta={"deck": "Study::A"})])
        with patch.object(routines, "deck_days", wraps=routines.deck_days) as count:
            self.read()
            self.assertEqual(count.call_count, 1)
            self.read()
            self.ingest("github", [Event("1", day=self.day)])
            self.read()
            self.assertEqual(count.call_count, 1)
            self.report("habits")
            self.report("planner")
            self.report("review")
            self.assertEqual(count.call_count, 2)
        self.check(4, 1)
        self.ingest("anki", [Event("1", day=self.day, count=4, meta={"deck": "Other"})])
        self.check(0, 0)
        self.ingest("anki", [Event("2", day=self.day, meta={"deck": "Study"})], "anki:new")
        self.check(1, 0)
        self.assertEqual(self.read()["planner"]["decks"], ["Study"])
        self.db.execute("UPDATE source_config SET stream='' WHERE source='anki'")
        self.check(None, None)

    def test_rollup_precedence_rollback_and_rebucket(self):
        self.setup_filter()
        self.ingest("anki", [Event("i", day=self.day, count=21, meta={"deck": "Study"})], "import:anki")
        self.ingest("anki", [Event("s", day=self.day, count=42, kind="summary", meta={"study_minutes": 5})])
        self.check(None, None)
        self.assertEqual(anki_days(self.db)[self.day], (42, 5))
        self.ingest("anki", [
            Event("a", at=self.now, count=2, meta={"deck": "Study::A", "elapsed_ms": 45000}),
            Event("b", day=self.day, meta={"deck": "Study2", "elapsed_ms": 21000}),
            Event("c", day=self.day, meta={"deck": ""}),
        ])
        self.check(2, 1)
        self.assertEqual(anki_days(self.db)[self.day], (4, 1))
        with self.assertRaisesRegex(ValueError, "rollback"):
            with transaction(self.db):
                self.db.execute("DELETE FROM activity_events WHERE external_id='a'")
                self.assertEqual(anki_days(self.db, self.day)[self.day], (2, 0))
                raise ValueError("rollback")
        self.check(2, 1)
        self.cfg["timezone"] = "America/Los_Angeles"
        redate(self.db, self.cfg)
        self.assertEqual(anki_days(self.db), {"2026-12-12": (2, 0), self.day: (2, 0)})
        self.cfg["timezone"] = "Asia/Ho_Chi_Minh"
        redate(self.db, self.cfg)
        self.check(2, 1)
        with transaction(self.db):
            self.db.execute("UPDATE activity_events SET stream='anki:retired' WHERE stream='anki:unit'")
        self.check(21, 1)
        self.assertFalse(self.db.execute("SELECT 1 FROM anki_daily WHERE stream='anki:unit'").fetchone())

    def test_no_raw_event_scan_and_only_dirty_day_rebuilt(self):
        self.setup_filter()
        self.ingest("anki", [Event(str(i), day=(planner.TODAY - timedelta(days=i % 5)).isoformat(),
                                   meta={"deck": "Study"}) for i in range(1000)])
        self.db.execute("CREATE TEMP TABLE changed(day)")
        self.db.execute("""CREATE TEMP TRIGGER trace_insert AFTER INSERT ON main.anki_daily
                           BEGIN INSERT INTO changed VALUES (NEW.day); END""")
        with transaction(self.db):
            self.db.execute("UPDATE activity_events SET activity_count=2 WHERE external_id='0'")
        self.assertEqual([r[0] for r in self.db.execute("SELECT day FROM changed")], [self.day])
        self.db.set_authorizer(lambda action, table, *_: sqlite3.SQLITE_DENY
                               if action == sqlite3.SQLITE_READ and table == "activity_events"
                               else sqlite3.SQLITE_OK)
        try:
            # Super Productivity still reads its own summary rows from activity_events.
            with patch("lifeprint.statistics.productivity_days", return_value={}), \
                    patch("lifeprint.focus.productivity_days", return_value={}):
                self.check(201, 1)
        finally:
            self.db.set_authorizer(None)

    def test_other_filters_change_and_expire(self):
        self.setup_filter("book", "TỪ")
        self.ingest("readest", [Event("b", day=self.day, title="Từ điển — Author", count=15, meta={"book": "1"})])
        self.check(15, 1)
        self.ingest("readest", [Event("b", day=self.day, title="Other — Từ", count=15, meta={"book": "1"})])
        self.check(0, 0)
        self.change("remove", id=self.read()["planner"]["goals"][0]["id"])
        self.setup_filter("site", "Example.org")
        self.ingest("activitywatch", [Event("a", day=self.day, kind="summary", meta={"watch": {"site:example.org": 3}})])
        self.check(3, 1)
        self.ingest("activitywatch", [Event("a", day=self.day, kind="summary", meta={"watch": {}})])
        self.check(None, None)
        self.change("remove", id=self.read()["planner"]["goals"][0]["id"])
        self.change("rule", id=self.hid, conditions=[])
        self.read()
        self.assertEqual(len(self.cache["metrics"]), 1)  # Only the deck catalog.

    def test_task_rotation_and_rule_edits(self):
        self.setup_filter("title", "read")
        self.check(None, None)
        self.db.execute("INSERT INTO routine_history VALUES (?,?,?,?,?)",
                        ("a", int(self.now.timestamp()*1000), "Read", "[]", ""))
        self.check(1, 0)
        self.change("rule", id=self.hid, mode="all", conditions=[dict(metric="title", query="READ", target=1)])
        self.check(1, 1)
        self.db.execute("UPDATE routine_history SET title='Write'")
        self.check(0, 0)

    def test_v10_backfill_and_backup(self):
        self.ingest("anki", [Event("1", day=self.day, count=2, meta={"deck": "Study"})])
        self.setup_filter()
        before = self.read()
        for event in ("INSERT", "UPDATE", "DELETE"):
            self.db.execute("DROP TRIGGER metrics_" + event)
            self.db.execute("DROP TRIGGER revision_history_" + event)
        self.db.executescript("""DROP TABLE anki_daily; DROP TABLE anki_dirty;
                               DROP TABLE stream_revisions; PRAGMA user_version=10;""")
        self.db.close()
        with contextlib.closing(connect(self.paths.db)) as updated:
            self.assertEqual(snapshot(updated, self.cfg, self.now), before)
            self.assertEqual(updated.execute("PRAGMA quick_check").fetchone()[0], "ok")
        backup = next(self.paths.data.glob("pre-v11-*.sqlite3"))
        with contextlib.closing(sqlite3.connect(backup)) as previous:
            self.assertEqual(previous.execute("PRAGMA user_version").fetchone()[0], 10)
            self.assertEqual(previous.execute("SELECT count(*) FROM activity_events").fetchone()[0], 1)
