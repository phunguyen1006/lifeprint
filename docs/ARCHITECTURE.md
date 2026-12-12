# Architecture

Lifeprint runs as two independent user-space processes. Cinnamon loads the CJS desklet in the desktop shell, while a standard-library Python service manages source polling, SQLite persistence, and snapshot publishing.

| Component | Responsibility |
| --- | --- |
| `desklet/lifeprint@phu/desklet.js` | Cinnamon desklet lifecycle, settings bindings, source filter, day details, snapshot watching |
| `heatmap.js`, `calendar.js` | Per-source `St.DrawingArea` Cairo rendering, responsive geometry, pointer hit-testing |
| `demo.js` | Synthetic in-memory preview data when Demo mode is enabled |
| `lifeprint/adapters/` | Source-specific fetchers, input validation, and incremental cursors (`chess`, `anki`, `github`, `journal`, `readest`, `super_productivity`, `local_git`) |
| `lifeprint/database.py` | SQLite WAL schema (v9), migrations, staging tables, triggers, backups, and day detail queries |
| `lifeprint/statistics.py` | Annual summaries, streaks, quartile thresholds, Combined counts, and atomic snapshot publishing |
| `lifeprint/analytics.py`, `analytics_engine/` | Modular Personal Analytics engine (KPIs, equal-span comparisons, patterns, Tukey variability, Spearman/Pearson correlations, co-occurrence, records, per-source deep-dives, XP) with fingerprint LRU cache |
| `lifeprint/stats_ui.py`, `ui/`, `charts.py` | Standalone GTK3 + WebKit2 Personal Analytics Dashboard (`lifeprintctl stats-ui`) backed by a private token-scoped `127.0.0.1` loopback server, tree-shaken Apache ECharts, Inter WOFF2, and Cairo fallback painters |
| `lifeprint/service.py` | Sequential scheduler, exponential backoff, refresh request queue, and service heartbeat |
| `lifeprint/files.py` | Transactional CSV/JSON import (with preview) and exclusive export |

## Transactions and History

SQLite runs with `journal_mode=WAL`, a 15-second `busy_timeout`, and `PRAGMA user_version=9`. `activity_events` stores `(stream, external_id)` unique records with optional UTC timestamps, local dates, counts, `event`/`summary` kinds, titles, URLs, and JSON metadata. Triggers keep `daily_counts` synchronized inside the same transaction, and `daily_activity` resolves effective daily totals (preferring `event` rows over `summary` rows within a stream).

`source_config` maps each source to its active stream signature, `history` stores per-stream cursors and last success timestamps, and `sync_state` tracks status, error messages, notes, failure counts, and `retry_at` deadlines. Switching usernames, vaults, or deck filters switches streams without deleting historical streams. Changing `timezone` or `anki-rollover` re-indexes timestamped events in a single transaction.

Each sync writes incoming records into `temp.incoming` first and commits events plus the updated cursor atomically once all pages succeed. For `journal`, `readest`, and `super_productivity`, `remove_missing` reconciles edited or deleted local entries inside the same commit. A failed read discards the staged changes. Calendar reconciles one successfully read calendar and date window at a time. A partial read retains the other calendars and their last successful timestamps. Tasks mutations enter SQLite from the CLI and are replayed by the service. An uncertain create remains in the queue for reconciliation. Later commands can use the persisted mapping from the temporary task ID to the confirmed remote ID. Upgrading an older database creates a `pre-v9-*.sqlite3` backup before migrating.

## Desklet IPC

`~/.cache/lifeprint/snapshot.json` contains daily counts, annual statistics, intensity cuts, and sync metadata for all sources, while individual event rows remain in SQLite. Clicking a cell invokes `lifeprintctl day <source> <YYYY-MM-DD>` asynchronously, fetching up to 24 records per source and rendering the latest 8 entries.

Snapshots are read inside a SQLite read transaction, written to a sibling temporary file, flushed with `os.fsync`, and published via `os.replace` under `snapshot.lock`. The desklet watches `~/.cache/lifeprint` with `Gio.FileMonitor` and checks the snapshot `ETag` every 5 seconds. Refresh requests are written as UUID JSON files in `~/.cache/lifeprint/requests/`, coalesced by the daemon every 2 seconds, and unlinked only after processing. `service.json` records a 30-second heartbeat, and `diagnostics.json` mirrors per-source sync diagnostics.

Statistics requests the active tab from the local WebKit server. Each domain caches against its own SQLite revision, and changes to sync status alone do not invalidate the chart cache. The CLI Analytics dashboard output still includes all domains. Weekly Review stores manual task links by calendar ID, event ID, and occurrence start.

## Calendar Geometry and Cleanup

Weeks start on Monday (rows `Mon` through `Sun`), computed in UTC civil dates to avoid DST hour shifts. Leap years starting on Sunday place December 31 in **column 54**, which `calendar.js` sizes dynamically from the year's start weekday and length, alongside non-overlapping `Jan`–`Dec` and weekday axis labels.

Card width adapts to monitor geometry, Cinnamon UI scale, and the user's desklet zoom while reserving space for vertical scrolling. Removing the desklet cancels all GLib timers, `Gio.FileMonitor` watchers, subprocesses, Clutter signals, popup menus, tooltips, and `DeskletSettings` bindings.
