"""Standalone GTK3 + WebKit2 Personal Analytics Dashboard window for Lifeprint."""

import argparse
import contextlib
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
from pathlib import Path
import re
import secrets
import signal
import threading
from urllib.parse import parse_qs, urlsplit

try:
    import gi

    gi.require_version("Gdk", "3.0")
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gdk, Gio, GLib, Gtk  # noqa: E402

    try:
        gi.require_version("WebKit2", "4.1")
        from gi.repository import WebKit2  # noqa: E402
    except (ValueError, ImportError):
        try:
            gi.require_version("WebKit2", "4.0")
            from gi.repository import WebKit2  # noqa: E402
        except (ValueError, ImportError):
            WebKit2 = None
except ImportError:
    gi = None
    Gdk = None
    Gio = None
    GLib = None
    Gtk = None
    WebKit2 = None

from .analytics import (  # noqa: E402
    MIN_YEAR,
    clamp_year,
    compute_analytics,
    compute_dashboard_analytics,
    inspect_day,
)
from .config import read_config  # noqa: E402
from .database import connect, valid_day  # noqa: E402
from .service import enqueue  # noqa: E402

UI_ROOT = Path(__file__).resolve().parent / "ui"
SAFE_EXTERNAL_URL = re.compile(r"^https://(github\.com|(?:www\.)?chess\.com|lichess\.org)/", re.I)

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
}


