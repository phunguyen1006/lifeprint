import contextlib
import io
import json
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from lifeprint import __main__ as cli, sp_credentials
from lifeprint.adapters import gcal, super_productivity_tasks as tasks
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.analytics_engine.aggregations import build_daily_matrix
from lifeprint.analytics_engine.comparisons import compare_covered
from lifeprint.analytics_engine.weekly import build_weekly_review, set_calendar_task_link
from lifeprint.config import DEFAULTS, Paths, configure
from lifeprint.database import BASE, CACHE, HABITS_SCHEMA, SCHEDULE, TASKS_SCHEMA, VERSION, connect
from lifeprint.service import initialize, run_source


class ReliabilityTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.paths = Paths(root / "data", root / "config", root / "cache")
        self.paths.init()
        self.db = self.enterContext(contextlib.closing(connect(self.paths.db)))
        self.cfg = {**DEFAULTS, "timezone": "UTC"}
        self.moment = datetime(2026, 12, 9, 12, tzinfo=timezone.utc)

    def add(self, title):
        tasks.perform_task_action(self.db, self.paths, self.cfg, "add", title=title)
        return self.db.execute("SELECT task_id FROM sp_pending_ops ORDER BY seq DESC LIMIT 1").fetchone()[0]

    def test_replay_one_post_and_resolve_late_local_reference(self):
        pending_id = self.add("Prepare notes")
        entered = threading.Event()
        release = threading.Event()
        waiter_started = threading.Event()

        class Client:
            count = 0

            def request(self, method, path, body=None):
                if method == "GET":
                    return []
                self.count += 1
                entered.set()
                if not release.wait(3):
                    raise RuntimeError("Test did not release the request.")
                return {"id": "remote-notes"}

        client = Client()

        def replay(waiter=False):
            with contextlib.closing(connect(self.paths.db)) as db:
                if waiter:
                    waiter_started.set()
                return tasks.flush_pending_ops(db, client)

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(replay)
            self.assertTrue(entered.wait(3))
            second = pool.submit(replay, True)
            self.assertTrue(waiter_started.wait(3))
            release.set()
            self.assertEqual((first.result(4), second.result(4)), (1, 0))
        self.assertEqual(client.count, 1)
        tasks.perform_task_action(self.db, self.paths, self.cfg, "toggle", task_id=pending_id, done=True)
        self.assertEqual(self.db.execute("SELECT task_id FROM sp_pending_ops").fetchone()[0], "remote-notes")

    def test_ambiguous_add_is_held_but_unrelated_changes_continue(self):
        self.add("Ambiguous")
        self.add("Independent")

        class Client:
            posts = []
            remote = []

            def request(self, method, path, body=None):
                if method == "GET":
                    return self.remote
                self.posts.append(body["title"])
                task = {**body, "id": "remote-" + body["title"].lower()}
                self.remote.append(task)
                if body["title"] == "Ambiguous":
                    raise tasks.RequestError("disconnected", "Fixture response lost", uncertain=True)
                return task

        client = Client()
        self.assertEqual(tasks.flush_pending_ops(self.db, client), 1)
        self.assertEqual(tasks.flush_pending_ops(self.db, client), 0)
        row = self.db.execute("SELECT * FROM sp_pending_ops").fetchone()
        self.assertEqual(row["state"], "attention")
        self.assertIn("remote-ambiguous", row["error"])
        tasks.resolve_operation(self.db, row["seq"], None, True)
        self.assertEqual(tasks.flush_pending_ops(self.db, client), 0)
        self.assertEqual(client.posts, ["Ambiguous", "Independent"])

    def test_live_task_sync_is_independent_from_backup(self):
        initialize(self.db, self.cfg)
        expected = {"connected": True}
        with patch.object(tasks, "sync_tasks_state", return_value=expected) as live, patch(
            "lifeprint.service.super_productivity.sync", side_effect=tasks.SyncError("disconnected", "Backup missing")
        ):
            self.assertFalse(run_source(self.db, self.paths, self.cfg, "super_productivity"))
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "sp_tasks"))
        live.assert_called_once()

    def test_partial_calendar_reconciliation_and_last_success(self):
        a, b = [(key, key, "#FFFFFF", "caldav", "", 1, self.moment.isoformat()) for key in ("A", "B")]

        def event(cid, uid, hours):
            return gcal.build_event_record(
                cid, uid, uid, all_day=False, start_dt=self.moment.replace(hour=hours[0]),
                end_dt=self.moment.replace(hour=hours[1]), zone=timezone.utc,
            )

        with patch.object(gcal, "now", return_value=self.moment):
            gcal.sync(self.db, self.cfg, fetcher=lambda *_: ([a, b], [event("A", "ea", (9, 10)),
                                                                     event("B", "eb", (10, 11))], "fixture"))
            gcal.sync(self.db, self.cfg, fetcher=lambda *_: ([a], [], "fixture"))
        records = list(self.db.execute("SELECT id FROM calendar_events"))
        self.assertEqual([r[0] for r in records], ["eb"])
        stale = self.db.execute("SELECT updated_at, sync_error FROM calendar_sources WHERE id='B'").fetchone()
        self.assertEqual(stale["updated_at"], self.moment.isoformat())
        self.assertTrue(stale["sync_error"])

    def test_staged_profile_never_looks_up_live_super_productivity_token(self):
        home = self.paths.config.parent / "user"
        live = Paths(home / ".local/share/lifeprint", home / ".config/lifeprint", home / ".cache/lifeprint")
        fake_live = SimpleNamespace(returncode=0, stdout="live-token")
        fake_missing = SimpleNamespace(returncode=1, stdout="")

        def keyring(action, attrs):
            self.assertEqual(action, "lookup")
            return fake_live if attrs == sp_credentials.ATTRS else fake_missing

        with patch.object(Path, "home", return_value=home), patch.object(
            sp_credentials, "_secret_tool", side_effect=keyring
        ):
            self.assertEqual(sp_credentials.lookup(live), "live-token")
            self.assertEqual(sp_credentials.lookup(self.paths), "")
            self.assertNotEqual(sp_credentials._attributes(live), sp_credentials._attributes(self.paths))

    def test_token_migration_scrubs_config_and_cinnamon_only_after_store(self):
        secret = "fixture-test-token"
        cinnamon = self.paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
        cinnamon.parent.mkdir(parents=True)
        recovery = self.paths.config / "last-valid.json"
        self.paths.settings.write_text(json.dumps({"sp-api-token": secret, "timezone": "UTC"}))
        recovery.write_text(self.paths.settings.read_text())
        cinnamon.write_text(json.dumps({"sp-api-token": {"value": secret}, "theme": {"value": "dark"}}))
        with patch.object(sp_credentials, "lookup", return_value=""), patch.object(
            sp_credentials, "store", side_effect=ValueError("Locked")
        ):
            with self.assertRaises(ValueError):
                sp_credentials.migrate(self.paths)
        self.assertIn(secret, self.paths.settings.read_text())

        with patch.object(sp_credentials, "lookup", return_value=""), patch.object(sp_credentials, "store") as store:
            sp_credentials.migrate(self.paths)
        store.assert_called_once_with(self.paths, secret)
        for path in (self.paths.settings, recovery, cinnamon):
            self.assertNotIn(secret, path.read_text())
        self.assertEqual(json.loads(cinnamon.read_text())["theme"]["value"], "dark")
        with patch.object(Paths, "current", return_value=self.paths), patch.object(
            sp_credentials, "lookup", return_value=secret
        ), patch("sys.stdin", io.StringIO(secret)), patch.object(sp_credentials, "store"):
            self.assertTrue(cli.main(["config", "--sp-token-stdin"])["saved"])
            output = cli.main(["config"])
        self.assertTrue(output["sp-api-configured"])
        self.assertNotIn(secret, json.dumps(output))
        with self.assertRaises(ValueError):
            configure(self.paths, {"sp-api-token": secret})

    def test_coverage_distinguishes_recorded_zero_from_missing(self):
        matrix = build_daily_matrix({"activitywatch": {"days": {"2026-12-08": 0}}}, self.moment.date())
        self.assertEqual(matrix["observed_metric"]("activitywatch_minutes", "2026-12-08"), 0)
        self.assertIsNone(matrix["observed_metric"]("activitywatch_minutes", "2026-12-07"))
        result = compare_covered(matrix, ["activitywatch"], ["2026-12-08"], ["2026-12-07"], 0, 0)
        self.assertEqual(result["status"], "insufficient_coverage")
        self.assertIsNone(result["delta"])

    def test_weekly_review_uses_actual_days_and_links(self):
        cal = ("main", "Main", "#FFFFFF", "caldav", "", 1, self.moment.isoformat())
        events = [
            gcal.build_event_record("main", key, key, all_day=False,
                                    start_dt=self.moment.replace(hour=start),
                                    end_dt=self.moment.replace(hour=stop), zone=timezone.utc)
            for key, start, stop in (("First", 9, 11), ("Second", 10, 12))
        ]
        with patch.object(gcal, "now", return_value=self.moment):
            gcal.sync(self.db, self.cfg, fetcher=lambda *_: ([cal], events, "fixture"))
        self.db.execute("INSERT INTO sp_tasks(id,title,is_done,done_on,time_spent) VALUES (?,?,1,?,?)",
                        ("task", "Reviewed notes", int(self.moment.timestamp() * 1000), 3600000))
        self.db.execute("INSERT INTO sp_task_work VALUES (?,?,?,?)",
                        ("task", "2026-12-08", 3600000, "INBOX_PROJECT"))
        set_calendar_task_link(self.db, ["main", events[0][0], events[0][3]], "task")
        review = build_weekly_review(self.db, self.moment.date(), timezone.utc, "2026-12-09", [])
        tue, wed = review["days"][1:3]
        self.assertEqual((review["start"], review["end"]), ("2026-12-07", "2026-12-13"))
        self.assertEqual(tue["focus_minutes"], 60)
        self.assertEqual(wed["planned_minutes"], 180)
        self.assertIsNone(wed["focus_minutes"])
        self.assertEqual(wed["completed"], ["Reviewed notes"])
        self.assertEqual(wed["events"][0]["task_title"], "Reviewed notes")
        payload = compute_dashboard_analytics(self.db, self.paths, self.cfg, tab="review", compact=True,
                                              week="2026-12-09", moment=self.moment)
        self.assertIn("weekly_review", payload)
        self.assertNotIn("overview", payload)

    def test_archive_and_restore_local_habit_preserves_history(self):
        from lifeprint.adapters.super_productivity_habits import perform_habit_action
        from lifeprint.statistics import habits_snapshot

        result = perform_habit_action(self.db, self.paths, self.cfg, "add", title="Read")
        hid = result["habit_id"]
        perform_habit_action(self.db, self.paths, self.cfg, "set", habit_id=hid, day="2026-12-08", value=1)
        perform_habit_action(self.db, self.paths, self.cfg, "enable", habit_id=hid, enabled=False)
        archived = habits_snapshot(self.db, self.cfg, self.moment.date())
        self.assertEqual(archived["items"], [])
        self.assertEqual(archived["archived"], [{"id": hid, "title": "Read"}])
        perform_habit_action(self.db, self.paths, self.cfg, "enable", habit_id=hid, enabled=True)
        restored = habits_snapshot(self.db, self.cfg, self.moment.date())
        self.assertEqual(restored["items"][0]["days"], {"2026-12-08": 1})
        self.assertEqual(restored["archived"], [])

    def test_v8_upgrade_keeps_pending_rows_and_creates_backup(self):
        path = self.paths.data / "v8.sqlite3"
        with contextlib.closing(sqlite3.connect(path)) as old:
            old.executescript(BASE + CACHE + SCHEDULE + TASKS_SCHEMA + HABITS_SCHEMA + """
                ALTER TABLE calendar_events ADD COLUMN description TEXT NOT NULL DEFAULT '';
                ALTER TABLE calendar_events ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}';
                INSERT INTO sp_pending_ops(op,task_id,payload_json,created_at)
                    VALUES('add','pending:fixture','{"title":"Save me"}','2026-12-08T12:00:00+00:00');
                PRAGMA user_version=8;
            """)
        with contextlib.closing(connect(path)) as fresh:
            row = fresh.execute("SELECT * FROM sp_pending_ops").fetchone()
            self.assertEqual((row["task_id"], row["state"]), ("pending:fixture", "pending"))
            self.assertEqual(fresh.execute("PRAGMA user_version").fetchone()[0], VERSION)
        self.assertTrue(list(self.paths.data.glob(f"pre-v{VERSION}-*.sqlite3")))


if __name__ == "__main__":
    unittest.main()
