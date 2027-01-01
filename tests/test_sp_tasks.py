import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from lifeprint import __main__ as cli
from lifeprint.adapters import super_productivity_habits as sp_habits
from lifeprint.adapters import super_productivity_tasks as sp_tasks
from lifeprint.adapters.common import SyncError
from lifeprint.config import DEFAULTS, Paths, configure, validate
from lifeprint.database import connect
from lifeprint.service import initialize, run_source
from lifeprint.statistics import publish, snapshot


class _FakeHttpResponse:
    def __init__(self, payload):
        self.raw = json.dumps(payload).encode("utf-8")

    def read(self, n=-1):
        return self.raw if n < 0 else self.raw[:n]

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class _MockSpClient:
    def __init__(self, initial_projects=None, initial_tasks=None, current_task_id=""):
        self.projects = list(initial_projects or [])
        self.tasks = list(initial_tasks or [])
        self.current_task_id = current_task_id
        self.calls = []
        self.next_seq = 1

    def request(self, method, path, body=None, timeout=4.0):
        self.calls.append((method, path, body))
        if method == "GET" and path == "/status":
            return {"currentTaskId": self.current_task_id or None}
        if method == "GET" and path == "/projects":
            return list(self.projects)
        if method == "GET" and path.startswith("/tasks/"):
            return dict(next(t for t in self.tasks if t["id"] == path[7:]))
        if method == "GET" and path.startswith("/tasks"):
            return list(self.tasks)
        if method == "POST" and path == "/tasks":
            new_id = f"srv_{self.next_seq}"
            self.next_seq += 1
            created = {
                "id": new_id,
                "title": body["title"],
                "projectId": body.get("projectId", "INBOX_PROJECT"),
                "parentId": body.get("parentId", ""),
                "dueDay": body.get("dueDay", ""),
                "isDone": False,
                "timeSpent": 0,
                "timeEstimate": body.get("timeEstimate", 0),
                "tagIds": [],
                "created": 1700000000000,
                "modified": 1700000000000,
            }
            self.tasks.append(created)
            return created
        if method == "PATCH" and path.startswith("/tasks/"):
            tid = path.split("/tasks/", 1)[1]
            for task in self.tasks:
                if task["id"] == tid:
                    task.update(body or {})
                    return dict(task)
            raise SyncError("error", "Task not found")
        if method == "POST" and path == "/task-control/current":
            self.current_task_id = str((body or {}).get("taskId") or "")
            return {"currentTaskId": self.current_task_id}
        if method == "POST" and path == "/task-control/stop":
            self.current_task_id = ""
            return {"currentTaskId": None}
        raise AssertionError(f"Unexpected REST call: {method} {path}")


class SuperProductivityTasksTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.paths = Paths(root / "data", root / "config", root / "cache")
        self.paths.init()
        self.cfg = validate({**DEFAULTS, "timezone": "Asia/Ho_Chi_Minh"})
        self.db = connect(self.paths.db)
        self.addCleanup(self.db.close)
        initialize(self.db, self.cfg)

    def test_details_read_on_demand_and_private_snapshot(self):
        from lifeprint.sp_scope import provider_scope
        client = _MockSpClient()
        task = client.request("POST", "/tasks", {"title": "Watch"})
        task["notes"] = "YouTube: https://youtu.be/example?t=20&list=private"
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
        snap = snapshot(self.db, self.cfg)
        self.assertEqual(snap["tasks"]["items"][0]["linkSource"], "youtube")
        self.assertNotIn("youtu.be", json.dumps(snap))
        self.assertNotIn("youtu.be", " ".join(self.db.iterdump()))
        client.calls.clear()
        with patch.object(Paths, "current", return_value=self.paths), patch.object(
                sp_tasks, "SpRestClient", return_value=client), patch.object(sp_tasks, "lookup", return_value=""):
            configure(self.paths, {"timezone": "Asia/Ho_Chi_Minh"})
            cmd = ["task", "details", "--", provider_scope(self.cfg), task["id"]]
            data = cli.main(cmd)
            self.assertTrue(data["direct"])
            self.assertEqual(data["links"][0]["url"], task["notes"].split()[1])
            self.assertEqual(client.calls, [("GET", "/tasks/" + task["id"], None)])
            task["notes"] = "https://youtube.com.example.org/watch"
            self.assertEqual(cli.main(cmd)["links"][0]["source"], "web")
            with self.assertRaises(ValueError):
                cli.main(cmd[:3] + ["wrong", task["id"]])
            with patch.object(client, "request", return_value={"id": "other"}):
                with self.assertRaises(ValueError):
                    cli.main(cmd)
            with patch.object(client, "request", side_effect=SyncError("error", "private")):
                with self.assertRaisesRegex(ValueError, "Open Super Productivity"):
                    cli.main(cmd)

    def test_detail_links_are_explicit_and_deduplicated(self):
        from lifeprint.task_details import details
        data = details(dict(title="Read https://example.org/a_(b)",
                            notes="[Page](https://example.org/a_(b)) and https://youtu.be/abc.",
                            attachments=[{"path": "https://example.org/docs"}, {"url": "file:///tmp/task"}]))
        self.assertFalse(data["direct"])
        self.assertEqual([x["url"] for x in data["links"]],
                         ["https://example.org/a_(b)", "https://youtu.be/abc", "https://example.org/docs"])
        for value in ["javascript:alert(1)", "file:///tmp/test", "https://username@youtube.com/a",
                      "https://[bad", "https://example.org:bad/x"]:
            self.assertFalse(details({"notes": value})["links"])
        for value in ["Read this https://youtu.be/test", "http://youtube.com/a", "https://youtube.com.evil/a"]:
            self.assertTrue(details({"notes": value})["direct"])

    def test_link_source_selection(self):
        from lifeprint.task_details import details, link_shortcuts
        for host, source in [
            ("youtube.com", "youtube"), ("youtu.be", "youtube"), ("music.youtube.com", "youtube"),
            ("GitHub.com", "github"), ("gist.github.com", "github"), ("drive.google.com", "drive"),
            ("docs.google.com", "drive"), ("notion.so", "notion"), ("team.notion.site", "notion"),
            ("notgithub.com", "web"), ("github.com.example.net", "web"), ("example.org", "web")
        ]:
            url = "https://" + host + "/read?item=a&b=1#notes"
            task = dict(id="a", title="Read", notes="Notes: [" + host + "](" + url + ")",
                        attachments=[{"url": url}])
            self.assertEqual(link_shortcuts([task]), {"a": source})
            self.assertTrue(details(task)["direct"])
            task["title"] = "https://example.com/other"
            self.assertEqual(link_shortcuts([task]), {"a": "multiple"})
            self.assertFalse(details(task)["direct"])
        self.assertEqual(link_shortcuts([dict(id="a", attachments=[{"url": "https://github.com/x"}]),
                                         dict(id="b", title="http://example.org"), dict(id="c"),
                                         dict(id="d", isDone=True, notes="https://notion.so")]),
                         {"a": "github", "b": "web"})

    def test_inbox_replay_checks_calendar_and_timer(self):
        from datetime import timedelta
        client = _MockSpClient()
        task = client.request("POST", "/tasks", {"title": "Test"})
        stamp = sp_tasks.now()
        day = stamp.astimezone(sp_tasks.get_zone(self.cfg["timezone"])).date()
        payload = dict(expectedDay="", dueDay=day.isoformat(), inboxDay=day.isoformat(), zone=self.cfg["timezone"])

        def replay(at=stamp):
            return sp_tasks._inbox_patch(client, "/tasks/" + task["id"], task["id"], payload, at.isoformat())

        self.assertFalse(replay(stamp - timedelta(minutes=4)))
        payload["inboxDay"] = (day - timedelta(days=1)).isoformat()
        self.assertFalse(replay())
        payload["inboxDay"] = day.isoformat()
        client.current_task_id = task["id"]
        self.assertFalse(replay())
        client.current_task_id = ""
        for key in ("isDone", "reminderId", "plannedAt", "parentId", "subTaskIds"):
            task[key] = True
            self.assertFalse(replay())
            del task[key]
        task["dueDay"] = day.isoformat()
        self.assertTrue(replay())
        self.assertFalse(any(method == "PATCH" for method, _, _ in client.calls))

    def test_inbox_round_trip_and_concurrent_schedule(self):
        from lifeprint.planner import change
        client = _MockSpClient()
        task = client.request("POST", "/tasks", {"title": "Đọc sách", "projectId": "books"})
        task.update(notes="retain", deadlineDay="2099-10-10", timeEstimate=123000)

        def sync():
            sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
            return snapshot(self.db, self.cfg)

        def move(snap, expected, source=None):
            t = snap["tasks"]
            change(self.db, self.paths, self.cfg, dict(op="pulse", id=task["id"], day=snap["today"],
                   action="backlog" if expected else "schedule", expected=expected,
                   source=source or t["sourceKey"], current=t["currentTaskId"], sampled=t["sampled"]))

        snap = sync()
        day = snap["today"]
        with self.assertRaises(ValueError):
            move(snap, "", "wrong-source")
        move(snap, "")
        with self.assertRaises(ValueError):
            move(snap, "")
        snap = sync()
        self.assertEqual(task["dueDay"], day)
        move(snap, day)
        snap = sync()
        self.assertIsNone(task["dueDay"])
        self.assertEqual(snap["tasks"]["items"][0]["dueDay"], "")
        task["dueDay"] = day
        client.current_task_id = task["id"]
        snap = sync()
        self.assertEqual(snap["tasks"]["items"][0]["dueDay"], day)
        with self.assertRaises(ValueError):
            move(snap, day)
        client.current_task_id = ""
        task["dueWithTime"] = 1800000000000
        with self.assertRaises(ValueError):
            move(sync(), day)
        del task["dueWithTime"]
        move(sync(), day)
        task["dueDay"] = "2099-01-01"
        snap = sync()
        self.assertEqual(snap["tasks"]["items"][0]["dueDay"], "2099-01-01")
        self.assertTrue(snap["tasks"]["attention"])
        self.assertEqual([body for method, _, body in client.calls if method == "PATCH"],
                         [{"dueDay": day}, {"dueDay": None}])
        self.assertEqual((task["projectId"], task["notes"], task["deadlineDay"], task["timeEstimate"]),
                         ("books", "retain", "2099-10-10", 123000))

    def test_pulse_reuses_planner_queue_and_checks_remote_identity(self):
        from lifeprint.planner import change
        client = _MockSpClient()

        def sync():
            sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
            return snapshot(self.db, self.cfg)

        def pulse(snap, op, target):
            tasks = snap["tasks"]
            change(self.db, self.paths, self.cfg, dict(op="pulse", action=op, id=target, day=snap["today"],
                   current=tasks["currentTaskId"], sampled=tasks["sampled"]))

        snap = sync()
        for title in ("Same title", "Same title"):
            sp_tasks.perform_task_action(self.db, self.paths, self.cfg, "add", title=title, due_day=snap["today"])
            snap = sync()
        first, second = [x["id"] for x in client.tasks]
        pulse(snap, "track", first)
        with self.assertRaises(ValueError):
            change(self.db, self.paths, self.cfg, dict(op="start", kind="task", target=first, work=25, rest=5))
        with self.assertRaises(ValueError):
            pulse(snap, "track", second)
        active = sync()
        self.assertEqual(active["tasks"]["currentTaskId"], first)
        with self.assertRaises(ValueError):
            pulse(snap, "stop", first)
        client.tasks[0]["timeSpent"] = 78000
        pulse(active, "stop", first)
        paused = sync()
        self.assertFalse(client.current_task_id)
        self.assertEqual(sum(t["timeSpent"] for t in paused["tasks"]["items"]), 78000)
        pulse(paused, "track", first)
        pulse(sync(), "track", second)
        self.assertEqual(sync()["tasks"]["currentTaskId"], second)
        pulse(sync(), "toggle", second)
        snap = sync()
        self.assertFalse(client.current_task_id)
        self.assertTrue(client.tasks[1]["isDone"])
        self.assertFalse(client.tasks[0]["isDone"])
        pulse(snap, "track", first)
        active = sync()
        pulse(active, "stop", first)
        client.current_task_id = "changed-externally"
        self.assertTrue(sync()["tasks"]["attention"])
        self.assertEqual(client.current_task_id, "changed-externally")

    def test_pulse_complete_another_task_does_not_stop_tracking(self):
        from lifeprint.config import now
        from lifeprint.planner import change
        client = _MockSpClient(initial_tasks=[dict(id=i, title="Same") for i in ("a", "b")],
                               current_task_id="a")
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
        snap = snapshot(self.db, self.cfg)
        for task in client.tasks:
            task["dueDay"] = snap["today"]
        change(self.db, self.paths, self.cfg, dict(op="pulse", action="toggle", id="b",
               day=snap["today"], current="a", sampled=snap["tasks"]["sampled"]))
        sp_tasks.flush_pending_ops(self.db, client)
        self.assertEqual([(m, path) for m, path, _ in client.calls if m != "GET"], [("PATCH", "/tasks/b")])
        self.assertTrue(client.tasks[1]["isDone"])
        client.tasks[1]["doneOn"] = int(now().timestamp()*1000)
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
        tasks = snapshot(self.db, self.cfg)["tasks"]
        self.assertEqual(tasks["currentTaskId"], "a")
        self.assertEqual(next(x for x in tasks["items"] if x["id"] == "b")["doneDay"], snap["today"])

    def test_pulse_quick_add_through_cli_stdin(self):
        from lifeprint.sp_scope import provider_scope
        client = _MockSpClient()
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
        snap = snapshot(self.db, self.cfg)
        req = dict(op="pulse", action="add", title="Ôn tập", day=snap["today"], source=provider_scope(self.cfg))
        with patch.object(Paths, "current", return_value=self.paths):
            configure(self.paths, {"timezone": "Asia/Ho_Chi_Minh"})
            with patch("sys.stdin", io.StringIO(json.dumps(req))):
                self.assertTrue(cli.main(["planner", "-"])["ok"])
            with patch("sys.stdin", io.StringIO(json.dumps(dict(req, source="different")))):
                with self.assertRaises(ValueError):
                    cli.main(["planner", "-"])
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=client)
        self.assertEqual([(t["title"], t["dueDay"]) for t in client.tasks], [("Ôn tập", snap["today"])])

    def test_color_normalization_and_config_validation(self):
        self.assertEqual(sp_tasks.normalize_sp_color("#abc"), "#AABBCC")
        self.assertEqual(sp_tasks.normalize_sp_color("#ec407a"), "#EC407A")
        self.assertEqual(sp_tasks.normalize_sp_color("#66bb6aff"), "#66BB6A")
        self.assertEqual(sp_tasks.normalize_sp_color("rgb(144, 187, 165)"), "#90BBA5")
        self.assertEqual(sp_tasks.normalize_sp_color("rgba(255, 0, 51, 0.8)"), "#FF0033")
        self.assertEqual(sp_tasks.normalize_sp_color("bad-color"), sp_tasks.DEFAULT_PROJECT_COLOR)

        clean = validate({
            **DEFAULTS,
            "sp-api-url": "http://127.0.0.1:3876/",
            "sp-api-token": "  tok_abc_123  ",
        })
        self.assertEqual(clean["sp-api-url"], "http://127.0.0.1:3876")
        self.assertEqual(clean["sp-api-token"], "tok_abc_123")

        with self.assertRaises(ValueError):
            validate({**DEFAULTS, "sp-api-url": "https://remote.example:3876"})
        with self.assertRaises(ValueError):
            validate({**DEFAULTS, "sp-api-url": "http://192.168.1.9:3876"})
        with self.assertRaises(ValueError):
            validate({**DEFAULTS, "sp-api-token": "bad\nline"})

    def test_extract_backup_normalizes_colors_and_excludes_archived(self):
        backup_obj = {
            "data": {
                "project": {
                    "ids": ["INBOX_PROJECT", "p_study", "p_old"],
                    "entities": {
                        "INBOX_PROJECT": {
                            "id": "INBOX_PROJECT",
                            "title": "Inbox",
                            "theme": {"primary": "rgb(144, 187, 165)"},
                            "taskIds": ["t2", "t1"],
                        },
                        "p_study": {
                            "id": "p_study",
                            "title": "Chinese",
                            "theme": {"primary": "#ec407a"},
                            "taskIds": ["t3"],
                        },
                        "p_old": {
                            "id": "p_old",
                            "title": "Archived Project",
                            "isArchived": True,
                            "taskIds": ["t_arch"],
                        },
                    },
                },
                "task": {
                    "ids": ["t1", "t2", "t3", "t3_sub", "t_arch"],
                    "entities": {
                        "t1": {"id": "t1", "title": "Second by order", "projectId": "INBOX_PROJECT", "isDone": False},
                        "t2": {"id": "t2", "title": "First by order", "projectId": "INBOX_PROJECT", "dueDay": "2026-12-02", "isDone": False},
                        "t3": {"id": "t3", "title": "HSK 4 review", "projectId": "p_study", "timeSpent": 1500000, "isDone": False},
                        "t3_sub": {"id": "t3_sub", "title": "Vocab deck", "projectId": "p_study", "parentId": "t3", "isDone": True},
                        "t_arch": {"id": "t_arch", "title": "Should be ignored", "projectId": "p_old", "isDone": False},
                    },
                },
            }
        }
        projects, tasks = sp_tasks.extract_tasks_from_backup(backup_obj)
        self.assertEqual([p[0] for p in projects], ["INBOX_PROJECT", "p_study"])
        self.assertEqual(projects[0][2], "#90BBA5")
        self.assertEqual(projects[1][2], "#EC407A")
        task_ids = {row[0]: row for row in tasks}
        self.assertNotIn("t_arch", task_ids)
        self.assertLess(task_ids["t2"][11], task_ids["t1"][11])
        self.assertEqual(task_ids["t3_sub"][3], "t3")

    def test_rest_client_error_handling_and_token_redaction(self):
        secret = "sp_secret_bearer_token_9988"

        class RejectNonLoopback:
            pass

        with self.assertRaises(SyncError):
            sp_tasks.SpRestClient("http://10.0.0.1:3876", secret)

        class UnauthorizedOpener:
            def open(self, req, timeout=4.0):
                assert req.get_header("Authorization") == f"Bearer {secret}"
                raise urllib.error.HTTPError(
                    req.full_url, 401, "Unauthorized", {},
                    io.BytesIO(json.dumps({"error": {"message": f"Invalid Bearer {secret}"}}).encode("utf-8")),
                )

        client_401 = sp_tasks.SpRestClient("http://127.0.0.1:3876", secret, opener=UnauthorizedOpener())
        with self.assertRaises(SyncError) as ctx:
            client_401.request("GET", "/status")
        self.assertEqual(ctx.exception.status, "authentication_required")
        self.assertNotIn(secret, str(ctx.exception))

        class EchoErrorOpener:
            def open(self, req, timeout=4.0):
                raise urllib.error.HTTPError(
                    req.full_url, 500, "Server Error", {},
                    io.BytesIO(json.dumps({"error": {"message": f"Bearer {secret} rejected"}}).encode("utf-8")),
                )

        client_500 = sp_tasks.SpRestClient("http://127.0.0.1:3876", secret, opener=EchoErrorOpener())
        with self.assertRaises(SyncError) as ctx2:
            client_500.request("GET", "/status")
        self.assertNotIn(secret, str(ctx2.exception))

    def test_offline_queue_overlay_and_fifo_remap_flush(self):
        backup_obj = {
            "data": {
                "project": {
                    "ids": ["INBOX_PROJECT", "p_chess"],
                    "entities": {
                        "INBOX_PROJECT": {"id": "INBOX_PROJECT", "title": "Inbox", "theme": {"primary": "rgb(144, 187, 165)"}, "taskIds": ["t1"]},
                        "p_chess": {"id": "p_chess", "title": "Chess", "theme": {"primary": "#66bb6a"}, "taskIds": []},
                    },
                },
                "task": {
                    "ids": ["t1"],
                    "entities": {
                        "t1": {"id": "t1", "title": "Endgame study", "projectId": "INBOX_PROJECT", "isDone": False},
                    },
                },
            }
        }
        res_off = sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, backup_data=backup_obj)
        self.assertFalse(res_off["connected"])
        self.assertEqual(res_off["mode"], "backup")

        add_res = sp_tasks.perform_task_action(
            self.db, self.paths, self.cfg, "add",
            title="Solve 10 puzzles", project_id="p_chess", due_day="2026-12-02",
        )
        self.assertTrue(add_res["ok"] and add_res["queued"])
        self.assertEqual(add_res["pending"], 1)

        temp_row = self.db.execute("SELECT id,project_id,due_day FROM sp_tasks WHERE title='Solve 10 puzzles'").fetchone()
        self.assertIsNotNone(temp_row)
        temp_id = temp_row["id"]
        self.assertTrue(temp_id.startswith("pending:"))

        sp_tasks.perform_task_action(self.db, self.paths, self.cfg, "toggle", task_id=temp_id, done=True)
        sp_tasks.perform_task_action(self.db, self.paths, self.cfg, "move", task_id="t1", project_id="p_chess")
        self.assertEqual(self.db.execute("SELECT count(*) FROM sp_pending_ops").fetchone()[0], 3)

        # Reloading an older backup while SP REST API is down must preserve optimistic queued edits
        sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, backup_data=backup_obj)
        reloaded_temp = self.db.execute("SELECT is_done FROM sp_tasks WHERE id=?", (temp_id,)).fetchone()
        reloaded_t1 = self.db.execute("SELECT project_id FROM sp_tasks WHERE id='t1'").fetchone()
        self.assertEqual(reloaded_temp["is_done"], 1)
        self.assertEqual(reloaded_t1["project_id"], "p_chess")

        # Bring live REST client online: queued add + pending-ID patch + move flush FIFO
        mock_client = _MockSpClient(
            initial_projects=[
                {"id": "INBOX_PROJECT", "title": "Inbox", "theme": {"primary": "rgb(144, 187, 165)"}, "taskIds": ["t1"]},
                {"id": "p_chess", "title": "Chess", "theme": {"primary": "#66bb6a"}, "taskIds": []},
            ],
            initial_tasks=[
                {"id": "t1", "title": "Endgame study", "projectId": "INBOX_PROJECT", "isDone": False},
            ],
        )
        res_live = sp_tasks.sync_tasks_state(self.db, self.paths, self.cfg, rest_client=mock_client)
        self.assertTrue(res_live["connected"])
        self.assertEqual(res_live["mode"], "live")
        self.assertEqual(self.db.execute("SELECT count(*) FROM sp_pending_ops").fetchone()[0], 0)

        mutating_calls = [c for c in mock_client.calls if c[0] in ("POST", "PATCH")]
        self.assertEqual(mutating_calls, [
            ("POST", "/tasks", {"title": "Solve 10 puzzles", "projectId": "p_chess", "dueDay": "2026-12-02"}),
            ("PATCH", "/tasks/srv_1", {"isDone": True}),
            ("PATCH", "/tasks/t1", {"projectId": "p_chess"}),
        ])

    def test_snapshot_and_cli_task_never_leak_token(self):
        secret = "sp-private-local-token-5544"
        cfg = validate({**self.cfg, "sp-api-token": secret})
        mock_client = _MockSpClient(
            initial_projects=[
                {"id": "INBOX_PROJECT", "title": "Inbox", "theme": {"primary": "rgb(144, 187, 165)"}, "taskIds": ["t1"]},
            ],
            initial_tasks=[
                {"id": "t1", "title": "Read 20 pages", "projectId": "INBOX_PROJECT", "dueDay": "2026-12-02", "isDone": False, "timeSpent": 600000},
            ],
            current_task_id="t1",
        )
        sp_tasks.sync_tasks_state(self.db, self.paths, cfg, rest_client=mock_client)
        snap = snapshot(self.db, cfg)
        publish(self.db, self.paths, cfg)
        snap_file = self.paths.cache / "snapshot.json"
        snap_text = snap_file.read_text(encoding="utf-8")
        self.assertNotIn(secret, snap_text)
        self.assertNotIn(secret, json.dumps(snap))
        tasks_data = snap["tasks"]
        self.assertTrue(tasks_data["apiConfigured"])
        self.assertTrue(tasks_data["apiConnected"])
        self.assertEqual(tasks_data["currentTaskId"], "t1")
        self.assertEqual(tasks_data["projects"][0]["color"], "#90BBA5")
        self.assertEqual(tasks_data["items"][0]["title"], "Read 20 pages")

        # Verify CLI parser and offline command execution with isolated HOME/XDG paths
        with patch.object(Paths, "current", return_value=self.paths):
            configure(self.paths, {"timezone": "Asia/Ho_Chi_Minh"})
            out = cli.main(["task", "add", "CLI offline task", "--project", "INBOX_PROJECT", "--due", "2026-12-02"])
            self.assertTrue(out["ok"] and out["queued"])
            updated = json.loads(snap_file.read_text(encoding="utf-8"))
            self.assertTrue(any(item["title"] == "CLI offline task" for item in updated["tasks"]["items"]))

        # Service run_source integrates super_productivity daily tracker + task sync cleanly
        backup_dir = Path(self.paths.data) / "sp_backups"
        backup_dir.mkdir(parents=True, exist_ok=True)
        (backup_dir / "2026-12-02_100000.json").write_text(json.dumps({
            "data": {
                "project": {"ids": ["INBOX_PROJECT"], "entities": {"INBOX_PROJECT": {"id": "INBOX_PROJECT", "title": "Inbox", "taskIds": ["b1"]}}},
                "task": {"ids": ["b1"], "entities": {"b1": {"id": "b1", "title": "Backup task", "projectId": "INBOX_PROJECT", "timeSpentOnDay": {"2026-12-02": 1800000}}}},
                "archiveYoung": {"task": {"ids": [], "entities": {}}},
                "archiveOld": {"task": {"ids": [], "entities": {}}},
            }
        }), encoding="utf-8")
        cfg_sp = configure(self.paths, {"super-productivity-path": str(backup_dir)})
        self.assertTrue(run_source(self.db, self.paths, cfg_sp, "super_productivity"))
        self.assertTrue(run_source(self.db, self.paths, cfg_sp, "sp_tasks"))
        self.assertTrue(self.db.execute("SELECT title FROM sp_tasks WHERE id='b1'").fetchone())

    def test_habits_backup_sync_and_snapshot(self):
        backup_obj = {
            "data": {
                "simpleCounter": {
                    "ids": ["h_read", "h_disabled"],
                    "entities": {
                        "h_read": {
                            "id": "h_read",
                            "title": "Reading",
                            "type": "ClickCounter",
                            "isEnabled": True,
                            "isOn": False,
                            "isTrackStreaks": True,
                            "streakMinValue": 1,
                            "countOnDay": {
                                "2026-12-02": 1,
                                "2026-12-01": 1,
                                "2026-11-30": 1,
                                "2026-11-28": 1,
                                "bad-date": 5,
                            },
                        },
                        "h_disabled": {
                            "id": "h_disabled",
                            "title": "Coffee",
                            "type": "ClickCounter",
                            "isEnabled": False,
                            "countOnDay": {"2026-12-02": 2},
                        },
                    },
                }
            }
        }
        res = sp_habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data=backup_obj)
        self.assertEqual(res, {"habits": 2, "days": 5})

        from datetime import datetime, timezone
        snap = snapshot(self.db, self.cfg, datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc))
        habits_data = snap["habits"]
        self.assertEqual(habits_data["summary"], {"enabledCount": 1, "completedTodayCount": 1})
        self.assertEqual(len(habits_data["items"]), 1)
        item = habits_data["items"][0]
        self.assertEqual(item["title"], "Reading")
        self.assertEqual(item["todayValue"], 1)
        self.assertEqual(item["currentStreak"], 3)
        self.assertEqual(item["totalDays"], 4)

    def test_habit_actions_merge_overrides_and_local_habits(self):
        from datetime import datetime, timezone

        backup_obj = {
            "data": {
                "simpleCounter": {
                    "ids": ["h_read", "h_stand"],
                    "entities": {
                        "h_read": {
                            "id": "h_read",
                            "title": "Reading",
                            "type": "ClickCounter",
                            "isEnabled": True,
                            "isTrackStreaks": True,
                            "streakMinValue": 1,
                            "countOnDay": {"2026-12-01": 1},
                        },
                        "h_stand": {
                            "id": "h_stand",
                            "title": "Standing Desk",
                            "type": "StopWatch",
                            "isEnabled": True,
                            "isTrackStreaks": True,
                            "streakMinValue": 1800000,
                            "countOnDay": {},
                        },
                    },
                }
            }
        }
        sp_habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data=backup_obj)

        # Create a custom local habit alongside synced SP habits
        add_res = sp_habits.perform_habit_action(
            self.db, self.paths, self.cfg, "add",
            title="Meditation", habit_type="ClickCounter", streak_min_value=1,
        )
        self.assertTrue(add_res["ok"])
        local_id = add_res["habit_id"]
        self.assertTrue(local_id.startswith("local:"))

        # Log past date for SP habit and increment StopWatch on the same local test date
        with patch("lifeprint.adapters.super_productivity_habits.now", return_value=datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)):
            tog = sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "toggle", habit_id="h_read", day="2026-12-02")
            self.assertEqual((tog["value"], tog["done"]), (1, True))

            step1 = sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "step", habit_id="h_stand", day="2026-12-02")
            self.assertEqual((step1["value"], step1["done"]), (900000, False))
            step2 = sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "step", habit_id="h_stand", day="2026-12-02")
            self.assertEqual((step2["value"], step2["done"]), (1800000, True))

            sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "toggle", habit_id=local_id, day="2026-12-02")
            with self.assertRaises(ValueError):
                sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "toggle", habit_id="h_read", day="2026-12-03")

        # Unchanged backup sync must preserve local check-in overrides AND custom local habits
        sp_habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data=backup_obj)
        snap = snapshot(self.db, self.cfg, datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc))
        by_id = {h["id"]: h for h in snap["habits"]["items"]}
        self.assertIn(local_id, by_id)
        self.assertEqual(by_id[local_id]["source"], "local")
        self.assertEqual(by_id["h_read"]["todayValue"], 1)
        self.assertEqual(by_id["h_read"]["currentStreak"], 2)
        self.assertEqual(by_id["h_stand"]["todayValue"], 1800000)

        # If SP backup later updates h_read on 2026-12-02 externally, backup takes precedence and retires stale override
        updated_backup = json.loads(json.dumps(backup_obj))
        updated_backup["data"]["simpleCounter"]["entities"]["h_read"]["countOnDay"]["2026-12-02"] = 3
        sp_habits.sync_habits_state(self.db, self.paths, self.cfg, backup_data=updated_backup)
        val_after = self.db.execute("SELECT value FROM sp_habit_days WHERE habit_id='h_read' AND day='2026-12-02'").fetchone()[0]
        self.assertEqual(val_after, 3)

        # Deleting SP-synced habit fails safely; deleting local custom habit succeeds cleanly
        with self.assertRaises(ValueError):
            sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "delete", habit_id="h_read")
        sp_habits.perform_habit_action(self.db, self.paths, self.cfg, "delete", habit_id=local_id)
        self.assertIsNone(self.db.execute("SELECT id FROM sp_habits WHERE id=?", (local_id,)).fetchone())


if __name__ == "__main__":
    unittest.main()
