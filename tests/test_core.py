import contextlib
import json
import os
import sqlite3
import tempfile
import threading
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch

from lifeprint import config
from lifeprint.adapters.common import SyncError
from lifeprint.database import (BASE, CACHE, VERSION, Event, Stage, backup, connect, cursor_for, detail, effective,
                                iso_time, local_day, redate, transaction)
from lifeprint.files import export_file, import_file
from lifeprint.service import initialize, run_source
from lifeprint.statistics import auto_cuts, intensity, publish, snapshot, summarize


class Store(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        root = Path(d.name)
        self.paths = config.Paths(root/"data", root/"config", root/"cache")
        self.paths.init()
        self.cfg = {**config.DEFAULTS, "timezone":"Asia/Ho_Chi_Minh"}
        self.db = connect(self.paths.db)
        self.addCleanup(self.db.close)
        initialize(self.db,self.cfg)

    def ingest(self, src, records, scope=None):
        scope = scope or src+":unit"
        stage = Stage(self.db,self.cfg,src)
        for ev in records: stage.add(ev)
        with transaction(self.db):
            stage.publish(scope)
            self.db.execute("UPDATE source_config SET stream=? WHERE source=?", (scope,src))


class DataTests(Store):
    def test_aggregate_updates_move_dates_and_deduplicate(self):
        self.ingest("chess",[Event("1",day="2024-02-29"),Event("1",day="2024-02-29"),Event("2",day="2024-02-29")])
        self.assertEqual(effective(self.db,"chess"),{"2024-02-29":2})
        self.ingest("chess",[Event("1",day="2024-03-01",count=5)])
        self.assertEqual(effective(self.db,"chess"),{"2024-02-29":1,"2024-03-01":5})
        self.assertEqual(detail(self.db,"chess","2024-03-01")["count"],5)

    def test_transaction_failure_does_not_publish_partial_data_or_cursor(self):
        def good(cfg,old,add):
            add(Event("id",day="2024-01-01"))
            return "github:x",{"cursor":"stable"},""
        def bad(cfg,old,add):
            add(Event("partial",day="2024-01-02"))
            raise ValueError("invalid result")
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"github",adapter=good))
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"github",adapter=bad))
        self.assertEqual(effective(self.db,"github"),{"2024-01-01":1})
        self.assertEqual(cursor_for(self.db,"github:x"),{"cursor":"stable"})
        data=json.loads((self.paths.cache/"snapshot.json").read_text())["sources"]["github"]
        self.assertEqual(data["status"],"error")
        self.assertIsNotNone(data["last_success"])

    def test_cancelled_backfill_keeps_cursor(self):
        stop=threading.Event()
        def cancelled(cfg,history,add):
            add(Event("one",day="2024-01-01"))
            stop.set()
            add(Event("two",day="2024-01-02"))
            return "anki:device",{"cursor":2},""
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",adapter=cancelled,stop=stop))
        self.assertEqual(effective(self.db,"anki"),{})
        self.assertEqual(cursor_for(self.db,"anki:device"),{})

    def test_recover_last_valid_config(self):
        config.configure(self.paths,{"auto-sync":False,"anki-rollover":3})
        self.paths.settings.write_text("{broken")
        with self.assertRaises(ValueError):config.read_config(self.paths)
        with self.assertLogs(level="WARNING"):
            self.assertEqual(config.read_config(self.paths,recover=True)["anki-rollover"],3)
            config.configure(self.paths,{"interval-anki":99})
        self.assertEqual(config.read_config(self.paths)["anki-rollover"],3)

    def test_empty_response_keeps_history(self):
        self.ingest("anki",[Event("old",day="2020-01-01")])
        run_source(self.db,self.paths,self.cfg,"anki",adapter=lambda *_:("anki:unit",{},""))
        self.assertEqual(effective(self.db,"anki"),{"2020-01-01":1})

    def test_rate_limit_prevents_manual_retry(self):
        def throttled(*_):
            raise SyncError("rate_limited","wait",333)
        run_source(self.db,self.paths,self.cfg,"anki",adapter=throttled)
        with patch("lifeprint.service.anki.anki", side_effect=AssertionError("unwanted call")):
            self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki"))
        self.assertEqual(self.db.execute("SELECT consecutive_failures FROM sync_state WHERE source='anki'").fetchone()[0],1)

    def test_source_and_scope_are_isolated(self):
        self.ingest("chess",[Event("1",day="2025-02-01")])
        self.ingest("local_git",[Event("1",day="2025-02-01",count=11)])
        self.assertEqual(effective(self.db,"github"),{})
        initialize(self.db,{**self.cfg,"chesscom-user":"different"})
        self.assertEqual(effective(self.db,"chess"),{})
        self.assertEqual(self.db.execute("SELECT count(*) FROM activity_events").fetchone()[0],2)

    def test_rollover_dst_and_reindex(self):
        zone=config.get_zone("America/New_York")
        for instant,expected in [("2024-03-10T07:30:00Z","2024-03-09"),
                                 ("2024-03-10T08:00:00Z","2024-03-10"),
                                 ("2024-11-03T05:30:00Z","2024-11-02"),("2024-11-03T06:30:00Z","2024-11-02")]:
            self.assertEqual(local_day(iso_time(instant),zone,4),expected)
        at=iso_time("2024-12-31T18:30:00Z")
        self.ingest("anki",[Event("1",at=at)])
        self.ingest("chess",[Event("1",at=at)])
        self.assertEqual(effective(self.db,"anki"),{"2024-12-31":1})
        self.assertEqual(effective(self.db,"chess"),{"2025-01-01":1})
        redate(self.db,{**self.cfg,"timezone":"UTC","anki-rollover":0})
        self.assertEqual(effective(self.db,"chess"),{"2024-12-31":1})

    def test_streak_crosses_year_and_yesterday_counts(self):
        days={"2023-12-31":3,"2024-01-01":7,"2024-01-02":2,"2024-01-04":11}
        s=summarize(days,2024,date(2024,1,3))
        self.assertEqual((s["current"],s["longest"],s["total"],s["week"],s["best"]),(3,2,9,9,"2024-01-01"))
        self.assertEqual(summarize(days,2024,date(2024,1,6))["current"],0)
        self.assertEqual(summarize({},2023,date(2024,1,3))["average"],0)

    def test_anki_streak_before_rollover(self):
        self.ingest("anki",[Event("r",day="2024-03-01")])
        data=snapshot(self.db,self.cfg,iso_time("2024-03-02T18:30:00Z"))
        self.assertEqual(data["today"],"2024-03-03")
        self.assertEqual(data["sources"]["anki"]["today"],"2024-03-02")
        self.assertEqual(data["sources"]["anki"]["years"]["2024"]["current"],1)

    def test_levels(self):
        self.assertEqual([intensity(n,[2,5,10]) for n in [0,1,3,7,11]],[0,1,2,3,4])
        self.assertEqual(auto_cuts([9,1,2,7]),auto_cuts([7,2,1,9]))
        self.assertEqual(auto_cuts([]),[1,2,3])
        with self.assertRaises(ValueError): config.thresholds("4,2,1")

    def test_combined_categories_and_source_thresholds(self):
        for src,n in (("anki",90),("github",6),("local_git",100)):
            self.ingest(src,[Event("sample",day="2024-02-29",count=n)])
        obj=snapshot(self.db,self.cfg,iso_time("2024-02-29T17:30:00Z"))
        self.assertEqual(obj["sources"]["combined"]["days"],{"2024-02-29":2})
        self.assertNotEqual(obj["sources"]["anki"]["years"]["2024"]["cuts"],
                            obj["sources"]["github"]["years"]["2024"]["cuts"])
        self.assertIn(2023,obj["years"])

    def test_atomic_snapshot_preserves_previous_when_replace_fails(self):
        publish(self.db,self.paths,self.cfg)
        p=self.paths.cache/"snapshot.json"
        old=p.read_bytes()
        with patch("lifeprint.config.os.replace",side_effect=OSError("disk full")), self.assertRaises(OSError):
            config.write_json(p,{"new":True})
        self.assertEqual(old,p.read_bytes())
        self.assertFalse(list(self.paths.cache.glob(".snapshot.json-*")))

    def test_concurrent_atomic_read(self):
        p=self.paths.cache/"any.json"
        config.write_json(p,{"n":0})
        def writer():
            for n in range(60):config.write_json(p,{"n":n,"text":"x"*2600})
        t=threading.Thread(target=writer);t.start()
        while t.is_alive(): self.assertIsInstance(json.loads(p.read_bytes())["n"],int)
        t.join()

    def test_unrelated_sqlite_database_stays_unchanged(self):
        path=self.paths.data/"unrelated.sqlite3"
        with contextlib.closing(sqlite3.connect(path)) as original:
            original.execute("CREATE TABLE unrelated(value)")
            original.commit()
        before=path.read_bytes()
        with self.assertRaises(ValueError):connect(path)
        self.assertEqual(path.read_bytes(),before)

    def test_migration_and_backup(self):
        old=self.paths.data/"old.sqlite3"
        with contextlib.closing(sqlite3.connect(old)) as db:
            db.executescript(BASE+"PRAGMA user_version=1;")
            db.execute("INSERT INTO activity_events(stream,external_id,local_date,activity_count,kind,title,url,metadata_json) "
                       "VALUES('import:anki','one','2023-01-05',4,'summary','','','{}')")
            db.commit()
        with contextlib.closing(connect(old)) as newer:
            self.assertEqual(effective(newer,"anki"),{"2023-01-05":4})
            self.assertEqual(newer.execute("PRAGMA user_version").fetchone()[0],VERSION)
            target=self.paths.data/"copy.db"
            backup(newer,target)
            with self.assertRaises(FileExistsError):backup(newer,target)
        self.assertTrue(list(self.paths.data.glob(f"pre-v{VERSION}-*.sqlite3")))

    def test_english_upgrade_keeps_counts_and_user_text(self):
        old=self.paths.data/"before-english.sqlite3"
        with contextlib.closing(sqlite3.connect(old)) as db:
            db.executescript(BASE+CACHE+"PRAGMA user_version=2;")
            db.execute("INSERT INTO sync_state(source,last_error,note) VALUES('chess',?,?)",
                       ("Điền tên người chơi Chess.com trong Cài đặt.", "Chess.com · 43 kho tháng."))
            records = [
                ("import:anki","a","summary","Tổng ngày đã nhập"),
                ("local_git:user","b","event","Lời nhắn của người dùng"),
            ]
            db.executemany("INSERT INTO activity_events(stream,external_id,local_date,activity_count,kind,title,url,metadata_json) "
                           "VALUES(?,?,'2024-02-29',9,?,?,'','{}')",records)
            db.commit()
        with contextlib.closing(connect(old)) as db:
            self.assertEqual(tuple(db.execute("SELECT last_error,note FROM sync_state").fetchone()),
                             ("Enter your Chess.com username in Settings.","Chess.com · 43 monthly archives"))
            self.assertEqual(effective(db,"anki"),{"2024-02-29":9})
            self.assertEqual([r[0] for r in db.execute("SELECT title FROM activity_events ORDER BY id")],
                             ["Imported daily total","Lời nhắn của người dùng"])

    def test_file_previews_conflicts_repeats_and_zero(self):
        p=self.paths.data/"import.csv"
        raw=b"date,count\n2024-02-29,32\n2024-03-01,0\n"
        p.write_bytes(raw)
        self.assertEqual(import_file(self.db,self.cfg,p,"anki",True)["inserted"],2)
        self.assertEqual(effective(self.db,"anki"),{})
        import_file(self.db,self.cfg,p,"anki")
        self.assertEqual(import_file(self.db,self.cfg,p,"anki")["duplicates"],2)
        self.assertEqual(effective(self.db,"anki"),{"2024-02-29":32,"2024-03-01":0})
        self.assertEqual(p.read_bytes(),raw)
        p.write_text("date,count\n2024-05-01,4\n2024-02-29,11\n")
        with self.assertRaises(ValueError):import_file(self.db,self.cfg,p,"anki")
        self.assertNotIn("2024-05-01",effective(self.db,"anki"))
        self.assertEqual(self.db.execute("SELECT count(*) FROM import_history").fetchone()[0],1)

    def test_invalid_import_rows(self):
        p=self.paths.data/"input.json"
        for acts in [[{"date":"2023-02-29","count":1}],[{"date":"2024-01-01","count":-1}],
                     [{"date":"2024-01-01","count":True}],[{"date":"20240101","count":1}],["broken"]]:
            with self.subTest(acts=acts):
                p.write_text(json.dumps({"source":"anki","activities":acts}))
                with self.assertRaises(ValueError):import_file(self.db,self.cfg,p)
        self.assertEqual(effective(self.db,"anki"),{})

    def test_snapshot_games_import_effective_source_precedence(self):
        p=self.paths.data/"chess.json"
        p.write_text(json.dumps({"games":[{"id":"g1","platform":"chesscom","endTime":1709164800,
                                            "url":"https://www.chess.com/game/live/123"}]}))
        import_file(self.db,self.cfg,p)
        self.ingest("chess",[Event("different-id",day="2024-02-29",count=3)])
        self.assertEqual(effective(self.db,"chess"),{"2024-02-29":3})
        self.assertEqual(detail(self.db,"chess","2024-02-29")["count"],3)

    def test_export_scoped_round_trip_and_no_overwrite(self):
        self.ingest("anki",[Event("1",day="2024-02-29",count=4),Event("2",day="2025-02-28")])
        self.ingest("github",[Event("1",day="2024-02-29")])
        for fmt in ("csv","json"):
            out=self.paths.data/("export."+fmt)
            export_file(self.db,out,fmt,"anki",2024)
            parsed=import_file(self.db,self.cfg,out,preview=True)
            self.assertEqual((parsed["days"],parsed["sources"]),(1,["anki"]))
            with self.assertRaises(FileExistsError):export_file(self.db,out,fmt)
            if fmt=="json":
                obj=json.loads(out.read_text())
                self.assertEqual(len(obj["events"]),1)
                self.assertEqual(obj["events"][0]["activity_count"],4)

    def test_anki_export_import_round_trip_with_study_minutes(self):
        self.ingest("anki",[Event("1",day="2024-02-29",count=1,meta={"elapsed_ms":125_000}),
                            Event("2",day="2024-02-29",count=1,meta={"elapsed_ms":55_000})])
        for fmt in ("csv","json"):
            out=self.paths.data/("anki_export."+fmt)
            export_file(self.db,out,fmt,"anki")
            parsed=import_file(self.db,self.cfg,out,preview=True)
            self.assertEqual((parsed["days"],parsed["sources"]),(1,["anki"]))
            if fmt=="csv":
                self.assertIn("study_minutes",out.read_text())
                self.assertIn("2024-02-29,2,3",out.read_text())
            else:
                obj=json.loads(out.read_text())
                self.assertEqual(obj["activities"][0],{"source":"anki","date":"2024-02-29","count":2,"study_minutes":3})

    def test_config_validation_and_update(self):
        config.configure(self.paths,{"timezone":"Asia/Ho_Chi_Minh","interval-anki":90})
        config.configure(self.paths,{"chesscom-user":"Demo_User"})
        self.assertEqual(config.read_config(self.paths)["interval-anki"],90)
        self.assertEqual(config.read_config(self.paths)["chesscom-user"],"demo_user")
        for bad in ({"token":"x"},{"anki-port":False},{"timezone":"No/Zone"},{"anki-rollover":24},
                    {"chesscom-user":"http://invalid"},{"thresholds-anki":"5,5,8"}):
            with self.assertRaises(ValueError):config.configure(self.paths,bad)
