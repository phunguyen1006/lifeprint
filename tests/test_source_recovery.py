"""Recovery from partial reads, rewritten history and calendar clock changes."""

import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from lifeprint import database, service, statistics
from lifeprint.adapters import gcal, github, local_git
from lifeprint.analytics_engine.domains import _split_timed_minutes_by_day, build_schedule_analytics
from lifeprint.analytics_engine.selectors import resolve_date_window
from lifeprint.files import export_file
from test_core import Store


NOW = datetime(2026, 8, 10, 12, tzinfo=timezone.utc)


class SourceStore(Store):
    def setUp(self):
        super().setUp()
        root = self.paths.data.parent
        self.enterContext(patch.dict(os.environ, {
            "HOME": str(root), "XDG_DATA_HOME": str(self.paths.data), "XDG_CONFIG_HOME": str(self.paths.config),
            "XDG_CACHE_HOME": str(self.paths.cache), "XDG_RUNTIME_DIR": str(root),
            "DBUS_SESSION_BUS_ADDRESS": "unix:path=" + str(root / "no-bus"),
            "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_DATE": NOW.isoformat(), "GIT_COMMITTER_DATE": NOW.isoformat(),
            "PATH": os.defpath, "LANG": "C.UTF-8",
        }, clear=True))
        self.enterContext(patch.object(statistics, "now", return_value=NOW))

    def active_ids(self, source):
        return {row[0] for row in self.db.execute(
            "SELECT external_id FROM activity_events WHERE stream=(SELECT stream FROM source_config WHERE source=?)",
            (source,),
        )}

    def retired_ids(self, source):
        dest = self.paths.data / (source + ".json")
        export_file(self.db, dest, "json", source=source, all_history=True)
        return {ev["external_id"] for ev in json.loads(dest.read_text())["events"] if ":retired:" in ev["stream"]}


class LocalGitRecovery(SourceStore):
    def setUp(self):
        super().setUp()
        self.repo = self.paths.data / "project"
        self.repo.mkdir()
        self.cfg.update({"local-email": "author@example.invalid", "local-repos": str(self.repo)})
        self.git(self.repo, "init", "-q", "-b", "main")
        service.initialize(self.db, self.cfg)

    def git(self, repo, *args):
        return subprocess.check_output(
            ["git", "-C", repo, "-c", "user.name=Example", "-c", "user.email=" + self.cfg["local-email"],
             "-c", "core.hooksPath=/dev/null", *args], input="", text=True,
        ).strip()

    def tip(self, title, parent=None, branch="main"):
        tree = self.git(self.repo, "mktree")
        commit = self.git(self.repo, "commit-tree", tree, "-m", title, *(["-p", parent] if parent else []))
        self.git(self.repo, "update-ref", "refs/heads/" + branch, commit)
        return commit

    def sync(self):
        return service.run_source(self.db, self.paths, self.cfg, "local_git")

    def test_two_moving_branches_then_no_changes(self):
        root = self.tip("Root")
        side = self.tip("Side", root, "topic")
        self.assertTrue(self.sync())
        main = self.tip("Next", root)
        other = self.tip("Other", side, "topic")
        with patch.object(local_git, "git", wraps=local_git.git) as git:
            self.assertTrue(self.sync())
            logs = [args[1] for args, _ in git.call_args_list if args[1][0] == "log"]
            self.assertEqual(len(logs), 1)
            self.assertTrue({"^" + root, "^" + side}.issubset(logs[0]))
            git.reset_mock()
            self.assertTrue(self.sync())
            self.assertFalse(any(args[1][0] == "log" for args, _ in git.call_args_list))
        self.assertEqual(self.active_ids("local_git"), {root, side, main, other})

    def test_rewrite_preserves_shared_history_and_retires_only_unreachable_commits(self):
        common = self.tip("Shared")
        mirror = self.paths.data / "mirror"
        self.git(self.repo, "clone", "-q", "--local", str(self.repo), str(mirror))
        self.cfg["local-repos"] += "\n" + str(mirror)
        service.initialize(self.db, self.cfg)
        old = self.tip("Before rewrite", common)
        side = self.tip("Deleted branch", common, "topic")
        self.assertTrue(self.sync())
        new = self.tip("New history")
        self.git(self.repo, "update-ref", "-d", "refs/heads/topic")
        self.assertTrue(self.sync())
        self.assertEqual(self.active_ids("local_git"), {common, new})
        self.assertEqual(self.retired_ids("local_git"), {old, side})
        for repo in (self.repo, mirror):
            self.git(repo, "update-ref", "-d", "refs/heads/main")
        self.assertTrue(self.sync())
        self.assertEqual(database.effective(self.db, "local_git"), {})
        self.assertEqual(self.db.execute("SELECT count(*) FROM activity_events").fetchone()[0], 4)

    def test_incomplete_or_broken_repository_cannot_retire_cached_commits(self):
        root = self.tip("Before")
        self.assertTrue(self.sync())
        cursor = self.db.execute("SELECT cursor FROM history").fetchone()[0]
        new = self.tip("After")
        broken = self.repo / ".git/refs/heads/broken"
        broken.write_text("bad ref\n")
        self.assertFalse(self.sync())
        self.assertEqual(self.db.execute("SELECT cursor FROM history").fetchone()[0], cursor)
        broken.unlink()
        shallow = self.repo / ".git/shallow"
        shallow.write_text(new + "\n")
        self.assertTrue(self.sync())
        self.assertEqual(self.active_ids("local_git"), {root, new})
        shallow.unlink()
        self.assertTrue(self.sync())
        self.assertEqual(self.active_ids("local_git"), {new})

    def test_truncated_rewrite_does_not_advance_the_cursor(self):
        old = self.tip("Before")
        self.assertTrue(self.sync())
        new = self.tip("Replacement")
        read = local_git.git

        def truncated(path, args, **kwargs):
            if args[0] == "log":
                return SimpleNamespace(stdout="", stderr="")
            return read(path, args, **kwargs)

        with patch.object(local_git, "git", side_effect=truncated):
            self.assertFalse(self.sync())
        self.assertEqual(self.active_ids("local_git"), {old})
        self.assertTrue(self.sync())
        self.assertEqual(self.active_ids("local_git"), {new})


