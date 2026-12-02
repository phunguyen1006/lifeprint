# Testing Lifeprint

The Python suite exercises the Statistics HTTP handler with in-memory requests, including Demo mode transitions and session checks. A separate integration test starts a real loopback listener on hosts that permit it. Native tests run the desklet using Cinnamon's CJS runtime.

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
| Obsidian Journal | Journal Insights 0.8 cleanup parity (frontmatter, code fences, callouts, images, hidden HTML, template headings), date resolution, longest-note conflict handling, symlink/outside-folder exclusion, edit/delete reconciliation, on-demand daily-note resolution |
| Readest | Auto-discovery from XDG data and `settings.json` (`customRootDir`), live uncheckpointed WAL reading, 15-minute quarter-hour local-day folding across time zones, `< 60s` streak threshold, multi-book minute apportionment, unchanged-file short-circuit, delete reconciliation |
| Super Productivity | Distinct tracked tasks across active and archived copies, aggregate minute rounding, sub-minute activity, backup rotation and failures, corrected history, and both daily metrics in tooltips and exports |
| ActivityWatch | `aw-server` & `aw-server-rust` database/WAL discovery, midnight/DST interval splitting, overlap merging, `0m active` vs `No recording`, timezone changes, and source preservation |
| GitHub & Local Git | Commit-only GraphQL queries, single-repo cursor pagination, multi-repo window bisection, rate-limit backoff, author-filtered incremental `git log` |
| Import, export & daemon | CSV/JSON and `Snapshot.games` imports, preview mode, conflict rollback, exclusive exports, atomic snapshot replacement, corrupt-config recovery, pause/resume, `SIGTERM` shutdown |
| Installer & lifecycle | Isolated `--stage` install, `--journal-vault` and `--readest-path` provisioning, upgrade backup, Cinnamon chess recovery from 1.0.0, collision guard, history-preserving uninstall, `--purge` confirmation |
| Privacy and releases | Demo isolation, account and deck changes, scoped and full-history exports, credential checks, input limits, stable Readest copies, installer permissions, and release archives built from tagged Git contents |
| Native Cinnamon CJS & Cairo | Loads `desklet.js` and `themes.js` with Cinnamon typelibs, validates settings, custom gallery widgets, and single-family St CSS fonts, renders Year, Month, and Week heatmaps across all 14 themes to Cairo (with or without calendar axes), verifies persistent fit-to-screen monitor tracking, guarded desktop resize, auto-hide header chrome, multi-heatmap tooltips, year hit-testing across 146,097 dates, and resource teardown |
