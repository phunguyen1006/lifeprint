"""Super Productivity recovery on temporary profiles and synthetic provider data."""

import contextlib
import json
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from lifeprint import database, focus, habits, planner, routines, service, statistics
from lifeprint.adapters import super_productivity_habits as counters
from lifeprint.adapters import super_productivity_tasks as sp
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.analytics_engine.weekly import build_weekly_review
from lifeprint.sp_scope import active_scope, provider_scope
from test_core import Store
from test_sp_tasks import _MockSpClient
from test_super_productivity import backup

NOW = datetime(2026, 12, 9, 18, tzinfo=timezone.utc)
STAMP = int(NOW.timestamp() * 1000)
DAY = NOW.date().isoformat()


def task(tid, minutes=0, **extra):
    return {"id": tid, "title": tid.title(), "projectId": "study",
            "timeSpentOnDay": {DAY: minutes * 60_000}, **extra}


def water(days):
    return {"simpleCounter": {"entities": {"h": {"id": "h", "title": "Water", "countOnDay": days}}}}


class SuperProductivityRecovery(Store):
    def setUp(self):
        super().setUp()
        # Keep automatic Flatpak backup discovery inside the temporary profile.
        self.enterContext(patch("pathlib.Path.home", return_value=self.paths.data.parent))
        self.cfg["timezone"] = "UTC"
        service.initialize(self.db, self.cfg)
        self.enterContext(patch.object(sp, "lookup", return_value=""))
        self.enterContext(patch("lifeprint.config.enqueue"))
        for module in (sp, counters, planner, statistics):
            self.enterContext(patch.object(module, "now", return_value=NOW))

    def sync(self, data=None, client=None):
        return sp.sync_tasks_state(self.db, self.paths, self.cfg, backup_data=data, rest_client=client)

    def action(self, action, **fields):
        return sp.perform_task_action(self.db, self.paths, self.cfg, action, **fields)

    def add(self):
        self.action("add", title="Offline")
        return self.db.execute("SELECT task_id FROM sp_pending_ops WHERE op='add'").fetchone()[0]

    def report(self, **filters):
        return compute_dashboard_analytics(self.db, self.paths, self.cfg, tab="tasks", preset="7d",
                                           compact=True, moment=NOW, **filters)["tasks_analytics"]

    def snapshot(self):
        return statistics.tasks_snapshot(self.db, self.cfg, NOW.date())

    def test_url_and_path_switch_before_sync_and_back(self):
        original = dict(self.cfg)
        first = task("same", 30)
        self.sync(backup([first], [task("past", 7, isDone=True, doneOn=STAMP)]))
        self.action("toggle", task_id="same", done=True)
        provisional = self.add()
        self.assertEqual(self.snapshot()["pendingOps"], 2)
        for key, value in (("sp-api-url", "http://127.0.0.1:3999"),
                           ("super-productivity-path", str(self.paths.data / "another.json"))):
            with self.subTest(key=key):
                self.cfg = {**original, key: value}
                service.initialize(self.db, self.cfg)
                # Publish before any sync, as the daemon does after changing configuration.
                statistics.publish(self.db, self.paths, self.cfg)
                view = json.loads((self.paths.cache / "snapshot.json").read_text())["tasks"]
                self.assertEqual((view["items"], view["workMinutes"], view["pendingOps"]), ([], {}, 0))
                self.assertEqual(routines.task_days(self.db, "tasks", "", timezone.utc), {})
                other = _MockSpClient(initial_tasks=[task("same", 1, title="Other")])
                self.sync(client=other)
                self.assertFalse([c for c in other.calls if c[0] != "GET"])
                self.assertEqual(focus.work_days(self.db), {DAY: 1})
                row, = self.snapshot()["items"]
                self.assertEqual((row["title"], row["isDone"], row["pending"]), ("Other", False, False))
                with self.assertRaises(ValueError):
                    self.action("toggle", task_id=provisional, done=True)
                self.cfg = dict(original)
                service.initialize(self.db, self.cfg)
                self.assertEqual(self.snapshot()["pendingOps"], 2)
                self.assertEqual(focus.work_days(self.db), {DAY: 37})
        client = _MockSpClient(initial_tasks=[first])
        self.sync(client=client)
        self.assertEqual([m for m, *_ in client.calls if m != "GET"], ["PATCH", "POST"])
        self.assertEqual(self.snapshot()["pendingOps"], 0)

    def test_local_timer_and_calendar_links_cannot_be_reassigned_by_matching_id(self):
        self.sync(backup([task("same", 9, title="First source")]))
        local = habits.configure_habit(self.db, "", title="Study", icon="book", color=habits.COLORS[0],
                                      weekdays=habits.WEEK, weekly=0, goal=5, unit="", source="",
                                      timer=True, today=DAY)
        habits.action(self.db, self.cfg, "link", local, "same")
        for kind, target in (("task", "same"), ("habit", local)):
            planner.change(self.db, self.paths, self.cfg, dict(op="block", day=DAY, kind=kind, target=target,
                                                               at="12:00" if kind == "task" else "13:00", minutes=10))
        focus.control(self.db, self.paths, self.cfg, dict(op="start", kind="task", target="same", work=0, rest=5),
                      instant=NOW)
        clock = focus.state(self.db, "focus")
        focus.control(self.db, self.paths, self.cfg, dict(op="stop", id=clock["id"]), instant=NOW+timedelta(minutes=5))
        original = dict(self.cfg)
        self.cfg["super-productivity-path"] = str(self.paths.data / "other.json")
        service.initialize(self.db, self.cfg)
        self.sync(backup([task("same", 2, title="Other")]))
        snap = statistics.snapshot(self.db, self.cfg, NOW)
        self.assertEqual(snap["planner"]["actuals"]["same"], {DAY: 2})
        self.assertNotIn("First source", json.dumps(snap))
        self.assertEqual(snap["habits"]["items"][0]["linked"], {})
        self.assertEqual([b["target"] for b in focus.state(self.db, "time_blocks")], [local])
        self.assertEqual(focus.work_days(self.db), {DAY: 7})
        service.initialize(self.db, original)
        snap = statistics.snapshot(self.db, original, NOW)
        self.assertEqual(snap["habits"]["items"][0]["linked"], {DAY: 14 * 60000})
        self.assertEqual(snap["planner"]["actuals"]["same"], {DAY: 14})
        self.assertCountEqual([b["target"] for b in focus.state(self.db, "time_blocks")], [local, "same"])

    def test_complete_rotation_retires_removed_work_and_keeps_local_time(self):
        folder = self.paths.data / "backups"
        folder.mkdir()
        self.cfg["super-productivity-path"] = str(folder)
        service.initialize(self.db, self.cfg)

        def rotate(number, data):
            (folder / f"2026-12-09_12000{number}.json").write_text(json.dumps(data))
            for source in ("sp_tasks", "super_productivity"):
                self.assertTrue(service.run_source(self.db, self.paths, self.cfg, source))

        a, b = task("first", 20), task("second", 10)
        rotate(1, backup([a, b]))
        scope = active_scope(self.db)
        self.action("toggle", task_id="second", done=True)
        self.db.execute("INSERT INTO focus_log VALUES('f',?,0,120000,'free','','',0)", (DAY,))
        self.db.execute("INSERT INTO focus_log VALUES('r',?,0,120000,'task','second','study',1)", (DAY,))
        rotate(2, backup([b]))
        self.assertEqual(active_scope(self.db), scope)
        self.assertTrue(self.snapshot()["items"][0]["pending"])
        self.assertEqual(database.productivity_days(self.db), {DAY: (10, 1)})
        self.assertEqual(focus.work_days(self.db), {DAY: 12})
        self.assertEqual(self.report()["daily_series"]["focus_minutes"][-1], 12)
        self.assertEqual(self.report(projects=["study"])["daily_series"]["focus_minutes"][-1], 10)
        removed = self.db.execute("SELECT value FROM app_state WHERE key GLOB 'sp_retired:*:work:*'").fetchall()
        self.assertEqual([json.loads(r[0]) for r in removed], [["first", DAY, 1_200_000, "study"]])
        rotate(3, backup())
        self.assertEqual(focus.work_days(self.db), {DAY: 2})

    def test_wrong_or_partial_backup_is_not_a_deletion(self):
        self.sync(backup([task("a", 3)], old=[task("b", 4, isDone=True, doneOn=STAMP)]))
        self.sync({"task": backup()["task"]})
        self.assertEqual(len(self.snapshot()["items"]), 1)
        self.sync(client=_MockSpClient())
        self.assertEqual(focus.work_days(self.db), {DAY: 7})
        for damaged in (dict(backup(), archiveYoung={"task": {"entities": {}, "ids": ["missing"]}}),
                        backup(old=[task("broken", timeSpentOnDay={DAY: False})]),
                        backup([task("pending:provider")])):
            with self.assertRaises(ValueError):
                self.sync(damaged)
            self.assertEqual(focus.work_days(self.db), {DAY: 7})
            self.assertEqual(routines.task_days(self.db, "tasks", "", timezone.utc), {DAY: 1})

    def test_archived_roots_are_shared_by_goals_charts_and_review(self):
        self.cfg["timezone"] = "Asia/Ho_Chi_Minh"
        service.initialize(self.db, self.cfg)
        zone = focus.get_zone(self.cfg["timezone"])
        local_day = NOW.astimezone(zone).date().isoformat()
        child = task("child", 10, isDone=True, doneOn=STAMP)
        del child["projectId"]
        parent = task("parent", 10, isDone=True, doneOn=STAMP, subTaskIds=["child"], subTasks=[child])
        self.sync(backup(young=[parent], old=[parent]))
        self.assertEqual(routines.task_days(self.db, "tasks", "", zone), {local_day: 1})
        self.assertEqual(routines.measure(self.db, "project", "study", local_day, zone), {DAY: 10})
        chart = self.report(projects=["study"])
        self.assertEqual(chart["daily_series"]["completed"][-1], 1)
        self.assertEqual(chart["projects_breakdown"][0]["completed_count"], 1)
        self.assertEqual(chart["recent_completed"][0]["project_id"], "study")
        review = build_weekly_review(self.db, NOW.astimezone(zone).date(), zone, local_day, [])
        self.assertEqual(review["task_options"], [])
        self.assertEqual(next(d for d in review["days"] if d["date"] == local_day)["completed"], ["Parent"])
        self.sync(backup([dict(parent, isDone=False, doneOn=None)], old=[parent]))
        self.assertEqual(routines.task_days(self.db, "tasks", "", zone), {})
        self.assertEqual(self.report()["daily_series"]["completed"][-1], 0)

    def test_expired_and_unconfirmed_timer_requests_differ(self):
        client = _MockSpClient(initial_tasks=[task("a")])
        self.sync(client=client)
        with patch.object(sp, "now", return_value=NOW - timedelta(seconds=61)):
            self.action("track", task_id="a")
        self.assertEqual(sp.flush_pending_ops(self.db, client), 0)
        self.assertIn("expired", self.snapshot()["attention"][0]["error"])
        self.action("track", task_id="a")
        self.assertEqual(sp.flush_pending_ops(self.db, client), 1)
        self.assertEqual(self.snapshot()["attention"], [])
        self.action("stop")
        with patch.object(client, "request", side_effect=sp.RequestError("error", "Lost", uncertain=True)):
            self.assertEqual(sp.flush_pending_ops(self.db, client), 0)
        self.action("stop")
        self.assertEqual(sp.flush_pending_ops(self.db, client), 0)
        self.assertIn("unconfirmed", self.snapshot()["attention"][0]["error"])
        self.assertEqual([path for method, path, _ in client.calls if method == "POST"], ["/task-control/current"])

    def test_unknown_values_keep_override_until_a_real_zero(self):
        def read(days):
            counters.sync_habits_state(self.db, self.paths, self.cfg, backup_data=water(days))
            return dict(self.db.execute("SELECT day,value FROM sp_habit_days WHERE habit_id='h'"))

        self.assertEqual(read({DAY: 3}), {DAY: 3})
        counters.perform_habit_action(self.db, self.paths, self.cfg, "step", habit_id="h", day=DAY)
        for days in ({}, {DAY: "bad"}, {DAY: None}, {DAY: False}, {DAY: -1}, {DAY: 3}):
            self.assertEqual(read(days), {DAY: 4})
        self.assertEqual(read({DAY: 0}), {})
        self.assertEqual(read({DAY: 3}), {DAY: 3})

    def test_scope_preserves_provider_preferences_and_local_checkins(self):
        counters.sync_habits_state(self.db, self.paths, self.cfg, backup_data=water({DAY: 3}))
        counters.perform_habit_action(self.db, self.paths, self.cfg, "step", habit_id="h", day=DAY)
        local = counters.perform_habit_action(self.db, self.paths, self.cfg, "add", title="Run")["habit_id"]
        counters.perform_habit_action(self.db, self.paths, self.cfg, "step", habit_id=local, day=DAY)
        other = {**self.cfg, "super-productivity-path": str(self.paths.data / "B.json")}
        service.initialize(self.db, other)
        counters.sync_habits_state(self.db, self.paths, other, backup_data=water({DAY: 3}))
        days = "SELECT habit_id,value FROM sp_habit_days WHERE day=?"
        self.assertEqual(dict(self.db.execute(days, (DAY,))), {"h": 3, local: 1})
        self.assertEqual(habits.options(self.db, "h"), {})
        service.initialize(self.db, self.cfg)
        self.assertEqual(dict(self.db.execute(days, (DAY,))), {"h": 4, local: 1})
        self.assertTrue(habits.options(self.db, "h")["_lastChange"])

    def test_tag_recovery_after_restart_and_explicit_empty_catalog(self):
        local = counters.perform_habit_action(self.db, self.paths, self.cfg, "add", title="Run")["habit_id"]
        planner.change(self.db, self.paths, self.cfg, dict(op="rule", id=local, mode="all",
                       conditions=[dict(metric="tag", query="Learn", target=1)]))
        done = task("read", isDone=True, doneOn=STAMP, tagIds=["x", [], None])
        data = backup([done])
        self.sync(dict(data, tag={"entities": {"x": {"title": 123}}}))
        self.assertEqual(focus.state(self.db, "task_tags"), {})
        for raw in ('{"x":123}', '[]', 'null', '{'):
            self.db.execute("UPDATE app_state SET value=? WHERE key='task_tags'", (raw,))
            with contextlib.closing(database.connect(self.paths.db)) as db:
                service.initialize(db, self.cfg)
                statistics.publish(db, self.paths, self.cfg, cache={})
                self.assertEqual(routines.task_days(db, "tag", "#Learn", timezone.utc), {DAY: 0})
        self.sync(dict(data, tag={"entities": {"x": {"title": " Learn "}}}))
        self.assertEqual(routines.task_days(self.db, "tag", "#learn", timezone.utc), {DAY: 1})
        self.sync(dict(data, tag={"entities": {}}))
        self.assertEqual(routines.task_days(self.db, "tag", "#learn", timezone.utc), {DAY: 0})
        self.assertEqual(routines.task_days(self.db, "tag", "x", timezone.utc), {DAY: 1})

    def test_confirm_rekeys_dependents_and_suppresses_legacy_pending_history(self):
        local = self.add()
        self.action("toggle", task_id=local, done=True)
        self.sync(backup())
        self.assertFalse(self.db.execute("SELECT * FROM routine_history").fetchall())
        self.db.execute("INSERT INTO routine_history VALUES (?,?,?,'[]','')", (local, STAMP, "Offline"))
        self.assertEqual(routines.task_days(self.db, "tasks", "", timezone.utc), {})
        self.assertEqual(self.report()["daily_series"]["completed"][-1], 0)
        client = _MockSpClient()
        self.assertEqual(sp.flush_pending_ops(self.db, client), 2)
        self.assertEqual(client.calls[-1], ("PATCH", "/tasks/srv_1", {"isDone": True}))
        self.assertFalse(self.db.execute("SELECT * FROM routine_history").fetchall())
        self.assertEqual(routines.task_days(self.db, "tasks", "", timezone.utc), {DAY: 1})
        self.action("toggle", task_id=local, done=False)
        self.sync(client=client)
        self.assertEqual(routines.task_days(self.db, "tasks", "", timezone.utc), {})

    def test_provider_cannot_rebind_to_an_existing_or_provisional_identity(self):
        local = self.add()
        self.action("toggle", task_id=local, done=True)
        client = _MockSpClient(initial_tasks=[task("srv_1", title="Unrelated")])
        self.assertEqual(sp.flush_pending_ops(self.db, client), 0)
        self.assertFalse(any(c[0] == "PATCH" for c in client.calls))
        self.assertEqual(self.snapshot()["attention"][0]["task_id"], local)
        self.assertFalse(self.db.execute("SELECT * FROM sp_task_id_map").fetchall())
        with self.assertRaises(ValueError):
            sp.resolve_operation(self.db, self.snapshot()["attention"][0]["seq"], local, False)

    def test_v11_selectors_and_unowned_work(self):
        self.db.execute("DELETE FROM app_state WHERE key='sp_scoped'")
        self.db.execute("INSERT INTO sp_task_work VALUES('old',?,60000,'study')", (DAY,))
        self.db.execute("""INSERT INTO sp_pending_ops(op,task_id,payload_json,created_at,target_url)
                           VALUES('patch','old','{"isDone":true}',?,?)""", (NOW.isoformat(), self.cfg["sp-api-url"]))
        service.initialize(self.db, self.cfg)
        self.assertEqual(active_scope(self.db), provider_scope(self.cfg))
        self.assertEqual(self.snapshot()["pendingOps"], 1)
        self.assertEqual(focus.work_days(self.db), {DAY: 1})
        # A pre-selector database has no evidence that the active source owns these rows.
        self.db.execute("DELETE FROM app_state WHERE key IN ('sp_tasks_scope','sp_scoped')")
        service.initialize(self.db, self.cfg)
        self.assertEqual(focus.work_days(self.db), {})
        self.assertTrue(self.db.execute("SELECT 1 FROM app_state WHERE key='sp_cache:unassigned:sp_task_work'").fetchone())
