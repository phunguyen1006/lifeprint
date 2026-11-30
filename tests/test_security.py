import http.client
import io
import json
import os
import stat
from unittest.mock import MagicMock, patch

from lifeprint import inputs, stats_ui
from lifeprint.__main__ import main
from lifeprint.adapters import anki_auth
from lifeprint.adapters.common import SyncError, Transport
from lifeprint.config import configure, read_config, validate
from lifeprint.database import Event, backup, effective
from lifeprint.files import export_file, import_file
from lifeprint.service import initialize, run_source
from test_core import Store


class PrivacyTests(Store):
    def http(self, server, path, *, method="GET", headers=None, body=b""):
        # Exercise the standard HTTP request parser and the production handler without a listener.
        request = MagicMock()
        host = f"127.0.0.1:{server.port}"
        fields = {"Host": host, "Content-Length": str(len(body)), **(headers or {})}
        wire = [f"{method} {path} HTTP/1.0", *(f"{k}: {v}" for k, v in fields.items()), "", ""]
        request.makefile.return_value = io.BytesIO("\r\n".join(wire).encode() + body)
        output = io.BytesIO()
        request.sendall.side_effect = output.write
        server._make_handler()(request, (host, 1), server._httpd)
        response_socket = MagicMock()
        response_socket.makefile.return_value = io.BytesIO(output.getvalue())
        with http.client.HTTPResponse(response_socket) as response:
            response.begin()
            return response.status, response.headers, response.read()

    def http_server(self):
        with patch.object(stats_ui, "ThreadingHTTPServer") as listener:
            listener.return_value.server_address = ("127.0.0.1", 12345)
            return stats_ui.StatsLocalServer(self.paths)

    def test_demo_transition_isolates_dashboard_details_and_sync(self):
        server = self.http_server()
        prefix = "/" + server.token
        day = "2024-02-29"
        self.ingest("readest", [Event("one", day=day, title="Live reading fixture")])
        status, _, body = self.http(server, prefix + "/api/day?date=" + day)
        self.assertEqual(status, 200)
        self.assertIn(b"Live reading fixture", body)
        settings = self.paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
        settings.parent.mkdir(parents=True)
        settings.write_text(json.dumps({"demo": {"value": True}}))
        with patch.object(stats_ui, "connect", side_effect=AssertionError("Demo opened the live database")):
            for route in ("/api/dashboard?preset=7d", "/api/day?date=" + day):
                status, headers, body = self.http(server, prefix + route)
                self.assertEqual(status, 200)
                self.assertTrue(json.loads(body)["demo"])
                self.assertNotIn(b"Live reading fixture", body)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertEqual(headers["Referrer-Policy"], "no-referrer")
            self.assertEqual(self.http(server, prefix + "/api/sync", method="POST")[0], 403)
        self.assertEqual(list(self.paths.requests.iterdir()), [])
        settings.write_text(json.dumps({"demo": {"value": False}}))
        self.assertIn(b"Live reading fixture", self.http(server, prefix + "/api/day?date=" + day)[2])
        with patch.object(server, "_effective_demo", side_effect=[False, True]):
            status, _, body = self.http(server, prefix + "/api/day?date=" + day)
            self.assertEqual(status, 409)
            self.assertNotIn(b"Live reading fixture", body)

    def test_http_session_boundaries_and_request_length(self):
        server = self.http_server()
        route = "/" + server.token + "/api/sync"
        self.assertEqual(self.http(server, "/api/sync", method="POST")[0], 403)
        for headers, status in (({"Host": "example.invalid"}, 403), ({"Origin": "https://example.invalid"}, 403),
                                ({"Content-Length": "unknown"}, 400), ({"Content-Length": "8193"}, 413)):
            self.assertEqual(self.http(server, route, method="POST", headers=headers)[0], status)
        self.assertEqual(list(self.paths.requests.iterdir()), [])
        self.assertEqual(self.http(server, route, method="POST")[0], 200)
        self.assertEqual(len(list(self.paths.requests.iterdir())), 1)
        status, headers, _ = self.http(server, "/" + server.token + "/index.html\0.js")
        self.assertEqual(status, 404)
        self.assertIn("default-src 'self'", headers["Content-Security-Policy"])
        self.assertIn("form-action 'none'", headers["Content-Security-Policy"])
        open_route = "/" + server.token + "/api/open-url"
        for body in (
            b'["https://github.com/a/b"]',
            b'{"url": 123}',
            b'{"url": "https://github.com/a/b\\n"}',
            b'{"url": "https://example.invalid/"}',
        ):
            self.assertEqual(self.http(server, open_route, method="POST", body=body)[0], 400)
        self.assertEqual(
            self.http(server, open_route, method="POST", body=b'{"url": "https://github.com/phunguyen1006/lifeprint"}')[0],
            200,
        )

    def test_private_file_permissions_for_exports_and_backups(self):
        self.ingest("github", [Event("one", day="2024-02-29", title="Commit")])
        previous_umask = os.umask(0o022)
        self.addCleanup(os.umask, previous_umask)
        exported = self.paths.data / "export.json"
        backed_up = self.paths.data / "backup.sqlite3"
        export_file(self.db, exported, "json")
        backup(self.db, backed_up)
        self.assertEqual(stat.S_IMODE(exported.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(backed_up.stat().st_mode), 0o600)

    def test_cli_demo_runs_with_no_activity_database(self):
        with patch("lifeprint.__main__.Paths.current", return_value=self.paths), \
                patch("lifeprint.__main__.connect", side_effect=AssertionError("Demo opened the database")):
            self.assertTrue(main(["analytics", "--demo"])["demo"])
            self.assertTrue(main(["analytics", "--dashboard", "--demo"])["demo"])

    def test_export_switches_accounts_and_respects_daily_precedence(self):
        day = "2024-02-29"
        self.ingest("github", [Event("a", day=day, title="First account")], "github:first")
        self.ingest("github", [Event("imported", day=day, title="Shadowed import"),
                              Event("other", day="2024-03-01", title="Imported day")], "import:github")
        self.ingest("github", [Event("b", day=day, title="Second account"),
                              Event("sum", day=day, kind="summary", title="Shadowed summary")], "github:second")
        self.ingest("github", [Event("c", day="2025-01-01", title="Another year")], "github:first")
        configure(self.paths, {"github-user": "second"})
        with patch("lifeprint.__main__.Paths.current", return_value=self.paths):
            for all_history in (False, True):
                out = self.paths.data / f"export-{all_history}.json"
                args = ["export", "json", str(out), "--source", "github", "--year", "2024"]
                main(args + (["--all-history"] if all_history else []))
                obj = json.loads(out.read_bytes())
                titles = {event["title"] for event in obj["events"]}
                expected = {"Second account", "Imported day"}
                if all_history:
                    expected.update({"First account", "Shadowed import", "Shadowed summary"})
                self.assertEqual(titles, expected)
                self.assertEqual([row["count"] for row in obj["activities"]], [1, 1])

    def test_config_change_during_sync_preserves_new_scope(self):
        cfg = {**self.cfg, "github-user": "first"}
        initialize(self.db, cfg)

        def changed(_cfg, history, add):
            add(Event("one", day="2024-02-29"))
            initialize(self.db, {**cfg, "github-user": "second"})
            return "github:first", {}, "Fixture"

        self.assertFalse(run_source(self.db, self.paths, cfg, "github", adapter=changed))
        self.assertEqual(effective(self.db, "github"), {})
        self.assertEqual(self.db.execute("SELECT stream FROM source_config WHERE source='github'").fetchone()[0],
                         "github:second")


class InputTests(Store):
    def test_import_limits_preserve_existing_records(self):
        self.ingest("anki", [Event("existing", day="2024-01-01")])
        sample = self.paths.data / "sample.csv"
        sample.write_text("date,count\n2024-02-29,2\n2024-03-01,3\n")
        for limit, value in (("MAX_IMPORT_BYTES", sample.stat().st_size - 1), ("MAX_IMPORT_ROWS", 1),
                             ("MAX_CSV_LINE_BYTES", 10)):
            with self.subTest(limit=limit), patch("lifeprint.files." + limit, value), self.assertRaises(ValueError):
                import_file(self.db, self.cfg, sample, "anki")
        self.assertEqual(effective(self.db, "anki"), {"2024-01-01": 1})
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM import_history").fetchone()[0], 0)
        with patch("lifeprint.files.MAX_IMPORT_BYTES", sample.stat().st_size):
            self.assertEqual(import_file(self.db, self.cfg, sample, "anki")["inserted"], 2)

    def test_json_limits_respect_quoted_text_before_decoding(self):
        text = '"quoted" [[[[, curly braces {}, backslash ' + chr(92)
        with patch.object(inputs, "MAX_JSON_DEPTH", 2), patch.object(inputs, "MAX_JSON_TOKENS", 6):
            self.assertEqual(inputs.decode_json(json.dumps({"text": text}).encode()), {"text": text})
            with patch.object(inputs.json, "loads", side_effect=AssertionError("Decoded an oversized structure")):
                for raw in (b'[[[0]]]', b'[0,1,2,3,4,5,6]'):
                    with self.assertRaises(ValueError):
                        inputs.decode_json(raw)

    def test_config_and_chess_snapshot_reject_unsafe_inputs(self):
        with self.assertRaises(ValueError):
            validate({**self.cfg, "local-repos": "relative/repo"})
        configure(self.paths, {"anki-rollover": 2})
        fifo = self.paths.data / "pipe.json"
        os.mkfifo(fifo)
        self.paths.settings.unlink()
        self.paths.settings.symlink_to(fifo)
        with self.assertRaises(ValueError):
            read_config(self.paths)
        with self.assertLogs(level="WARNING"):
            self.assertEqual(read_config(self.paths, recover=True)["anki-rollover"], 2)
        bad_chess = self.paths.data / "bad-chess.json"
        bad_chess.write_text('{"games": ["not-an-object"]}')
        with self.assertRaises(ValueError):
            import_file(self.db, self.cfg, bad_chess, "chess")

    def test_response_limits_apply_to_json_and_streamed_records(self):
        with patch("lifeprint.adapters.common.MAX_RESPONSE_BYTES", 8), \
                patch("lifeprint.adapters.common.MAX_RECORD_BYTES", 8):
            net = Transport()
            for method, data in (("json", b'{"count":123}'), ("ndjson", b'{"count":123}\n')):
                with patch.object(net, "open", return_value=io.BytesIO(data)), self.assertRaises(ValueError):
                    result = getattr(net, method)("https://example.invalid")
                    if method == "ndjson":
                        list(result)


class AnkiCredentialTests(Store):
    def test_connection_must_match_the_installed_executable_and_the_accepted_socket(self):
        root = self.paths.data / "proc"
        (root / "net").mkdir(parents=True)
        process = root / "123"
        (process / "fd").mkdir(parents=True)
        binary = self.paths.data / "anki"
        binary.touch()
        (process / "exe").symlink_to(binary)
        descriptor = process / "fd/5"
        descriptor.symlink_to("socket:[12345]")
        peer, local = ("127.0.0.1", 8765), ("127.0.0.1", 40000)
        (root / "net/tcp").write_text(
            f"0: {anki_auth.tcp_address(peer, False)} {anki_auth.tcp_address(local, False)} "
            f"01 0 0 0 {os.getuid()} 0 12345\n"
        )
        sock = MagicMock()
        sock.getpeername.return_value, sock.getsockname.return_value = peer, local
        info = binary.stat()
        with patch.object(anki_auth, "PROC", root), patch.object(anki_auth, "installed_binaries",
                                                               return_value={(info.st_dev, info.st_ino)}):
            credentials = anki_auth.AnkiCredentials()
            credentials.verify(sock)
            descriptor.unlink()
            with self.assertRaises(SyncError):
                credentials.verify(sock)
            descriptor.symlink_to("socket:[12345]")
            credentials.binaries = {(info.st_dev, info.st_ino + 1)}
            with self.assertRaises(SyncError):
                credentials.verify(sock)

    def test_credentials_are_loaded_after_verification_and_rechecked_per_request(self):
        with patch.object(anki_auth, "installed_binaries", return_value=set()):
            credentials = anki_auth.AnkiCredentials()
        with patch.object(anki_auth.http.client, "HTTPConnection") as connection, \
                patch.object(anki_auth.subprocess, "run") as lookup, patch.object(credentials, "verify") as verify:
            conn = connection.return_value
            conn.getresponse.return_value.status = 200
            lookup.return_value.returncode = 0
            lookup.return_value.stdout = "fixture-key\n"
            def verified(sock):
                conn.connect.assert_called()
                lookup.assert_not_called()
            verify.side_effect = verified
            with credentials.open("http://127.0.0.1:8765", {"action": "version"}, 5):
                pass
            request = conn.request.call_args.args
            self.assertEqual(json.loads(request[2])["key"], "fixture-key")
            self.assertNotIn("Authorization", request[3])
            verify.side_effect = None
            with credentials.open("http://127.0.0.1:8765/api/v1", {}, 5):
                pass
            self.assertEqual(conn.request.call_args.args[3]["Authorization"], "Bearer fixture-key")
            self.assertEqual(verify.call_count, 2)
            lookup.assert_called_once()
            conn.request.reset_mock()
            verify.side_effect = SyncError("authentication_required", "Unverified local application.")
            with self.assertRaises(SyncError), credentials.open("http://127.0.0.1:8765", {}, 5):
                pass
            with self.assertRaises(ValueError), credentials.open("https://example.invalid/", {}, 5):
                pass
            conn.request.assert_not_called()
            self.assertFalse(conn.auto_open)

            credentials.key = None
            lookup.return_value.stdout = "secret-with-üñîçødé\n"
            with self.assertRaises(SyncError), credentials.open("http://127.0.0.1:8765/api/v1", {}, 5):
                pass
            conn.request.assert_not_called()
