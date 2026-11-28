# Testing Lifeprint

## 1.3.0

**80 Python tests (79 headless-compatible + 1 PyGObject/Pycairo offscreen test) and 9 native Cinnamon CJS test groups pass.**

```bash
cd lifeprint
python3 -m unittest discover -s tests -v
./scripts/test-native.sh
```

| Area | Verified behavior |
| --- | --- |
| SQLite & migrations | Preserves unrelated SQLite files, v1 → v2 → v3 migrations with automatic `pre-v3-*.sqlite3` backup, English status/title migration without altering user commit/deck text, deduplication, triggers, rollback on partial failure |
| Dates & statistics | Leap years, New Year's Eve streaks, spring/autumn DST transitions, time zone re-indexing, Anki rollover hours, custom and quartile thresholds, 6-source Combined heatmap |
| Chess.com & Lichess | Closed monthly archive caching, `ETag`/`304` handling, malformed archive rejection, interrupted NDJSON streams, multi-day ongoing Lichess games |
| AnkiConnect | Paginated `/api/v1` `reviews.list`, legacy `cardReviews` cursors, nested deck deduplication, daily summary fallback, mid-sync profile switch rollback, weekly late-review reconciliation, secret redaction |
| Obsidian Journal | Journal Insights 0.8 cleanup parity (frontmatter, code fences, callouts, images, hidden HTML, template headings), date resolution, longest-note conflict handling, symlink/outside-folder exclusion, edit/delete reconciliation |
| Readest | Auto-discovery from XDG data and `settings.json` (`customRootDir`), live uncheckpointed WAL reading, 15-minute quarter-hour local-day folding across time zones, `< 60s` streak threshold, multi-book minute apportionment, unchanged-file short-circuit, delete reconciliation |
| Super Productivity | Distinct tracked tasks across active and archived copies, aggregate minute rounding, sub-minute activity, backup rotation and failures, corrected history, and both daily metrics in tooltips and exports |
| ActivityWatch | `aw-server` & `aw-server-rust` database/WAL discovery, midnight/DST interval splitting, overlap merging, `0m active` vs `No recording`, timezone changes, and source preservation |
| GitHub & Local Git | Commit-only GraphQL queries, single-repo cursor pagination, multi-repo window bisection, rate-limit backoff, author-filtered incremental `git log` |
| Import, export & daemon | CSV/JSON and `Snapshot.games` imports, preview mode, conflict rollback, exclusive exports, atomic snapshot replacement, corrupt-config recovery, pause/resume, `SIGTERM` shutdown |
| Installer & lifecycle | Isolated `--stage` install, `--journal-vault` and `--readest-path` provisioning, upgrade backup, Cinnamon chess recovery from 1.0.0, collision guard, history-preserving uninstall, `--purge` confirmation |
| Native Cinnamon CJS & Cairo | CJS 115.1 loads `desklet.js` with Cinnamon typelibs, validates every `settings-schema.json` key and callback, renders all heatmaps and the Year overview card to Cairo, verifies hit-testing across all 146,097 days from 2000–2399, tests responsive card/toolbar geometry, and checks resource teardown |
