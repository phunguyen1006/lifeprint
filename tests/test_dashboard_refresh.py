"""Statistics edits, revision markers and HTTP requests on a temporary store."""

import io
import json
from unittest.mock import MagicMock, patch
from urllib.parse import urlencode

from lifeprint import config, focus, statistics, stats_ui
from test_core import Store
import test_security


class DashboardRefreshTests(Store):
    def setUp(self):
        super().setUp()
        self.cfg = config.configure(self.paths, {"auto-sync": False, "timezone": "UTC"})
        self.server = test_security.PrivacyTests.http_server(self)

    def request(self, route, body=None, expected=200):
        path = "/" + self.server.token + "/api/" + route
        options = {} if body is None else {"method": "POST", "body": json.dumps(body).encode()}
        status, _, data = test_security.PrivacyTests.http(self, self.server, path, **options)
        self.assertEqual(status, expected, data[:150])
        return json.loads(data)

    def snapshot(self):
        return json.loads((self.paths.cache / "snapshot.json").read_text())

    def revisions(self):
        return json.loads((self.paths.cache / "analytics-revision.json").read_text())["domains"]

    def test_saved_targets_publish_and_notify_without_auto_sync(self):
        statistics.publish(self.db, self.paths, self.cfg)
        for goals in ({"anki": {"direction": "min", "target": 23}}, {}):
            before = self.revisions()
            self.assertTrue(self.request("goals", goals)["saved"])
            self.assertEqual(focus.state(self.db, "daily_goals"), goals)
            self.assertEqual(self.snapshot()["planner"]["daily"], goals)
            self.assertNotEqual(self.revisions()["habits"], before["habits"])
            self.assertEqual(self.revisions()["tasks"], before["tasks"])

    def test_link_relink_and_unlink_update_calendar_and_revision(self):
        day = config.now().date().isoformat()
        start = day + "T08:00Z"
        event = ["calendar", "event", start]
        self.db.executemany("INSERT INTO sp_tasks(id,title) VALUES (?,?)", [("a", "Run"), ("b", "Read")])
        self.db.execute(
            """INSERT INTO calendar_events(calendar_id,id,start_utc,end_utc,summary,start_date,end_date)
               VALUES (?,?,?,?,'Morning',?,?)""", (*event, day + "T08:30Z", day, day)
        )
        statistics.publish(self.db, self.paths, self.cfg)
        for target in ("a", "b", ""):
            before = self.revisions()
            self.assertTrue(self.request("review-link", {"event": event, "task_id": target})["saved"])
            self.assertEqual(self.snapshot()["schedule"]["events"][0].get("taskId", ""), target)
            self.assertNotEqual(self.revisions()["schedule"], before["schedule"])
            self.assertEqual(self.revisions()["habits"], before["habits"])
        self.assertFalse(list(self.paths.requests.iterdir()))

    def test_invalid_or_demo_edits_do_not_publish(self):
        statistics.publish(self.db, self.paths, self.cfg)
        before = self.revisions()
        with patch.object(stats_ui, "publish") as publish:
            for route, body in (("goals", {"anki": {"direction": "min", "target": 0}}),
                                ("review-link", {"event": ["c", "e", "start"], "task_id": "missing"})):
                self.request(route, body, 400)
                with patch.object(self.server, "forced_demo", True):
                    self.request(route, body, 403)
            publish.assert_not_called()
        self.assertEqual(self.revisions(), before)
        self.assertFalse(list(self.paths.requests.iterdir()))

    def test_failed_publication_queues_only_a_snapshot_after_commit(self):
        goals = {"readest": {"direction": "max", "target": 25}}
        with patch.object(stats_ui, "publish", side_effect=OSError("busy")), self.assertLogs(level="ERROR"):
            self.assertTrue(self.request("goals", goals)["saved"])
        self.assertEqual(focus.state(self.db, "daily_goals"), goals)
        queued = [json.loads(p.read_text())["source"] for p in self.paths.requests.glob("*.json")]
        self.assertEqual(queued, ["snapshot"])

    def test_repeated_ids_are_opaque_and_separate_from_date_fields(self):
        ids = ["item," + str(i) + " + &" for i in range(16)]
        rows = [(key, key) for key in ids]
        self.db.executemany("INSERT INTO sp_projects(id,title,updated_at) VALUES (?,?,0)", rows)
        self.db.executemany("INSERT INTO sp_habits(id,title,updated_at) VALUES (?,?,'')", rows)
        self.db.executemany("INSERT INTO calendar_sources(id,name,color,backend,updated_at) VALUES (?,?,'','gcal','')",
                            rows)
        for tab, field, selection in (("tasks", "project_id", "selected_projects"),
                                      ("schedule", "calendar_id", "selected_calendars"),
                                      ("habits", "habit_id", "selected_habits")):
            with self.subTest(tab=tab):
                query = {"tab": tab, field: ids[1:], "preset": "custom", "start": "2025-05-05", "end": "2025-05-11"}
                if tab == "habits":
                    query["include_inactive_habits"] = "1"
                report = self.request("dashboard?" + urlencode(query, doseq=True))
                self.assertCountEqual(report[tab + "_analytics"][selection], ids[1:])

    def test_advertised_limits_bound_fields_and_encoded_bytes(self):
        limits = self.request("dashboard?tab=tasks")["filter_limits"]
        ids = ["p"] * limits["ids"]
        self.request("dashboard?" + urlencode({"tab": "tasks", "project_id": ids}, doseq=True))
        prefix = "dashboard?tab=tasks&project_id="
        pad = "x" * (limits["query_bytes"] - len(prefix.split("?")[1]))
        self.request(prefix + pad)
        with patch.object(stats_ui, "compute_dashboard_analytics") as compute:
            for query in ("project_id=p&" * len(ids) + "habit_id=h",
                          "calendars=" + ",".join(ids + ["c"]), "x=1&" * 16 + "x=1"):
                self.request("dashboard?" + query, expected=400)
            self.request(prefix + pad + "x", expected=400)
            compute.assert_not_called()

    def test_heatmap_details_are_opt_out_and_cache_is_separate(self):
        for query, expected in (("", True), ("&details=0", False), ("&details=1", True)):
            report = self.request("dashboard?tab=heatmaps" + query)
            self.assertIs(report["event_details"], expected)
            self.assertEqual("source_analytics" in report, expected)

    def test_browser_disconnect_does_not_send_an_error_response(self):
        for route, error in (("api/dashboard?tab=tasks", BrokenPipeError),
                             ("api/day?date=2025-05-05", ConnectionResetError),
                             ("index.html", ConnectionAbortedError)):
            with self.subTest(route=route):
                sock = MagicMock()
                host = f"127.0.0.1:{self.server.port}"
                request = f"GET /{self.server.token}/{route} HTTP/1.0\r\nHost: {host}\r\n\r\n"
                sock.makefile.return_value = io.BytesIO(request.encode())
                sock.sendall.side_effect = [None, error()]
                self.server._make_handler()(sock, (host, 1), self.server._httpd)
                self.assertEqual(sock.sendall.call_count, 2)
                self.assertIn(b"200 OK", sock.sendall.call_args_list[0].args[0])

    def test_real_dashboard_errors_are_logged_without_leaking_details(self):
        with patch.object(stats_ui, "compute_dashboard_analytics", side_effect=RuntimeError("private fixture")):
            with self.assertLogs(level="ERROR"):
                response = self.request("dashboard", expected=500)
        self.assertNotIn("private fixture", response["error"])
        self.request("dashboard?year=bad", expected=400)