def collection(*rows, hidden=False, next_page=None, total=None):
    groups = {}
    for repo, day, count in rows:
        group = groups.setdefault(repo, {
            "repository": {"id": repo, "nameWithOwner": "example/" + repo, "isPrivate": repo == "private"},
            "contributions": {"nodes": [], "pageInfo": {"hasNextPage": bool(next_page), "endCursor": next_page}},
        })
        group["contributions"]["nodes"].append({"occurredAt": day + "T21:00:00Z", "commitCount": count})
    return {"hasAnyRestrictedContributions": hidden, "totalRepositoriesWithContributedCommits": len(groups),
            "totalCommitContributions": sum(row[2] for row in rows) if total is None else total,
            "commitContributionsByRepository": list(groups.values())}


class GitHubRecovery(SourceStore):
    def setUp(self):
        super().setUp()
        self.cfg["github-user"] = "example"
        service.initialize(self.db, self.cfg)

    def sync(self, after_days, *pages, years=(2026,), viewer="account"):
        identity = {"login": "example", "contributionsCollection": {"contributionYears": list(years)}}
        responses = [{"viewer": {"id": viewer}, "user": {"id": "example", **data}}
                     for data in [identity, *({"contributionsCollection": page} for page in pages)]]
        with patch.object(github, "now", return_value=NOW + timedelta(days=after_days)), \
                patch.object(github, "graphql", side_effect=responses):
            return service.run_source(self.db, self.paths, self.cfg, "github")

    def test_full_verification_retires_only_days_in_queried_utc_years(self):
        last_year = collection(("r", "2025-12-31", 1))
        this_year = collection(("r", "2026-08-08", 3))
        self.assertTrue(self.sync(0, last_year, this_year, years=(2025, 2026)))
        self.assertTrue(self.sync(1, collection()))
        self.assertEqual(sum(database.effective(self.db, "github").values()), 4)
        self.assertTrue(self.sync(31, collection()))
        # The unqueried December 31 record falls on January 1 in Vietnam.
        self.assertEqual(database.effective(self.db, "github"), {"2026-01-01": 1})
        self.assertEqual(self.retired_ids("github"), {"r:2026-08-08"})
        self.assertTrue(self.sync(62, this_year))
        self.assertEqual(sum(database.effective(self.db, "github").values()), 4)

    def test_restricted_access_or_changed_viewer_cannot_confirm_removals(self):
        initial = collection(("public", "2026-08-01", 3), ("private", "2026-08-01", 7))
        self.assertTrue(self.sync(0, initial))
        self.assertTrue(self.sync(31, collection(("public", "2026-08-01", 1), hidden=True)))
        self.assertTrue(self.sync(62, collection(), viewer="other"))
        self.assertEqual(sum(database.effective(self.db, "github").values()), 10)
        self.assertTrue(self.sync(93, collection(), viewer="other"))
        self.assertEqual(self.active_ids("github"), {"private:2026-08-01"})
        self.assertTrue(self.sync(124, collection(("private", "2026-08-02", 2)), viewer="other"))
        self.assertEqual(self.active_ids("github"), {"private:2026-08-02"})

    def test_verified_count_reduction_keeps_the_original_in_history(self):
        self.assertTrue(self.sync(0, collection(("r", "2026-08-01", 3))))
        self.assertTrue(self.sync(31, collection(("r", "2026-08-01", 2))))
        self.assertEqual(sum(database.effective(self.db, "github").values()), 2)
        self.assertEqual(self.retired_ids("github"), {"r:2026-08-01"})
        saved = self.db.execute("SELECT activity_count FROM activity_events WHERE stream LIKE '%:retired:%'")
        self.assertEqual(saved.fetchone()[0], 3)

    def test_pages_must_agree_before_publication(self):
        self.assertTrue(self.sync(0, collection(("r", "2026-08-01", 3))))
        cursor = database.cursor_for(self.db, "github:example")
        first = collection(("r", "2026-08-02", 1), total=2, next_page="next")
        for last in (collection(), collection(("r", "2026-08-02", 1), total=2),
                     collection(("r", "2026-08-03", 1), total=3), collection(hidden=None)):
            with self.subTest(last=last):
                self.assertFalse(self.sync(31, first, last))
                self.assertEqual(self.active_ids("github"), {"r:2026-08-01"})
                self.assertEqual(database.cursor_for(self.db, "github:example"), cursor)
        self.assertTrue(self.sync(31, first, collection(("r", "2026-08-03", 1), total=2)))
        self.assertEqual(self.active_ids("github"), {"r:2026-08-02", "r:2026-08-03"})


