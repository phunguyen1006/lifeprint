"""Exercise the same planner, queue and projections as the Cinnamon popup."""
from datetime import date, timedelta
from unittest.mock import patch

from lifeprint import planner
from lifeprint.adapters import super_productivity_tasks as sp
from lifeprint.config import get_zone, now
from lifeprint.sp_activity import task_records
from lifeprint.statistics import snapshot
from test_core import Store
from test_sp_tasks import _MockSpClient


class Provider(_MockSpClient):
    def request(self, method, path, body=None, **kwargs):
        result = super().request(method, path, body, **kwargs)
        if method == "PATCH" and body.get("isDone"):
            self.tasks[0]["doneOn"] = int(now().timestamp()*1000)
        return result


class Dates(Store):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(sp, "latest_backup", side_effect=FileNotFoundError))
        self.client = Provider()
        self.task = self.client.request("POST", "/tasks", {"title": "Đọc sách"})
        self.task.update(timeSpent=120000, notes="private", deadlineDay="2029-01-01")
        self.sync()
        today = date.fromisoformat(self.snap["today"])
        self.past = (today - timedelta(days=2)).isoformat()
        self.future = (today + timedelta(days=3)).isoformat()

    def sync(self):
        sp.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=self.client)
        self.snap = snapshot(self.db, self.cfg)
        self.item = next(iter(self.snap["tasks"]["items"]), None)

    def apply(self, selected, action="reschedule", **extra):
        t = self.snap["tasks"]
        req = dict(op="pulse", id=self.task["id"], day=self.snap["today"], action=action, date=selected,
                   expected=self.item["dueDay"], source=t["sourceKey"], current=t["currentTaskId"],
                   sampled=t["sampled"])
        planner.change(self.db, self.paths, self.cfg, {**req, **extra})

    def test_round_trip_and_backlog(self):
        self.apply(self.future)
        self.sync()
        self.assertEqual(self.task["dueDay"], self.future)
        self.task["dueDay"] = self.past
        self.sync()
        self.assertEqual(self.item["dueDay"], self.past)
        self.apply(self.future)
        self.sync()
        self.apply(None, "backlog")
        self.sync()
        self.assertIsNone(self.task["dueDay"])
        self.assertEqual([body for method, _, body in self.client.calls if method == "PATCH"],
                         [{"dueDay": self.future}, {"dueDay": self.future}, {"dueDay": None}])
        self.assertEqual((self.task["notes"], self.task["deadlineDay"]), ("private", "2029-01-01"))

    def test_backdate_readback_and_reopen(self):
        self.apply(self.past, "completed_on")
        self.sync()
        self.sync()
        self.assertEqual([body for method, _, body in self.client.calls if method == "PATCH"], [{"isDone": True}])
        self.assertEqual(self.item["doneDay"], self.past)
        self.assertEqual(self.item["timeSpent"], 120000)
        records = list(task_records(self.db, get_zone(self.cfg["timezone"])))
        self.assertEqual([t["done_day"] for t in records], [self.past])
        self.task["isDone"] = False
        self.sync()
        self.assertFalse(self.item["isDone"])
        self.task["isDone"] = True
        self.sync()
        self.assertEqual(self.item["doneDay"], self.snap["today"])

    def test_conflict_never_overwrites_a_new_schedule(self):
        self.apply(self.past, "completed_on")
        self.task["dueDay"] = self.future
        self.sync()
        self.assertFalse(self.item["isDone"])
        self.assertEqual(self.item["dueDay"], self.future)
        self.assertTrue(self.snap["tasks"]["attention"])
        self.assertFalse(any(method == "PATCH" for method, *_ in self.client.calls))

    def test_changed_remote_completion_wins(self):
        self.apply(self.past, "completed_on")
        self.sync()
        self.task["doneOn"] += 1
        self.sync()
        self.assertEqual(self.item["doneDay"], self.snap["today"])

    def test_archive_and_backup_keep_the_corrected_day(self):
        self.apply(self.past, "completed_on")
        self.sync()
        self.client.tasks.clear()
        self.sync()
        backup = sp._Backup([self.task], False, {}, [], [], None, None)
        sp._reconcile_backup(self.db, backup, set())
        records = list(task_records(self.db, get_zone(self.cfg["timezone"])))
        self.assertEqual([t["done_day"] for t in records], [self.past])

    def test_unconfirmed_write_is_flagged_without_inventing_a_date(self):
        self.apply(self.past, "completed_on")
        self.client = _MockSpClient(initial_tasks=[self.task])
        self.sync()
        self.assertTrue(self.snap["tasks"]["attention"])
        self.assertIsNone(self.item["doneDay"])
        self.assertIsNone(self.db.execute("SELECT value FROM app_state WHERE key='completion_dates'").fetchone())

    def test_stale_and_invalid(self):
        for value in ["2027-02-29", self.future, self.snap["today"], None]:
            with self.assertRaises(ValueError):
                self.apply(value, "completed_on")
        for change in [dict(source="other"), dict(expected=self.future), dict(sampled=0), dict(day=self.past)]:
            with self.assertRaises(ValueError):
                self.apply(self.future, **change)
        self.client.current_task_id = self.task["id"]
        self.sync()
        with self.assertRaises(ValueError):
            self.apply(self.future)

    def test_create_edit_and_external_change(self):
        self.apply(self.future, "add", title="Read", estimate=1800000)
        self.sync()
        self.assertEqual(self.client.tasks[-1]["timeEstimate"], 1800000)
        self.client.projects.append(dict(id="study", title="Study"))
        self.sync()
        def edit():
            self.apply(None, "edit", expected={k: self.task[k] for k in ("title","timeEstimate","projectId")},
                       title="Read again", estimate=240000, projectId="study")
        edit()
        self.sync()
        self.assertEqual((self.task["title"], self.task["timeEstimate"], self.task["projectId"]),
                         ("Read again", 240000, "study"))
        self.task["title"] = "A"
        self.sync()
        edit()
        self.task["title"] = "Changed elsewhere"
        self.sync()
        self.assertEqual(self.task["title"], "Changed elsewhere")

    def test_correct_and_reopen(self):
        self.apply(self.past, "completed_on")
        self.sync()
        self.apply(self.snap["today"], "correct", doneOn=self.item["doneOn"])
        self.sync()
        self.assertEqual(self.item["doneDay"], self.snap["today"])
        self.apply(None, "reopen", doneOn=self.item["doneOn"])
        self.sync()
        self.assertFalse(self.item["isDone"])
        self.assertEqual(self.item["timeSpent"], 120000)

    def test_bulk_atomic_validation_and_remote_conflict(self):
        self.task["dueDay"] = self.past
        second = self.client.request("POST", "/tasks", {"title":"Two", "dueDay":self.past})
        self.sync()
        items = [dict(id=t["id"], expected=self.past) for t in self.client.tasks]
        for invalid in ([], items*2, [items[0], dict(items[1], expected=self.future)]):
            with self.assertRaises(ValueError):
                self.apply(self.future, "bulk", items=invalid)
        self.apply(self.future, "bulk", items=items)
        second["dueDay"] = self.snap["today"]
        self.sync()
        self.assertEqual(self.task["dueDay"], self.future)
        self.assertEqual(second["dueDay"], self.snap["today"])
