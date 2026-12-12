"""Habits 1.8. All activity and check-ins are temporary fixtures."""
from datetime import date, datetime, timezone
from unittest.mock import patch

from test_core import Store
from lifeprint.adapters.super_productivity_habits import perform_habit_action, sync_habits_state
from lifeprint.analytics_engine.weekly import build_weekly_review
from lifeprint.analytics_engine.domains import build_habits_analytics
from lifeprint.analytics_engine.selectors import resolve_date_window
from lifeprint.database import Event
from lifeprint.habits import COLORS, SOURCES, WEEK, action, configure_habit, options, rows
from lifeprint.statistics import habits_snapshot, snapshot

TODAY = date(2026, 12, 12)
KEY = TODAY.isoformat()
NOON = datetime(2026, 12, 12, 5, tzinfo=timezone.utc)


class Habits(Store):
    def setUp(self):
        super().setUp()
        for module in ("lifeprint.habits", "lifeprint.adapters.super_productivity_habits"):
            clock = patch(module + ".now", return_value=NOON)
            clock.start()
            self.addCleanup(clock.stop)

    def habit(self, hid="", **changes):
        args = dict(title="Read", icon="book", color=COLORS[0], weekdays=WEEK, weekly=0,
                    goal=1, unit="", source="", timer=False, today="2026-12-07")
        return configure_habit(self.db, hid, **{**args, **changes})

    def update(self, hid, op="toggle", **kw):
        return perform_habit_action(self.db, self.paths, self.cfg, op, habit_id=hid, **kw)

    def view(self):
        return habits_snapshot(self.db, self.cfg, TODAY)

    def report(self):
        return build_habits_analytics(self.db, resolve_date_window(TODAY, "7d"), KEY)

    def test_skip_resume_and_scheduled_streak(self):
        hid = self.habit(weekdays=[0, 2, 4])
        for d in ("07", "09", "11"):
            self.update(hid, day="2026-12-" + d)
        action(self.db, self.cfg, "skip", hid, "2026-12-09")
        h = self.view()["items"][0]
        self.assertEqual((h["currentStreak"], h["longestStreak"], h["totalDays"]), (2, 2, 2))
        self.assertEqual(self.view()["summary"]["enabledCount"], 0)
        self.assertEqual(sum(self.report()["daily_series"]["possible"]), 2)
        with self.assertRaises(ValueError):
            self.update(hid, day="2026-12-09")
        action(self.db, self.cfg, "skip", hid, "2026-12-09")
        self.assertEqual(self.view()["items"][0]["currentStreak"], 3)

    def test_weekly_quota_met_late_in_week(self):
        hid = self.habit(weekly=2)
        for d in ("2026-12-10", "2026-12-11"):
            self.update(hid, day=d)
        self.assertFalse(self.view()["items"][0]["due"])
        report = self.report()
        self.assertEqual(report["habits_breakdown"][0]["window_adherence_pct"], 100)
        self.assertEqual(sum(report["daily_series"]["possible"]), 2)
        self.assertEqual(report["kpis"][2]["formatted"], "1w")
        self.update(hid, day="2026-12-10")
        self.assertTrue(self.view()["items"][0]["due"])

    def test_auto_source_metrics_no_manual_write_or_double_count(self):
        for src in filter(bool, SOURCES):
            hid = self.habit(source=src, goal=5, today=KEY)
            self.assertNotIn(KEY, self.view()["items"][-1]["days"])
            self.ingest(src, [Event("before", count=8, day="2026-12-11", kind="summary"),
                              Event("now", count=5, day=KEY, kind="summary")])
            with self.assertRaisesRegex(ValueError, "automatically"):
                self.update(hid)
        view = snapshot(self.db, self.cfg, NOON)["habits"]
        self.assertEqual(view, self.view())
        self.assertEqual(view["summary"]["completedTodayCount"], 6)
        for h in view["items"]:
            self.assertEqual(h["days"], {KEY: 5})
            self.assertEqual(h["unit"], SOURCES[h["auto"]][1])
        self.assertEqual(self.db.execute("SELECT count(*) FROM sp_habit_days").fetchone()[0], 0)
        self.assertTrue(all(h["today_status"] == "Automatic" for h in self.report()["habits_breakdown"]))

    def test_auto_is_reversible_and_preserves_prior_manual_checkins(self):
        hid = self.habit()
        self.update(hid, day="2026-12-11")
        self.update(hid)
        self.habit(hid, source="anki", today=KEY)
        self.assertEqual(self.view()["items"][0]["days"], {"2026-12-11": 1})
        self.assertEqual(self.report()["habits_breakdown"][0]["today_status"], "No data")
        self.habit(hid, today=KEY)
        self.assertEqual(self.view()["items"][0]["todayValue"], 1)

    def test_timer_midnight_and_protection(self):
        hid = self.habit(timer=True, goal=5, unit="min")
        self.assertEqual(self.view()["items"][0]["unit"], "")
        with patch("lifeprint.habits.now", return_value=datetime(2026, 12, 11, 16, 58, tzinfo=timezone.utc)):
            action(self.db, self.cfg, "timer", hid)
        with self.assertRaises(ValueError):
            self.update(hid, "enable", enabled=False)
        with self.assertRaises(ValueError):
            self.update(hid)
        with patch("lifeprint.habits.now", return_value=datetime(2026, 12, 11, 17, 6, tzinfo=timezone.utc)):
            action(self.db, self.cfg, "timer", hid)
        self.assertNotIn("timer", options(self.db, hid))
        self.assertEqual(self.view()["items"][0]["days"], {"2026-12-11": 120000, KEY: 360000})

    def test_counter_partial_undo_and_order(self):
        a, b = self.habit(goal=8, unit="cups"), self.habit(title="Swim")
        self.update(a, "step", delta=3)
        self.assertEqual(self.update(a)["value"], 8)
        self.assertNotIn("_undo", self.view()["items"][0])
        self.assertEqual(self.update(a)["value"], 3)
        action(self.db, self.cfg, "move", b, a)
        self.assertEqual([h["id"] for h in self.view()["items"]], [b, a])
        self.assertEqual(self.view()["items"][1]["unit"], "cups")

    def test_synced_settings_and_archive_survive_resync(self):
        raw = {"simpleCounter": {"entities": {"a": {"id": "a", "title": "Run", "countOnDay": {KEY: 1}}}}}
        sync_habits_state(self.db, self.paths, self.cfg, backup_data=raw)
        self.habit("a", title="Running", goal=2, icon="run")
        self.update("a", "enable", enabled=False)
        sync_habits_state(self.db, self.paths, self.cfg, backup_data=raw)
        self.assertEqual(self.view()["archived"], [{"id": "a", "title": "Running"}])
        self.assertEqual(self.report()["habits_breakdown"], [])
        self.update("a", "enable", enabled=True)
        self.assertEqual(self.view()["items"][0]["todayValue"], 1)
        self.assertEqual(self.update("a")["value"], 2)
        self.assertEqual(self.db.execute("SELECT title FROM sp_habits").fetchone()[0], "Run")

    def test_weekly_review_honors_auto_and_skipped_days(self):
        self.habit(title="Study", source="anki", goal=4)
        self.ingest("anki", [Event("day", day=KEY, count=5, kind="summary")])
        hid = self.habit(title="Swim")
        self.update(hid)
        action(self.db, self.cfg, "skip", hid, KEY)
        review = build_weekly_review(self.db, TODAY, timezone.utc, KEY, set())
        self.assertEqual(review["days"][5]["habits_met"], ["Study"])

    def test_editor_validates_before_writing(self):
        for kw in (dict(title=" "), dict(goal=0), dict(source="other"), dict(weekdays=[0], weekly=2),
                   dict(icon="other"), dict(color="invalid"), dict(timer=True, source="github")):
            with self.assertRaises(ValueError):
                self.habit(**kw)
        self.assertEqual(rows(self.db, KEY), [])
