import contextlib
import json
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]


class DeployTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.stage=Path(tmp.name)/"Mint profile"
        self.cli=self.stage/"share/lifeprint/app/lifeprintctl"
        self.cache=self.stage/"cache/lifeprint"
        self.cfg=self.stage/"config/lifeprint/config.json"
        self.desk=self.stage/"share/cinnamon/desklets/lifeprint@phu"
        self.env={**os.environ,"XDG_DATA_HOME":str(self.stage/"share"),"XDG_CONFIG_HOME":str(self.stage/"config"),
                  "XDG_CACHE_HOME":str(self.stage/"cache")}
        self.install()

    def shell(self,script,*args,check=True,input=None):
        return subprocess.run([ROOT/"scripts"/script,"--stage",self.stage,*args],capture_output=True,text=True,
                              check=check,input=input,timeout=20)

    def install(self):
        self.shell("install.sh")

    def command(self,*args):
        out=subprocess.run([self.cli,*args],env=self.env,capture_output=True,text=True,check=True,timeout=12)
        return json.loads(out.stdout)

    def wait(self,predicate):
        end=time.monotonic()+8
        while time.monotonic()<end:
            if predicate():return
            time.sleep(.05)
        self.fail("Timed out waiting for the service")

    def test_upgrade_check_uninstall_preserve_and_purge(self):
        self.command("config","--patch",'{"anki-rollover":3,"auto-sync":false}')
        sample=self.stage/"sample.csv"
        sample.write_text("date,count\n2024-02-29,18\n")
        self.command("import",str(sample),"--source","anki")
        self.install()
        self.assertEqual(self.command("config")["anki-rollover"],3)
        self.assertEqual(self.command("day","anki","2024-02-29")["details"]["anki"]["count"],18)
        self.assertIn("service_running",self.shell("check.sh").stdout)
        self.assertEqual(self.cfg.stat().st_mode & 0o777,0o600)
        self.assertTrue(list((self.stage/"share/lifeprint/backups").glob("*/lifeprint@phu")))
        self.shell("uninstall.sh")
        self.assertTrue(self.cfg.is_file())
        self.assertTrue((self.stage/"share/lifeprint/lifeprint.sqlite3").exists())
        self.assertFalse(self.desk.exists())
        self.install()
        self.assertEqual(self.command("day","anki","2024-02-29")["details"]["anki"]["count"],18)
        self.shell("uninstall.sh","--purge",input="cancel\n")
        self.assertTrue(self.desk.is_dir())
        self.shell("uninstall.sh","--purge",input="PURGE lifeprint\n")
        self.assertFalse(self.cfg.exists())
        self.assertTrue(sample.is_file())

    def test_relative_cli_files_survive_upgrade_and_uninstall(self):
        import sqlite3
        folder = self.stage / "User files"
        folder.mkdir()
        def call(*args):
            return subprocess.run([self.cli, *args], env=self.env, cwd=folder, check=True,
                                  capture_output=True, text=True, timeout=15)
        (folder / "daily.csv").write_text("date,count\n2024-02-29,18\n")
        call("import", "daily.csv", "--source", "anki")
        call("export", "csv", "my export.csv", "--source", "anki")
        saved = folder / "my backup.sqlite3"
        self.assertEqual(json.loads(call("backup", saved.name).stdout)["backup"], str(saved))
        self.assertFalse((self.cli.parent / saved.name).exists())
        self.install()
        self.shell("uninstall.sh")
        self.assertIn("2024-02-29", (folder / "my export.csv").read_text())
        with contextlib.closing(sqlite3.connect(saved.as_uri()+"?mode=ro", uri=True)) as db:
            self.assertEqual(db.execute("SELECT count FROM daily_counts WHERE date='2024-02-29'").fetchone(), (18,))

    def test_collision_preserves_unrelated_target(self):
        marker=self.desk/".lifeprint-owned"
        marker.unlink()
        self.assertNotEqual(self.shell("install.sh",check=False).returncode,0)
        self.assertTrue((self.desk/"desklet.js").is_file())
        self.assertNotEqual(self.shell("uninstall.sh",check=False).returncode,0)

    def test_upgrade_normalizes_only_the_managed_installation(self):
        database = self.stage / "share/lifeprint/lifeprint.sqlite3"
        unit = self.stage / "config/systemd/user/lifeprint.service"
        program = self.cli.parent / "lifeprint/__main__.py"
        desklet = self.desk / "desklet.js"
        external = self.stage / "personal-file"
        external.write_text("keep")
        external.chmod(0o644)
        (self.desk / "legacy-link").symlink_to(external)
        for directory in (self.desk, database.parent, self.cfg.parent, self.cache):
            directory.chmod(0o775)
        for path in (program, desklet, database, self.cfg, unit):
            path.chmod(0o664)
        self.install()
        for path in (self.desk, self.cli, program.parent, database.parent, self.cfg.parent, self.cache):
            self.assertEqual(path.stat().st_mode & 0o777, 0o700, str(path))
        for path in (program, desklet, database, self.cfg, unit):
            self.assertEqual(path.stat().st_mode & 0o777, 0o600, str(path))
        saved = next((database.parent / "backups").glob("*/lifeprint@phu/desklet.js"))
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertTrue(saved.with_name("legacy-link").is_symlink())
        self.assertEqual(external.stat().st_mode & 0o777, 0o644)
        self.assertEqual(external.read_text(), "keep")

    def test_upgrade_recovers_chess_from_cinnamon_only_once(self):
        meta = self.desk / "metadata.json"
        meta.write_text(json.dumps({**json.loads(meta.read_text()), "version": "1.0.0"}))
        self.command("config", "--patch", '{"anki-rollover":3}')
        native = self.stage / "config/cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
        native.parent.mkdir(parents=True)
        native.write_text(json.dumps({"chess-provider": {"value":"chess.com"},
                                      "chesscom-user": {"value":"Player-Test"}}))
        self.install()
        cfg = self.command("config")
        self.assertEqual(cfg["chesscom-user"], "player-test")
        self.assertEqual(cfg["anki-rollover"], 3)
        self.assertEqual(self.command("status")["sources"]["chess"]["status"], "pending")
        self.command("config", "--patch", '{"chesscom-user":""}')
        self.install()
        self.assertEqual(self.command("config")["chesscom-user"], "")

    def test_install_connects_journal_vault_and_readest_database(self):
        vault = self.stage / "Phu's Journaling"
        (vault / ".obsidian/plugins/journal-insights").mkdir(parents=True)
        (vault / ".obsidian/plugins/journal-insights/data.json").write_text(json.dumps({"dailyFolder": "01 Daily"}))
        (vault / "01 Daily").mkdir()
        (vault / "01 Daily/2024-02-29.md").write_text("one two three four")

        readest_dir = self.stage / "Readest"
        readest_dir.mkdir()
        import sqlite3
        with sqlite3.connect(readest_dir / "statistics.db") as db:
            db.executescript(
                "CREATE TABLE book(id integer PRIMARY KEY, title text, authors text, md5 text);"
                "CREATE TABLE page_stat_data(id_book integer, page integer, start_time integer, duration integer, total_pages integer);"
                "INSERT INTO book VALUES (1, 'Sample Book', 'Author', 'h1');"
                "INSERT INTO page_stat_data VALUES (1, 1, 1709164800, 300, 100);"
            )

        self.shell("install.sh", "--journal-vault", str(vault), "--readest-path", str(readest_dir))
        self.assertEqual(self.command("day", "journal", "2024-02-29")["details"]["journal"]["count"], 4)
        self.assertEqual(self.command("day", "readest", "2024-02-29")["details"]["readest"]["count"], 5)

    def test_service_requests_pause_stop_and_restart(self):
        self.command("config","--patch",'{"auto-sync":false}')
        proc=subprocess.Popen([self.cli,"serve"],env=self.env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            self.wait(lambda:(self.cache/"service.json").exists())
            self.assertTrue(self.command("status")["service_running"])
            self.assertEqual(self.command("sync","chess"),{"queued":"chess"})
            self.wait(lambda:not list((self.cache/"requests").glob("*.json")))
            state=self.command("status")["sources"]["chess"]
            self.assertEqual(state["status"],"needs_configuration")
            stamp=state["last_sync_completed"]
            self.command("config","--patch",'{"enabled":false}')
            self.command("refresh","chess")
            self.wait(lambda:not list((self.cache/"requests").glob("*.json")))
            self.assertEqual(self.command("status")["sources"]["chess"]["last_sync_completed"],stamp)
        finally:
            proc.terminate();proc.wait(timeout=7)
        self.assertEqual(proc.returncode,0)
        self.assertFalse(self.command("status")["service_running"])
        self.assertFalse(json.loads((self.cache/"service.json").read_text())["running"])
        self.command("config","--patch",'{"enabled":true}')
        self.command("refresh","chess")
        proc=subprocess.Popen([self.cli,"serve"],env=self.env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            self.wait(lambda:not list((self.cache/"requests").glob("*.json")))
            self.assertNotEqual(self.command("status")["sources"]["chess"]["last_sync_completed"],stamp)
        finally:
            proc.terminate();proc.wait(timeout=7)
