"""Version 1.9 planning features on isolated stores and simulated provider data."""

from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

from test_core import Store

from lifeprint import focus, habits, planner, routines
from lifeprint.adapters import super_productivity_tasks as tasks
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.analytics_engine.weekly import build_weekly_review
from lifeprint.config import get_zone
from lifeprint.database import Event
from lifeprint.statistics import snapshot

TODAY = date(2026, 12, 13)
DAY = TODAY.isoformat()
NOW = datetime(2026, 12, 13, 5, tzinfo=timezone.utc)


class Planning(Store):
    def setUp(self):
        super().setUp()
        self.zone = get_zone(self.cfg["timezone"])
        for module in (
            "planner",
            "habits",
            "adapters.super_productivity_tasks",
            "adapters.super_productivity_habits",
        ):
            clock = patch("lifeprint." + module + ".now", return_value=NOW)
            clock.start()
            self.addCleanup(clock.stop)
        self.db.execute(
            "INSERT INTO sp_tasks(id,title,project_id,due_day,time_estimate) VALUES('a','Read','p',?,1800000)",
            (DAY,),
        )

    def habit(self, timer=False):
        return habits.configure_habit(
            self.db,
            "",
            title="Reading",
            icon="book",
            color=habits.COLORS[0],
            weekdays=habits.WEEK,
            weekly=0,
            goal=1,
            unit="",
            source="",
            timer=timer,
            today="2026-12-01",
        )

    def change(self, op, **params):
        planner.change(self.db, self.paths, self.cfg, dict(op=op, **params))

    def report(self, tab="planner"):
        return compute_dashboard_analytics(self.db, self.paths, self.cfg, tab=tab, compact=True, moment=NOW)

    def measure(self, metric, q=""):
        return routines.measure(self.db, metric, q, DAY, self.zone)

    def session(self, op, stamp=NOW, **args):
        body = dict(op=op, id=(focus.state(self.db, "focus") or {}).get("id"), **args)
        focus.control(self.db, self.paths, self.cfg, body, stamp)
        return focus.state(self.db, "focus")

    def test_window_receives_changes_from_desktop(self):
        from unittest.mock import Mock

        from lifeprint.statistics import publish
        from lifeprint.stats_ui import StatsWindow

        window = Mock(paths=self.paths, last_revision=None)
        with patch("lifeprint.stats_ui.GLib", SOURCE_REMOVE=False):
            publish(self.db, self.paths, self.cfg)
            self.assertFalse(StatsWindow._debounced_reload(window))
            window.refresh_data.assert_called_once_with(domains=None)
            window.refresh_data.reset_mock()

            self.change("goal", title="Read", metric="readest", period="week", target=30)
            publish(self.db, self.paths, self.cfg)
            self.assertFalse(StatsWindow._debounced_reload(window))
            window.refresh_data.assert_called_once_with(domains=["habits"])

    def test_desktop_snapshot_matches_planner_and_can_reverse_completion(self):
        self.change("goal", title="Study", metric="focus", target=80, period="week")
        self.change("block", kind="task", target="a", at="09:00", minutes=45, day=DAY)
        self.change("log", metric="books", day=DAY, value=2)
        self.change("done", id="a")
        desktop = snapshot(self.db, self.cfg, NOW)
        self.assertEqual(desktop["tasks"]["items"][0]["doneDay"], DAY)
        self.assertEqual(desktop["schedule"]["events"][0]["block"]["target"], "a")
        report = self.report()["planner"]
        for key in ("goals", "logs", "insights", "metrics", "actuals", "sessions", "daily"):
            self.assertEqual(desktop["planner"][key], report[key], key)
        self.change("reopen", id="a")
        self.assertFalse(snapshot(self.db, self.cfg, NOW)["tasks"]["items"][0]["isDone"])
        with self.assertRaises(ValueError):
            self.change("reopen", id="a")

    def test_today_actions_and_automatic_rules(self):
        hid = self.habit()
        self.change("check", id=hid)
        self.change("done", id="a")
        p = self.report()["planner"]
        self.assertTrue(p["tasks"]["items"][0]["isDone"])
        self.assertEqual(p["habits"][0]["todayValue"], 1)
        self.ingest("anki", [Event("a", day=DAY, count=25, meta={"deck": "Study::Unit"})])
        checks = [dict(metric="deck", query="study", target=20), dict(metric="project", query="p", target=30)]
        self.change("rule", id=hid, conditions=checks, mode="all")
        self.assertNotIn(DAY, self.report()["planner"]["habits"][0]["days"])
        with self.assertRaises(ValueError):
            self.change("check", id=hid)
        self.change("rule", id=hid, conditions=checks, mode="any")
        self.assertEqual(snapshot(self.db, self.cfg, NOW)["habits"]["items"][0]["todayValue"], 1)
        tasks.record_task_work(self.db, [dict(id="a", projectId="p", timeSpentOnDay={DAY: 60000})])
        self.change("rule", id=hid, conditions=checks, mode="all")
        self.assertEqual(self.report()["planner"]["habits"][0]["days"][DAY], 0)
        self.change("rule", id=hid, conditions=[])
        self.assertEqual(self.report()["planner"]["habits"][0]["todayValue"], 1)

    def test_rule_preserves_past_partial_counter_and_original_units(self):
        hid = self.habit()
        prefs = habits.options(self.db, hid)
        prefs["goal"] = 5
        habits.store(self.db, hid, prefs)
        self.db.execute("INSERT INTO sp_habit_days VALUES(?,?,?)", (hid, "2026-12-12", 3))
        self.change("rule", id=hid, mode="all", conditions=[dict(metric="focus", target=10)])
        self.assertEqual(self.report()["planner"]["habits"][0]["days"]["2026-12-12"], 0)
        self.change("rule", id=hid, conditions=[])
        self.assertEqual(self.report()["planner"]["habits"][0]["days"]["2026-12-12"], 3)

    def test_series_tags_names_rotated_tasks_and_reopening(self):
        task = dict(
            id="a",
            title="Evening reading",
            tagIds=["x"],
            isDone=True,
            doneOn=int(NOW.timestamp() * 1000),
            repeatCfgId="r",
        )
        routines.task_sources(self.db, [task], {"x": dict(title="Study")})

        def replace(done):
            tasks._replace_tasks_cache(self.db, [], [tasks._normalize_task_row(dict(task, isDone=done), 0)])

        replace(True)
        for _ in range(2):
            for metric, query in [("tasks", ""), ("tag", "#study"), ("title", "READ"), ("repeat", "r")]:
                self.assertEqual(self.measure(metric, query)[DAY], 1)
            tasks._replace_tasks_cache(self.db, [], [])
        replace(False)
        tasks._replace_tasks_cache(self.db, [], [])
        self.assertNotIn(DAY, self.measure("repeat", "r"))

    def test_midnight_pause_and_resume_direct_habit(self):
        hid = self.habit(True)
        start = NOW + timedelta(hours=11, minutes=59)
        self.session("start", start, kind="habit", target=hid, work=0, rest=5)
        with self.assertRaises(ValueError):
            habits.action(self.db, self.cfg, "timer", hid)
        paused = self.session("pause", start + timedelta(minutes=2))
        self.assertEqual(paused["elapsed"], 120)
        self.session("resume", start + timedelta(minutes=4))
        self.session("stop", start + timedelta(minutes=5))
        self.assertEqual(self.measure("focus"), {DAY: 1, "2026-12-14": 2})
        self.assertEqual(habits.rows(self.db, "2026-12-14")[0]["values"], {DAY: 60000, "2026-12-14": 120000})

    @patch("lifeprint.focus.subprocess.Popen")
    def test_round_break_notification_and_linked_habit(self, notify):
        hid = self.habit(True)
        habits.action(self.db, self.cfg, "link", hid, "a")
        c = self.session("start", kind="task", target="a", work=25, rest=5)
        self.assertFalse(focus.tick(self.db, self.paths, self.cfg, NOW + timedelta(minutes=24)))
        self.assertTrue(focus.tick(self.db, self.paths, self.cfg, NOW + timedelta(minutes=26)))
        self.assertEqual(focus.state(self.db, "focus")["phase"], "rest")
        self.assertEqual(self.measure("project", "p")[DAY], 25)
        self.assertEqual(self.report()["planner"]["habits"][0]["todayValue"], 25 * 60000)
        self.assertTrue(focus.tick(self.db, self.paths, self.cfg, NOW + timedelta(minutes=31)))
        self.assertEqual(notify.call_count, 2)
        self.assertEqual(focus.state(self.db, "focus")["phase"], "ready")
        second = self.session("next", NOW + timedelta(minutes=34))
        self.assertNotEqual(c["id"], second["id"])
        self.assertEqual(second["round"], 2)

    @patch("lifeprint.focus.subprocess.Popen")
    def test_counter_requires_explicit_opt_in_and_a_completed_interval(self, notify):
        hid = self.habit()
        for offset, credit, length in [(0, False, 60), (90, True, 45), (180, True, 60)]:
            self.session(
                "start",
                NOW + timedelta(seconds=offset),
                kind="habit",
                target=hid,
                work=1,
                rest=1,
                credit=credit,
            )
            self.session("stop", NOW + timedelta(seconds=offset + length))
        self.assertEqual(self.report()["planner"]["habits"][0]["todayValue"], 1)

    def test_remote_timer_status_guard_no_duplicate_minutes(self):
        calls = []

        class Client:
            active = None

            def request(self, method, path, body=None):
                if method == "GET":
                    return {"currentTaskId": self.active}
                calls.append((path, body))
                return {}

        client = Client()
        focus.save(self.db, "sp_api_state", dict(connected=True))
        self.session("start", kind="task", target="a", work=25, rest=5, remote=True)
        tasks.flush_pending_ops(self.db, client)
        self.assertEqual(calls, [("/task-control/current", {"taskId": "a"})])
        self.session("pause", NOW + timedelta(minutes=4))
        client.active = "other"
        tasks.flush_pending_ops(self.db, client)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.db.execute("SELECT state FROM sp_pending_ops").fetchone()[0], "attention")
        tasks.record_task_work(self.db, [dict(id="a", projectId="p", timeSpentOnDay={DAY: 240000})])
        self.assertEqual(self.measure("focus")[DAY], 4)
        self.assertEqual(self.measure("project", "p")[DAY], 4)

    def test_block_moves_overlaps_calendar_review_and_stale_revision(self):
        args = dict(day=DAY, kind="task", target="a", at="11:30", minutes=45)
        self.change("block", **args)
        block = focus.state(self.db, "time_blocks")[0]
        args.update(id=block["id"], rev=block["rev"], at="12:00", minutes=60)
        self.change("block", **args)
        with self.assertRaises(ValueError):
            self.change("block", **args)
        self.change("block", day=DAY, kind="habit", target=self.habit(), at="12:30", minutes=45)
        p = self.report()["planner"]
        self.assertEqual([e["startTime"] for e in p["events"]], ["12:00", "12:30"])
        self.assertEqual(p["events"][0]["taskId"], "a")
        r = build_weekly_review(self.db, TODAY, self.zone, DAY, [], schedule_enabled=False)["days"][-1]
        self.assertEqual(r["planned_minutes"], 75)
        self.assertTrue(all(e["local"] for e in r["events"]))
        with self.assertRaises(ValueError):
            self.change("block", day=DAY, kind="task", target="a", at="23:45", minutes=16)
        self.change("unblock", id=block["id"], rev=p["events"][0]["block"]["rev"])
        self.assertEqual(len(self.report()["planner"]["events"]), 1)

    def test_period_targets_logs_latest_rating_and_forecast(self):
        for period, start, end in [
            ("week", "2026-12-07", DAY),
            ("month", "2026-12-01", "2026-12-31"),
            ("quarter", "2026-10-01", "2026-12-31"),
            ("year", "2026-01-01", "2026-12-31"),
        ]:
            self.assertEqual(tuple(map(str, routines.goal_period(TODAY, period))), (start, end))
        self.change("goal", title="Solve puzzles", metric="puzzles", target=62, period="month")
        self.change("log", day=DAY, metric="puzzles", value=1)
        self.change("log", day=DAY, metric="puzzles", value=26)
        self.change("goal", title="Elo", metric="rating", target=1600, period="year")
        self.change("log", day="2026-11-12", metric="rating", value=1500)
        self.change("log", day=DAY, metric="rating", value=1550)
        one, two = self.report()["planner"]["goals"]
        self.assertEqual((one["pace"], one["eta"], one["needed"]), (2, "2026-12-31", 1.89))
        self.assertEqual(two["value"], 1550)
        self.assertIsNone(two["eta"])
        self.change("remove", id=one["id"])
        self.assertEqual(len(self.report()["planner"]["goals"]), 1)
        with self.assertRaises(ValueError):
            self.change("log", day="2026-12-14", metric="rating", value=1500)

    def test_matching_dates_and_insight_thresholds(self):
        def reading(n):
            self.ingest(
                "readest",
                [
                    Event(
                        f"{m}-{i}",
                        day=f"2026-{m}-{i:02}",
                        count=(m - 10) * 10,
                        title="Book — Author",
                        meta={"book": "id"},
                    )
                    for m in (11, 12)
                    for i in range(1, n + 1)
                ],
            )

        reading(2)
        self.assertFalse(self.report()["planner"]["insights"])
        reading(3)
        self.assertEqual(self.measure("book", "book")["2026-12-03"], 20)
        self.assertIn("+100%", self.report("life")["life"]["recommendations"][0][1])

    def test_summary_and_local_minutes_agree_between_tabs(self):
        self.ingest("super_productivity", [Event("s", day=DAY, count=60, kind="summary")])
        self.session("start", kind="free", work=0, rest=5)
        self.session("stop", NOW + timedelta(minutes=10))
        self.assertEqual(self.report()["planner"]["tasks"]["workMinutes"][DAY], 70)
        self.assertEqual(self.report("tasks")["tasks_analytics"]["daily_series"]["focus_minutes"][-1], 70)
        self.assertEqual(self.report("schedule")["schedule_analytics"]["load"][-1]["focus"], 70)
        self.assertEqual(self.report("life")["life"]["days"][-1]["focus"], 70)
