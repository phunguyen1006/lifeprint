"""Check daily summaries, event details and invalidation across dashboard requests."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
from threading import Event as Signal
from unittest.mock import patch

from test_core import Store
from test_planner import DAY, NOW, TODAY
from lifeprint import analytics, languages, statistics
from lifeprint.analytics_engine.aggregations import build_daily_matrix
from lifeprint.analytics_engine.cache import cached_call, clear_analytics_cache
from lifeprint.analytics_engine.selectors import earliest_recorded_date
from lifeprint.database import Event
from lifeprint.files import import_file


class ReportCache(Store):
    def setUp(self):
        super().setUp()
        clear_analytics_cache()
        self.addCleanup(clear_analytics_cache)

    def report(self, tab="heatmaps", **filters):
        return analytics.compute_dashboard_analytics(self.db, self.paths, self.cfg, tab=tab, preset="7d",
                                                     compact=True, moment=NOW, **filters)

    def load_csv(self, source, day, value):
        path = self.paths.data / "import.csv"
        path.write_text(f"date,count\n{day},{value}\n")
        import_file(self.db, self.cfg, path, source)

    def test_import_invalidates_tasks_and_published_domain(self):
        def minutes():
            return self.report("tasks")["tasks_analytics"]["daily_series"]["focus_minutes"][-1]

        def publish_revision():
            with patch.object(statistics, "now", return_value=NOW):
                statistics.publish(self.db, self.paths, self.cfg)
            return json.loads((self.paths.cache / "analytics-revision.json").read_bytes())["domains"]["tasks"]

        self.assertIsNone(minutes())
        before = publish_revision()
        self.load_csv("super_productivity", DAY, 45)
        self.assertNotEqual(publish_revision(), before)
        self.assertEqual(minutes(), 45)
        clear_analytics_cache()
        self.assertEqual(minutes(), 45)

    def test_recorded_zero_is_distinct_from_missing_day(self):
        yesterday = TODAY - timedelta(days=1)
        self.load_csv("chess", yesterday, 0)
        sources = statistics.heatmaps_snapshot(self.db, self.cfg, NOW)["sources"]
        matrix = build_daily_matrix(sources, TODAY)
        self.assertEqual(earliest_recorded_date(sources, ["chess"], TODAY), yesterday)
        self.assertTrue(matrix["recorded"]("chess", yesterday.isoformat()))
        self.assertEqual(matrix["observed_metric"]("chess_games", yesterday.isoformat()), 0)
        self.assertIsNone(matrix["observed_metric"]("chess_games", DAY))

    def test_summary_uses_daily_duration_and_detail_keeps_real_hours(self):
        self.ingest("anki", [Event("first", at=NOW, meta={"deck": "Test", "elapsed_ms": 60000})])
        with patch.object(analytics, "extract_window_events_analytics", side_effect=AssertionError("event scan")):
            summary = self.report(sources="anki")
            life = self.report("life", sources="anki")
        self.assertNotIn("source_analytics", summary)
        self.assertNotIn("hourly_sources", summary["patterns"])
        self.assertEqual(summary["xp"], life["xp"])
        detail = self.report(sources="anki", details=True)
        self.assertTrue(detail["source_analytics"]["anki"])
        self.assertEqual(detail["patterns"]["hourly_sources"]["all_timestamped"]["hourly"][12], 1)
        for key in ("overview", "records", "xp", "trends", "cross_activity"):
            self.assertEqual(summary[key], detail[key], key)
        self.assertEqual(summary["breakdown"]["comparison_table"], detail["breakdown"]["comparison_table"])
        duration = summary["breakdown"]["time_distribution"]
        self.assertEqual(duration["total_minutes"], 1)
        detailed = detail["breakdown"]["time_distribution"]
        self.assertEqual(detailed["entries"][0]["children"], [{"name": "Test", "value": 1}])
        self.assertEqual(duration, {**detailed, "entries": [{**detailed["entries"][0], "children": []}]})
        full = analytics.compute_dashboard_analytics(self.db, self.paths, self.cfg, tab="life", preset="7d",
                                                    moment=NOW, sources="anki")
        self.assertEqual(life["life"], full["life"])

    def test_bridge_writes_do_not_invalidate_unrelated_event_scans(self):
        with patch.object(analytics, "extract_window_events_analytics", wraps=analytics.extract_window_events_analytics) as scan:
            self.report(details=True)
            languages.save(self.db, [("bridge:metroielts", "day", DAY, {"kind": "day", "minutes": 15})])
            self.report(details=True)
            self.assertEqual(scan.call_count, 1)
            self.ingest("anki", [Event("new", at=NOW)])
            self.report(details=True)
            self.assertEqual(scan.call_count, 2)

    def test_concurrent_refresh_shares_work_and_does_not_restore_stale_results(self):
        started, waiting, finish = Signal(), Signal(), Signal()

        def compute():
            started.set()
            self.assertTrue(finish.wait(5))
            return "original"

        from concurrent.futures import Future
        class ObservedFuture(Future):
            def result(self, timeout=None):
                waiting.set()
                return super().result(timeout=5)

        key = ("report",)
        with patch("lifeprint.analytics_engine.cache.Future", ObservedFuture), ThreadPoolExecutor(2) as pool:
            try:
                first = pool.submit(cached_call, key, compute)
                self.assertTrue(started.wait(5))
                second = pool.submit(cached_call, key, lambda: self.fail("duplicate computation"))
                self.assertTrue(waiting.wait(5))
                clear_analytics_cache()
                self.assertEqual(cached_call(key, lambda: "new"), "new")
            finally:
                finish.set()
            self.assertEqual(first.result(), "original")
            self.assertEqual(second.result(), "original")
        self.assertEqual(cached_call(key, lambda: "bad"), "new")

    def test_failed_report_can_be_retried(self):
        with self.assertRaises(ValueError):
            cached_call(("fail",), lambda: int("bad"))
        self.assertEqual(cached_call(("fail",), lambda: 3), 3)
