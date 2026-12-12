# Testing Lifeprint

The Python suite exercises the Statistics HTTP handler with in-memory requests, including Demo mode transitions and session checks. A separate integration test starts a real loopback listener on hosts that permit it. Native tests run the desklet using Cinnamon's CJS runtime. The WebKit smoke test uses a graphical GTK3 session and checks all five Statistics tabs. CI runs both through Xvfb.

```bash
cd lifeprint
python3 -m unittest discover -s tests -v
./scripts/test-native.sh
/usr/bin/python3 tests/webkit_smoke.py
```

| Area | Verified behavior |
| --- | --- |
| SQLite & migrations | Preserves unrelated SQLite files, v1 → v9 migrations with automatic pre-upgrade backup, English status/title migration without altering user commit/deck text, deduplication, triggers, timezone redating for `activity_events` and `calendar_events`, rollback on partial failure |
| Dates & statistics | Leap years, New Year's Eve streaks, spring/autumn DST transitions, time zone re-indexing, Anki rollover hours, custom and quartile thresholds, 6-source Combined heatmap |
| Google Calendar | Evolution Data Server / `gcalendar` CLI JSON normalization, 48-bit/alpha hex color normalization, inclusive all-day conversion, midnight-ending timed splits, deletion reconciliation, safe URL filtering, headless CI behavior when `gi` is absent |
| Chess.com & Lichess | Closed monthly archive caching, `ETag`/`304` handling, malformed archive rejection, interrupted NDJSON streams, multi-day ongoing Lichess games |
| AnkiConnect | Paginated `/api/v1` `reviews.list`, legacy `cardReviews` cursors, nested deck deduplication, daily summary fallback, mid-sync profile switch rollback, weekly late-review reconciliation, secret redaction |
| Obsidian Journal | Journal Insights 0.8 cleanup parity (frontmatter, code fences, callouts, images, hidden HTML, template headings), date resolution, longest-note conflict handling, symlink/outside-folder exclusion, edit/delete reconciliation, on-demand daily-note resolution |
| Readest | Auto-discovery from XDG data and `settings.json` (`customRootDir`), live uncheckpointed WAL reading, 15-minute quarter-hour local-day folding across time zones, `< 60s` streak threshold, multi-book minute apportionment, unchanged-file short-circuit, delete reconciliation |
| Super Productivity | Distinct tracked tasks across active and archived copies, aggregate minute rounding, sub-minute activity, backup rotation and failures, corrected history, both daily metrics in tooltips/exports, plus v20+ Local REST API two-way task sync (`127.0.0.1` check, `Authorization` token redaction, `rgb()`/`#hex` project color normalization, offline `sp_pending_ops` FIFO ID remap flush & optimistic overlay) |
| ActivityWatch | `aw-server` & `aw-server-rust` database/WAL discovery, midnight/DST interval splitting, overlap merging, `0m active` vs `No recording`, timezone changes, and source preservation |
| GitHub & Local Git | Commit-only GraphQL queries, single-repo cursor pagination, multi-repo window bisection, rate-limit backoff, author-filtered incremental `git log` |
| Import, export & daemon | CSV/JSON and `Snapshot.games` imports, preview mode, conflict rollback, exclusive exports, atomic snapshot replacement, corrupt-config recovery, pause/resume, `SIGTERM` shutdown |
| Installer & lifecycle | Isolated `--stage` install, `--journal-vault` and `--readest-path` provisioning, upgrade backup, Cinnamon chess recovery from 1.0.0, collision guard, history-preserving uninstall, `--purge` confirmation |
| Privacy and releases | Demo isolation, account and deck changes, scoped and full-history exports, credential checks, input limits, stable Readest copies, installer permissions, and release archives built from tagged Git contents |
| Native Cinnamon CJS & Cairo | Loads `desklet.js`, `schedule.js`, `tasks.js`, and `themes.js` with Cinnamon typelibs, validates 123 settings, custom gallery widgets, and single-family St CSS fonts, renders Year/Month/Week heatmaps across 14 themes plus minimalist B&W Month/Week/Agenda schedule canvases and interactive Tasks workspace (`Today`/`Open`/`Done`, project filter, quick add, live CLI dispatch, Demo isolation), verifies persistent fit-to-screen monitor tracking, guarded desktop resize, auto-hide header chrome, year hit-testing across 146,097 dates, and resource teardown |

The reliability fixtures exercise overlapping replay processes, uncertain task creation, calendar cache retention, credential migration, explicit zero versus missing coverage, and reopening an upgraded queue. They use temporary SQLite databases and simulated adapters.
