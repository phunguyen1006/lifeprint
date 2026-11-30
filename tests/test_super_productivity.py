import json
from pathlib import Path
from unittest.mock import patch

from lifeprint.database import detail, iso_time, productivity_days
from lifeprint.files import export_file, import_file, parse_file
from lifeprint.service import initialize, run_source
from lifeprint.statistics import snapshot
from test_core import Store


SOURCE = "super_productivity"
FIRST = "2024-02-28"
SECOND = "2024-02-29"


def backup(active=(), young=(), old=()):
    def collection(tasks):
        return {"ids": [task["id"] for task in tasks], "entities": {task["id"]: task for task in tasks}}
    return {"task": collection(active), "archiveYoung": {"task": collection(young)},
            "archiveOld": {"task": collection(old)}}


class SuperProductivityTests(Store):
    def setUp(self):
        super().setUp()
        self.folder = self.paths.config.parent / "superProductivity/backups"
        self.folder.mkdir(parents=True)
        self.file = self.folder / "2024-03-01_100000.json"

    def sync(self):
        return run_source(self.db, self.paths, self.cfg, SOURCE)

    def test_oversized_backup_preserves_tracked_time_and_tasks(self):
        content = backup([{"id": "work", "timeSpentOnDay": {FIRST: 120_000}}])
        self.file.write_text(json.dumps(content))
        self.assertTrue(self.sync())
        self.file.write_text(json.dumps(backup([]), indent=2))
        with patch("lifeprint.adapters.super_productivity.MAX_BACKUP_BYTES", 16):
            self.assertFalse(self.sync())
        self.assertEqual(productivity_days(self.db), {FIRST: (2, 1)})

    def test_minutes_and_distinct_logged_leaf_tasks_across_days_and_archives(self):
        repeated = {"id": "a", "timeSpentOnDay": {FIRST: 15_000, SECOND: 40_000}, "notes": "private note"}
        archived_copy = {"id": "a", "timeSpentOnDay": {SECOND: 600_000}}
        embedded = {"id": "child", "timeSpentOnDay": {SECOND: 30_000}}
        parent = {"id": "parent", "subTaskIds": ["child"], "subTasks": [embedded],
                  "timeSpentOnDay": {SECOND: 30_000}}
        archived = {"id": "b", "timeSpentOnDay": {SECOND: 55_000}}
        untimed = {"id": "untimed", "isDone": True, "dueDay": SECOND, "timeSpentOnDay": {SECOND: 0}}
        self.file.write_text(json.dumps(backup([repeated, untimed], [archived_copy, archived], [parent])))
        self.assertTrue(self.sync())
        data = snapshot(self.db, self.cfg, iso_time("2024-02-29T12:00:00Z"))["sources"]
        self.assertEqual(data[SOURCE]["days"], {FIRST: 0, SECOND: 2})
        self.assertEqual(data[SOURCE]["task_counts"], {FIRST: 1, SECOND: 3})
        stats = data[SOURCE]["years"]["2024"]
        self.assertEqual((stats["total"], stats["active"], stats["current"]), (2, 2, 2))
        self.assertEqual(data["combined"]["days"], {FIRST: 1, SECOND: 1})
        self.assertEqual(detail(self.db, SOURCE, SECOND)["task_count"], 3)
        self.assertEqual(detail(self.db, SOURCE, "2024-03-01")["task_count"], 0)
        self.assertNotIn("private note", "\n".join(self.db.iterdump()))

    def test_rotating_snapshots_cached_retries_edits_and_deletions(self):
        content = json.dumps(backup([{"id": "x", "timeSpentOnDay": {FIRST: 60_000, SECOND: 90_000}}]))
        self.file.write_text(content)
        self.assertTrue(self.sync())
        with patch.object(Path, "read_bytes", side_effect=AssertionError("read unchanged backup")):
            self.assertTrue(self.sync())
        newer = self.folder / "2024-03-01_100500.json"
        newer.write_text(content)
        with patch("lifeprint.adapters.super_productivity.daily_totals", side_effect=AssertionError("recounted")):
            self.assertTrue(self.sync())
        incomplete = backup()
        incomplete["task"]["ids"] = ["missing"]
        for partial in ('{"task":', json.dumps({"task": {"entities": {}}}), json.dumps(incomplete)):
            newer.write_text(partial)
            self.assertFalse(self.sync())
            self.assertEqual(productivity_days(self.db), {FIRST: (1, 1), SECOND: (1, 1)})
        newer.write_text(json.dumps(backup([{"id": "x", "timeSpentOnDay": {SECOND: 120_000}},
                                            {"id": "y", "timeSpentOnDay": {SECOND: 60_000}}])))
        self.assertTrue(self.sync())
        self.assertEqual(productivity_days(self.db), {SECOND: (3, 2)})
        newer.write_text(json.dumps(backup()))
        self.assertTrue(self.sync())
        self.assertEqual(productivity_days(self.db), {})

    def test_wrapped_export_custom_path_and_missing_source_keep_cache(self):
        self.cfg["super-productivity-path"] = str(self.paths.data / "custom.json")
        initialize(self.db, self.cfg)
        self.assertFalse(self.sync())
        custom = Path(self.cfg["super-productivity-path"])
        custom.write_text(json.dumps({"data": backup([{"id": "timed", "timeSpentOnDay": {FIRST: 185_000}}])}))
        self.assertTrue(self.sync())
        custom.unlink()
        self.assertFalse(self.sync())
        self.assertEqual(productivity_days(self.db), {FIRST: (3, 1)})

    def test_daily_import_export_preserves_both_metrics_and_live_precedence(self):
        csv_file = self.paths.data / "minutes.csv"
        csv_file.write_text("date,count\n2024-02-28,9\n2024-02-29,21\n")
        import_file(self.db, self.cfg, csv_file, SOURCE)
        self.file.write_text(json.dumps(backup([{"id": "a", "timeSpentOnDay": {SECOND: 70_000}}])))
        self.assertTrue(self.sync())
        self.assertEqual(productivity_days(self.db), {FIRST: (9, None), SECOND: (1, 1)})
        for fmt in ("json", "csv"):
            out = self.paths.data / ("daily." + fmt)
            export_file(self.db, out, fmt, SOURCE)
            _, events = parse_file(out, SOURCE)
            self.assertEqual(events[(SOURCE, "day:" + FIRST)].meta, {})
            day = events[(SOURCE, "day:" + SECOND)]
            self.assertEqual((day.count, day.meta), (1, {"task_count": 1}))