class CalendarRecovery(SourceStore):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(gcal, "now", return_value=NOW))
        self.event = {"calendar": "Work", "id": "1", "summary": "Team",
                      "start": "2026-08-10T13:00:00Z", "end": "2026-08-10T14:00:00Z"}

    def sync_cli(self, *items):
        result = SimpleNamespace(returncode=0, stdout=json.dumps(items))
        with patch.dict(sys.modules, {"gi": None}), patch.object(gcal, "_load_eds_modules", side_effect=ImportError), \
                patch("shutil.which", return_value="/fixture/gcalendar"), patch("subprocess.run", return_value=result):
            return service.run_source(self.db, self.paths, self.cfg, "gcal")

    def calendar(self):
        return statistics.schedule_snapshot(self.db, self.cfg, NOW.date())

    def test_registry_outage_preserves_cache_and_sets_a_retry(self):
        try:
            from gi.repository import GLib
        except ImportError:
            self.skipTest("Requires PyGObject")
        self.assertTrue(self.sync_cli(self.event))
        cached = self.calendar()["events"]
        unavailable = SimpleNamespace(SourceRegistry=SimpleNamespace())
        with patch.object(unavailable.SourceRegistry, "new_sync", create=True, side_effect=GLib.Error("offline")), \
                patch.object(gcal, "_load_eds_modules", return_value=(unavailable, None, None)), \
                patch.object(gcal, "fetch_cli_schedule", side_effect=gcal.SyncError("disconnected", "Offline")):
            self.assertFalse(service.run_source(self.db, self.paths, self.cfg, "gcal"))
        status = self.db.execute("SELECT * FROM sync_state WHERE source='gcal'").fetchone()
        self.assertEqual(status["status"], "disconnected")
        self.assertGreater(status["retry_at"], time.time())
        self.assertEqual(self.calendar()["events"], cached)
        self.assertTrue(self.sync_cli(self.event))
        self.assertEqual(self.calendar()["sync"]["status"], "connected")

    def test_partial_calendar_keeps_last_complete_window_while_others_refresh(self):
        study = dict(self.event, calendar="Study", summary="Geometry")
        self.assertTrue(self.sync_cli(self.event, study))
        malformed = {"calendar": "Work", "id": "1", "summary": "Missing start"}
        later = NOW + timedelta(minutes=15)
        with patch.object(gcal, "now", return_value=later):
            self.assertTrue(self.sync_cli(dict(self.event, id="2"), malformed, dict(study, summary="Algebra")))
            self.assertEqual({e["title"] for e in self.calendar()["events"]}, {"Team", "Algebra"})
            cals = {c["name"]: c for c in self.calendar()["calendars"]}
            self.assertEqual(cals["Work"]["lastSynced"], NOW.isoformat())
            self.assertTrue(cals["Work"]["syncError"])
            self.assertEqual(cals["Study"]["lastSynced"], later.isoformat())
            self.assertFalse(cals["Study"]["syncError"])
        self.assertFalse(self.sync_cli(malformed))
        self.assertEqual({e["title"] for e in self.calendar()["events"]}, {"Team", "Algebra"})
        self.assertTrue(self.sync_cli(dict(self.event, summary="Revised"), study))
        self.assertTrue(all(not c["syncError"] for c in self.calendar()["calendars"]))

    def test_cancellations_are_filtered_before_metrics_and_upcoming_limit(self):
        cancelled = [dict(self.event, id=str(i), status="cancelled") for i in range(14)]
        self.assertTrue(self.sync_cli(*cancelled, dict(self.event, id="kept", summary="Tentative", status="tentative")))
        report = build_schedule_analytics(self.db, resolve_date_window(NOW.date(), "7d"),
                                          NOW.date().isoformat(), ZoneInfo(self.cfg["timezone"]))
        self.assertEqual([e["title"] for e in self.calendar()["events"]], ["Tentative"])
        self.assertEqual([e["summary"] for e in report["upcoming_events"]], ["Tentative"])
        self.assertEqual(sum(report["daily_series"]["events"]), 1)
        self.assertEqual(sum(report["daily_series"]["timed_minutes"]), 60)
        self.assertEqual(report["load"][-1]["busy"], 60)

    def test_elapsed_minutes_are_split_at_local_midnights_across_clock_changes(self):
        zone = ZoneInfo("America/New_York")
        for day, start, end, expected in (
            ("2026-03-08", "2026-03-08T04:30:00Z", "2026-03-09T04:30:00Z", 23 * 60),
            ("2026-11-01", "2026-11-01T03:30:00Z", "2026-11-02T05:30:00Z", 25 * 60),
        ):
            with self.subTest(day=day):
                parts, hour, total = _split_timed_minutes_by_day(start, end, "", "", "", "", zone, day, day)
                self.assertEqual((parts, hour, total), ({day: expected}, 23, expected + 60))

        start = datetime(2026, 11, 1, 1, 45, tzinfo=zone, fold=0)
        end = datetime(2026, 11, 1, 1, 15, tzinfo=zone, fold=1)
        record = gcal.build_event_record("work", "1", "Overnight", all_day=False,
                                         start_dt=start, end_dt=end, zone=zone)
        parts, _, total = _split_timed_minutes_by_day(*record[3:9], zone, "2026-11-01", "2026-11-01")
        self.assertEqual((parts, total), ({"2026-11-01": 30}, 30))
