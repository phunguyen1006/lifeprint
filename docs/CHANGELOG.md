# Changelog

## Unreleased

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
