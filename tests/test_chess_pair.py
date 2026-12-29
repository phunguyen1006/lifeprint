"""Dual chess accounts, incremental reads, report selection and optional authentication."""
from datetime import datetime, timezone
import threading
from unittest.mock import patch, MagicMock

from test_core import Store
from test_adapters import FakeNet
from lifeprint import service, sp_credentials
from lifeprint.adapters import chess
from lifeprint.adapters.common import SyncError, Transport
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.database import cursor_for, detail, effective, effective_event_rows

DAY = "2025-01-15"
AT = datetime(2025, 1, 15, 12, tzinfo=timezone.utc)
BASE = chess.PUBLIC + "one/games/"
MONTH = BASE + "2025/01"


class ChessPair(Store):
    def setUp(self):
        super().setUp()
        self.cfg.update({"chess-provider": "both", "chesscom-user": "one", "lichess-user": "two"})
        service.initialize(self.db, self.cfg)
        self.game = dict(uuid="1234ABCD", end_time=int(AT.timestamp()), time_class="blitz",
                         white=dict(username="Other", result="checkmated"),
                         black=dict(username="One", result="win", rating=1300))
        self.li = dict(id="1234ABCD", status="mate", speed="blitz", winner="black",
                       lastMoveAt=int(AT.timestamp()*1000),
                       players=dict(white=dict(user=dict(name="Two"), rating=1540), black={}))
        self.net = FakeNet({BASE+"archives": {"archives": [MONTH]}, MONTH: {"games": [self.game]},
                            "stream": lambda: iter([self.li])})

    def sync(self):
        return service.run_source(self.db, self.paths, self.cfg, "chess", net=self.net)

    def report(self):
        return compute_dashboard_analytics(self.db, self.paths, self.cfg, tab="heatmaps", preset="7d",
                                           compact=True, details=True, moment=AT)["source_analytics"]["chess"]

    def test_concurrent_same_id_filter_and_report_totals(self):
        barrier = threading.Barrier(2, timeout=5)
        self.net.values[BASE+"archives"] = lambda _: (barrier.wait(), {"archives": [MONTH]})[1]
        self.net.values["stream"] = lambda: (barrier.wait(), iter([self.li]))[1]
        self.assertTrue(self.sync())
        self.assertTrue(self.sync())
        self.assertEqual(effective(self.db, "chess"), {DAY: 2})
        self.assertEqual(detail(self.db, "chess", DAY)["entries"], 2)
        self.assertEqual(len(list(effective_event_rows(self.db, "chess", DAY, DAY))), 2)
        modes = self.report()["modes"]
        self.assertEqual([(m["provider"], m["rating"], m["win_pct"]) for m in modes],
                         [("Chess.com", 1300, 100), ("Lichess", 1540, 0)])
        for provider, count in [("lichess", 1), ("chess.com", 1), ("all", 2)]:
            self.cfg["chess-filter"] = provider
            service.initialize(self.db, self.cfg)
            self.assertTrue(self.sync())
            self.assertEqual(self.report()["games_total"], count)
            self.assertTrue(cursor_for(self.db, "chess:lichess:two")["until"])
            self.assertTrue(cursor_for(self.db, "chess:chess.com:one")["closed"])

    def test_incomplete_provider_and_scope_change(self):
        def interrupted():
            yield self.li
            raise SyncError("disconnected", "Interrupted")
        self.net.values["stream"] = interrupted
        self.assertFalse(self.sync())
        self.assertEqual(effective(self.db, "chess"), {DAY: 1})
        self.assertFalse(cursor_for(self.db, "chess:lichess:two"))
        self.net.values["stream"] = lambda: iter([self.li])
        self.net.values[BASE+"archives"] = SyncError("disconnected", "Offline")
        self.assertFalse(self.sync())
        self.assertEqual(self.report()["games_total"], 2)
        self.cfg["lichess-user"] = "different"
        service.initialize(self.db, self.cfg)
        self.assertEqual(effective(self.db, "chess"), {DAY: 1})
        self.assertEqual(self.db.execute("SELECT count(*) FROM activity_events").fetchone()[0], 2)

    def test_unknown_results_and_unrated_games(self):
        self.li.update(id="9999ABCD", status="draw", winner=None, rated=False)
        self.game["black"].pop("result")
        self.assertTrue(self.sync())
        first, second = self.report()["modes"]
        self.assertIsNone(first["win_pct"])
        self.assertIsNone(second["rating"])
        self.assertEqual(second["draw"], 1)

    def test_keyring_and_http_scope(self):
        self.assertNotEqual(sp_credentials._attributes(self.paths, "lichess"), sp_credentials._attributes(self.paths))
        with patch("urllib.request.build_opener") as build:
            http = Transport(lichess_token="fixture")
            for url in ("https://lichess.org/api/games/user/two", "https://lichess.org.invalid/", BASE):
                with http.open(url):
                    pass
                req = build.return_value.open.call_args.args[0]
                self.assertEqual(req.get_header("Authorization"), "Bearer fixture" if url.startswith(chess.LICHESS+"/") else None)
                self.assertNotIn("Authorization", req.headers)
        with patch.object(sp_credentials, "_secret_tool", return_value=MagicMock(returncode=0, stdout="fixture")) as tool:
            sp_credentials.store(self.paths, "fixture", "lichess")
            self.assertTrue(tool.call_args.args[1][-1].startswith("lichess-"))
            sp_credentials.clear_lichess(self.paths)
            self.assertEqual(tool.call_args.args[0], "clear")
