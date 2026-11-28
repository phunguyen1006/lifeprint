# Changelog

## 1.3.0 · 2026-11-28

- **ActivityWatch source (`lifeprint/adapters/activitywatch.py`)**:
  - Auto-discovers local ActivityWatch SQLite databases (`aw-server/peewee-sqlite.v2.db` and `aw-server-rust/sqlite.db`, including live WAL files) or reads a user-configured database path in **Settings → Sources**.
  - Reads hostname-matched AFK watcher buckets, splits `not-afk` intervals across local midnight and DST boundaries, merges overlapping spans, and aggregates whole active minutes per day while distinguishing `0m active` from `No recording`.
  - Adds the ActivityWatch heatmap with darker intensity shades (`> 120, 240, 360` minutes by default), `h m` tooltip/total formatting, CSV/JSON export support, an **ActivityWatch** tab in **Statistics → Sources** (total computer time, mean per recorded day, peak usage, and weekday averages), and a separate computer-time bar in the Duration-Only timeline without altering the 6-source Combined/XP totals.
- **Year overview summary card (`desklet/lifeprint@phu/summary.js`)**:
  - Displays up to three configurable yearly statistics in the first grid cell (`Active days`, `Current streak` / `Year-end streak`, `Computer time`, or per-source totals), customizable under **Settings → Display → Year overview**.
- Fixed `StatsWindow._apply_gtk_dark_pref` crashing in headless environments when GTK/display is unavailable (preventing CI/Release test failures on headless runners).

## 1.2.0 · 2026-11-27

- **Personal Analytics Dashboard (`stats-ui` / `lifeprintctl analytics --dashboard`)**:
  - Redesigned **Statistics** as a monochrome minimalist desktop analytics window powered by **GTK3 + WebKit2**, a custom tree-shaken **Apache ECharts v6.1.0** bundle, and self-hosted **Inter Variable** typography (`100%` offline, strict CSP, Dark & Light themes, zero runtime npm/pip dependencies).
  - Built a modular Python analytics engine (`lifeprint/analytics_engine/`) with `PRAGMA data_version` + mtime/WAL fingerprint LRU memoization, equal-length prior-period comparisons (`safe_comparison` with zero-baseline accuracy), unit-pure Small Multiples, Normalized (`0–100%`), and Duration-Only timelines.
  - Added global controls (`7 Days`, `30 Days`, `90 Days`, `1 Year`, `All Time`, `Custom Range`, `Compare Prior`, per-source filter chips, `Reset`, `Sync` with live `Gio.FileMonitor` refresh, and a clickable **Daily Detail Drawer**).
  - Added **Trends & Progress** (`7d`/`30d` Moving Averages, Cumulative Progress, `WoW`/`MoM`/`QoQ`/`YoY` equal-span comparisons, Monthly Activity Presence), **Activity Breakdown** (duration-pure Time Distribution with timer-overlap disclosure across Super Productivity, timed Anki, and Readest + sortable Comparison Table), **Activity Patterns** (timezone-accurate `24h × Mon–Sun` Hourly Heatmap limited strictly to intra-day timestamped sources, Day-of-Week Mean/Median/Time charts with weekend hatching, Monthly/Quarterly/Yearly Calendar Density, Tukey Box Plot + Frequency Histogram), **Cross-Activity Analytics** (Spearman `ρ` & Pearson `r` Correlation Matrix with variance/sample guards, Interactive Scatter Plot Explorer + OLS trendline, Conditional Co-occurrence `P(Col|Row)`, and UpSet daily combinations), **Personal Records** hairline ledger, **Source-Specific Analytics**, and **Monochrome XP Analytics**.
- Added daily Anki study time (`study_minutes`, aggregated from `elapsed_ms` in `reviews.list` and `cardReviews`) alongside review counts in tooltips, day details, demo data, and CSV/JSON exports, matching Super Productivity's dual-metric display.
- Added the Super Productivity heatmap. Each day shows tracked minutes and distinct tracked tasks from local desktop backups.
- Added customizable **Heatmap order** in **Settings → Display** (`heatmap-order` reorderable list with ↑ / ↓ controls and **Reset heatmap order**), updating grid arrangement, consolidated statistics, and filter menu order live.

## 1.1.0 · 2026-11-26

- Converted the Cinnamon desklet UI, settings schema, CLI/service messages, and documentation to English, with automatic SQLite schema v3 migration (`english_migration.py`) for status notes and Lifeprint-generated titles persisted by 1.0.x.
- Redesigned the desklet with a minimalist aesthetic: borderless ghost toolbar controls, configurable multi-row/multi-column grid **Layout and size** (`Columns`, `Rows`, automatic workarea containment, **Fit to screen**, and direct drag-to-resize on the desktop), a consolidated **Statistics** overview button next to Sync, clean divider-free heatmap sections, no permanent `"Last synced"` footer, and English Cairo calendar axes (`Jan`–`Dec`, `Mon`/`Wed`/`Fri`/`Sun`).
- Fixed Cinnamon desklet reload settings-registration race (`DESKLET_DESTROY_TIME` 500ms teardown unsetting `Main.settingsManager.uuids`) and eliminated file-monitor write ping-pong so Settings controls and **Save changes** buttons respond immediately without freezing.
- Preserved cached Anki review streams across port edits and offline checks, kept `interval-anki` polling active without multi-hour backoff while Anki Desktop is closed, hid redundant `"Offline"` warnings when cached history is present, and fixed right-aligned section totals from truncating.
- Added the **Obsidian Journal** source (`lifeprint/adapters/journal.py`), matching Journal Insights 0.8 word-count cleanup rules on the vault's Daily folder with default thresholds `99, 299, 699` and `--journal-vault` installer support.
- Added the **Readest** reading source (`lifeprint/adapters/readest.py`), auto-discovering Readest's local `statistics.db` (including live WAL frames), folding quarter-hour `page_stat_data` durations into local calendar days, tracking whole reading minutes (`>= 60s`), and listing per-book reading durations in day details.

## 1.0.1 · 2026-11-26

- Auto-saved Chess.com and Lichess username edits from Cinnamon settings, and flushed pending edits before manual sync requests.
- Restored Chess usernames saved only in Cinnamon spices configuration when upgrading from 1.0.0.

## 1.0.0 · 2026-11-26

- Initial `lifeprint@phu` Cinnamon desklet with Chess, Anki, GitHub, Local Git, and Combined heatmaps, yearly statistics, day details, appearance controls, and an isolated in-memory demo mode.
- Standard-library Python backend, SQLite WAL storage, atomic JSON snapshots, per-source cursors, CSV/JSON import and export, backups, and offline browsing.
- User-level installer, `systemd --user` service with XDG Autostart fallback, health checks, and history-preserving uninstall.
