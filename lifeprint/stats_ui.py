"""Standalone GTK3 + WebKit2 Personal Analytics Dashboard window for Lifeprint."""

import argparse
import contextlib
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import mimetypes
from pathlib import Path
import re
import secrets
import signal
import threading
from urllib.parse import parse_qs, urlencode, urlsplit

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

from .adapters.common import web_link  # noqa: E402
from .analytics import (  # noqa: E402
    MIN_YEAR,
    clamp_year,
    compute_dashboard_analytics,
    inspect_day,
    read_desklet_prefs,
)
from .adapters.super_productivity_habits import perform_habit_action  # noqa: E402
from .analytics_engine import clear_analytics_cache  # noqa: E402
from .config import enqueue, get_zone, is_light_theme, now, read_config, theme_bg_rgb  # noqa: E402
from .database import connect, valid_day  # noqa: E402
from .inputs import decode_json, read_input  # noqa: E402
from .statistics import publish  # noqa: E402

UI_ROOT = Path(__file__).resolve().parent / "ui"
SAFE_LINK_DOMAINS = frozenset({"github.com", "chess.com", "www.chess.com", "lichess.org"})
VALID_STATS_TABS = frozenset({"heatmaps", "tasks", "habits", "review", "life", "planner"})
DASHBOARD_FILTER_LIMITS = {"ids": 256, "query_bytes": 32 * 1024}


def _dashboard_query(raw):
    # The raw request target is still percent-encoded. Leave room for the token
    # and HTTP framing below the server's request-line limit.
    if len(raw) > DASHBOARD_FILTER_LIMITS["query_bytes"]:
        raise ValueError("Dashboard query too large.")
    query = parse_qs(raw, max_num_fields=16 + DASHBOARD_FILTER_LIMITS["ids"])
    repeated = sum(len(query.get(key, ())) for key in ("calendar_id", "project_id", "habit_id"))
    # Older callers can also pass comma-separated IDs. A repeated ID, however,
    # is opaque and may itself contain a comma.
    legacy = sum(value.count(",") + 1 for key in ("calendars", "projects", "habits")
                 for value in query.get(key, ()))
    if repeated + legacy > DASHBOARD_FILTER_LIMITS["ids"] or sum(map(len, query.values())) - repeated > 16:
        raise ValueError("Too many dashboard filters.")
    return query


def _norm_tab(tab: str | None) -> str:
    t = str(tab or "heatmaps").strip().lower()
    return t if t in VALID_STATS_TABS else "heatmaps"


def safe_external_url(url):
    return bool(web_link(url, SAFE_LINK_DOMAINS, require_path=True))

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
}


@contextlib.contextmanager
def stats_database(paths, demo):
    if demo:
        yield None
        return
    with contextlib.closing(connect(paths.db)) as db:
        db.execute("BEGIN")
        yield db


def _dashboard(db, paths, cfg, query, demo):
    def first(key, default=None):
        return query[key][0] if key in query else default

    payload = compute_dashboard_analytics(
        db, paths, cfg, preset=first("preset", "30d").strip(), year=int(first("year", "0")),
        start_date=first("start"), end_date=first("end"), sources=first("sources"),
        tab="schedule" if first("tab") == "schedule" else _norm_tab(first("tab")), calendars=query.get("calendar_id") or first("calendars"),
        projects=query.get("project_id") or first("projects"), habits=query.get("habit_id") or first("habits"),
        include_inactive_habits=first("include_inactive_habits", "0").lower() in ("1", "true", "yes"),
        demo=demo, compact=True, week=first("week"), details=first("details", "1") != "0",
    )
    payload["filter_limits"] = DASHBOARD_FILTER_LIMITS
    return payload


def _save_review_link(db, payload):
    from .analytics_engine.weekly import set_calendar_task_link

    if not isinstance(payload, dict):
        raise ValueError("Choose a calendar event and a synced task.")
    # The link writer owns its transaction. Connection-local triggers make the
    # revision part of that same commit, without changing the on-disk schema.
    for action in ("INSERT", "DELETE"):
        db.execute(f"""CREATE TEMP TRIGGER review_link_{action} AFTER {action} ON main.calendar_task_links
                       BEGIN UPDATE analytics_revisions SET revision=revision+1 WHERE domain='schedule'; END""")
    set_calendar_task_link(db, payload.get("event"), payload.get("task_id"))


