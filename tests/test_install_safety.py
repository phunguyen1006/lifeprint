"""Exercise the profile switch without running systemd, touching real user data or opening a provider."""
import contextlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from lifeprint import database
from scripts import deploy


class InstallSafety(unittest.TestCase):
    def setUp(self):
        self.temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.stage = Path(self.temporary)
        self.inst = deploy.Install(self.stage)
        self.db = self.inst.data / 'lifeprint.sqlite3'
        self.inst.prepare_storage()

    def test_pulse_only_appends_and_removes_its_own_applet(self):
        panels = ["2:1:bottom", "1:0:top"]
        before = ["panel1:left:4:anki-pulse@phu:22", "panel1:right:0:tray-overflow@phu:24"]
        after, counter = deploy.panel_entries(before, panels, 3, True)
        self.assertEqual(after, before + ["panel1:center:0:lifeprint-pulse@phu:25"])
        self.assertEqual(deploy.panel_entries(after, panels, counter, True), (after, 26))
        self.assertEqual(deploy.panel_entries(after, panels, counter, False), (before, 26))
        with self.assertRaises(RuntimeError):
            deploy.panel_entries(before, panels[:1], 26, True)

    def old_profile(self):
        with contextlib.closing(sqlite3.connect(self.db)) as db:
            db.executescript(database.BASE + "PRAGMA user_version=1;")
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("INSERT INTO app_state VALUES('kept','42')")
            db.commit()
        self.inst.app.mkdir()
        (self.inst.app / '.lifeprint-owned').write_text(deploy.UUID+'\n')
        self.inst.cli.write_text("old program")
        (self.inst.conf/'lifeprint/config.json').write_text('{"auto-sync":false}')
        (self.inst.cache/'lifeprint/snapshot.json').write_text('{"old":true}')

    def check_database(self, path, version):
        with contextlib.closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], version)
            self.assertEqual(db.execute("SELECT value FROM app_state WHERE key='kept'").fetchone(), ("42",))
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))

    def test_db_commit_failure_restores_original_files_and_schema(self):
        self.old_profile()
        real = deploy.activate_files

        def simulate(files, commit):
            def fail():
                self.assertNotEqual(self.inst.cli.read_text(), "old program")
                with contextlib.closing(sqlite3.connect(self.db,timeout=0.01)) as writer:
                    with self.assertRaisesRegex(sqlite3.OperationalError, "locked"):
                        writer.execute("INSERT INTO app_state VALUES('other','1')")
                raise sqlite3.OperationalError("simulated final commit failure")
            real(files, fail)

        with patch.object(deploy, "activate_files", side_effect=simulate):
            with self.assertRaisesRegex(sqlite3.OperationalError, "simulated final commit"):
                self.inst.install_files(None)
        self.check_database(self.db, 1)
        self.assertEqual(self.inst.cli.read_text(), "old program")
        self.assertFalse(self.inst.desk.exists())
        self.assertEqual((self.inst.conf/'lifeprint/config.json').read_text(), '{"auto-sync":false}')
        self.assertEqual((self.inst.cache/'lifeprint/snapshot.json').read_text(), '{"old":true}')
        self.check_database(next(self.inst.data.glob("pre-v*-*.sqlite3")), 1)

    def test_success_carries_history_and_preserves_backup(self):
        self.old_profile()
        self.inst.install_files(None)
        self.check_database(self.db, database.VERSION)
        self.check_database(next(self.inst.data.glob("pre-v*-*.sqlite3")), 1)
        self.assertFalse(json.loads((self.inst.conf/'lifeprint/config.json').read_text())["auto-sync"])

    def test_legacy_backup_and_unowned_manifest_are_preserved(self):
        self.inst.install_files(None)
        self.inst.host.write_text('{"owner":"different"}')
        (self.inst.app/"previous backup").write_text("older backup")
        self.inst.uninstall(False)
        self.assertEqual(self.inst.host.read_text(), '{"owner":"different"}')
        self.assertEqual((self.inst.backup_dir/"previous backup").read_text(),"older backup")

    def test_missing_extension_script_fails_check(self):
        self.inst.install_files(None)
        (self.inst.app/"lifeprint/bridge/capture.js").unlink()
        with self.assertRaisesRegex(ValueError, 'capture.js'):
            self.inst.check()

    def test_busy_writer_cancels_before_publication(self):
        self.old_profile()
        with deploy.prepare_profile(self.inst, deploy.ROOT/"scripts/lifeprintctl", ["init"], deploy.require_run):
            with self.assertRaisesRegex(RuntimeError,"busy"):
                self.inst.install_files(None)
        self.assertEqual(self.inst.cli.read_text(), "old program")
        self.check_database(self.db, 1)

    def test_service_stop_timeout_restarts_previous_program(self):
        self.old_profile()
        self.inst.stage = None
        with (patch.object(self.inst, "bus", return_value=True),
              patch.object(deploy, "run", return_value=subprocess.CompletedProcess([], 0)),
              patch.object(deploy, "require_run", side_effect=subprocess.TimeoutExpired("stop", 110)) as control,
              patch.object(self.inst, "start") as restart,
              self.assertRaises(subprocess.TimeoutExpired)):
            self.inst.install_files(None)
        control.assert_called_once_with(["systemctl", "--user", "stop", deploy.UNIT], timeout=110)
        restart.assert_called_once_with()
        self.assertEqual(self.inst.cli.read_text(), "old program")
        self.check_database(self.db, 1)

    def test_chrome_first_run_after_install_is_optional_and_foreign_host_is_left_alone(self):
        self.inst.stage = None
        with (patch.object(self.inst, "start"), patch.object(self.inst, "activation"), patch.object(self.inst, "panel"),
              patch.object(self.inst, "bus", return_value=False)):
            self.inst.install_files(None)
            self.assertFalse((self.inst.app / ".bridge-registered").exists())
            self.inst.host.parent.mkdir(parents=True)
            with (patch.object(self.inst, "control", side_effect=RuntimeError("reached health check")),
                  self.assertRaisesRegex(RuntimeError, "reached health check")):
                self.inst.check()
            self.inst.host.write_text('{"owner":"different"}')
            with self.assertRaisesRegex(RuntimeError, "different application"):
                self.inst.install_files(None)
            self.assertEqual(self.inst.host.read_text(), '{"owner":"different"}')
