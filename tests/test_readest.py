import json
import os
import sqlite3
from unittest.mock import patch

from lifeprint.adapters import readest
from lifeprint.database import cursor_for, detail, effective
from lifeprint.service import initialize, run_source
from lifeprint.statistics import snapshot
from test_core import Store


SCHEMA = """
CREATE TABLE book (
  id integer PRIMARY KEY AUTOINCREMENT,
  title text, authors text, notes integer, last_open integer,
  highlights integer, pages integer, series text, language text,
  md5 text, total_read_time integer, total_read_pages integer
);
CREATE TABLE page_stat_data (
  id_book integer,
  page integer NOT NULL DEFAULT 0,
  start_time integer NOT NULL DEFAULT 0,
  duration integer NOT NULL DEFAULT 0,
  total_pages integer NOT NULL DEFAULT 0,
  UNIQUE (id_book, page, start_time)
);
"""


class ReadestTests(Store):
    def setUp(self):
        super().setUp()
        self.app_dir = self.paths.data.parent / "com.bilingify.readest/Readest"
        self.app_dir.mkdir(parents=True)
        self.stats_db = self.app_dir / "statistics.db"
        with sqlite3.connect(self.stats_db) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)

    def test_changing_database_or_active_journal_preserves_last_complete_sync(self):
        with sqlite3.connect(self.stats_db) as writer:
            writer.execute("INSERT INTO page_stat_data VALUES (1, 1, 1709164800, 120, 100)")
            writer.commit()
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
            stream = readest.stream_for()
            original = cursor_for(self.db, stream)
            writer.execute("UPDATE page_stat_data SET duration=360")
            writer.commit()
            copy_part = readest._copy_part

            def copy_while_changing(source, dest, expected, checkpoint):
                result = copy_part(source, dest, expected, checkpoint)
                if source == self.stats_db:
                    writer.execute("UPDATE page_stat_data SET duration=duration+60")
                    writer.commit()
                return result

            with patch.object(readest, "_copy_part", side_effect=copy_while_changing):
                self.assertFalse(run_source(self.db, self.paths, self.cfg, "readest"))
            self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 2})
            self.assertEqual(cursor_for(self.db, stream), original)
            journal = self.stats_db.with_name("statistics.db-journal")
            journal.write_bytes(b"nonempty")
            self.assertFalse(run_source(self.db, self.paths, self.cfg, "readest"))
            self.assertEqual(cursor_for(self.db, stream), original)
            journal.unlink()
            os.mkfifo(journal)
            self.assertFalse(run_source(self.db, self.paths, self.cfg, "readest"))
            journal.unlink()
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
            self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 8})

    def test_auto_discovers_wal_database_folds_quarters_and_ranks_books(self):
        # 2024-02-29 in Asia/Ho_Chi_Minh (+07:00): 1709164800 UTC is 2024-02-29 07:00 ICT.
        # Keep an open connection with uncommitted WAL frames committed without checkpointing.
        writer = sqlite3.connect(self.stats_db, isolation_level=None)
        self.addCleanup(writer.close)
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("BEGIN")
        writer.execute(
            "INSERT INTO book(id, title, authors, md5) VALUES "
            "(1, 'Deep Work', 'Cal Newport', 'md5-deep'), "
            "(2, 'Atomic Habits', 'James Clear', 'md5-atomic')"
        )
        writer.executemany(
            "INSERT INTO page_stat_data(id_book, page, start_time, duration, total_pages) VALUES (?,?,?,?,?)",
            [
                # 250s + 115s = 365s -> 6 minutes total on 2024-02-29 (4m Deep Work, 2m Atomic Habits)
                (1, 10, 1709164810, 130, 300),
                (1, 11, 1709165710, 120, 300),
                (2, 1, 1709168410, 115, 280),
                # 45s (< 60s MIN_STREAK_SECONDS) on 2024-03-01 -> 0 minutes, not an active streak day
                (2, 2, 1709251210, 45, 280),
            ],
        )
        writer.execute("COMMIT")

        self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 6})

        day = detail(self.db, "readest", "2024-02-29")
        self.assertEqual(day["count"], 6)
        self.assertEqual(
            [(e["title"], e["count"]) for e in day["events"]],
            [("Deep Work — Cal Newport", 4), ("Atomic Habits — James Clear", 2)],
        )

        snap = snapshot(self.db, self.cfg)["sources"]
        self.assertEqual(snap["combined"]["days"]["2024-02-29"], 1)
        stream = self.db.execute("SELECT stream FROM source_config WHERE source='readest'").fetchone()[0]
        self.assertNotIn("statistics.db", json.dumps(cursor_for(self.db, stream)))

        # Unchanged DB + WAL short-circuits without re-copying SQLite.
        with patch("lifeprint.adapters.readest._read_quarters", side_effect=AssertionError("re-read unchanged DB")):
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 6})

        # Deleting a book's events in Readest reconciles Lifeprint's totals cleanly.
        writer.execute("BEGIN")
        writer.execute("DELETE FROM page_stat_data WHERE id_book = 1")
        writer.execute("COMMIT")
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 1})

    def test_custom_root_settings_timezone_rebucket_and_read_failure_preservation(self):
        custom_root = self.paths.data / "Custom Library"
        custom_db = custom_root / "Readest/statistics.db"
        custom_db.parent.mkdir(parents=True)
        with sqlite3.connect(custom_db) as db:
            db.executescript(SCHEMA)
            db.execute("INSERT INTO book(id, title, authors, md5) VALUES (1, 'Dune', 'Frank Herbert', 'md5-dune')")
            # 2024-02-29 23:30 UTC == 2024-03-01 06:30 Asia/Ho_Chi_Minh (quarter = 1900254 -> 1710228600? Let's compute exact!)
            # 2024-02-29T23:30:00Z = 1709249400
            db.execute("INSERT INTO page_stat_data VALUES (1, 1, 1709249400, 180, 500)")

        readest_cfg_dir = self.paths.config.parent / "com.bilingify.readest"
        readest_cfg_dir.mkdir(parents=True, exist_ok=True)
        (readest_cfg_dir / "settings.json").write_text(json.dumps({"customRootDir": str(custom_root)}))

        self.assertTrue(run_source(self.db, self.paths, self.cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-03-01": 3})

        utc_cfg = {**self.cfg, "timezone": "UTC"}
        initialize(self.db, utc_cfg)
        self.assertTrue(run_source(self.db, self.paths, utc_cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 3})

        # Corrupting the configured path preserves previously synced reading history.
        bad_file = self.paths.data / "corrupt.db"
        bad_file.write_bytes(b"not a sqlite database")
        broken_cfg = {**utc_cfg, "readest-path": str(custom_db)}
        initialize(self.db, broken_cfg)
        self.assertTrue(run_source(self.db, self.paths, broken_cfg, "readest"))
        custom_db.write_bytes(b"corrupted mid-sync")
        self.assertFalse(run_source(self.db, self.paths, broken_cfg, "readest"))
        self.assertEqual(effective(self.db, "readest"), {"2024-02-29": 3})
