import json
from unittest.mock import patch

from lifeprint.__main__ import main
from lifeprint.adapters.journal import count_words, note_day
from lifeprint.config import configure
from lifeprint.database import cursor_for, effective
from lifeprint.service import initialize, run_source
from lifeprint.statistics import snapshot
from test_core import Store


class JournalTests(Store):
    def setUp(self):
        super().setUp()
        self.vault = self.paths.data / "A writer's vault"
        self.daily = self.vault / "01 Daily"
        self.daily.mkdir(parents=True)
        settings = self.vault / ".obsidian/plugins/journal-insights/data.json"
        settings.parent.mkdir(parents=True)
        settings.write_text(json.dumps({"dailyFolder": "01 Daily", "weeklyFolder": "01 Daily/Weekly"}))
        self.cfg["journal-vault"] = str(self.vault)
        initialize(self.db, self.cfg)

    def test_nested_unicode_note_reuses_cursor_and_repairs_missing_rows(self):
        from lifeprint.adapters.common import signature
        from lifeprint.database import Stage
        folder = self.daily / "Tháng ba"
        folder.mkdir()
        note = folder / "2024-03-10.MD"
        note.write_text("Một hai ba")
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "journal"))
        stream = self.db.execute("SELECT stream FROM source_config WHERE source='journal'").fetchone()[0]
        key = signature(note.relative_to(self.vault).as_posix())
        self.assertIn(key, cursor_for(self.db, stream)["files"])
        with patch.object(Stage, "add", side_effect=AssertionError("Re-staged unchanged notes")):
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "journal"))
        self.db.execute("DELETE FROM activity_events WHERE stream=?", (stream,))
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "journal"))
        self.assertEqual(effective(self.db, "journal"), {"2024-03-10": 3})

    def test_matches_journal_insights_cleanup_and_dates(self):
        raw = ("""---
journal-date: "2024-02-29"
data: another field
---
# Thursday, February 29, 2024
> [!journal]
# Pictures
![[portrait.png]]
![caption](photo.png)
# Nhật ký
A late-night walk. [[Landmark|Nearby bridge]].
BUTTON[open-today]
<p hidden>hidden words</p>
""" + "\x60\x60\x60dataview\nunrelated query goes here\n\x60\x60\x60\n")
        raw = raw.replace("\n", "\r\n")
        self.assertEqual(count_words(raw), 5)
        self.assertEqual(note_day("2024-02-28 - Daily", raw), "2024-02-28")
        self.assertEqual(note_day("Untitled", raw), "2024-02-29")
        self.assertEqual(note_day("February 29, 2024", ""), "2024-02-29")
        self.assertIsNone(note_day("2023-02-29 - Daily", raw))

    def test_counts_longest_daily_version_and_reconciles_edits(self):
        short = self.daily / "2024-02-29 - Daily.md"
        longer = self.daily / "2024-02-29 - Conflict.md"
        short.write_text("one two")
        longer.write_text("one two three four five")
        weekly = self.daily / "Weekly"
        weekly.mkdir()
        (weekly / "2024-03-01.md").write_text("not a daily note")
        (self.vault / "2024-03-01.md").write_text("outside the Daily folder")
        (self.daily / "2099-01-01.md").write_text("a future entry")
        (self.daily / "2024-03-02.md").symlink_to(self.vault / "2024-03-01.md")
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"journal"))
        self.assertEqual(effective(self.db,"journal"), {"2024-02-29":5})
        data = snapshot(self.db,self.cfg)["sources"]
        self.assertEqual(data["journal"]["years"]["2024"]["cuts"],[99,299,699])
        self.assertEqual(data["combined"]["days"]["2024-02-29"],1)
        active = self.db.execute("SELECT stream FROM source_config WHERE source='journal'").fetchone()[0]
        self.assertNotIn("Conflict", json.dumps(cursor_for(self.db,active)))
        with patch("lifeprint.adapters.journal.count_words", side_effect=AssertionError("unchanged notes read again")):
            self.assertTrue(run_source(self.db,self.paths,self.cfg,"journal"))
        longer.unlink()
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"journal"))
        self.assertEqual(effective(self.db,"journal"), {"2024-02-29":2})
        short.unlink()
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"journal"))
        self.assertEqual(effective(self.db,"journal"), {})

    def test_unavailable_folder_and_read_failure_keep_previous_counts(self):
        (self.daily / "2024-02-29.md").write_text("one two")
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"journal"))
        bad = self.daily / "2024-03-01.md"
        bad.write_bytes(b"\xff")
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"journal"))
        self.assertEqual(effective(self.db,"journal"), {"2024-02-29":2})
        self.daily.rename(self.vault / "Moved")
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"journal"))
        self.assertEqual(effective(self.db,"journal"), {"2024-02-29":2})
        settings = self.vault / ".obsidian/plugins/journal-insights/data.json"
        settings.unlink()
        settings.symlink_to(self.vault / "Moved/2024-02-29.md")
        self.assertFalse(run_source(self.db, self.paths, self.cfg, "journal"))
        self.assertEqual(self.db.execute("SELECT status FROM sync_state WHERE source='journal'").fetchone()[0],
                         "needs_configuration")

    def test_day_command_resolves_only_existing_daily_note_on_request(self):
        sub = self.daily / "Nested"
        sub.mkdir()
        short = self.daily / "2024-02-29.md"
        short.write_text("one")
        longer = sub / "A special # & entry.md"
        longer.write_text("---\njournal-date: 2024-02-29\n---\none two three")
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "journal"))
        configure(self.paths, {"journal-vault": str(self.vault)})
        with patch("lifeprint.__main__.Paths.current", return_value=self.paths):
            args = ["day", "anki", "2024-02-29"]
            self.assertNotIn("journal_note", main(args))
            self.assertEqual(main([*args, "--journal-note"])["journal_note"], str(longer))
            longer.write_text("---\njournal-date: 2024-03-01\n---\nchanged date")
            self.assertEqual(main([*args, "--journal-note"])["journal_note"], str(short))
            short.unlink()
            short.symlink_to(longer)
            self.assertIsNone(main([*args, "--journal-note"])["journal_note"])
            self.assertIsNone(main(["day", "combined", "2023-01-01", "--journal-note"])["journal_note"])
