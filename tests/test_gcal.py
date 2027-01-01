import json
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from lifeprint.adapters import gcal
from lifeprint.config import DEFAULTS, Paths, validate
from lifeprint.database import connect, redate
from lifeprint.service import initialize, run_source
from lifeprint.statistics import publish, snapshot


class GCalTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.paths = Paths(root / "data", root / "config", root / "cache")
        self.paths.init()
        moment = datetime(2026, 12, 9, 12, tzinfo=timezone.utc)
        self.enterContext(patch.object(gcal, "now", return_value=moment))
        self.enterContext(patch("lifeprint.statistics.now", return_value=moment))
        self.cfg = validate({**DEFAULTS, "timezone": "Asia/Ho_Chi_Minh"})
        self.db = connect(self.paths.db)
        self.addCleanup(self.db.close)
        initialize(self.db, self.cfg)

    def test_snapshot_cache_tracks_window_links_and_live_sync_status(self):
        cache = {}
        self.db.execute("""INSERT INTO calendar_events
            (id,calendar_id,summary,start_utc,end_utc,start_date,end_date)
            VALUES ('a','cal','Class','2026-12-09T01:00Z','2026-12-09T02:00Z','2026-12-09','2026-12-09')""")

        def view(month=12, year=2026):
            moment = datetime(year, month, 9, 12, tzinfo=timezone.utc)
            result = snapshot(self.db, self.cfg, moment, cache=cache)["schedule"]
            self.assertEqual(result, snapshot(self.db, self.cfg, moment)["schedule"])
            return result

        first = view()
        self.db.execute("UPDATE sync_state SET status='syncing' WHERE source='gcal'")
        again = view()
        self.assertIs(first["events"][0], again["events"][0])
        self.assertEqual(again["sync"]["status"], "syncing")
        self.db.execute("INSERT INTO calendar_task_links VALUES ('cal','a','2026-12-09T01:00Z','study')")
        self.assertEqual(view()["events"][0]["taskId"], "study")
        self.db.execute("DELETE FROM calendar_task_links")
        self.assertNotIn("taskId", view()["events"][0])
        self.db.execute("UPDATE calendar_events SET summary='Edited'")
        self.assertEqual(view()["events"][0]["title"], "Edited")
        self.assertEqual(view(6, 2027)["events"], [])

    def test_color_and_url_normalization(self):
        self.assertEqual(gcal.normalize_color("#abc"), "#AABBCC")
        self.assertEqual(gcal.normalize_color("#52798cff"), "#52798C")
        self.assertEqual(gcal.normalize_color("#fd794100"), "#FD7941")
        self.assertEqual(gcal.normalize_color("#d9d944443636"), "#D94436")
        self.assertEqual(gcal.normalize_color("invalid"), gcal.DEFAULT_COLOR)

        self.assertEqual(gcal.safe_event_url("https://meet.google.com/abc-defg-hij"), "https://meet.google.com/abc-defg-hij")
        self.assertEqual(gcal.safe_event_url("http://insecure.example"), "")
        self.assertEqual(gcal.safe_event_url("https://bad url\n.com"), "")

    def test_all_day_timed_and_redate_timezone_behavior(self):
        hcm = ZoneInfo("Asia/Ho_Chi_Minh")
        # Exclusive DTEND Dec 7 on an all-day Dec 6 event must normalize to inclusive 2026-12-06..2026-12-06
        all_day = gcal.build_event_record(
            "cal:work", "ev1", "  Weekly Review ",
            all_day=True, start_dt=date(2026, 12, 6), end_dt=date(2026, 12, 7), zone=hcm,
        )
        self.assertEqual(all_day[2], "Weekly Review")
        self.assertEqual((all_day[5], all_day[6], all_day[7], all_day[8], all_day[9]), ("2026-12-06", "2026-12-06", "", "", 1))

        # Timed event ending cleanly at local midnight stays on start date with 24:00
        midnight = gcal.build_event_record(
            "cal:work", "ev2", "Late sprint",
            all_day=False,
            start_dt=datetime(2026, 12, 2, 22, 30, tzinfo=hcm),
            end_dt=datetime(2026, 12, 3, 0, 0, tzinfo=hcm),
            zone=hcm,
            url="https://meet.google.com/xyz-abcd-efg",
        )
        self.assertEqual((midnight[5], midnight[6], midnight[7], midnight[8], midnight[9]), ("2026-12-02", "2026-12-02", "22:30", "24:00", 0))
        self.assertEqual(midnight[11], "https://meet.google.com/xyz-abcd-efg")

        # Sync via fake fetcher, verify snapshot, deletion reconciliation, and redate on timezone change
        def fake_fetcher(zone, start_epoch, end_epoch):
            return (
                [("cal:work", "Working", "#FD7941", "caldav", "u@example.com", 1, "2026-12-02T12:00:00+00:00")],
                [
                    all_day,
                    gcal.build_event_record(
                        "cal:work", "ev3", "Morning class",
                        all_day=False,
                        start_dt=datetime(2026, 12, 2, 8, 30, tzinfo=timezone.utc),
                        end_dt=datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc),
                        zone=zone,
                    ),
                ],
                "FakeEDS",
            )

        note = gcal.sync(self.db, self.cfg, fetcher=lambda z, s, e: fake_fetcher(z, s, e))
        self.assertIn("1 calendars · 2 events", note)
        snap = snapshot(self.db, self.cfg, moment=datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc))
        self.assertEqual(len(snap["schedule"]["calendars"]), 1)
        self.assertEqual(len(snap["schedule"]["events"]), 2)

        # Changing timezone shifts timed event to America/New_York (-05:00 -> 03:30-05:00), leaves all_day untouched
        ny_cfg = {**self.cfg, "timezone": "America/New_York"}
        redate(self.db, ny_cfg)
        rows = {r["id"]: dict(r) for r in self.db.execute("SELECT * FROM calendar_events")}
        self.assertEqual(rows["ev1"]["start_date"], "2026-12-06")
        self.assertEqual((rows["ev3"]["start_date"], rows["ev3"]["start_time"], rows["ev3"]["end_time"]),
                         ("2026-12-02", "03:30", "05:00"))

        # Second sync with fewer events removes cancelled event
        gcal.sync(
            self.db, self.cfg,
            fetcher=lambda z, s, e: (
                [("cal:work", "Working", "#FD7941", "caldav", "u@example.com", 1, "2026-12-02T12:05:00+00:00")],
                [all_day],
                "FakeEDS",
            ),
        )
        self.assertEqual(self.db.execute("SELECT count(*) FROM calendar_events").fetchone()[0], 1)

    def test_cli_json_parser_and_headless_service_errors(self):
        zone = ZoneInfo("Asia/Ho_Chi_Minh")
        items = [
            {"calendar": "Study", "summary": "Algorithms", "start": "2026-12-03T10:00:00+07:00", "end": "2026-12-03T11:30:00+07:00", "location": "B2"},
            {"calendar": "Todoist", "summary": "All-day goal", "start": "2026-12-04", "end": "2026-12-05"},
        ]
        sources, events = gcal.parse_gcalendar_cli_json(items, zone)
        self.assertEqual(len(sources), 2)
        self.assertEqual(len(events), 2)

        # Headless CI without gi and without gcalendar binary marks gcal needs_configuration cleanly
        with patch.dict(sys.modules, {"gi": None}), patch("shutil.which", return_value=None):
            ok = run_source(self.db, self.paths, self.cfg, "gcal")
            self.assertFalse(ok)
            row = self.db.execute("SELECT status, last_error FROM sync_state WHERE source='gcal'").fetchone()
            self.assertEqual(row["status"], "needs_configuration")

        # Valid adapter via run_source publishes snapshot.schedule
        ok = run_source(
            self.db, self.paths, self.cfg, "gcal",
            adapter=lambda cfg, history, add: gcal.sync(
                self.db, cfg,
                fetcher=lambda z, s, e: (
                    [("c1", "Study", "#52798C", "caldav", "", 1, "2026-12-02T12:00:00+00:00")],
                    [gcal.build_event_record("c1", "e1", "Vietnamese Học Tiếng Anh", all_day=True, start_dt=date(2026, 12, 2), end_dt=date(2026, 12, 3), zone=z)],
                    "Mock",
                ),
            ),
        )
        self.assertTrue(ok)
        publish(self.db, self.paths, self.cfg)
        pub = json.loads((self.paths.cache / "snapshot.json").read_text(encoding="utf-8"))
        self.assertEqual(pub["schedule"]["sync"]["status"], "connected")
        self.assertEqual(pub["schedule"]["events"][0]["title"], "Vietnamese Học Tiếng Anh")

    def test_description_html_links_rrule_and_ical_details(self):
        raw_html = (
            "<p>Prepare slides &amp; notes</p>"
            "<script>ignored_evil();</script>"
            "<ul><li>Task: <a href=\"https://app.todoist.com/app/task/42\">Open in Todoist</a></li>"
            "<li>Ref: <https://en.wikipedia.org/wiki/Foo_(bar)></li>"
            "<li>Legacy: http://insecure.example/page</li></ul>"
        )
        cleaned, links = gcal.parse_event_description(raw_html)
        self.assertIn("Prepare slides & notes", cleaned)
        self.assertIn("• Task: Open in Todoist", cleaned)
        self.assertNotIn("ignored_evil", cleaned)
        urls = [item["url"] for item in links]
        self.assertEqual(urls, [
            "https://app.todoist.com/app/task/42",
            "https://en.wikipedia.org/wiki/Foo_(bar)",
        ])
        self.assertEqual(links[0]["label"], "Open in Todoist")

        self.assertEqual(gcal.format_rrule("FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"), "Every weekday")
        self.assertEqual(gcal.format_rrule("FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,FR"), "Every 2 weeks on Wednesday, Friday")
        self.assertEqual(gcal.format_rrule("FREQ=DAILY"), "Daily")

        try:
            import gi
            gi.require_version("ICalGLib", "3.0")
            from gi.repository import ICalGLib
        except (ImportError, ValueError):
            ICalGLib = None
        if ICalGLib is not None:
            comp = ICalGLib.Component.new_from_string(
                "BEGIN:VEVENT\n"
                "UID:ical-rich-1\n"
                "SUMMARY:Team Sync\n"
                "DESCRIPTION:<p>See <a href=\"https://docs.google.com/document/d/abc\">Agenda Doc</a></p>\n"
                "LOCATION:https://meet.google.com/abc-defg-hij\n"
                "X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij\n"
                "ATTACH;FILENAME=deck.pdf:https://drive.google.com/file/d/123\n"
                "ORGANIZER;CN=Alice:mailto:alice@example.com\n"
                "ATTENDEE;CN=Bob;PARTSTAT=ACCEPTED:mailto:bob@example.com\n"
                "RRULE:FREQ=WEEKLY;BYDAY=WE\n"
                "STATUS:TENTATIVE\n"
                "END:VEVENT"
            )
            primary_url, desc_clean, meta = gcal._extract_ical_details(
                comp, ICalGLib, comp.get_location() or "", comp.get_description() or ""
            )
            self.assertEqual(primary_url, "https://meet.google.com/abc-defg-hij")
            self.assertEqual(desc_clean, "See Agenda Doc")
            self.assertEqual(meta["recurrence"], "Weekly on Wednesday")
            self.assertEqual(meta["status"], "tentative")
            self.assertEqual(meta["organizer"]["name"], "Alice")
            self.assertEqual(meta["attendees"][0]["status"], "accepted")
            link_urls = [l["url"] for l in meta["links"]]
            self.assertIn("https://drive.google.com/file/d/123", link_urls)
            self.assertIn("https://docs.google.com/document/d/abc", link_urls)

        zone = ZoneInfo("Asia/Ho_Chi_Minh")
        sources, events = gcal.parse_gcalendar_cli_json([{
            "id": "cli-1",
            "calendar": "Working",
            "summary": "Review Meeting",
            "start": "2026-12-03T14:00:00+07:00",
            "end": "2026-12-03T15:00:00+07:00",
            "description": "<p>Notes at https://github.com/phunguyen1006/lifeprint</p>",
            "hangoutLink": "https://meet.google.com/xyz-1234-abc",
            "htmlLink": "https://calendar.google.com/calendar/event?eid=1",
            "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=TH"],
            "organizer": {"displayName": "Lead", "email": "lead@example.com"},
            "attendees": [{"displayName": "Dev", "email": "dev@example.com", "responseStatus": "accepted"}],
        }], zone)
        gcal.sync(self.db, self.cfg, fetcher=lambda z, s, e: (sources, events, "CLI"))
        snap = snapshot(self.db, self.cfg, moment=datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc))
        ev_out = snap["schedule"]["events"][0]
        self.assertIn("github.com", ev_out["desc"])
        self.assertEqual(ev_out["recurrence"], "Weekly on Thursday")
        self.assertEqual(ev_out["organizer"]["name"], "Lead")
        self.assertTrue(any("meet.google.com" in l["url"] for l in ev_out["links"]))
        self.assertEqual(ev_out["htmlLink"], "https://calendar.google.com/calendar/event?eid=1")

    def test_v6_to_v7_migration_preserves_calendar_events(self):
        import sqlite3
        from lifeprint.database import BASE, CACHE, HABITS_SCHEMA, SCHEDULE, TASKS_SCHEMA, VERSION

        old_path = self.paths.data / "v6.sqlite3"
        old = sqlite3.connect(old_path)
        old.executescript(BASE + CACHE + SCHEDULE + TASKS_SCHEMA + HABITS_SCHEMA + "PRAGMA user_version=6;")
        old.execute(
            "INSERT INTO calendar_sources(id,name,color,backend,account,enabled,updated_at) "
            "VALUES('c1','Study','#52798C','caldav','u@example.com',1,'2026-12-01T00:00:00Z')"
        )
        old.execute(
            "INSERT INTO calendar_events(id,calendar_id,summary,start_utc,end_utc,start_date,end_date,start_time,end_time,all_day,location,url) "
            "VALUES('e1','c1','Saved Event','2026-12-02T01:00:00Z','2026-12-02T02:00:00Z','2026-12-02','2026-12-02','08:00','09:00',0,'Room A','https://meet.google.com/old')"
        )
        old.commit()
        old.close()

        migrated = connect(old_path)
        self.addCleanup(migrated.close)
        self.assertEqual(migrated.execute("PRAGMA user_version").fetchone()[0], VERSION)
        row = migrated.execute("SELECT summary, description, meta_json, url FROM calendar_events WHERE id='e1'").fetchone()
        self.assertEqual(tuple(row), ("Saved Event", "", "{}", "https://meet.google.com/old"))


class GoogleDeepLink(unittest.TestCase):
    def test_occurrence_and_calendar_identity(self):
        import base64
        at = datetime(2027, 1, 1, 9, tzinfo=ZoneInfo("Asia/Ho_Chi_Minh"))
        for instant, suffix in [(None, ""), (at, "_20270101T020000Z"), (at.date(), "_20270101")]:
            link = gcal.google_event_link("group@example.com", "abc123@google.com", instant)
            raw = base64.urlsafe_b64decode(link.split("eid=")[1] + "===")
            self.assertEqual(raw.decode(), "abc123" + suffix + " group@example.com")
        self.assertFalse(gcal.google_event_link("group@example.com", "external@example.com"))