class StatsLocalServer:
    """
    Private 127.0.0.1 ephemeral loopback server scoped by a random 256-bit session path token.
    Serves the dashboard, its analytics and local editing endpoints.
    """

    def __init__(self, paths, *, forced_demo=False, fixed_token=None, port=0):
        self.paths = paths
        self.forced_demo = bool(forced_demo)
        self.token = fixed_token or secrets.token_urlsafe(32)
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

    def _effective_demo(self):
        return self.forced_demo or read_desklet_prefs(self.paths)["demo"]

    def _make_handler(self):
        parent = self

        class Handler(BaseHTTPRequestHandler):
            timeout = 10

            def handle_one_request(self):
                try:
                    super().handle_one_request()
                except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                    # WebKit cancels outstanding requests when navigating.
                    self.close_connection = True

            def log_message(self, fmt, *args):
                return

            def end_headers(self):
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header(
                    "Content-Security-Policy",
                    "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; "
                    "img-src 'self' data:; script-src 'self'; connect-src 'self'; "
                    "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
                )
                super().end_headers()

            def _send_json(self, obj, status=HTTPStatus.OK):
                body = json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _check_prefix(self):
                host = f"127.0.0.1:{parent.port}"
                origin = self.headers.get("Origin")
                if (self.headers.get_all("Host") != [host]
                        or origin is not None and self.headers.get_all("Origin") != ["http://" + host]):
                    self._send_json({"error": "Forbidden"}, HTTPStatus.FORBIDDEN)
                    return None, None
                try:
                    parsed = urlsplit(self.path)
                    prefix = "/" + parent.token
                    if parsed.path == prefix + "/api/dashboard":
                        query = _dashboard_query(parsed.query)
                    else:
                        query = parse_qs(parsed.query, max_num_fields=16)
                except ValueError:
                    self._send_json({"error": "Invalid request."}, HTTPStatus.BAD_REQUEST)
                    return None, None
                if parsed.path == prefix:
                    return "/", query
                if not parsed.path.startswith(prefix + "/"):
                    self._send_json({"error": "Forbidden"}, HTTPStatus.FORBIDDEN)
                    return None, None
                return parsed.path[len(prefix) :], query

            def do_GET(self):
                subpath, query = self._check_prefix()
                if subpath is None:
                    return

                if subpath in ("/api/dashboard", "/api/day"):
                    dashboard = subpath == "/api/dashboard"
                    message = "Could not load the dashboard." if dashboard else "Could not load daily records."
                    try:
                        cfg = read_config(parent.paths, recover=True)
                        demo = parent._effective_demo()
                        with stats_database(parent.paths, demo) as db:
                            if dashboard:
                                payload = _dashboard(db, parent.paths, cfg, query, demo)
                            else:
                                day = valid_day(query.get("date", [""])[0])
                                payload = inspect_day(db, parent.paths, cfg, day, demo=demo)
                                payload["demo"] = demo
                    except (ValueError, OverflowError):
                        self._send_json({"error": message}, HTTPStatus.BAD_REQUEST)
                        return
                    except Exception:
                        logging.exception(message)
                        self._send_json({"error": message}, HTTPStatus.INTERNAL_SERVER_ERROR)
                        return
                    if demo != parent._effective_demo():
                        self._send_json({"error": "Display mode changed."}, HTTPStatus.CONFLICT)
                    else:
                        self._send_json(payload)
                    return

                rel = "index.html" if subpath in ("", "/") else subpath.lstrip("/")
                try:
                    if "\0" in rel:
                        raise ValueError("Invalid path.")
                    candidate = (UI_ROOT / rel).resolve()
                except (OSError, ValueError):
                    self._send_json({"error": "Not found"}, HTTPStatus.NOT_FOUND)
                    return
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
                lengths = self.headers.get_all("Content-Length", ["0"])
                if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,10}", lengths[0]):
                    self._send_json({"error": "Invalid request length."}, HTTPStatus.BAD_REQUEST)
                    return
                length = int(lengths[0])
                if length > 8192:
                    self._send_json({"error": "Request too large."}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
                    return
                raw_body = self.rfile.read(length)
                if len(raw_body) != length:
                    self._send_json({"error": "Incomplete request."}, HTTPStatus.BAD_REQUEST)
                    return

                if subpath == "/api/sync":
                    if parent._effective_demo():
                        self._send_json({"error": "Sync is unavailable in Demo mode."}, HTTPStatus.FORBIDDEN)
                        return
                    target = "all"
                    if raw_body.strip():
                        try:
                            req_obj = decode_json(raw_body)
                            if isinstance(req_obj, dict):
                                candidate = str(req_obj.get("target") or "all").strip()
                                if candidate in ("all", "gcal", "super_productivity", "sp_tasks"):
                                    target = candidate
                        except ValueError:
                            target = "all"
                    enqueue(parent.paths, target)
                    self._send_json({"queued": target})
                    return

                if subpath == "/api/planner":
                    if parent._effective_demo():
                        self._send_json({"error":"Demo data is read-only."}, HTTPStatus.FORBIDDEN)
                        return
                    from .planner import change
                    try:
                        cfg = read_config(parent.paths, recover=True)
                        with contextlib.closing(connect(parent.paths.db)) as db:
                            change(db,parent.paths,cfg,decode_json(raw_body))
                            publish(db,parent.paths,cfg)
                        self._send_json({"saved":True})
                    except (KeyError,AttributeError,TypeError,ValueError) as exc:
                        self._send_json({"error":str(exc) if isinstance(exc,ValueError) else "Check the selected values."},
                                        HTTPStatus.BAD_REQUEST)
                    return

                if subpath in ("/api/goals", "/api/review-link"):
                    from .analytics_engine.goals import save_goals

                    goals = subpath == "/api/goals"
                    if parent._effective_demo():
                        message = "Goals are read-only in Demo mode." if goals else "Task links are unavailable in Demo mode."
                        self._send_json({"error": message}, HTTPStatus.FORBIDDEN)
                        return
                    save = save_goals if goals else _save_review_link
                    with contextlib.closing(connect(parent.paths.db)) as db:
                        try:
                            save(db, decode_json(raw_body))
                        except ValueError as exc:
                            message = "Check the daily targets." if goals else str(exc)
                            self._send_json({"error": message}, HTTPStatus.BAD_REQUEST)
                            return
                        try:
                            publish(db, parent.paths, read_config(parent.paths, recover=True))
                        except Exception:
                            # The edit has committed. Only retry publication, never the edit.
                            logging.exception("Could not publish Weekly Review changes. Queuing a snapshot.")
                            enqueue(parent.paths, "snapshot")
                    self._send_json({"saved": True})
                    return

                if subpath == "/api/habit":
                    if parent._effective_demo():
                        self._send_json({"error": "Habits mutations are unavailable in Demo mode."}, HTTPStatus.FORBIDDEN)
                        return
                    try:
                        payload = decode_json(raw_body) if raw_body.strip() else {}
                        if not isinstance(payload, dict):
                            raise ValueError("Invalid habit request.")
                        act = str(payload.get("action") or "").strip()
                        cfg = read_config(parent.paths, recover=True)
                        with contextlib.closing(connect(parent.paths.db)) as db:
                            res = perform_habit_action(
                                db,
                                parent.paths,
                                cfg,
                                act,
                                habit_id=payload.get("habit_id"),
                                title=payload.get("title"),
                                habit_type=payload.get("type") or "ClickCounter",
                                streak_min_value=payload.get("goal") or 1,
                                day=payload.get("day"),
                                delta=payload.get("delta"),
                                value=payload.get("value"),
                                enabled=payload.get("enabled"),
                            )
                            publish(db, parent.paths, cfg)
                        clear_analytics_cache()
                        self._send_json(res)
                    except (ValueError, KeyError, TypeError) as exc:
                        self._send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
                    return

                if subpath == "/api/open-url":
                    try:
                        payload = decode_json(raw_body)
                        if not isinstance(payload, dict) or not isinstance(payload.get("url"), str):
                            raise ValueError("Invalid URL request.")
                        url = payload["url"]
                        if safe_external_url(url):
                            if GLib is not None and Gio is not None:
                                def _launch_external(target=url):
                                    with contextlib.suppress(GLib.Error):
                                        Gio.AppInfo.launch_default_for_uri(target, None)
                                    return False
                                GLib.idle_add(_launch_external)
                            self._send_json({"opened": True})
                        else:
                            self._send_json({"opened": False, "error": "Blocked URL"}, HTTPStatus.BAD_REQUEST)
                    except (ValueError, AttributeError, RecursionError):
                        self._send_json({"opened": False, "error": "Invalid URL request."}, HTTPStatus.BAD_REQUEST)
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

    def __init__(self, app, paths, year=0, preset="", demo=False, tab="heatmaps", week=None, context="{}"):
        self.paths = paths
        self.requested_year = year
        self._explicit_preset = preset
        self.requested_preset = preset or "30d"
        self.requested_tab = _norm_tab(tab)
        self.requested_week = week
        self.requested_context = context
        self.forced_demo = bool(demo)
        self.data = None
        self.server = None
        self.webview = None
        self.gtk_win = None
        self.monitors = []
        self.reload_timer = 0
        self.last_revision = None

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
            kwargs = {"title": "Lifeprint"}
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
            prefs = self.data.get("preferences") or {}
            raw_theme = prefs.get("raw_theme") or prefs.get("theme") or "dark"
            light = is_light_theme(raw_theme)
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
                with contextlib.suppress(GLib.Error):
                    self.gtk_win.set_icon_from_file(str(candidate))
                    return
        self.gtk_win.set_icon_name("view-calendar-symbolic")

    def _mount_webview(self):
        if WebKit2 is None or not self.gtk_win:
            lbl = Gtk.Label(label="Install gir1.2-webkit2-4.1 to display the Lifeprint Analytics Dashboard.")
            self.gtk_win.add(lbl)
            return

        self.server = StatsLocalServer(self.paths, forced_demo=self.data["demo"]).start()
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
        prefs = (self.data.get("preferences") or {})
        raw_theme = prefs.get("raw_theme") or prefs.get("theme") or "dark"
        r, g, b = theme_bg_rgb(raw_theme)
        bg_rgba = Gdk.RGBA(r, g, b, 1.0)
        self.webview.set_background_color(bg_rgba)
        self.webview.connect("decide-policy", self._on_decide_policy)

        query = self._navigation()
        if self.requested_year:
            query["year"] = self.data["selected_year"]
        if self.requested_week:
            query["week"] = self.requested_week
        self.webview.load_uri(f"{self.server.base_url}/index.html?{urlencode(query)}")
        self.gtk_win.add(self.webview)

    def _on_decide_policy(self, webview, decision, decision_type):
        if WebKit2 is not None and decision_type in (
            WebKit2.PolicyDecisionType.NAVIGATION_ACTION,
            WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION,
        ):
            nav = decision.get_navigation_action()
            req = nav.get_request() if nav else None
            uri = req.get_uri() if req else ""
            if uri == "lifeprint:mini":
                self.gtk_win.iconify()
                decision.ignore()
                return True
            if uri and self.server and not uri.startswith(self.server.base_url):
                if safe_external_url(uri):
                    with contextlib.suppress(GLib.Error):
                        Gio.AppInfo.launch_default_for_uri(uri, None)
                decision.ignore()
                return True
        return False

    def _run_script(self, script):
        if hasattr(self.webview, "evaluate_javascript"):
            self.webview.evaluate_javascript(script, -1, None, None, None, None, None)
        else:  # Older WebKitGTK 4.0 installations
            self.webview.run_javascript(script, None, None, None)

    def _on_window_state(self, widget, event):
        if self.webview is not None:
            minimized = bool(event.new_window_state & Gdk.WindowState.ICONIFIED)
            js = f"window.LP_APP && window.LP_APP.setWindowPaused({'true' if minimized else 'false'});"
            self._run_script(js)
        return False

    def _navigation(self):
        return {"preset": self.requested_preset, "tab": self.requested_tab, "context": self.requested_context,
                "year": self.data["selected_year"], "week": self.requested_week or ""}

    def refresh_data(self, *, navigate=False, domains=None):
        demo = self.forced_demo or read_desklet_prefs(self.paths, default_demo=bool(self.data and self.data["demo"]))["demo"]
        replace_view = self.webview is not None and demo != self.data["demo"]
        if replace_view:
            # Destroy the old document, its detail panels and outstanding callbacks together.
            self.webview.destroy()
            self.webview = None
            self.server.stop()
            self.server = None
        cfg = read_config(self.paths, recover=True)
        prefs = read_desklet_prefs(self.paths)
        current = max(MIN_YEAR, now().astimezone(get_zone(cfg["timezone"])).year)
        self.data = {
            "demo": demo, "current_year": current,
            "selected_year": clamp_year(self.requested_year or prefs["display-year"], current),
            "preferences": {"raw_theme": prefs["theme"]},
        }
        sel_y = self.data["selected_year"]
        cur_y = self.data["current_year"]
        self.year_btn.set_label(str(sel_y))
        self.prev_btn.set_sensitive(sel_y > MIN_YEAR)
        self.next_btn.set_sensitive(sel_y < cur_y)
        self._apply_gtk_dark_pref()
        if replace_view:
            self._mount_webview()
            self.webview.show()
        elif self.webview is not None:
            prefs = (self.data.get("preferences") or {})
            raw_theme = prefs.get("raw_theme") or prefs.get("theme") or "dark"
            r, g, b = theme_bg_rgb(raw_theme)
            self.webview.set_background_color(Gdk.RGBA(r, g, b, 1.0))
            action = ("navigate(" + json.dumps(self.requested_tab) + "," + json.dumps(self.requested_week) + "," + json.dumps(self._navigation()) + ")"
                      if navigate else "reloadFromBackend(" + json.dumps(domains) + ")")
            self._run_script(f"if (window.LP_APP) window.LP_APP.{action};")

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
            (self.paths.cache, "analytics-revision.json"),
            (self.paths.config, "config.json"),
            (spices_dir, "lifeprint@phu.json"),
        )
        for directory, name in targets:
            with contextlib.suppress(GLib.Error):
                mon = Gio.File.new_for_path(str(directory)).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)
                sig = mon.connect("changed", self._on_file_changed(name))
                self.monitors.append((mon, sig))

    def _on_file_changed(self, target_name):
        def handler(monitor, a, b, event_type):
            if (a and a.get_basename() == target_name) or (b and b.get_basename() == target_name):
                if self.reload_timer:
                    GLib.source_remove(self.reload_timer)
                    self.reload_timer = 0
                if target_name == "lifeprint@phu.json" and (
                    self.forced_demo or read_desklet_prefs(self.paths, default_demo=self.data["demo"])["demo"]
                ) != self.data["demo"]:
                    self.refresh_data()
                    return
                if target_name != "analytics-revision.json":
                    self.last_revision = None
                self.reload_timer = GLib.timeout_add(180, self._debounced_reload)
        return handler

    def _debounced_reload(self):
        self.reload_timer = 0
        marker = self.paths.cache / "analytics-revision.json"
        try:
            revision = decode_json(read_input(marker, 4096))
        except (OSError, ValueError):
            revision = None
        domains = None
        if revision and self.last_revision and all(
            revision.get(key) == self.last_revision.get(key) for key in ("today", "timezone")
        ):
            old = self.last_revision["domains"]
            domains = [key for key, value in revision["domains"].items() if old.get(key) != value]
        self.last_revision = revision
        self.refresh_data(domains=domains)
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

    def __init__(self, paths, year=0, preset="", demo=False, tab="heatmaps", self_test=False, week=None, context="{}"):
        flags = Gio.ApplicationFlags.HANDLES_COMMAND_LINE
        if self_test:
            flags |= Gio.ApplicationFlags.NON_UNIQUE
        super().__init__(application_id="io.github.phunguyen1006.LifeprintStats", flags=flags)
        self.paths = paths
        self.year = year
        self.preset = preset
        self.demo = demo
        self.tab = _norm_tab(tab)
        self.self_test = self_test
        self.week = week
        self.context = context
        self.win = None

    def do_command_line(self, command_line):
        argv = command_line.get_arguments()[1:]
        p = argparse.ArgumentParser(add_help=False)
        p.add_argument("--year", type=int, default=0)
        p.add_argument("--preset", default="")
        p.add_argument("--tab", default="heatmaps")
        p.add_argument("--demo", action="store_true")
        p.add_argument("--context", default="{}")
        p.add_argument("--week", type=valid_day)
        p.add_argument("--self-test", action="store_true")
        args, _ = p.parse_known_args(argv)
        self.tab = _norm_tab(args.tab)
        self.week = args.week
        self.context = args.context
        if command_line.get_is_remote():
            self.year = clamp_year(args.year, 9999) if args.year else 0
            self.preset = args.preset
            self.demo = args.demo
            if self.win:
                self.win.requested_year = self.year
                self.win.requested_preset = self.preset or ("year" if self.year else "30d")
                self.win.requested_tab = self.tab
                self.win.forced_demo = self.demo
                self.win.requested_week = self.week
                self.win.requested_context = self.context
                self.win.refresh_data(navigate=True)
        self.activate()
        return 0

    def do_activate(self):
        if not self.win:
            self.win = StatsWindow(
                self, self.paths, year=self.year, preset=self.preset, demo=self.demo, tab=self.tab, week=self.week, context=self.context
            )
            for sig in (signal.SIGTERM, signal.SIGINT):
                with contextlib.suppress(AttributeError):
                    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, self._on_unix_signal)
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


def run_stats_ui(paths, year=0, preset="", demo=False, tab="heatmaps", self_test=False, week=None, context="{}"):
    norm_tab = _norm_tab(tab)
    app = LifeprintStatsApp(paths, year=year, preset=preset, demo=demo, tab=norm_tab, self_test=self_test, week=week, context=context)
    cmd = ["lifeprint-stats", "--year", str(year), "--tab", norm_tab, "--context", context]
    if week:
        cmd += ["--week", week]
    if preset:
        cmd += ["--preset", preset]
    if demo:
        cmd.append("--demo")
    if self_test:
        cmd.append("--self-test")
    app.run(cmd)
