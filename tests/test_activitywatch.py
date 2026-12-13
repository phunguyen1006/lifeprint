import json
import os
import sqlite3
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from lifeprint.adapters import activitywatch
from lifeprint.analytics import compute_dashboard_analytics, inspect_day
from lifeprint.database import Event, detail, effective, iso_time
from lifeprint.service import initialize, run_source
from lifeprint.statistics import snapshot
from test_core import Store


class ActivityWatchTests(Store):
    def setUp(self):
        super().setUp()
        self.path = self.paths.data.parent / "activitywatch/aw-server/peewee-sqlite.v2.db"
        self.path.parent.mkdir(parents=True)
        self.aw = sqlite3.connect(self.path)
        self.addCleanup(self.aw.close)
        self.aw.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE bucketmodel (key INTEGER PRIMARY KEY, type TEXT, hostname TEXT);
            CREATE TABLE eventmodel (bucket_id INTEGER, timestamp TEXT, duration REAL, datastr TEXT);
        """)
        self.host = activitywatch.local_host()
        self.aw.executemany("INSERT INTO bucketmodel VALUES (?,?,?)", [
            (1, "afkstatus", self.host), (2, "afkstatus", self.host.upper()),
            (3, "currentwindow", self.host), (4, "afkstatus", "another-computer"),
        ])
        self.aw.commit()

    def insert(self, bucket, timestamp, seconds, status="not-afk"):
        self.aw.execute("INSERT INTO eventmodel VALUES (?,?,?,?)",
                        (bucket, timestamp, seconds, json.dumps({"status": status})))

    def sync(self):
        return run_source(self.db, self.paths, self.cfg, "activitywatch")

    def test_opt_in_filters_intersect_active_spans_and_store_no_urls(self):
        from lifeprint.focus import save
        from lifeprint.routines import measure
        from lifeprint.config import get_zone
        self.insert(1, "2024-03-01 00:00:00+00:00", 600)
        self.aw.execute("INSERT INTO bucketmodel VALUES (5,'web.tab.current',?)", (self.host,))
        for bid,data in [(3,{"app":"Code","title":"private"}), (5,{"url":"https://sub.example.org/private"})]:
            self.aw.execute("INSERT INTO eventmodel VALUES (?,?,?,?)",
                            (bid,"2024-03-01 00:05:00+00:00",900,json.dumps(data)))
        self.aw.commit()
        self.assertTrue(self.sync())
        zone = get_zone(self.cfg["timezone"])
        self.assertEqual(measure(self.db,"app","Code","2024-03-01",zone),{})
        save(self.db, "plans:goals", [
            dict(id=metric, title=query, period="week", metric=metric, query=query, target=30)
            for metric, query in [("app", "code"), ("site", "example.org")]
        ])
        self.assertTrue(self.sync())
        for k,q in [("site","example.org"),("app","Code")]:
            self.assertEqual(measure(self.db,k,q,"2024-03-01",zone),{"2024-03-01":5})
        self.assertNotIn("private", self.db.execute("SELECT metadata_json FROM activity_events").fetchone()[0])

    def test_local_intervals_cross_midnight_overlap_and_round_once_per_day(self):
        self.insert(1, "2024-02-28 16:30:00+00:00", 5400)
        self.insert(2, "2024-02-28 16:50:00+00:00", 1500)
        self.insert(1, "2024-02-29 01:00:00+00:00", 30.4)
        self.insert(1, "2024-02-29 02:00:00+00:00", 29.6)
        self.insert(1, "2024-03-01 01:00:00+00:00", 3600, "afk")
        self.insert(3, "2024-03-02 01:00:00+00:00", 7200, "window title")
        self.insert(4, "2024-03-02 01:00:00+00:00", 7200)
        self.aw.commit()
        self.assertTrue(self.sync())
        data = snapshot(self.db, self.cfg, iso_time("2024-03-03T12:00:00Z"))["sources"]
        self.assertEqual(data["activitywatch"]["days"], {"2024-02-28": 30, "2024-02-29": 61, "2024-03-01": 0})
        self.assertEqual(data["activitywatch"]["years"]["2024"]["cuts"], [120, 240, 360])
        self.assertEqual(data["combined"]["days"], {})
        self.assertFalse(detail(self.db, "activitywatch", "2024-03-02")["recorded"])
        self.assertTrue(detail(self.db, "activitywatch", "2024-03-01")["recorded"])

    def test_cache_wal_changes_edits_deletions_and_unavailable_source(self):
        self.insert(1, "2024-02-28 16:30:00+00:00", 5400)
        self.aw.commit()
        self.assertTrue(self.sync())
        with patch.object(activitywatch, "intervals", side_effect=AssertionError("unchanged input")):
            self.assertTrue(self.sync())
        self.aw.execute("UPDATE eventmodel SET duration=1800")
        self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30, "2024-02-29": 60})
        self.aw.commit()
        self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30})
        self.aw.execute("DELETE FROM bucketmodel WHERE type='afkstatus'")
        self.aw.commit()
        self.assertFalse(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30})
        self.assertIsNotNone(snapshot(self.db, self.cfg)["sources"]["activitywatch"]["last_success"])

    def test_rust_database_and_timezone_change(self):
        rust = self.paths.data / "sqlite.db"
        db = sqlite3.connect(rust)
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE buckets (id INTEGER PRIMARY KEY, type TEXT, hostname TEXT);
            CREATE TABLE events (bucketrow INTEGER, starttime INTEGER, endtime INTEGER, data TEXT);
        """)
        stamp = int(iso_time("2024-02-28T16:30:00Z").timestamp()) * 10**9
        db.execute("INSERT INTO buckets VALUES (1, 'afkstatus', ?)", (self.host,))
        db.execute("INSERT INTO events VALUES (1, ?, ?, ?)", (stamp, stamp + 5400 * 10**9, '{"status":"not-afk"}'))
        db.commit()
        self.cfg["activitywatch-path"] = str(rust)
        initialize(self.db, self.cfg)
        self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30, "2024-02-29": 60})
        self.cfg["timezone"] = "UTC"
        initialize(self.db, self.cfg)
        self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 90})

    def test_dst_days_and_future_heartbeat(self):
        zone = ZoneInfo("America/New_York")
        for day, start, hours in (("2024-03-10", "2024-03-10T05:00:00Z", 23),
                                  ("2024-11-03", "2024-11-03T04:00:00Z", 25)):
            begin = iso_time(start)
            end = begin + timedelta(hours=hours)
            records = [(begin, end, "not-afk"), (end, end + timedelta(minutes=20), "not-afk")]
            totals, complete = activitywatch.daily_minutes(records, zone, end, lambda: None)
            self.assertEqual(totals, {day: hours * 60})
            self.assertFalse(complete)

    def test_stats_include_idle_days_exclude_gaps_and_keep_device_time_separate(self):
        self.ingest("activitywatch", [
            Event("a", day="2024-02-28", kind="summary", count=100),
            Event("b", day="2024-02-29", kind="summary", count=140),
            Event("c", day="2024-03-01", kind="summary", count=0),
        ])
        self.ingest("readest", [Event("book", day="2024-02-28", count=20)])
        moment = iso_time("2024-03-03T08:00:00Z")
        stats = compute_dashboard_analytics(self.db, self.paths, self.cfg, preset="custom",
                                            start_date="2024-02-28", end_date="2024-03-02", moment=moment)
        aw = stats["source_analytics"]["activitywatch"]
        self.assertEqual(aw["series"]["daily"], [100, 140, 0, None])
        timeline = stats["overview"]["timeline"]["granularities"]["daily"]["sources"]["activitywatch"]
        self.assertEqual(timeline["values"], aw["series"]["daily"])
        self.assertEqual(timeline["ma_short"], [100, 120, 80, None])
        self.assertEqual((aw["total_minutes"], aw["average_minutes"], aw["recorded_days"]), (240, 80, 3))
        self.assertEqual((aw["best_day"], aw["best_minutes"], aw["active_days"]), ("2024-02-29", 140, 2))
        self.assertEqual(aw["weekday_average_minutes"], [None, None, 100, 140, 0, None, None])
        self.assertEqual(stats["breakdown"]["time_distribution"]["total_minutes"], 20)
        cards = {c["id"]: c for c in stats["overview"]["kpis"]}
        self.assertEqual((cards["computer_time"]["formatted"], cards["tracked_time"]["value"]), ("4h", 20))
        day = inspect_day(self.db, self.paths, self.cfg, "2024-02-28", moment=moment)
        self.assertEqual(day["tracked_minutes"], 20)
        self.assertEqual(next(s for s in day["sources"] if s["source"] == "activitywatch")["value_display"], "1h 40m")

    def test_rejects_active_journal_fifo_symlink_and_copies_readonly_safely(self):
        self.insert(1, "2024-02-28 16:30:00+00:00", 5400)
        self.aw.commit()
        self.assertTrue(self.sync())
        self.insert(1, "2024-02-29 01:00:00+00:00", 1800)
        self.aw.commit()

        journal = Path(str(self.path) + "-journal")
        journal.write_bytes(b"nonempty")
        self.assertFalse(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30, "2024-02-29": 60})
        journal.unlink()

        os.mkfifo(journal)
        self.assertFalse(self.sync())
        journal.unlink()

        read_minutes = activitywatch.read_minutes

        def readonly_live_fails(p, host, zone, checkpoint):
            if p == self.path:
                raise sqlite3.OperationalError("attempt to write a readonly database")
            return read_minutes(p, host, zone, checkpoint)

        with patch.object(activitywatch, "read_minutes", side_effect=readonly_live_fails), \
                patch("lifeprint.adapters.activitywatch.os.access", return_value=False):
            self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30, "2024-02-29": 90})

        self.aw.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        self.aw.close()
        wal = Path(str(self.path) + "-wal")
        target = self.paths.data / "other-wal"
        target.write_bytes(b"stub")
        wal.unlink(missing_ok=True)
        wal.symlink_to(target)
        self.assertFalse(self.sync())
        wal.unlink()
        self.assertEqual(effective(self.db, "activitywatch"), {"2024-02-28": 30, "2024-02-29": 90})