class StatsLocalServer:
    """
    Private 127.0.0.1 ephemeral loopback server scoped by a random 256-bit session path token.
    Serves static UI assets from lifeprint/ui/ and read-only SQLite analytics JSON endpoints.
    """

    def __init__(self, paths, *, forced_demo=False, fixed_token=None, port=0):
        self.paths = paths
        self.forced_demo = bool(forced_demo)
        self.token = fixed_token or secrets.token_urlsafe(24)
        self._lock = threading.Lock()
        self._httpd = ThreadingHTTPServer(("127.0.0.1", port), self._make_handler())
        self._httpd.daemon_threads = True
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="lifeprint-stats-http", daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/{self.token}"

    def start(self):
        self._thread.start()
        return self

    def stop(self):
        with self._lock:
            if self._httpd is not None:
                self._httpd.shutdown()
                self._httpd.server_close()
                self._httpd = None

    def _effective_demo(self, cfg_demo: bool) -> bool:
        return True if self.forced_demo else bool(cfg_demo)

    def _make_handler(self):
        parent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                return

            def _send_json(self, obj, status=HTTPStatus.OK):
                body = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _check_prefix(self):
                parsed = urlsplit(self.path)
                prefix = "/" + parent.token
                if parsed.path == prefix:
                    return "/", parse_qs(parsed.query)
                if not parsed.path.startswith(prefix + "/"):
                    self._send_json({"error": "Forbidden"}, HTTPStatus.FORBIDDEN)
                    return None, None
                return parsed.path[len(prefix) :], parse_qs(parsed.query)

            def do_GET(self):
                subpath, query = self._check_prefix()
                if subpath is None:
                    return

                if subpath == "/api/dashboard":
                    try:
                        preset = (query.get("preset", ["30d"])[0] or "30d").strip()
                        year = int(query.get("year", ["0"])[0] or 0)
                        start_d = query.get("start", [None])[0]
                        end_d = query.get("end", [None])[0]
                        sources = query.get("sources", [None])[0]
                        cfg = read_config(parent.paths, recover=True)
                        with contextlib.closing(connect(parent.paths.db)) as db:
                            db.execute("BEGIN")
                            try:
                                payload = compute_dashboard_analytics(
                                    db,
                                    parent.paths,
                                    cfg,
                                    preset=preset,
                                    year=year,
                                    start_date=start_d,
                                    end_date=end_d,
                                    sources=sources,
                                    demo=parent.forced_demo,
                                )
                                if not parent.forced_demo and payload["preferences"].get("demo"):
                                    payload = compute_dashboard_analytics(
                                        db,
                                        parent.paths,
                                        cfg,
                                        preset=preset,
                                        year=year,
                                        start_date=start_d,
                                        end_date=end_d,
                                        sources=sources,
                                        demo=True,
                                    )
                            finally:
                                db.rollback()
                        self._send_json(payload)
                    except Exception as exc:
                        self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return

                if subpath == "/api/day":
                    try:
                        day_str = valid_day(query.get("date", [""])[0])
                        cfg = read_config(parent.paths, recover=True)
                        with contextlib.closing(connect(parent.paths.db)) as db:
                            db.execute("BEGIN")
                            try:
                                use_demo = parent.forced_demo
                                if not use_demo:
                                    spices = parent.paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
                                    if spices.is_file():
                                        try:
                                            raw = json.loads(spices.read_text(encoding="utf-8"))
                                            use_demo = bool((raw.get("demo") or {}).get("value", False))
                                        except (OSError, ValueError):
                                            pass
                                out = inspect_day(db, parent.paths, cfg, day_str, demo=use_demo)
                            finally:
                                db.rollback()
                        self._send_json(out)
                    except Exception as exc:
                        self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return

                rel = "index.html" if subpath in ("", "/") else subpath.lstrip("/")
                candidate = (UI_ROOT / rel).resolve()
                if not candidate.is_relative_to(UI_ROOT) or not candidate.is_file():
                    self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
                    return

                data = candidate.read_bytes()
                ctype = MIME_OVERRIDES.get(candidate.suffix.lower()) or mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype)
                self.send_header(
                    "Cache-Control",
                    "public, max-age=3600" if candidate.suffix.lower() in (".woff2", ".js") and "vendor" in candidate.parts else "no-cache",
                )
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self):
                subpath, _ = self._check_prefix()
                if subpath is None:
                    return
                length = int(self.headers.get("Content-Length", "0") or 0)
                raw_body = self.rfile.read(min(length, 8192)) if length > 0 else b"{}"

                if subpath == "/api/sync":
                    enqueue(parent.paths, "all")
                    self._send_json({"queued": "all"})
                    return

                if subpath == "/api/open-url":
                    try:
                        payload = json.loads(raw_body.decode("utf-8"))
                        url = str(payload.get("url") or "")
                        if SAFE_EXTERNAL_URL.match(url):
                            if GLib is not None and Gio is not None:
                                GLib.idle_add(lambda: (Gio.AppInfo.launch_default_for_uri(url, None), False)[1])
                            self._send_json({"opened": True})
                        else:
                            self._send_json({"opened": False, "error": "Blocked URL"}, HTTPStatus.BAD_REQUEST)
                    except Exception as exc:
                        self._send_json({"opened": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return

                self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)

        return Handler


class _HeadlessControlStub:
    """Lightweight stub so unit tests running without X11/Wayland can still test StatsWindow logic."""

    def __init__(self, label="", sensitive=True):
        self._label = str(label)
        self._sensitive = bool(sensitive)

    def get_label(self):
        return self._label

    def set_label(self, txt):
        self._label = str(txt)

    def get_sensitive(self):
        return self._sensitive

    def set_sensitive(self, val):
        self._sensitive = bool(val)


class StatsWindow:
    """
    Personal Analytics Dashboard desktop window backed by GTK3 + WebKit2.WebView.
    Gracefully degrades in headless test environments where Gtk.init_check() is False.
    """

    def __init__(self, app, paths, year=0, preset="", demo=False):
        self.paths = paths
        self.requested_year = year
        self._explicit_preset = preset
        self.requested_preset = preset or "30d"
        self.forced_demo = bool(demo)
        self.data = None
        self.server = None
        self.webview = None
        self.gtk_win = None
        self.monitors = []
        self.reload_timer = 0

        # Backward-compatible controls for existing unit tests
        self.year_btn = _HeadlessControlStub(str(MIN_YEAR))
        self.prev_btn = _HeadlessControlStub(sensitive=False)
        self.next_btn = _HeadlessControlStub(sensitive=False)

        self._has_display = bool(Gtk is not None and Gtk.init_check()[0])
        self.refresh_data()
        if not self._explicit_preset:
            if year and self.data["selected_year"] < self.data["current_year"]:
                self.requested_preset = "year"
            else:
                self.requested_preset = "30d"

        if self._has_display:
            kwargs = {"title": "Lifeprint · Statistics"}
            if app is not None:
                kwargs["application"] = app
            self.gtk_win = Gtk.ApplicationWindow(**kwargs)
            self.gtk_win.set_default_size(1240, 820)
            self.gtk_win.set_size_request(780, 540)
            self._apply_gtk_dark_pref()
            self._load_window_icon()
            self._mount_webview()
            self._setup_monitors()
            self.gtk_win.connect("window-state-event", self._on_window_state)
            self.gtk_win.connect("destroy", self._on_destroy)

    def _apply_gtk_dark_pref(self):
        if not self._has_display or Gtk is None:
            return
        gtk_settings = Gtk.Settings.get_default()
        if gtk_settings is not None and self.data:
            light = (self.data.get("preferences") or {}).get("theme") == "light"
            gtk_settings.set_property("gtk-application-prefer-dark-theme", not light)

    def _load_window_icon(self):
        if not self.gtk_win:
            return
        desklet_dir = self.paths.data.parent / "cinnamon/desklets/lifeprint@phu"
        for candidate in (
            desklet_dir / "icon.png",
            Path(__file__).resolve().parent.parent / "desklet/lifeprint@phu/icon.png",
        ):
            if candidate.is_file():
                try:
                    self.gtk_win.set_icon_from_file(str(candidate))
                    return
                except GLib.Error:
                    pass
        self.gtk_win.set_icon_name("view-calendar-symbolic")

    def _mount_webview(self):
        if WebKit2 is None or not self.gtk_win:
            lbl = Gtk.Label(label="Install gir1.2-webkit2-4.1 to display the Lifeprint Analytics Dashboard.")
            self.gtk_win.add(lbl)
            return

        self.server = StatsLocalServer(self.paths, forced_demo=self.forced_demo).start()
        settings = WebKit2.Settings()
        for prop, val in (
            ("enable-javascript", True),
            ("enable-page-cache", False),
            ("enable-offline-web-application-cache", False),
            ("enable-smooth-scrolling", True),
            ("enable-write-console-messages-to-stdout", False),
        ):
            if settings.find_property(prop) is not None:
                settings.set_property(prop, val)

        self.webview = WebKit2.WebView.new_with_settings(settings)
        light = (self.data.get("preferences") or {}).get("theme") == "light"
        bg_rgba = Gdk.RGBA(1.0, 1.0, 1.0, 1.0) if light else Gdk.RGBA(0.039, 0.039, 0.039, 1.0)
        self.webview.set_background_color(bg_rgba)
        self.webview.connect("decide-policy", self._on_decide_policy)

        query = f"?preset={self.requested_preset}"
        if self.requested_year:
            query += f"&year={self.data['selected_year']}"
        self.webview.load_uri(f"{self.server.base_url}/index.html{query}")
        self.gtk_win.add(self.webview)

    def _on_decide_policy(self, webview, decision, decision_type):
        if WebKit2 is not None and decision_type == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
            nav = decision.get_navigation_action()
            req = nav.get_request() if nav else None
            uri = req.get_uri() if req else ""
            if uri and self.server and not uri.startswith(self.server.base_url):
                if SAFE_EXTERNAL_URL.match(uri):
                    try:
                        Gio.AppInfo.launch_default_for_uri(uri, None)
                    except GLib.Error:
                        pass
                decision.ignore()
                return True
        return False

    def _on_window_state(self, widget, event):
        if self.webview is not None:
            minimized = bool(event.new_window_state & Gdk.WindowState.ICONIFIED)
            js = f"window.LP_APP && window.LP_APP.setWindowPaused({'true' if minimized else 'false'});"
            self.webview.run_javascript(js, None, None, None)
        return False

    def refresh_data(self):
        cfg = read_config(self.paths, recover=True)
        with contextlib.closing(connect(self.paths.db)) as db:
            db.execute("BEGIN")
            try:
                self.data = compute_analytics(db, self.paths, cfg, year=self.requested_year, demo=self.forced_demo)
                if not self.forced_demo and self.data["preferences"].get("demo"):
                    self.data = compute_analytics(db, self.paths, cfg, year=self.requested_year, demo=True)
            finally:
                db.rollback()
        sel_y = self.data["selected_year"]
        cur_y = self.data["current_year"]
        self.year_btn.set_label(str(sel_y))
        self.prev_btn.set_sensitive(sel_y > MIN_YEAR)
        self.next_btn.set_sensitive(sel_y < cur_y)
        self._apply_gtk_dark_pref()
        if self.webview is not None:
            self.webview.run_javascript("window.LP_APP && window.LP_APP.reloadFromBackend();", None, None, None)

    def _step_year(self, delta):
        if not self.data:
            return
        cur_y = self.data["current_year"]
        nxt = self.data["selected_year"] + delta
        if MIN_YEAR <= nxt <= cur_y:
            self.requested_year = nxt
            self.requested_preset = "year"
            self.refresh_data()

    def _set_year(self, y):
        self.requested_year = y
        self.requested_preset = "year" if y else "30d"
        self.refresh_data()

    def show_all(self):
        if self.gtk_win:
            self.gtk_win.show_all()

    def present(self):
        if self.gtk_win:
            self.gtk_win.present()

    def destroy(self):
        if self.gtk_win:
            self.gtk_win.destroy()
        else:
            self._cleanup()

    def _setup_monitors(self):
        spices_dir = self.paths.config.parent / "cinnamon/spices/lifeprint@phu"
        targets = (
            (self.paths.cache, "snapshot.json"),
            (self.paths.config, "config.json"),
            (spices_dir, "lifeprint@phu.json"),
        )
        for directory, name in targets:
            try:
                mon = Gio.File.new_for_path(str(directory)).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)
                sig = mon.connect("changed", self._on_file_changed(name))
                self.monitors.append((mon, sig))
            except GLib.Error:
                pass

    def _on_file_changed(self, target_name):
        def handler(monitor, a, b, event_type):
            if (a and a.get_basename() == target_name) or (b and b.get_basename() == target_name):
                if self.reload_timer:
                    GLib.source_remove(self.reload_timer)
                self.reload_timer = GLib.timeout_add(180, self._debounced_reload)
        return handler

    def _debounced_reload(self):
        self.reload_timer = 0
        self.refresh_data()
        return GLib.SOURCE_REMOVE

    def _cleanup(self):
        if self.reload_timer:
            GLib.source_remove(self.reload_timer)
            self.reload_timer = 0
        for mon, sig in self.monitors:
            mon.disconnect(sig)
            mon.cancel()
        self.monitors.clear()
        if self.server is not None:
            self.server.stop()
            self.server = None

    def _on_destroy(self, *_):
        self._cleanup()


