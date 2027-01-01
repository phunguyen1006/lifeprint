import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

try:
    import cairo
    import gi

    gi.require_version("Gtk", "3.0")
    from gi.repository import Gtk  # noqa: E402, F401
    from lifeprint.charts import (  # noqa: E402
        paint_character_attributes,
        paint_cooccurrence_matrix,
        paint_cumulative_chart,
        paint_donut_chart,
        paint_dual_monthly_chart,
        paint_horizontal_bars,
        paint_hourly_chart,
        paint_intensity_bars,
        paint_monthly_chart,
        paint_punchcard,
        paint_radar_chart,
        paint_sync_icon,
        paint_weekday_chart,
        theme_palette,
    )
    HAS_CAIRO_GTK = True
except (ImportError, ValueError):
    cairo = None
    HAS_CAIRO_GTK = False

from lifeprint import config  # noqa: E402
from lifeprint.config import VALID_THEMES, is_light_theme, theme_bg_rgb  # noqa: E402
from lifeprint.analytics import (  # noqa: E402
    MIN_YEAR,
    clamp_year,
    compute_analytics,
    compute_character,
    compute_dashboard_analytics,
    inspect_day,
)
from lifeprint.analytics_engine import (  # noqa: E402
    pearson_r,
    safe_comparison,
    spearman_rho,
)
from lifeprint.stats_ui import StatsLocalServer, StatsWindow  # noqa: E402
from lifeprint.database import Event, Stage, connect, transaction  # noqa: E402
from lifeprint.service import initialize  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]


class AnalyticsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.paths = config.Paths(root / "data", root / "config", root / "cache")
        self.paths.init()
        self.cfg = {**config.DEFAULTS, "timezone": "Asia/Ho_Chi_Minh"}
        self.db = connect(self.paths.db)
        self.addCleanup(self.db.close)
        initialize(self.db, self.cfg)

    def ingest(self, src, events, scope=None):
        stream = scope or f"{src}:unit"
        stage = Stage(self.db, self.cfg, src)
        for ev in events:
            stage.add(ev)
        with transaction(self.db):
            stage.publish(stream)
            self.db.execute("UPDATE source_config SET stream=? WHERE source=?", (stream, src))

    def test_year_floor_clamping_to_2023(self):
        self.assertEqual(MIN_YEAR, 2023)
        self.assertEqual(clamp_year(2019, 2026), 2023)
        self.assertEqual(clamp_year(2023, 2026), 2023)
        self.assertEqual(clamp_year(0, 2026), 2026)
        self.assertEqual(clamp_year(2030, 2026), 2026)

        self.ingest("chess", [Event("old", day="2021-06-01"), Event("cur", day="2024-03-01")])
        moment = datetime(2026, 11, 27, 10, 0, tzinfo=timezone.utc)
        res = compute_analytics(self.db, self.paths, self.cfg, year=2020, moment=moment)
        self.assertEqual(res["selected_year"], 2023)
        self.assertEqual(res["available_years"], [2023, 2024, 2025, 2026])

    def test_character_attributes_independent_skills_and_dedup(self):
        base_sources = {
            "chess": {"days": {"2026-01-01": 4, "2026-01-02": 2}},
            "anki": {"days": {"2026-01-01": 80}, "study_minutes": {"2026-01-01": 22}},
            "readest": {"days": {"2026-01-01": 35}},
            "journal": {"days": {"2026-01-01": 600}},
            "super_productivity": {"days": {"2026-01-01": 90}, "task_counts": {"2026-01-01": 4}},
            "github": {"days": {"2026-01-01": 5, "2026-01-02": 1}},
            "local_git": {"days": {"2026-01-01": 5, "2026-01-03": 3}},
        }
        ch1 = compute_character(base_sources, 2026, "2026-11-27")
        skills1 = {s["id"]: s for s in ch1["skills"]}
        self.assertEqual(
            list(skills1.keys()),
            ["strategy", "knowledge", "reflection", "execution", "creation"],
        )
        # Creation deduplicates same-day github(5) and local_git(5) via max() + adds local_git-only day(3)
        # Day 1: 20 + 50 = 70; Day 2: 20 + 10 = 30; Day 3: 20 + 30 = 50 -> 150 XP
        self.assertEqual(skills1["creation"]["total_xp"], 150)
        self.assertEqual(skills1["creation"]["sources_label"], "GitHub + Local Git")

        # Increasing Chess games ONLY changes Strategy XP/Level & Character XP, leaving other 4 skills untouched
        more_chess = {
            **base_sources,
            "chess": {"days": {f"2026-01-{d:02d}": 10 for d in range(1, 20)}},
        }
        ch2 = compute_character(more_chess, 2026, "2026-11-27")
        skills2 = {s["id"]: s for s in ch2["skills"]}
        self.assertGreater(skills2["strategy"]["total_xp"], skills1["strategy"]["total_xp"])
        self.assertGreater(skills2["strategy"]["level"], skills1["strategy"]["level"])
        self.assertGreater(ch2["overall"]["total_xp"], ch1["overall"]["total_xp"])
        for other in ("knowledge", "reflection", "execution", "creation"):
            self.assertEqual(skills2[other]["total_xp"], skills1[other]["total_xp"])
            self.assertEqual(skills2[other]["level"], skills1[other]["level"])

        # Pre-2023 records are excluded from Character XP
        old_only = {"chess": {"days": {"2022-12-31": 50}}}
        ch_old = compute_character(old_only, 2026, "2026-11-27")
        self.assertEqual(ch_old["overall"]["total_xp"], 0)
        self.assertEqual(ch_old["overall"]["archetype"], "New Adventurer")

    def test_source_deep_dives_and_temporal_patterns(self):
        # Chess with timestamps in UTC -> local Asia/Ho_Chi_Minh (+7)
        self.ingest("chess", [
            Event("g1", at=datetime(2026, 2, 10, 14, 15, tzinfo=timezone.utc), title="A - B", meta={"speed": "rapid", "provider": "Chess.com"}),
            Event("g2", at=datetime(2026, 2, 10, 14, 45, tzinfo=timezone.utc), title="A - C", meta={"speed": "blitz", "provider": "Lichess"}),
        ])
        # Anki RPC (blank deck) + legacy ease handling
        self.ingest("anki", [
            Event("a1", at=datetime(2026, 2, 10, 1, 0, tzinfo=timezone.utc), meta={"deck": "", "card_id": 101, "review_type": "review", "rating": "good", "elapsed_ms": 4000}),
            Event("a2", at=datetime(2026, 2, 10, 1, 5, tzinfo=timezone.utc), meta={"deck": "", "card_id": 102, "review_type": "learning", "rating": "again", "elapsed_ms": 6000}),
            Event("a3", at=datetime(2026, 2, 11, 2, 0, tzinfo=timezone.utc), meta={"deck": "", "card_id": 101, "review_type": 1, "ease": 4, "elapsed_ms": 2000}),
        ])
        # Readest preserves human-readable book title despite MD5 meta.book
        self.ingest("readest", [
            Event("2026-02-10:deadbeef", day="2026-02-10", count=45, title="Fahrenheit 451 — Ray Bradbury", meta={"book": "deadbeef", "seconds": 2700}),
        ])
        # Journal word tiers
        self.ingest("journal", [
            Event("day:2026-02-10", day="2026-02-10", count=750, kind="summary", title="Journal Insights"),
            Event("day:2026-02-11", day="2026-02-11", count=150, kind="summary", title="Journal Insights"),
        ])
        # GitHub public & private
        self.ingest("github", [
            Event("r1:2026-02-10", at=datetime(2026, 2, 10, 8, 0, tzinfo=timezone.utc), count=4, title="user/pub", meta={"repository": "user/pub", "private": False}),
            Event("r2:2026-02-10", at=datetime(2026, 2, 10, 9, 0, tzinfo=timezone.utc), count=2, title="user/priv", meta={"repository": "user/priv", "private": True}),
        ])
        # Super Productivity
        self.ingest("super_productivity", [
            Event("day:2026-02-10", day="2026-02-10", count=120, kind="summary", title="Tracked work", meta={"task_count": 4}),
        ])
        # Previous-year leap day safety (2024-02-29 -> 2025-02-28)
        self.ingest("chess", [
            Event("leap", day="2024-02-29"),
            Event("g1", at=datetime(2026, 2, 10, 14, 15, tzinfo=timezone.utc), title="A - B", meta={"speed": "rapid", "provider": "Chess.com"}),
            Event("g2", at=datetime(2026, 2, 10, 14, 45, tzinfo=timezone.utc), title="A - C", meta={"speed": "blitz", "provider": "Lichess"}),
        ])

        moment = datetime(2026, 2, 20, 12, 0, tzinfo=timezone.utc)
        res = compute_analytics(self.db, self.paths, self.cfg, year=2026, moment=moment)

        # Chess UTC 14:xx -> +7 = hour 21 local
        self.assertEqual(res["patterns"]["hourly"]["chess"][21], 2)
        self.assertEqual(res["source_details"]["chess"]["peak_hour"], 21)

        # Anki metrics
        ak = res["source_details"]["anki"]
        self.assertEqual(ak["reviews_total"], 3)
        self.assertEqual(ak["unique_cards"], 2)
        self.assertEqual(ak["avg_seconds_per_card"], 4.0)
        self.assertEqual(ak["retention_pct"], 66.7)
        self.assertEqual(ak["top_decks"], [])
        self.assertEqual({r["name"]: r["count"] for r in ak["ratings"]}, {"Good": 1, "Easy": 1, "Again": 1})

        # Readest title
        self.assertEqual(res["source_details"]["readest"]["top_books"][0]["title"], "Fahrenheit 451 — Ray Bradbury")

        # Journal tiers & median
        self.assertEqual(res["source_details"]["journal"]["total_words"], 900)
        self.assertEqual(res["source_details"]["journal"]["median_words"], 450.0)

        # GitHub split
        self.assertEqual(res["source_details"]["github"]["public_commits"], 4)
        self.assertEqual(res["source_details"]["github"]["private_commits"], 2)

        # Co-occurrence on 2026-02-10: Chess active & Readest active -> 100% conditional
        co = res["patterns"]["cooccurrence"]
        c_idx = co["sources"].index("chess")
        r_idx = co["sources"].index("readest")
        self.assertEqual(co["matrix"][c_idx][r_idx]["shared"], 1)
        self.assertEqual(co["matrix"][c_idx][r_idx]["pct"], 100.0)

        # Leap year 2024-02-29 YoY comparison safely clamps to 2023-02-28, and 2025-03-01 includes 2024-02-29
        self.ingest("journal", [Event("day:2023-02-28", day="2023-02-28", count=100, kind="summary", title="Journal Insights")])
        res_leap = compute_analytics(
            self.db, self.paths, self.cfg, year=2024,
            moment=datetime(2024, 2, 29, 12, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(res_leap["overview"]["yoy_ytd"]["previous"], 1)
        res_2025 = compute_analytics(
            self.db, self.paths, self.cfg, year=2025,
            moment=datetime(2025, 3, 1, 12, 0, tzinfo=timezone.utc),
        )
        self.assertEqual(res_2025["overview"]["yoy_ytd"]["previous"], 1)

    def test_cli_analytics_normal_and_demo(self):
        env = {
            **dict(__import__("os").environ),
            "XDG_DATA_HOME": str(self.paths.data.parent),
            "XDG_CONFIG_HOME": str(self.paths.config.parent),
            "XDG_CACHE_HOME": str(self.paths.cache.parent),
            "PYTHONPATH": str(ROOT),
        }
        p = subprocess.run(
            [sys.executable, "-m", "lifeprint", "analytics", "--year", "2018", "--demo"],
            env=env, capture_output=True, text=True, check=True, timeout=10,
        )
        payload = json.loads(p.stdout)
        self.assertEqual(payload["selected_year"], 2023)
        self.assertTrue(payload["demo"])
        self.assertGreater(payload["character"]["overall"]["total_xp"], 0)

    @unittest.skipUnless(HAS_CAIRO_GTK, "PyGObject / Pycairo is required for offscreen Cairo chart rendering")
    def test_cairo_offscreen_rendering_dark_and_light(self):
        moment = datetime(2026, 11, 27, 10, 0, tzinfo=timezone.utc)
        empty = compute_analytics(self.db, self.paths, self.cfg, year=2026, demo=False, moment=moment)
        demo = compute_analytics(self.db, self.paths, self.cfg, year=2026, demo=True, moment=moment)

        for theme in ("dark", "light"):
            pal = theme_palette(theme)
            for payload in (empty, demo):
                surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, 720, 340)
                cr = cairo.Context(surf)
                cr.set_source_rgb(*pal["bg"])
                cr.paint()

                hb1 = paint_character_attributes(cr, 720, 320, payload["character"], pal, (100, 120))
                self.assertEqual(len(hb1), 6)
                paint_radar_chart(cr, 420, 300, payload["overview"]["radar"], pal, (210, 150))
                paint_monthly_chart(cr, 680, 260, payload["trends"]["combined"]["monthly"], "#7BA7E1", "day", 2026, pal, (120, 120))
                paint_cumulative_chart(cr, 680, 260, payload["trends"]["chess"], "#D7AB74", "game", 2026, pal, (300, 120))
                paint_intensity_bars(cr, 500, 280, payload["overview"]["source_rows"], pal, (200, 50))
                paint_weekday_chart(cr, 480, 240, payload["patterns"]["weekday"]["combined"], "#83BFC4", "day", pal, (140, 100))
                paint_hourly_chart(cr, 480, 240, payload["patterns"]["hourly"]["all"], "#7BA7E1", pal, (200, 100))
                paint_punchcard(cr, 720, 220, payload["patterns"]["punchcard"]["all"], "#AD98DC", pal, (250, 100))
                paint_cooccurrence_matrix(
                    cr, 440, 265,
                    payload["patterns"]["cooccurrence"]["labels"],
                    payload["patterns"]["cooccurrence"]["matrix"],
                    pal, (150, 150),
                )
                paint_donut_chart(cr, 400, 200, payload["source_details"]["chess"]["speeds"], "100", "games", pal, (300, 60))
                paint_horizontal_bars(
                    cr, 440, 220,
                    [{"label": b["title"], "value": b["minutes"], "detail": "book"} for b in payload["source_details"]["readest"]["top_books"]],
                    "#7BA7E1", pal, " min", "Empty", (100, 20),
                )
                paint_dual_monthly_chart(cr, 440, 220, payload["source_details"]["super_productivity"]["monthly_dual"], "#999FE7", pal, (120, 80))
                paint_sync_icon(cr, 20, 20, 135.0, pal["ink"])
                surf.flush()
                self.assertTrue(any(surf.get_data()))

        for theme in VALID_THEMES:
            pal = theme_palette(theme)
            self.assertEqual(pal["light"], is_light_theme(theme))
            self.assertEqual(len(pal["bg"]), 3)
            self.assertEqual(len(pal["accent"]), 3)
        self.assertEqual(theme_palette("seamless_dark")["bg"], (0.0, 0.0, 0.0))
        self.assertEqual(theme_palette("seamless_light")["bg"], (1.0, 1.0, 1.0))

    def test_dashboard_preferences_resolve_all_themes_without_cairo(self):
        moment = datetime(2026, 11, 27, 10, 0, tzinfo=timezone.utc)
        spices = self.paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
        spices.parent.mkdir(parents=True, exist_ok=True)
        for tid in VALID_THEMES:
            spices.write_text(json.dumps({"theme": {"value": tid}}), encoding="utf-8")
            dash = compute_dashboard_analytics(self.db, self.paths, self.cfg, year=2026, demo=True, moment=moment)
            self.assertEqual(dash["preferences"]["raw_theme"], tid)
            self.assertEqual(dash["preferences"]["theme"], "light" if is_light_theme(tid) else "dark")
        self.assertEqual(theme_bg_rgb("seamless_dark"), (0.0, 0.0, 0.0))
        self.assertEqual(theme_bg_rgb("seamless_light"), (1.0, 1.0, 1.0))

    def test_stats_window_year_floor_controls(self):
        win = StatsWindow(None, self.paths, year=2020, demo=True)
        self.addCleanup(win.destroy)
        self.assertEqual(win.data["selected_year"], 2023)
        self.assertEqual(win.year_btn.get_label(), "2023")
        self.assertFalse(win.prev_btn.get_sensitive())
        self.assertTrue(win.next_btn.get_sensitive())

        win._step_year(-1)
        self.assertEqual(win.data["selected_year"], 2023)

        win._set_year(0)
        self.assertEqual(win.data["selected_year"], win.data["current_year"])
        self.assertTrue(win.prev_btn.get_sensitive())
        self.assertFalse(win.next_btn.get_sensitive())

    def test_stats_window_headless_without_gtk(self):
        from unittest.mock import patch
        import lifeprint.stats_ui as stats_ui_mod

        with patch.object(stats_ui_mod, "Gtk", None):
            win = StatsWindow(None, self.paths, year=2020, demo=True)
            self.addCleanup(win.destroy)
            self.assertFalse(win._has_display)
            self.assertEqual(win.data["selected_year"], 2023)
            win._step_year(1)
            self.assertEqual(win.data["selected_year"], 2024)

    def test_safe_comparison_zero_baseline_and_neutrality(self):
        # Previous == 0 and Current > 0 must NEVER fabricate +100% growth
        c_from_zero = safe_comparison(42, 0)
        self.assertEqual(c_from_zero["status"], "new_from_zero")
        self.assertIsNone(c_from_zero["delta_pct"])
        self.assertEqual(c_from_zero["delta"], 42)
        self.assertIn("from 0", c_from_zero["formatted"])

        c_both_zero = safe_comparison(0, 0)
        self.assertEqual(c_both_zero["status"], "unchanged")
        self.assertEqual(c_both_zero["delta_pct"], 0.0)

        c_unavail = safe_comparison(100, None)
        self.assertEqual(c_unavail["status"], "unavailable")
        self.assertIsNone(c_unavail["delta_pct"])

        c_std = safe_comparison(150, 100)
        self.assertEqual(c_std["status"], "compared")
        self.assertEqual(c_std["delta_pct"], 50.0)

    def test_inline_peak_hour_excludes_daily_counts_and_respects_local_dates(self):
        from lifeprint.analytics_engine.sources import peak_hour
        self.ingest("chess", [Event("game", at=datetime(2026, 3, 1, 19, 10, tzinfo=timezone.utc))])
        self.ingest("github", [Event("gh", at=datetime(2026, 3, 2, 0, 0, tzinfo=timezone.utc), count=20)])
        zone = config.get_zone(self.cfg["timezone"])
        day = "2026-03-02"
        self.assertEqual(peak_hour(self.db, zone, day, day, ["chess", "github"]), {"hour": 2, "events": 1})
        self.assertIsNone(peak_hour(self.db, zone, day, day, ["github"])["hour"])
        self.assertIsNone(peak_hour(self.db, zone, "2026-03-01", "2026-03-01", ["chess"])["hour"])

    def test_dashboard_date_filters_duration_integrity_and_hourly_strictness(self):
        # Populate multi-source events across 40 days ending 2026-03-15
        chess_evs = [
            Event(f"cg-{i}", at=datetime(2026, 3, 1 + (i % 15), 13, 20, tzinfo=timezone.utc),
                  title="P1 - P2", meta={"speed": "rapid", "provider": "Chess.com"})
            for i in range(18)
        ]
        anki_evs = [
            Event(f"ak-{i}", at=datetime(2026, 3, 1 + i, 2, 10, tzinfo=timezone.utc),
                  meta={"deck": "Systems", "card_id": 100 + i, "review_type": "review", "rating": "good", "elapsed_ms": 120_000})
            for i in range(12)
        ]
        # GitHub has occurred_at_utc at midnight UTC (daily repository summary, NOT intra-day clock time!)
        gh_evs = [
            Event(f"repo:2026-03-{1 + i:02d}", at=datetime(2026, 3, 1 + i, 0, 0, tzinfo=timezone.utc),
                  count=3 + (i % 4), title="user/repo", meta={"repository": "user/repo", "private": False})
            for i in range(10)
        ]
        jour_evs = [
            Event(f"day:2026-03-{1 + i:02d}", day=f"2026-03-{1 + i:02d}", count=250 + i * 40,
                  kind="summary", title="Journal Insights")
            for i in range(12)
        ]
        sp_evs = [
            Event(f"day:2026-03-{1 + i:02d}", day=f"2026-03-{1 + i:02d}", count=60 + i * 5,
                  kind="summary", title="Tracked work", meta={"task_count": 2 + (i % 3)})
            for i in range(12)
        ]
        read_evs = [
            Event(f"2026-03-{1 + i:02d}:bk1", day=f"2026-03-{1 + i:02d}", count=30,
                  kind="event", title="Clean Architecture", meta={"book": "bk1", "seconds": 1800})
            for i in range(8)
        ]
        self.ingest("chess", chess_evs)
        self.ingest("anki", anki_evs)
        self.ingest("github", gh_evs)
        self.ingest("journal", jour_evs)
        self.ingest("super_productivity", sp_evs)
        self.ingest("readest", read_evs)

        moment = datetime(2026, 3, 15, 10, 0, tzinfo=timezone.utc)

        # 1. Test presets: 7d, 30d, 90d, 1y, all, custom (with inverted dates auto-normalized)
        for preset, expected_days in (("7d", 7), ("30d", 30), ("90d", 90), ("1y", 365)):
            d_res = compute_dashboard_analytics(self.db, self.paths, self.cfg, preset=preset, moment=moment)
            self.assertEqual(d_res["window"]["days"], expected_days)
            summary = d_res["overview"]["summary"]
            self.assertEqual(summary["days"], expected_days)
            self.assertEqual(len(summary["recent"]), 30)
            self.assertEqual(len(d_res["overview"]["contribution"]["cells"]), 365)
            self.assertEqual(summary["active"], sum(summary["weekdays"]))
            self.assertLessEqual(summary["current"], summary["best"])
            self.assertIsNotNone(d_res["window"]["prev_start"])

        all_res = compute_dashboard_analytics(self.db, self.paths, self.cfg, preset="all", moment=moment)
        self.assertEqual(all_res["window"]["start"], "2026-03-01")
        self.assertIsNone(all_res["window"]["prev_start"])

        cust_res = compute_dashboard_analytics(
            self.db, self.paths, self.cfg,
            preset="custom", start_date="2026-03-12", end_date="2026-03-05", moment=moment
        )
        self.assertEqual(cust_res["window"]["start"], "2026-03-05")
        self.assertEqual(cust_res["window"]["end"], "2026-03-12")
        self.assertEqual(cust_res["window"]["days"], 8)

        # 2. Time Distribution includes ONLY Super Productivity, Anki timed, and Readest (NEVER Journal, Chess, GitHub)
        p30 = compute_dashboard_analytics(self.db, self.paths, self.cfg, preset="30d", moment=moment)
        td = p30["breakdown"]["time_distribution"]
        td_sources = {e["source"] for e in td["entries"]}
        self.assertEqual(td_sources, {"super_productivity", "anki", "readest"})
        self.assertGreater(td["overlap_days"], 0)

        # Filtering only non-duration sources (chess, journal) produces zero duration sources
        non_dur = compute_dashboard_analytics(
            self.db, self.paths, self.cfg, preset="30d", sources=["chess", "journal"], moment=moment
        )
        self.assertFalse(non_dur["breakdown"]["time_distribution"]["has_duration_sources"])

        # 3. Hourly Heatmap strictness: GitHub, Journal, Readest, Super Productivity have supports_hourly=False
        h_srcs = p30["patterns"]["hourly_sources"]
        for non_ts in ("github", "journal", "readest", "super_productivity"):
            self.assertFalse(h_srcs[non_ts]["supports_hourly"])
            self.assertEqual(sum(h_srcs[non_ts]["hourly"]), 0)
        for yes_ts in ("chess", "anki", "all_timestamped"):
            self.assertTrue(h_srcs[yes_ts]["supports_hourly"])
            self.assertGreater(sum(h_srcs[yes_ts]["hourly"]), 0)

        # 4. Variability, Correlations, Overlap, Personal Records, XP, and Day Inspector
        self.assertTrue(p30["patterns"]["variability"]["journal_words"]["sufficient"])
        self.assertTrue(p30["cross_activity"]["correlations"]["sufficient"])
        self.assertGreater(len(p30["records"]["all_time"]), 0)
        self.assertGreater(p30["xp"]["period_xp"], 0)

        day_info = inspect_day(self.db, self.paths, self.cfg, "2026-03-02", moment=moment)
        self.assertEqual(day_info["date"], "2026-03-02")
        self.assertGreaterEqual(day_info["active_sources_count"], 5)
        self.assertGreater(day_info["xp_earned"], 0)

    def test_correlation_edge_cases_ties_and_zero_variance(self):
        # Constant vector has zero variance -> None
        self.assertIsNone(pearson_r([5, 5, 5, 5, 5, 5, 5], [1, 2, 3, 4, 5, 6, 7]))
        self.assertIsNone(spearman_rho([5, 5, 5, 5, 5, 5, 5], [1, 2, 3, 4, 5, 6, 7]))
        # Sample size < 7 -> None
        self.assertIsNone(pearson_r([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]))
        # Monotonic non-linear sequence -> Spearman == 1.0
        xs = [1, 2, 3, 4, 5, 6, 7, 8]
        ys = [1, 8, 27, 64, 125, 216, 343, 512]
        self.assertEqual(spearman_rho(xs, ys), 1.0)
        self.assertGreater(pearson_r(xs, ys), 0.9)

    def test_local_http_server_security_and_endpoints(self):
        import socket
        import urllib.error
        import urllib.request

        # Some build sandboxes deny all IPv4 sockets. Only skip a denied platform operation.
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(("127.0.0.1", 0))
        except PermissionError:
            self.skipTest("This environment denies loopback sockets.")

        srv = StatsLocalServer(self.paths, forced_demo=True).start()
        self.addCleanup(srv.stop)

        # Without session token -> 403 Forbidden
        with self.assertRaises(urllib.error.HTTPError) as ctx403:
            urllib.request.urlopen(f"http://127.0.0.1:{srv.port}/api/dashboard", timeout=5)
        self.assertEqual(ctx403.exception.code, 403)

        # Path traversal attempt -> 404 Not Found
        with self.assertRaises(urllib.error.HTTPError) as ctx404:
            urllib.request.urlopen(f"{srv.base_url}/../database.py", timeout=5)
        self.assertEqual(ctx404.exception.code, 404)

        # Valid dashboard JSON & index.html
        with urllib.request.urlopen(f"{srv.base_url}/index.html", timeout=5) as r_html:
            html = r_html.read().decode("utf-8")
            self.assertIn("Last 30 days", html)
            self.assertIn("echarts.bundle.min.js", html)

        with urllib.request.urlopen(f"{srv.base_url}/api/dashboard?preset=90d", timeout=5) as r_api:
            payload = json.loads(r_api.read().decode("utf-8"))
            self.assertEqual(payload["schema_version"], 2)
            self.assertEqual(payload["window"]["preset"], "90d")
            self.assertTrue(payload["demo"])

        with urllib.request.urlopen(f"{srv.base_url}/api/day?date=2026-02-10", timeout=5) as r_day:
            day_payload = json.loads(r_day.read().decode("utf-8"))
            self.assertEqual(day_payload["date"], "2026-02-10")

        with urllib.request.urlopen(f"{srv.base_url}/api/dashboard?preset=90d&tab=tasks", timeout=5) as r_tab:
            tab_payload = json.loads(r_tab.read().decode("utf-8"))
            self.assertEqual(tab_payload["active_tab"], "tasks")
            self.assertNotIn("schedule_analytics", tab_payload)
            self.assertIn("tasks_analytics", tab_payload)
            self.assertNotIn("habits_analytics", tab_payload)

    def test_schedule_tasks_habits_analytics_demo_and_live(self):
        moment = datetime(2026, 7, 15, 12, 0, tzinfo=timezone.utc)
        with connect(self.paths.db) as db:
            demo_dash = compute_dashboard_analytics(
                db, self.paths, self.cfg, preset="30d", tab="schedule", demo=True, moment=moment
            )
        self.assertEqual(demo_dash["active_tab"], "schedule")
        self.assertTrue(demo_dash["schedule_analytics"]["has_data"])
        self.assertTrue(demo_dash["tasks_analytics"]["has_data"])
        self.assertTrue(demo_dash["habits_analytics"]["has_data"])
        self.assertGreaterEqual(len(demo_dash["schedule_analytics"]["kpis"]), 4)
        self.assertGreaterEqual(len(demo_dash["tasks_analytics"]["kpis"]), 4)
        self.assertGreaterEqual(len(demo_dash["habits_analytics"]["kpis"]), 4)

        # Populate live SQLite calendar, tasks (including subtask), and habits rows
        done_ms = int(datetime(2026, 7, 14, 15, 0, tzinfo=timezone.utc).timestamp() * 1000)
        created_ms = int(datetime(2026, 7, 10, 9, 0, tzinfo=timezone.utc).timestamp() * 1000)
        with connect(self.paths.db) as db:
            db.execute(
                "INSERT INTO calendar_sources(id,name,color,backend,account,enabled,updated_at) VALUES (?,?,?,?,?,?,?)",
                ("work", "Work", "#7BA7E1", "gcal", "me@example.com", 1, moment.isoformat()),
            )
            db.execute(
                "INSERT INTO calendar_sources(id,name,color,backend,account,enabled,updated_at) VALUES (?,?,?,?,?,?,?)",
                ("birthdays", "Birthdays", "#FFBE6F", "gcal", "me@example.com", 1, moment.isoformat()),
            )
            db.execute(
                """INSERT INTO calendar_events(id,calendar_id,summary,start_utc,end_utc,start_date,end_date,start_time,end_time,all_day,location,url,description,meta_json)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    "ev1", "work", "Deep Work", "2026-07-14T09:00:00+00:00", "2026-07-14T11:00:00+00:00",
                    "2026-07-14", "2026-07-14", "09:00", "11:00", 0, "", "", "", '{"recurrence": "Weekly"}',
                ),
            )
            db.execute(
                """INSERT INTO calendar_events(id,calendar_id,summary,start_utc,end_utc,start_date,end_date,start_time,end_time,all_day,location,url,description,meta_json)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    "ev2", "birthdays", "Friend Birthday", "2026-07-15T00:00:00+00:00", "2026-07-15T23:59:59+00:00",
                    "2026-07-15", "2026-07-15", "", "", 1, "", "", "", "{}",
                ),
            )
            db.execute(
                "INSERT INTO sp_projects(id,title,color,task_order_json,is_archived,updated_at) VALUES (?,?,?,?,?,?)",
                ("p_work", "Engineering", "#2563EB", "[]", 0, moment.isoformat()),
            )
            db.execute(
                """INSERT INTO sp_tasks(id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("t_done", "Ship analytics", "p_work", "", "2026-07-14", "", 1, done_ms, 5400_000, 3600_000, "[]", 0, created_ms, done_ms),
            )
            db.execute("INSERT INTO sp_task_work VALUES (?,?,?,?)",
                       ("t_done", "2026-07-12", 5400_000, "p_work"))
            # Subtask should not double-count into root task totals
            db.execute(
                """INSERT INTO sp_tasks(id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("t_sub", "Subtask item", "p_work", "t_done", "", "", 1, done_ms, 1800_000, 0, "[]", 1, created_ms, done_ms),
            )
            db.execute(
                """INSERT INTO sp_tasks(id,title,project_id,parent_id,due_day,notes,is_done,done_on,time_spent,time_estimate,tag_ids_json,sort_order,created,modified)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                ("t_over", "Overdue report", "p_work", "", "2026-07-10", "", 0, None, 0, 1800_000, "[]", 2, created_ms, created_ms),
            )
            db.execute(
                "INSERT INTO sp_habits(id,title,type,is_enabled,is_on,is_track_streaks,streak_min_value,sort_order,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                ("h_read", "Reading", "ClickCounter", 1, 0, 1, 1, 0, moment.isoformat()),
            )
            db.execute(
                "INSERT INTO sp_habits(id,title,type,is_enabled,is_on,is_track_streaks,streak_min_value,sort_order,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                ("h_stand", "Standing Desk", "StopWatch", 0, 0, 1, 1800_000, 1, moment.isoformat()),
            )
            db.execute("INSERT INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)", ("h_read", "2026-07-14", 1))
            db.execute("INSERT INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)", ("h_read", "2026-07-15", 1))
            db.execute("INSERT INTO sp_habit_days(habit_id,day,value) VALUES (?,?,?)", ("h_stand", "2026-07-15", 2400_000))

        # Write hidden calendar preference to verify default calendar exclusion
        spices = self.paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
        spices.parent.mkdir(parents=True, exist_ok=True)
        spices.write_text(json.dumps({"gcal-hidden-calendars": {"value": "birthdays"}}), encoding="utf-8")

        with connect(self.paths.db) as db:
            live = compute_dashboard_analytics(
                db, self.paths, self.cfg, preset="30d", tab="habits", demo=False, moment=moment
            )
            all_cals = compute_dashboard_analytics(
                db, self.paths, self.cfg, preset="30d", calendars="work,birthdays", demo=False, moment=moment
            )
            inc_inact = compute_dashboard_analytics(
                db, self.paths, self.cfg, preset="30d", include_inactive_habits=True, demo=False, moment=moment
            )

        sched = live["schedule_analytics"]
        self.assertEqual(sched["selected_calendars"], ["work"])
        self.assertEqual(sched["kpis"][0]["value"], 1)
        self.assertEqual(sched["kpis"][1]["value"], 120.0)
        self.assertEqual(all_cals["schedule_analytics"]["kpis"][0]["value"], 2)

        tk = live["tasks_analytics"]
        self.assertEqual(tk["kpis"][0]["value"], 1)  # 1 completed root task (subtask not counted)
        self.assertEqual(tk["kpis"][1]["value"], 90.0)
        focus = dict(zip(tk["daily_series"]["dates"], tk["daily_series"]["focus_minutes"]))
        self.assertEqual(focus["2026-07-12"], 90.0)
        self.assertIsNone(focus["2026-07-14"])
        self.assertEqual(tk["kpis"][2]["value"], 1)  # 1 open overdue root task
        self.assertEqual(tk["subtask_count"], 1)

        hb = live["habits_analytics"]
        self.assertEqual(len(hb["habits_breakdown"]), 1)
        self.assertEqual(hb["habits_breakdown"][0]["current_streak"], 2)
        self.assertIn("weekly_series", hb)
        self.assertIn("per_habit_rolling", hb)
        self.assertIn("matrix_series", hb)
        self.assertEqual(hb["matrix_series"]["habit_ids"], ["h_read"])
        self.assertEqual(len(inc_inact["habits_analytics"]["habits_breakdown"]), 2)
        stand_row = [h for h in inc_inact["habits_analytics"]["habits_breakdown"] if h["id"] == "h_stand"][0]
        self.assertEqual(stand_row["goal_formatted"], "30m")
        self.assertEqual(stand_row["today_formatted"], "40m")

    def test_stats_http_habit_mutations_and_demo_isolation(self):
        import socket
        import urllib.error
        import urllib.request
        from lifeprint.stats_ui import StatsLocalServer

        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(("127.0.0.1", 0))
        except PermissionError:
            self.skipTest("This environment denies loopback sockets.")

        # Demo server rejects POST /api/habit cleanly
        demo_srv = StatsLocalServer(self.paths, forced_demo=True).start()
        self.addCleanup(demo_srv.stop)
        req_demo = urllib.request.Request(
            f"{demo_srv.base_url}/api/habit",
            data=json.dumps({"action": "add", "title": "Nope"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as ctx403:
            urllib.request.urlopen(req_demo, timeout=5)
        self.assertEqual(ctx403.exception.code, 403)

        # Live server persists habit creation and toggle cleanly
        live_srv = StatsLocalServer(self.paths, forced_demo=False).start()
        self.addCleanup(live_srv.stop)
        targets = {"readest": {"target": 30, "direction": "min"}}
        def save(server, obj):
            with urllib.request.urlopen(server.base_url + "/api/goals", data=json.dumps(obj).encode(), timeout=5) as response:
                return json.load(response)
        with self.assertRaises(urllib.error.HTTPError) as forbidden:
            save(demo_srv, targets)
        self.assertEqual(forbidden.exception.code, 403)
        self.assertTrue(save(live_srv, targets)["saved"])
        with urllib.request.urlopen(live_srv.base_url + "/api/dashboard?tab=review", timeout=5) as response:
            metrics = json.load(response)["weekly_review"]["goals"]["metrics"]
            self.assertEqual(next(m["goal"] for m in metrics if m["source"] == "readest"), targets["readest"])
        req_add = urllib.request.Request(
            f"{live_srv.base_url}/api/habit",
            data=json.dumps({"action": "add", "title": "Morning Mobility", "type": "ClickCounter", "goal": 1}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_add, timeout=5) as r_add:
            add_out = json.loads(r_add.read().decode("utf-8"))
        self.assertTrue(add_out["ok"])
        hid = add_out["habit_id"]

        req_tog = urllib.request.Request(
            f"{live_srv.base_url}/api/habit",
            data=json.dumps({"action": "toggle", "habit_id": hid}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_tog, timeout=5) as r_tog:
            tog_out = json.loads(r_tog.read().decode("utf-8"))
        self.assertTrue(tog_out["done"])

        with urllib.request.urlopen(f"{live_srv.base_url}/api/dashboard?preset=30d&tab=habits", timeout=5) as r_dash:
            dash_out = json.loads(r_dash.read().decode("utf-8"))
        hb_rows = {h["id"]: h for h in dash_out["habits_analytics"]["habits_breakdown"]}
        self.assertIn(hid, hb_rows)
        self.assertTrue(hb_rows[hid]["today_done"])

    def test_stats_window_tab_and_all_themes_css_parity(self):
        from lifeprint.config import VALID_THEMES, is_light_theme
        from lifeprint.stats_ui import StatsWindow

        win = StatsWindow(None, self.paths, preset="30d", demo=True, tab="tasks")
        self.assertEqual(win.requested_tab, "tasks")
        win_bad = StatsWindow(None, self.paths, preset="30d", demo=True, tab="nonexistent")
        self.assertEqual(win_bad.requested_tab, "heatmaps")

        tokens_css = (Path(__file__).resolve().parents[1] / "lifeprint" / "ui" / "styles" / "tokens.css").read_text(encoding="utf-8")
        for tid in VALID_THEMES:
            self.assertIn(f'[data-style="{tid}"]', tokens_css)
            # Every theme block must define crisp accessible active colors and primary/muted inks
            self.assertIn("--active-bg", tokens_css)
            self.assertIn("--active-fg", tokens_css)

        idx_html = (Path(__file__).resolve().parents[1] / "lifeprint" / "ui" / "index.html").read_text(encoding="utf-8")
        for marker in (
            'data-domain="heatmaps"',
            'data-domain="tasks"',
            'data-domain="habits"',
            "tab-tasks.js",
            "tab-habits.js",
        ):
            self.assertIn(marker, idx_html)
        self.assertNotIn('data-domain="schedule"', idx_html)
        self.assertNotIn("tab-schedule.js", idx_html)
        self.assertTrue(is_light_theme("clay"))
        self.assertFalse(is_light_theme("seamless_dark"))
