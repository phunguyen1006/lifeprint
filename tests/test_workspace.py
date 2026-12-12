"""Cross-tab projections use local fixture data only."""
from datetime import date, datetime, timezone
from unittest.mock import patch

from test_core import Store
from lifeprint.adapters.super_productivity_habits import perform_habit_action
from lifeprint.adapters.super_productivity_tasks import _replace_tasks_cache, perform_task_action, record_task_work
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.analytics_engine.overview import calendar_load
from lifeprint.analytics_engine.domains import build_habits_analytics, build_schedule_analytics
from lifeprint.analytics_engine.selectors import resolve_date_window
from lifeprint.analytics_engine.weekly import build_weekly_review
from lifeprint.config import get_zone
from lifeprint.database import Event
from lifeprint.habits import COLORS, WEEK, action, configure_habit
from lifeprint.statistics import snapshot, tasks_snapshot
from lifeprint.workspace import CALENDAR_ID, local_calendar

TODAY = date(2026, 12, 12)
KEY = TODAY.isoformat()
INSTANT = datetime(2026, 12, 11, 17, 15, tzinfo=timezone.utc)  # 00:15 local


class Workspace(Store):
    def setUp(self):
        super().setUp()
        self.zone = get_zone(self.cfg["timezone"])
        self.window = resolve_date_window(TODAY, "7d")
        for module in ("habits", "adapters.super_productivity_habits", "adapters.super_productivity_tasks"):
            clock = patch("lifeprint." + module + ".now", return_value=INSTANT)
            clock.start()
            self.addCleanup(clock.stop)
        self.db.execute("INSERT INTO sp_tasks(id,title,due_day) VALUES ('run','Evening run','2026-12-11')")

    def habit(self, hid="", **kwargs):
        args = dict(title="Run", icon="run", color=COLORS[1], weekdays=WEEK, weekly=0,
                    goal=1, unit="", source="", timer=False, today="2026-12-07")
        return configure_habit(self.db, hid, **{**args, **kwargs})

    def view(self):
        return snapshot(self.db, self.cfg, INSTANT)

    def toggle(self, hid, op="toggle", **kwargs):
        return perform_habit_action(self.db, self.paths, self.cfg, op, habit_id=hid, **kwargs)

    def review(self, hidden=()):
        return build_weekly_review(self.db, TODAY, self.zone, KEY, hidden, schedule_enabled=False)["days"][5]

    def report(self, tab, **kwargs):
        return compute_dashboard_analytics(self.db, self.paths, self.cfg, tab=tab, compact=True,
                                           moment=INSTANT, **kwargs)

    def test_calendar_merges_overlaps_and_marks_partial_coverage(self):
        def event(a, b, **opts):
            return dict(start_utc="2026-12-11T" + a + "Z", end_utc="2026-12-11T" + b + "Z",
                        all_day=False, **opts)
        events = [event("15:00", "16:30"), event("16:00", "18:00"),
                  event("18:00", "20:00", meta={"status": "cancelled"})]
        days = ["2026-12-11", KEY, "2026-12-13"]
        load = calendar_load(events, [], days, self.zone, False)
        self.assertEqual([r["busy"] for r in load], [120, 60, None])
        self.assertEqual(load[0]["overlap"], 30)
        self.assertFalse(load[1]["covered"])
        report = self.report("schedule", preset="custom", start_date=days[0], end_date=days[2])
        self.assertEqual(report["window"]["end"], days[2])
        self.assertNotIn("tasks_analytics", report)
        self.assertIsNone(report["schedule_analytics"]["load"][-1]["focus"])

    def test_life_uses_recorded_days_and_independent_samples(self):
        hid = self.habit(today="2026-12-06")
        days = [f"2026-12-{i:02d}" for i in range(6, 12)]
        for day in days[::2]:
            self.toggle(hid, day=day)
        self.habit(title="Auto", source="anki", today="2026-12-06")
        work = {d: (10 if i % 2 else 20)*60_000 for i, d in enumerate(days)}
        record_task_work(self.db, [{"id": "run", "timeSpentOnDay": work}])
        data = self.report("life", preset="7d")
        life = data["life"]
        self.assertIsNone(life["days"][-1]["focus"])
        self.assertEqual([r["goals"] for r in life["days"]], [1]*7)
        focus = [c for c in life["comparisons"] if c["label"] == "Run · Focus"]
        self.assertEqual(focus[0]["means"], [20, 10])
        self.assertEqual(focus[0]["samples"], [3, 3])
        self.assertFalse(any("Auto" in c["label"] for c in life["comparisons"]))
        self.db.execute("DELETE FROM sp_task_work WHERE day=?", (days[0],))
        reduced = self.report("life", preset="7d")["life"]
        self.assertNotIn("Run · Focus", [c["label"] for c in reduced["comparisons"]])

    def test_scoped_habit_recovery_skips_excused_and_pending_days(self):
        hid = self.habit()
        action(self.db, self.cfg, "skip", hid, "2026-12-08")
        for day in ("2026-12-09", "2026-12-10"):
            self.toggle(hid, day=day)
        self.habit(title="Auto", source="anki")
        result = self.report("habits", habits=[hid], preset="7d")["habits_analytics"]
        self.assertEqual(len(result["habits_breakdown"]), 1)
        progress = result["habits_breakdown"][0]["progress"]
        self.assertEqual((progress["recovered"], progress["attempts"]), (1, 1))
        self.assertEqual(progress["rates"], [40, 40, 40])
        self.assertEqual(sum(progress["missed"]), 2)
        review = self.report("review")["weekly_review"]
        self.assertEqual(review["missed"], [{"title": "Run", "count": 2}])
        self.assertEqual(review["open_due"][0]["title"], "Evening run")

    def test_project_with_comma_and_completion_date(self):
        self.db.execute("UPDATE sp_tasks SET project_id='a,b',is_done=1,done_on=? WHERE id='run'",
                        (int(INSTANT.timestamp()*1000),))
        self.db.execute("INSERT INTO sp_tasks(id,title,due_day) VALUES ('other','Read','2026-12-10')")
        data = self.report("tasks", projects=["a,b"])["tasks_analytics"]
        self.assertEqual(data["selected_projects"], ["a,b"])
        self.assertEqual(data["daily_series"]["completed"][-2:], [0, 1])
        self.assertEqual(data["flow"]["due_done"], 1)
        self.assertEqual(data["flow"]["on_time"], 0)
        self.assertEqual(data["flow"]["dated"], 1)
        self.assertEqual(data["flow"]["open"], 0)

    def test_undo_day_restores_partial_and_rejects_old_receipts(self):
        hid = self.habit(goal=5)
        d = "2026-12-09"
        self.toggle(hid, "step", day=d, delta=2)
        receipt = self.toggle(hid, day=d)["undo"]
        self.assertNotIn("_lastChange", self.view()["habits"]["items"][0])
        with self.assertRaisesRegex(ValueError, "changed"):
            self.toggle(hid, "undo", day=KEY, token=receipt)
        self.assertEqual(self.toggle(hid, "undo", day=d, token=receipt)["value"], 2)
        with self.assertRaisesRegex(ValueError, "changed"):
            self.toggle(hid, "undo", day=d, token=receipt)
        first = self.toggle(hid, "step", day=d, delta=1)["undo"]
        self.toggle(hid, "step", day=d, delta=1)
        with self.assertRaisesRegex(ValueError, "changed"):
            self.toggle(hid, "undo", day=d, token=first)
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {d: 4})

    def test_undo_respects_new_provider_and_linked_values(self):
        hid = self.habit()
        self.db.execute("UPDATE sp_habits SET source='super_productivity' WHERE id=?", (hid,))
        receipt = self.toggle(hid)["undo"]
        self.db.execute("DELETE FROM sp_habit_overrides WHERE habit_id=?", (hid,))
        with self.assertRaisesRegex(ValueError, "Super Productivity"):
            self.toggle(hid, "undo", token=receipt)
        hid = self.habit(goal=2)
        action(self.db, self.cfg, "link", hid, "run")
        receipt = self.toggle(hid)["undo"]
        self.db.execute("UPDATE sp_tasks SET is_done=1,done_on=?", (int(INSTANT.timestamp()*1000),))
        with self.assertRaisesRegex(ValueError, "changed"):
            self.toggle(hid, "undo", token=receipt)

    def test_event_links_are_scoped_to_an_occurrence(self):
        self.db.executemany(
            """INSERT INTO calendar_events(id,calendar_id,summary,start_utc,end_utc,start_date,end_date)
               VALUES ('e','c','Run',?,?,?,?)""",
            [(KEY+"T"+h+":00Z", KEY+"T"+h+":30Z", KEY, KEY) for h in ("08", "10")])
        self.db.execute("INSERT INTO calendar_task_links VALUES ('c','e',?,'run')", (KEY+"T08:00Z",))
        events = self.view()["schedule"]["events"]
        self.assertEqual(len(events), 2)
        self.assertEqual({e["startUTC"]: e.get("taskId") for e in events},
                         {KEY+"T08:00Z": "run", KEY+"T10:00Z": None})

    def test_local_schedule_editor_to_calendar_and_review(self):
        plan = dict(weekdays=[2, 5], block={"at": "08:00", "minutes": 30})
        hid = self.habit(**plan)
        self.cfg["gcal-enabled"] = False
        schedule = self.view()["schedule"]
        self.assertEqual([c["id"] for c in schedule["calendars"]], [CALENDAR_ID])
        events = schedule["events"]
        self.assertEqual([e["startDate"] for e in events[:3]], ["2026-12-09", KEY, "2026-12-16"])
        self.assertEqual((events[1]["habitId"], events[1]["startTime"], events[1]["endTime"]), (hid, "08:00", "08:30"))
        self.assertEqual(self.review()["planned_minutes"], 30)
        self.assertEqual(self.review()["events"][0]["habit_id"], hid)
        self.assertEqual(self.review([CALENDAR_ID])["events"], [])
        stats = build_schedule_analytics(self.db, self.window, KEY, self.zone)
        self.assertEqual(stats["kpis"][0]["value"], 2)
        self.assertFalse(self.db.execute("SELECT 1 FROM calendar_events").fetchone())
        self.habit(hid, today=KEY, **plan)
        self.assertEqual(self.view()["schedule"]["events"], events)
        action(self.db, self.cfg, "skip", hid, KEY)
        self.assertEqual(self.review()["events"], [])
        self.toggle(hid, "enable", enabled=False)
        self.assertFalse(self.view()["schedule"]["events"])
        self.toggle(hid, "enable", enabled=True)
        self.habit(hid, block={})
        self.assertFalse(self.view()["schedule"]["calendars"])

    def test_blocks_end_at_midnight_and_skip_nonexistent_local_times(self):
        for at, minutes in [("24:00", 5), ("9:10", 1), ("23:45", 16), ("10:00", 0)]:
            with self.assertRaises(ValueError):
                self.habit(block=dict(at=at, minutes=minutes))
        hid = self.habit(block=dict(at="23:45", minutes=15))
        self.assertEqual(self.review()["planned_minutes"], 15)
        self.assertEqual(self.view()["schedule"]["events"][0]["endTime"], "24:00")
        self.habit(hid, block=dict(at="02:30", minutes=30))
        spring = date(2027, 3, 14)
        self.assertFalse(local_calendar(self.db, spring, spring, TODAY, get_zone("America/New_York"))[1])

    @patch("lifeprint.service.enqueue")
    def test_linked_task_local_date_reopen_and_manual_override(self, enqueue):
        hid = self.habit()
        action(self.db, self.cfg, "link", hid, "run")
        for done in (True, False, True):
            perform_task_action(self.db, self.paths, self.cfg, "toggle", task_id="run", done=done)
            view = self.view()
            self.assertEqual(view["tasks"]["items"][0]["doneDay"], KEY if done else None)
            self.assertEqual(view["habits"]["items"][0]["days"], {KEY: 1} if done else {})
            self.assertEqual(self.review()["habits_met"], ["Run"] if done else [])
        self.assertFalse(self.db.execute("SELECT 1 FROM sp_habit_days").fetchone())
        with self.assertRaisesRegex(ValueError, "linked"):
            self.toggle(hid)
        action(self.db, self.cfg, "unlink", hid, "run")
        self.toggle(hid)
        action(self.db, self.cfg, "link", hid, "run")
        self.assertEqual(self.view()["habits"]["items"][0]["todayValue"], 1)
        action(self.db, self.cfg, "unlink", hid, "run")
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {KEY: 1})
        self.assertEqual(enqueue.call_count, 3)

    def test_rotated_tasks_preserve_completed_day_until_reopened(self):
        hid = self.habit(goal=4)
        self.db.execute("UPDATE sp_tasks SET is_done=1,done_on=?", (int(INSTANT.timestamp()*1000),))
        task = tuple(self.db.execute("SELECT * FROM sp_tasks").fetchone())
        action(self.db, self.cfg, "link", hid, "run")
        self.assertEqual(self.toggle(hid, "step", delta=1)["value"], 2)
        self.assertEqual(self.toggle(hid, "step", delta=-1)["value"], 1)
        _replace_tasks_cache(self.db, [], [])
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {KEY: 1})
        _replace_tasks_cache(self.db, [], [task[:6]+(0, None)+task[8:]])
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {})
        _replace_tasks_cache(self.db, [], [])
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {})

    def test_timer_uses_work_by_day_instead_of_completion_or_estimate(self):
        hid = self.habit(timer=True, goal=10)
        action(self.db, self.cfg, "link", hid, "run")
        self.db.execute("UPDATE sp_tasks SET is_done=1,done_on=?,time_estimate=999999", (int(INSTANT.timestamp()),))
        self.assertEqual(self.view()["habits"]["items"][0]["days"], {})
        values = {"2026-12-11": 300000, KEY: 600000}
        record_task_work(self.db, [{"id": "run", "timeSpentOnDay": values}])
        self.assertEqual(self.view()["habits"]["items"][0]["days"], values)
        self.assertEqual(self.view()["tasks"]["workMinutes"], {"2026-12-11": 5, KEY: 10})
        self.assertEqual(self.review()["focus_minutes"], 10)
        self.assertEqual(self.review()["habits_met"], ["Run"])

    def test_links_require_synced_task_and_manual_habit(self):
        hid = self.habit(source="anki")
        with self.assertRaises(ValueError):
            action(self.db, self.cfg, "link", hid, "run")
        self.habit(hid)
        for tid in ("missing", "pending:local"):
            with self.assertRaises(ValueError):
                action(self.db, self.cfg, "link", hid, tid)
        action(self.db, self.cfg, "link", hid, "run")
        with self.assertRaisesRegex(ValueError, "Unlink"):
            self.habit(hid, source="anki")

    def test_day_view_retains_older_completions_outside_done_list(self):
        start = int(INSTANT.timestamp()*1000)
        self.db.executemany("INSERT INTO sp_tasks(id,title,is_done,done_on) VALUES (?,'Example',1,?)",
                            [(str(i), start-i*86400000) for i in range(121)])
        view = tasks_snapshot(self.db, self.cfg, TODAY)
        self.assertEqual(len(view["items"]), 121)  # one open and 120 recent completions
        self.assertEqual(view["history"]["2026-08-14"][0]["id"], "120")

    def test_activity_comparisons_use_recorded_days_only_and_exclude_own_source(self):
        hid = self.habit()
        self.habit(title="Reading", source="readest", goal=10)
        for day in (7, 8, 9):
            self.toggle(hid, day=f"2026-12-{day:02}")
        for src, end in (("readest", 13), ("anki", 12)):
            self.ingest(src, [Event(str(i), day=f"2026-12-{i:02}", count=20 if i < 10 else 5, kind="summary")
                              for i in range(7, end)])
        stats = build_habits_analytics(self.db, self.window, KEY, zone=self.zone)
        results = {h["title"]: h["activity"] for h in stats["habits_breakdown"]}
        self.assertEqual(results["Run"], [dict(label="Readest", unit="min", met=20, other=5, met_days=3, other_days=3)])
        self.assertEqual(results["Reading"], [])
