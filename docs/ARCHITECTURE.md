# Architecture

Lifeprint runs as two independent user-space processes. Cinnamon loads the CJS desklet in the desktop shell, while a standard-library Python service manages source polling, SQLite persistence, and snapshot publishing.

| Component | Responsibility |
| --- | --- |
| `desklet/lifeprint@phu/desklet.js` | Cinnamon desklet lifecycle, settings bindings, source filter, day details, snapshot watching |
| `heatmap.js`, `calendar.js` | Per-source `St.DrawingArea` Cairo rendering, responsive geometry, pointer hit-testing |
| `demo.js` | Synthetic in-memory preview data when Demo mode is enabled |
| `lifeprint/adapters/` | Source-specific fetchers, input validation, and incremental cursors (`chess`, `anki`, `github`, `journal`, `readest`, `super_productivity`, `local_git`) |
| `lifeprint/database.py` | SQLite WAL schema (v11), migrations, staging tables, triggers, backups, and day detail queries |
| `lifeprint/statistics.py` | Annual summaries, streaks, quartile thresholds, Combined counts, and atomic snapshot publishing |
| `lifeprint/analytics.py`, `analytics_engine/` | Modular Personal Analytics engine (KPIs, equal-span comparisons, patterns, Tukey variability, Spearman/Pearson correlations, co-occurrence, records, per-source deep-dives, XP) with fingerprint LRU cache |
| `lifeprint/stats_ui.py`, `ui/`, `charts.py` | Standalone GTK3 + WebKit2 Personal Analytics Dashboard (`lifeprintctl stats-ui`) backed by a private token-scoped `127.0.0.1` loopback server, tree-shaken Apache ECharts, Inter WOFF2, and Cairo fallback painters |
| `lifeprint/service.py` | Sequential scheduler, exponential backoff, refresh request queue, and service heartbeat |
| `lifeprint/files.py` | Transactional CSV/JSON import (with preview) and exclusive export |

## Transactions and History

SQLite runs with `journal_mode=WAL`, a 15-second `busy_timeout`, and `PRAGMA user_version=11`. `activity_events` stores `(stream, external_id)` unique records with optional UTC timestamps, local dates, counts, `event`/`summary` kinds, titles, URLs, and JSON metadata. Triggers keep `daily_counts` synchronized inside the same transaction, and `daily_activity` resolves effective daily totals (preferring `event` rows over `summary` rows within a stream).

`source_config` maps each source to its active stream signature, `history` stores per-stream cursors and last success timestamps, and `sync_state` tracks status, error messages, notes, failure counts, and `retry_at` deadlines. Switching usernames, vaults, or deck filters switches streams without deleting historical streams. Changing `timezone` or `anki-rollover` re-indexes timestamped events in a single transaction.

Each sync writes incoming records into `temp.incoming` first and commits events plus the updated cursor atomically once all pages succeed. For `journal`, `readest`, and `super_productivity`, `remove_missing` reconciles edited or deleted local entries inside the same commit. A failed read discards the staged changes. Calendar reconciles one successfully read calendar and date window at a time. A partial read retains the other calendars and their last successful timestamps. Tasks mutations enter SQLite from the CLI and are replayed by the service. An uncertain create remains in the queue for reconciliation. Later commands can use the persisted mapping from the temporary task ID to the confirmed remote ID. Upgrading an older database creates a `pre-v11-*.sqlite3` backup before migrating.

## Smart Habits and Goals

Schema 11 builds `anki_daily` from existing events. On insert, update or delete, triggers mark affected stream and day pairs in `anki_dirty`. A move marks both dates or streams. The write transaction rebuilds only those pairs before commit. Reads with outstanding changes fall back to raw events. Daily rows retain separate decks and record kinds, so live streams still override imports, events override summaries and elapsed time is rounded after adding all decks.

`routines.Measurements` shares daily series across rules, goals and the planner for one snapshot. The daemon retains the latest active filters. Statistics uses its bounded process cache with database identity. Both key results by metric, filter, local day, time zone and dependencies. Activity filters include the selected stream and revisions of both live and imported records. Task filters use task revisions, with habit revisions for tag and series metadata. Thresholds and goal periods are evaluated against current settings on each request. Manual logs and goals based on another habit stay local to the read.

