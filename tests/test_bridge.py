import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from unittest.mock import patch

from lifeprint import bridge_host
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.config import configure
from lifeprint.statistics import snapshot
from test_core import Store

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "lifeprint" / "bridge"
DAY = "2025-01-02"
HSK = {"source": "study4", "id": "54321", "kind": "test", "day": DAY,
       "test": "HSK 3 Example", "skill": "Listening", "duration": 400, "total": 10, "correct": 8}
METRO = {"source": "metroielts", "id": "day:" + DAY, "day": DAY, "kind": "day",
         "minutes": 25, "goal": 45, "target": 8.0, "streak": 0}


def request(records):
    return {"v": 1, "session_id": str(uuid.uuid4()), "records": records}


def frame(message):
    raw = json.dumps(message, ensure_ascii=False).encode()
    return bridge_host.LENGTH.pack(len(raw)) + raw


class LanguageTests(Store):
    def setUp(self):
        super().setUp()
        configure(self.paths, {"timezone": "Asia/Ho_Chi_Minh"})

    def send(self, *items):
        msg = request(list(items))
        result = bridge_host.process(self.paths, msg)
        self.assertEqual(result["session_id"], msg["session_id"])
        return result

    def dashboard(self, demo=False, preset="7d"):
        return compute_dashboard_analytics(None if demo else self.db, self.paths, self.cfg,
            preset=preset, tab="life", compact=True, demo=demo,
            moment=datetime(2025, 1, 4, tzinfo=timezone.utc))["languages"]

    def test_replay_summary_detail_and_original_date(self):
        detail = dict(HSK, observed=True, day="2025-01-03", wrong=1, skipped=1,
                      sections=[{"name": "True or false", "correct": 8, "wrong": 1, "skipped": 1}])
        self.assertEqual(self.send(detail)["changed"], 1)
        self.assertEqual(self.send(HSK)["changed"], 1)
        self.assertEqual(self.send(HSK, detail)["changed"], 0)
        self.assertEqual(self.dashboard(), [{k: v for k, v in dict(detail, day=DAY).items() if k != "observed"}])
        self.assertEqual(self.db.execute("SELECT sum(count) FROM daily_counts WHERE stream='bridge:study4'").fetchone()[0], 1)
        self.assertNotIn(HSK["id"], {r["id"] for r in self.dashboard(True)})
        self.assertEqual(len(list(self.paths.requests.glob("*.json"))), 2)

    def test_calendar_skew_retries_only_plausible_valid_results(self):
        # Jan 2 in Vietnam, Jan 1 in Lifeprint. Earlier attempts can sync now.
        configure(self.paths, {"timezone": "UTC"})
        earlier = dict(HSK, day="2025-01-01")
        with patch.object(bridge_host, "now", return_value=datetime(2025, 1, 1, 17, 30, tzinfo=timezone.utc)):
            result = self.send(METRO, dict(METRO, minutes=-1), earlier, dict(HSK, day="2025-01-03"))
        self.assertEqual(result["retry"], [0])
        self.assertEqual(result["rejected"], [1, 3])
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(self.dashboard(), [earlier])
        with patch.object(bridge_host, "now", return_value=datetime(2025, 1, 2, tzinfo=timezone.utc)):
            self.assertEqual(self.send(METRO)["changed"], 1)
            self.assertEqual(self.send(METRO)["changed"], 0)
        self.assertCountEqual(self.dashboard(), [earlier, METRO])

    def test_deferred_attempt_keeps_its_correction_in_order(self):
        detail = dict(HSK, observed=True, wrong=1, skipped=1)
        correction = dict(HSK, day="2025-01-01", correct=9)
        other = dict(correction, id="10")
        # Lifeprint is one minute short of local midnight in Vietnam.
        with patch.object(bridge_host, "now", return_value=datetime(2025, 1, 1, 16, 59, tzinfo=timezone.utc)):
            result = self.send(detail, other, correction)
        self.assertEqual(result["retry"], [0, 2])
        self.assertEqual(self.dashboard(), [other])
        with patch.object(bridge_host, "now", return_value=datetime(2025, 1, 1, 17, tzinfo=timezone.utc)):
            self.assertEqual(self.send(detail, correction)["accepted"], 2)
        self.assertCountEqual(self.dashboard(), [correction, other])

    def test_corrections_and_cumulative_minutes_match_in_batches_and_on_replay(self):
        detail = dict(HSK, observed=True, day="2025-01-03", wrong=1, skipped=1,
                      sections=[{"name": "Listening", "correct": 8, "wrong": 1, "skipped": 1}])
        corrected = dict(HSK, correct=9)
        stale = dict(METRO, minutes=10, goal=60)
        for item in (detail, METRO, corrected, stale):
            self.send(item)
        expected = [corrected, dict(METRO, goal=60)]
        self.assertCountEqual(self.dashboard(), expected)
        another_day = dict(METRO, day="2025-01-03", id="day:2025-01-03")
        batch = (dict(detail, id="99"), another_day, dict(corrected, id="99"),
                 dict(another_day, minutes=10, goal=60))
        self.assertEqual(self.send(*batch)["changed"], 2)
        self.assertEqual(self.send(*batch)["changed"], 0)
        self.assertCountEqual(self.dashboard(), [*expected, dict(corrected, id="99"), dict(another_day, goal=60)])

    def test_corrected_score_formats_do_not_retain_stale_breakdowns(self):
        detail = dict(HSK, wrong=1, skipped=1,
                      sections=[{"name": "Listening", "correct": 8, "wrong": 1, "skipped": 1}])
        corrected = dict(HSK, wrong=2, skipped=0)
        test = {"source": "metroielts", "id": "test:" + "a"*64, "day": DAY, "kind": "test", "skill": "Reading"}
        fraction = dict(test, correct=8, total=10)
        self.send(detail, dict(test, estimatedYear=True, band=7))
        self.send(corrected, fraction)
        self.assertCountEqual(self.dashboard(), [corrected, fraction])
        self.send(dict(test, band=7.5, estimatedYear=True))
        self.assertCountEqual(self.dashboard(), [corrected, dict(test, band=7.5)])

    def test_mixed_sources_keep_snapshots_separate(self):
        speaking = {"source": "metroielts", "id": "test:" + "a"*64, "kind": "test",
                    "day": DAY, "estimatedYear": True, "skill": "Speaking", "band": 7.5}
        self.assertEqual(self.send(HSK, speaking, METRO)["changed"], 3)
        self.assertEqual(self.send(HSK, speaking, dict(METRO, minutes=10))["changed"], 0)
        self.assertEqual(self.send(dict(METRO, minutes=40, streak=9))["changed"], 1)
        self.assertCountEqual(self.dashboard(), [HSK, speaking, dict(METRO, minutes=40, streak=9)])

    def test_retired_source_is_rejected_without_losing_other_results(self):
        day = {"source":"duolingo", "kind":"day", "id":"day:"+DAY, "day":DAY, "xp":40}
        lesson = {"source":"duolingo", "kind":"lesson", "id":"lesson:"+str(uuid.uuid4()), "day":DAY}
        self.assertEqual(self.send(day, HSK, lesson)["rejected"], [0, 2])
        self.assertEqual(self.dashboard(preset="all"), [HSK])
        self.assertEqual({r["source"] for r in self.dashboard(True)}, {"study4", "metroielts"})

    def test_range_and_no_existing_activity(self):
        self.send(dict(HSK, day="2024-09-01"))
        self.assertEqual(self.dashboard(), [])
        self.assertEqual(self.dashboard(preset="all")[0]["day"], "2024-09-01")

    def test_heatmap_counts_each_attempt_once_and_excludes_daily_summaries(self):
        cache = {}
        def read():
            return snapshot(self.db, self.cfg, datetime(2025, 1, 4, tzinfo=timezone.utc), cache=cache)
        before = read()
        self.send(METRO)
        self.assertEqual(read()["practice"], {"study4":{}, "metroielts":{}})
        speaking = {"source":"metroielts", "id":"test:"+"a"*64, "kind":"test",
                    "day":DAY, "skill":"Speaking", "band":7.5}
        self.send(HSK, HSK, speaking, dict(speaking, id="test:"+"b"*64), dict(HSK,id="75",day="2025-01-06"))
        after = read()
        self.assertEqual(after["practice"], {"study4":{DAY:1}, "metroielts":{DAY:2}})
        self.assertEqual(after["sources"], before["sources"])
        self.assertEqual(read()["practice"], after["practice"])

    def test_invalid_metrics_do_not_block_a_valid_result(self):
        result = self.send(dict(HSK, correct=11), dict(HSK, correct=True),
                           dict(HSK, source="anki"), dict(HSK, raw="unwanted field"),
                           dict(HSK, test="TOEIC"), dict(HSK, day="9999-01-01"),
                           dict(METRO, target=7.1), dict(METRO, id="day:2025-01-01"),
                           dict(HSK, wrong=2, skipped=2), None, HSK)
        self.assertEqual(result["rejected"], list(range(10)))
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(self.dashboard(), [HSK])

    def test_disabled_and_invalid_sessions_do_not_write(self):
        for invalid in [request([HSK]*33), dict(request([HSK]), session_id="not a UUID"), {}, None]:
            with self.assertRaises(ValueError):
                bridge_host.process(self.paths, invalid)
        configure(self.paths, {"enabled": False})
        with patch.object(bridge_host, "connect") as connect:
            self.assertEqual(bridge_host.process(self.paths, request([HSK])), {"error":"paused"})
            connect.assert_not_called()
        self.assertEqual(self.dashboard(), [])
        self.assertFalse(list(self.paths.requests.glob("*.json")))

    def test_bad_frame_lengths(self):
        for malformed in (b"", b"\x01", frame(request([]))[:-1],
                          bridge_host.LENGTH.pack(bridge_host.MAX_BYTES + 1)):
            with self.assertRaises(ValueError):
                bridge_host.receive(io.BytesIO(malformed))


class BridgeQueueTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "Node.js is required to exercise the extension worker")
    def test_worker_with_in_memory_chrome(self):
        result = subprocess.run(["node", str(ROOT / "tests" / "bridge_worker.js")],
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class BridgeInstallation(unittest.TestCase):
    def test_installed_host_registration_origin_and_uninstall(self):
        manifest = json.loads((BRIDGE / "manifest.json").read_text())
        self.assertEqual([url for script in manifest["content_scripts"] for url in script["matches"]],
                         ["https://study4.com/tests/*", "https://www.metroielts.com/hom-nay*"])
        digest = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()
        extension = digest[:32].translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
        self.assertEqual(bridge_host.ORIGIN, f"chrome-extension://{extension}/")
        self.assertEqual(set(manifest["permissions"]), {"alarms", "nativeMessaging", "storage"})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            env = dict(os.environ, XDG_DATA_HOME=tmp+"/share", XDG_CACHE_HOME=tmp+"/cache",
                       XDG_CONFIG_HOME=tmp+"/config")
            deploy = [sys.executable, str(ROOT/"scripts/deploy.py"), "--stage", tmp]
            subprocess.run([*deploy, "install"], capture_output=True, check=True)
            host_file = root / "config/google-chrome/NativeMessagingHosts/com.lifeprint.bridge.json"
            host = json.loads(host_file.read_text())
            self.assertEqual(host["allowed_origins"], [bridge_host.ORIGIN])
            self.assertEqual(host_file.stat().st_mode & 0o777, 0o600)
            msg = request([HSK])
            def send(origin):
                return subprocess.run([host["path"], origin], env=env, input=frame(msg),
                                      capture_output=True, timeout=15)
            self.assertNotEqual(send("chrome-extension://" + "a"*32 + "/").returncode, 0)
            self.assertEqual(bridge_host.receive(io.BytesIO(send(bridge_host.ORIGIN).stdout))["changed"], 1)
            self.assertEqual(bridge_host.receive(io.BytesIO(send(bridge_host.ORIGIN).stdout))["changed"], 0)
            host_file.write_text("{}")
            self.assertNotEqual(subprocess.run([*deploy, "install"], capture_output=True).returncode, 0)
            self.assertEqual(host_file.read_text(), "{}")
            host_file.write_text(json.dumps(host))
            subprocess.run([*deploy, "uninstall"], capture_output=True, check=True)
            self.assertFalse(host_file.exists())
            self.assertTrue((root / "share/lifeprint/lifeprint.sqlite3").exists())
