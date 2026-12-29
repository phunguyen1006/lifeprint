"""Work bounds for automatic sync and the lightweight desktop command path."""

import json
import sys
import threading
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch

from lifeprint import config, service, sp_credentials, statistics
from lifeprint.__main__ import main
from test_core import Store


class PollingTests(Store):
    def test_local_batch_has_one_publication_and_manual_refresh_stays_immediate(self):
        self.db.execute("UPDATE sync_state SET retry_at=9999999999")
        self.db.execute("UPDATE sync_state SET retry_at=0 WHERE source IN ('journal','readest')")
        self.cfg["auto-sync"] = True
        with patch.object(service.journal, "sync", return_value=("journal:fixture", {}, "ok")), \
                patch.object(service.readest, "sync", side_effect=ValueError("fixture")), \
                patch.object(service, "publish", wraps=statistics.publish) as publish:
            service._poll_sources(self.db, self.paths, self.cfg, set(), threading.Event(), {})
            self.assertEqual(publish.call_count, 1)
            sources = json.loads((self.paths.cache / "snapshot.json").read_text())["sources"]
            self.assertEqual(sources["journal"]["status"], "connected")
            self.assertEqual(sources["readest"]["status"], "error")
            publish.reset_mock()
            service._poll_sources(self.db, self.paths, self.cfg, {"journal"}, threading.Event(), {})
            self.assertEqual(publish.call_count, 2)
            self.assertFalse(publish.call_args_list[0].kwargs["data_changed"])

    def test_task_poll_publishes_once_and_reads_a_new_secret_each_time(self):
        secret = Mock()
        secret.password_lookup_sync.side_effect = ["first", "second"]
        gi = SimpleNamespace(require_version=Mock())
        repo = SimpleNamespace(Secret=secret, Gio=Mock(), GLib=SimpleNamespace(Error=RuntimeError))
        with patch.dict(sys.modules, {"gi": gi, "gi.repository": repo}), \
                patch.object(sp_credentials.shutil, "which", return_value=None), \
                patch.object(sp_credentials.subprocess, "run", side_effect=AssertionError("Unexpected child")), \
                patch.object(service, "publish", wraps=statistics.publish) as publish:
            def fixture(*_):
                return sp_credentials.lookup(self.paths)

            for index, value in enumerate(("first", "second"), 1):
                self.assertTrue(service.run_source(self.db, self.paths, self.cfg, "sp_tasks", adapter=fixture))
                self.assertEqual(publish.call_count, index)
                note = self.db.execute("SELECT note FROM sync_state WHERE source='sp_tasks'").fetchone()[0]
                self.assertEqual(note, value)

    def test_status_does_not_build_a_snapshot_or_open_task_history(self):
        instant = datetime(2026, 12, 31, 18, tzinfo=timezone.utc)
        config.configure(self.paths, {"timezone": self.cfg["timezone"]})
        full = statistics.snapshot(self.db, self.cfg, instant)
        with patch.object(config.Paths, "current", return_value=self.paths), \
                patch("lifeprint.database.now", return_value=instant), \
                patch.object(statistics, "tasks_snapshot", side_effect=AssertionError("Unneeded projection")):
            result = main(["status"])
        self.assertEqual(result["schedule"], full["schedule"]["sync"])
        for source, data in result["sources"].items():
            expected = {k: v for k, v in full["sources"][source].items()
                        if k not in ("days", "task_counts", "study_minutes", "years")}
            self.assertEqual(data, expected)

    def test_watcher_drains_atomic_requests_and_falls_back_without_inotify(self):
        stop = threading.Event()
        with service.request_wakeup(self.paths.requests, stop) as wait:
            config.enqueue(self.paths, "snapshot")
            with patch("lifeprint.service.os.read", wraps=service.os.read) as read:
                wait(0)
                if wait != stop.wait:
                    self.assertTrue(read.called)
                read.reset_mock()
                wait(0)
                read.assert_not_called()
            self.assertEqual(len(list(self.paths.requests.glob("*.json"))), 1)
        with patch.object(service, "_watch_requests", side_effect=OSError):
            with service.request_wakeup(self.paths.requests, stop) as wait:
                self.assertEqual(wait, stop.wait)