## Desklet IPC

`~/.cache/lifeprint/snapshot.json` contains daily counts, annual statistics, intensity cuts, and sync metadata for all sources, while individual event rows remain in SQLite. Clicking a cell invokes `lifeprintctl day <source> <YYYY-MM-DD>` asynchronously, fetching up to 24 records per source and rendering the latest 8 entries.

Snapshots are read inside a SQLite read transaction, written to a sibling temporary file, flushed with `os.fsync`, and published via `os.replace` under `snapshot.lock`. The desklet watches `~/.cache/lifeprint` with `Gio.FileMonitor` and checks the snapshot `ETag` every 5 seconds. Pulse keeps today's task projection and runs its one-second clock while tracking or viewing the popup. `service.json` records a 30-second heartbeat, and `diagnostics.json` mirrors per-source sync diagnostics.

Refresh requests are written as UUID JSON files in `~/.cache/lifeprint/requests/`. On Linux, an atomic rename wakes the daemon through inotify. A two-second poll also covers missed notifications and installations without inotify. The same worker coalesces requests and removes their files after processing. Adjacent automatic local scans share a final publication. Manual refreshes retain immediate feedback. The daemon caches calendar events for one date window, calendar revision and set of task links. Each publication reads current connection state, calendar metadata and local planning blocks.

Statistics requests the active tab from the local WebKit server. Each domain caches against its own SQLite revision, and changes to sync status alone do not invalidate the chart cache. The CLI Analytics dashboard output still includes all domains. Weekly Review stores manual task links by calendar ID, event ID, and occurrence start.

## Calendar Geometry and Cleanup

Weeks start on Monday (rows `Mon` through `Sun`), computed in UTC civil dates to avoid DST hour shifts. Leap years starting on Sunday place December 31 in **column 54**, which `calendar.js` sizes dynamically from the year's start weekday and length, alongside non-overlapping `Jan`–`Dec` and weekday axis labels.

Card width adapts to monitor geometry, Cinnamon UI scale, and the user's desklet zoom while reserving space for vertical scrolling. Removing the desklet cancels all GLib timers, `Gio.FileMonitor` watchers, subprocesses, Clutter signals, popup menus, tooltips, and `DeskletSettings` bindings.

## Installation and recovery

The installer stops the running service, allowing 110 seconds for the unit's 95-second shutdown budget. It holds the migration, configuration and snapshot locks and an exclusive SQLite lock while using the SQLite backup API to prepare a private profile. The candidate CLI runs initialization, snapshot publication and a status read on that profile. Existing user configuration stays in place when unchanged. The installer checks SQLite integrity and references, stages each changed file on the destination filesystem, then applies the database in one SQLite backup transaction. A failed rename or database copy restores the previous files. The service starts after those locks are released. A process kill or power loss between independent filesystem operations can still require manual restoration.

The CLI resolves relative paths from the caller's working directory. Normal removal saves unknown regular files next to the old launcher in the installation backups. The Chrome registration is optional and tracked by the installation. An unrelated registration is left intact.

## Active sources and historical reports

The Super Productivity API URL and configured backup path identify a task source. A rotating backup's current filename is a cursor. Switching sources parks provider-specific rows outside the active tables and restores them when the user returns. Pending operations retain their original destination and sequence. Local habits and focus entries remain separate. Task history, calendar links and time totals are reconciled only for the owning source. Removed records and older records without a known owner stay available for recovery.

Verified Git history changes move obsolete events into separate history streams. A failed or incomplete read cannot confirm removals. Calendar durations split at local midnight and use elapsed time across clock changes. Cancelled events are excluded from upcoming events.

Compact Heatmaps summaries and Life Overview use daily measurements. Heatmaps loads per-event data for the detailed views, including timestamp histograms and individual decks. Requests with the same report inputs share a computation. Source-specific revisions include active and imported records, so a Bridge update leaves unrelated event scans cached. Planner, Tasks, Habits and Schedule refresh independently. Statistics publishes local saves even when automatic provider polling is off.