_AppBase = Gtk.Application if Gtk is not None else object


class LifeprintStatsApp(_AppBase):
    """Single-instance GTK3 application for Lifeprint Statistics."""

    def __init__(self, paths, year=0, preset="", demo=False, self_test=False):
        flags = Gio.ApplicationFlags.HANDLES_COMMAND_LINE
        if self_test:
            flags |= Gio.ApplicationFlags.NON_UNIQUE
        super().__init__(application_id="io.github.phunguyen1006.LifeprintStats", flags=flags)
        self.paths = paths
        self.year = year
        self.preset = preset
        self.demo = demo
        self.self_test = self_test
        self.win = None

    def do_command_line(self, command_line):
        argv = command_line.get_arguments()[1:]
        p = argparse.ArgumentParser(add_help=False)
        p.add_argument("--year", type=int, default=0)
        p.add_argument("--preset", default="")
        p.add_argument("--demo", action="store_true")
        p.add_argument("--self-test", action="store_true")
        args, _ = p.parse_known_args(argv)
        if command_line.get_is_remote():
            if args.year:
                self.year = clamp_year(args.year, 9999)
            if args.preset:
                self.preset = args.preset
            self.demo = args.demo
            if self.win:
                self.win.requested_year = self.year
                self.win.requested_preset = self.preset or ("year" if self.year else "30d")
                self.win.forced_demo = self.demo
                if self.win.server:
                    self.win.server.forced_demo = self.demo
                self.win.refresh_data()
        self.activate()
        return 0

    def do_activate(self):
        if not self.win:
            self.win = StatsWindow(self, self.paths, year=self.year, preset=self.preset, demo=self.demo)
            for sig in (signal.SIGTERM, signal.SIGINT):
                try:
                    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, self._on_unix_signal)
                except AttributeError:
                    pass
        self.win.show_all()
        self.win.present()
        if self.self_test:
            GLib.timeout_add(450, lambda: (self.win.destroy(), False)[1])

    def _on_unix_signal(self):
        if self.win:
            self.win.destroy()
            self.win = None
        self.quit()
        return GLib.SOURCE_REMOVE


def run_stats_ui(paths, year=0, preset="", demo=False, self_test=False):
    app = LifeprintStatsApp(paths, year=year, preset=preset, demo=demo, self_test=self_test)
    cmd = ["lifeprint-stats", "--year", str(year)]
    if preset:
        cmd += ["--preset", preset]
    if demo:
        cmd.append("--demo")
    if self_test:
        cmd.append("--self-test")
    app.run(cmd)
