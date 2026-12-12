from datetime import date, datetime, timezone
from unittest.mock import patch

from lifeprint.adapters import super_productivity_habits as habits, super_productivity_tasks as tasks
from lifeprint.analytics_engine.goals import goal_summary, save_goals
from lifeprint.analytics_engine.weekly import build_weekly_review
from lifeprint.database import Event
from lifeprint.service import initialize, run_source
from lifeprint.statistics import snapshot
from test_core import Store


class AuditTests(Store):
    def test_unconfigured_and_paused_git_never_run(self):
        self.db.execute("UPDATE sync_state SET consecutive_failures=69,last_error='old' WHERE source='local_git'")
        for cfg, state in ((dict(self.cfg), "needs_configuration"),
                           ({**self.cfg, "local-repos": "  \n"}, "needs_configuration"),
                           ({**self.cfg, "local-repos": "/repo", "local-git-enabled": False}, "disabled")):
            initialize(self.db, cfg)
            with patch("lifeprint.service.local_git.local_git") as git:
                self.assertFalse(run_source(self.db, self.paths, cfg, "local_git"))
                git.assert_not_called()
            row = self.db.execute("SELECT * FROM sync_state WHERE source='local_git'").fetchone()
            self.assertEqual((row["status"], row["last_error"], row["consecutive_failures"]), (state, "", 0))
            self.assertIsNone(row["last_sync_started"])
        cfg["local-git-enabled"] = True
        initialize(self.db, cfg)
        self.assertEqual(snapshot(self.db, cfg)["sources"]["local_git"]["status"], "pending")

    def test_cache_invalidation_and_fresh_sync_state(self):
        cache = {}
        now = datetime(2026, 12, 10, tzinfo=timezone.utc)
        def check():
            result = snapshot(self.db, self.cfg, now, cache=cache)
            self.assertEqual(result, snapshot(self.db, self.cfg, now))
            return result["sources"]["anki"]
        check()
        self.db.execute("UPDATE sync_state SET status='disconnected' WHERE source='anki'")
        with patch("lifeprint.statistics.anki_days", side_effect=AssertionError("cache miss")):
            self.assertEqual(snapshot(self.db, self.cfg, now, cache=cache)["sources"]["anki"]["status"], "disconnected")
        self.ingest("anki", [Event("x", day="2026-12-09")])
        self.assertEqual(check()["days"], {"2026-12-09": 1})
        self.cfg["thresholds-anki"] = "2,4,8"
        check()
        now = now.replace(day=11)
        check()

    def test_offline_api_is_cached(self):
        with patch.object(tasks, "sync_tasks_state", return_value={"connected": False}):
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "sp_tasks"))
        self.assertEqual(self.db.execute("SELECT status FROM sync_state WHERE source='sp_tasks'").fetchone()[0], "cached")

    def test_incomplete_export_preserves_habits_and_task_work(self):
        item = {"id": "h", "countOnDay": {"2026-01-01": 3}}
        habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data={"simpleCounter": {"entities": {"h": item}}})
        for backup in ({}, {"simpleCounter": {"ids": ["h"], "entities": {}}}):
            self.assertTrue(habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data=backup)["incomplete"])
            self.assertEqual(self.db.execute("SELECT value FROM sp_habit_days").fetchone()[0], 3)
        tasks.record_task_work(self.db, [{"id": "a", "timeSpentOnDay": {"2026-01-01": 1000}}])
        tasks.record_task_work(self.db, [{"id": "a", "timeSpentOnDay": {"bad": 1}}])
        self.assertEqual(self.db.execute("SELECT milliseconds FROM sp_task_work").fetchone()[0], 1000)
        tasks.record_task_work(self.db, [{"id": "a", "subTaskIds": ["b"]}])
        self.assertIsNone(self.db.execute("SELECT 1 FROM sp_task_work").fetchone())
        with self.assertRaises(ValueError):
            tasks._validate_backup({"task": {"entities": {}, "ids": ["missing"]}})

    def test_goal_coverage_and_matching_weekdays(self):
        goal = {"direction": "max", "target": 5}
        save_goals(self.db, {"chess": goal})
        for bad in ({'other': goal}, {'anki': {**goal, "target": True}}, {"anki": {**goal, "direction": "bad"}}):
            with self.assertRaises(ValueError):
                save_goals(self.db, bad)
        self.ingest("chess", [Event(str(i), day=f"2026-12-{i:02}", count=i if i!=9 else 0)
                             for i in (1,2,3,4,8,9,10,11)])
        summary = goal_summary(self.db, date(2026,12,7), date(2026,12,11), {})
        chess = next(m for m in summary["metrics"] if m["source"] == "chess")
        self.assertEqual(chess["goal"], goal)
        self.assertIsNone(chess["values"]["2026-12-07"])
        self.assertEqual(chess["values"]["2026-12-09"], 0)
        self.assertIn("12 more games across 3", summary["insights"][0])
        self.assertEqual(goal_summary(self.db, date(2026,12,7), date(2026,12,10), {})["insights"], [])

    def test_no_hidden_task_limit_or_pending_links(self):
        self.db.executemany("INSERT INTO sp_tasks(id,title) VALUES (?,?)", [(str(i), "Task") for i in range(170)])
        self.db.execute("INSERT INTO sp_tasks(id,title) VALUES ('pending:abc','Waiting')")
        report = build_weekly_review(self.db, date(2026,12,12), timezone.utc, "2026-12-09", [])
        self.assertEqual(report["selected"], "2026-12-09")
        self.assertEqual(len(report["task_options"]), 170)
