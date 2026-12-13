# Changelog

## 1.9.1 · 2026-12-13
- Aligned heatmap rows and centered the year grid. Day details float over the grid and leave its size and position unchanged.
- Reused unchanged views and rows when switching tabs, loaded visible tasks first and batched navigation preference writes.
- The Lifeprint tab opens Today with Overview, Focus, Goals and Insights. All tabs share one frame and content area.
- Added Plan beside Week in Calendar. Drag, resize and edit local blocks, check overlaps and compare scheduled time with recordings.
- Added Rules in Habits and shortcuts from task and habit details. The command palette opens the corresponding desklet view.
- Centered the Focus countdown, progress and controls. Mini keeps the timer available in the toolbar while you switch tabs.
- Kept Statistics available separately, with Life Overview as the report for Today.

## 1.9.0 · 2026-12-13
- Select the Lifeprint title to open Today. Review the next event, active work, tasks, habits, and progress toward your goals.
- Drag a task or habit onto Plan, move or resize its local Calendar block, and compare planned minutes with recorded time. An editable form supports the same actions.
- Run a timed Focus session or stopwatch from a task or habit. Use the compact Cinnamon timer, optional Super Productivity tracking, break reminders, and optional counter check-ins.
- Combine up to eight conditions for a Smart Habit. Filter by deck, project, recurring task, tag, title, app, or website.
- Track weekly, monthly, quarterly, and yearly Goals with daily history and projected completion. Log books, puzzles, and ratings by date.
- See local Insights in Today’s workspace and Life Overview. Fixed automatic report refresh after desktop changes.
- Database version 10 adds local session segments and completed task history. Upgrades automatically back up the previous database.

## 1.8.0 · 2026-12-12
- Split Statistics into four focused reports and a shared Life Overview. Opening a report reuses the window and carries the desklet selection.
- Added calendar coverage and free time, project estimates and on-time completion, habit recovery and milestones, and source-specific activity patterns.
- Added cross-domain comparisons with sample counts, weekly follow-up lists, personal records and a printable Year in Review.
- Preserved future planning dates across Heatmaps and kept each tab’s view when switching tabs. Added a collapsible day panel with progress, visible scheduled minutes and recorded focus.
- Added direct links to related items including completed tasks, per-view project counts, completed habit markers in Calendar and a dated Undo action for manual check-ins.
- Unified date navigation across Heatmaps, Calendar, Tasks and Habits. Tasks and Habits share compact checks, quick entry, timers and detail controls.
- Added local Calendar blocks, opt-in links from tasks to manual goals, and recorded-day comparisons in Statistics. Calendar and pinned days now show related activity and shortcuts.
- Rebuilt Habits with Today, Week, History and Insights. The desklet retains the previous view preference keys.
- Added icon and color selection, daily and weekly goals, timers, drag ordering, past check-ins, skipped days and reversible archive for local and synced routines.
- Added optional tracking from six existing activity sources. Shared habit calculations now feed the desklet, Statistics and Weekly Review.

## 1.7.0 · 2026-12-12
- Added local daily minimums and maximums, matched-weekday observations and an inline task link editor to Weekly Review. Improved selected tab contrast and keyboard focus.
- Paused Local Git polling for empty repository lists, added a separate sync switch, and corrected cached task status.
- Reconciled undone Anki reviews while retaining full history. Protected habit and work records during partial imports.
- Reused heatmap calculations on unchanged polls and reduced unnecessary desktop redraws.

- Made Tasks sync independent of backups and durable across restarts. Ambiguous creation stays in **Needs attention** while unrelated edits continue. Super Productivity credentials migrate to Secret Service.
- Calendar sync retains the last good data for an unavailable calendar and shows the last successful sync. Statistics uses recorded work dates and reports incomplete period coverage.
- Added **Weekly Review** with day details and local task-to-event links. Statistics loads the active domain, and CI exercises Cinnamon and WebKit.

- **Desktop Super Productivity Tasks Tab (`desklet/lifeprint@phu/tasks.js`, `desklet.js`, `demo.js`, `lifeprint/adapters/super_productivity_tasks.py`, `database.py`, `statistics.py`, `__main__.py`)**:
  - Added **Tasks** as the third desktop workspace tab (`Heatmaps | Calendar | Tasks`) with `Today | Open | Done` view modes, project sidebar (`All projects` plus each SP project preserving its normalized `#RRGGBB`/`rgb()` color), desktop keyboard-enabled Quick Add input + project picker + `Today` toggle, one-click completion checkboxes, project reassignment, and focus timer toggle (`▶` / `■`).
  - Integrated Super Productivity v20+ Local REST API (`http://127.0.0.1:3876`) with automatic offline fallback to SP `backups/*.json`, SQLite schema `v5` (`sp_projects`, `sp_tasks`, `sp_pending_ops`), optimistic offline overlays with FIFO ID-remapping replay on reconnect, `lifeprintctl task {add,toggle,move,track,stop,sync}`, token redaction guarantees, and strict Demo isolation.
- **Desktop Google Calendar Tab (`desklet/lifeprint@phu/schedule.js`, `desklet.js`, `demo.js`, `lifeprint/adapters/gcal.py`, `database.py`, `statistics.py`)**:
  - Added a direct **Heatmaps | Calendar** tab switcher on the desklet top bar with **Month** (Cairo grid + Day Inspector & Upcoming sidebar), **Week** (7-day timed grid with overlap layout & current-time line), and **Agenda** (14-day schedule stream) views inside the Calendar tab.
  - Designed a minimalist black-and-white UI matching all themes (including **Seamless Black** and **Seamless White**) while keeping each Google Calendar's authentic hex color accents, markers, and clickable live filter pills.
  - Added backend `gcal` sync via GNOME Online Accounts / Evolution Data Server (`EDataServer`/`ECal`/`ICalGLib`) with `/usr/bin/gcalendar` CLI JSON fallback, SQLite schema `v4` (`calendar_sources`, `calendar_events`), timezone redating, pinned-day Google Calendar event previews in Heatmaps, and strict Demo schedule isolation.

## 1.6.0 · 2026-12-02

- **Seamless Wallpaper Themes & Host Chrome Isolation (`themes.js`, `desklet.js`, `stylesheet.css`, `previews/seamless_*.png`)**:
  - Added two borderless transparent themes — **Seamless Black** (`seamless_dark`) and **Seamless White** (`seamless_light`) — with whisper-translucent empty/future Cairo cells, invisible container borders, and automatic suppression of Cinnamon's `.desklet:highlight` crimson box (`highlight()` override + `_clearHostDecoration()`).
- **Header Ergonomics, Multi-Heatmap Tooltips & Minimal Controls (`desklet.js`, `calendar.js`, `heatmap.js`, `settings-schema.json`)**:
  - Pinned the `[Year | Month | Week]` switcher stably inside the left header container (`this.brand`) and added individual visibility toggles (`show-view-year`, `show-view-month`, `show-view-week`).
  - Expanded hover tooltips so hovering any cell shows values for all visible heatmaps on that date simultaneously, alongside synchronized cell outlines.
  - Added **Auto-hide top bar** (`auto-hide-header`, off by default) to fade the top controls in smoothly on hover or when a day is pinned, **Show month & weekday labels** (`show-calendar-axes`, on by default) to hide axis labels and gutters when disabled, and helpful `"tooltip"` hints across Display settings.
- **Persistent Fit-to-Screen, Performance & St Font Fix (`desklet.js`, `themes.js`, `theme_gallery.py`)**:
  - Enforced persistent **Fit to screen** across startup and monitor changes (`_fitToScreenIfNeeded`), added guarded **Allow dragging desktop edges to resize** (`allow-desktop-resize`, off by default), eliminated GTK/Cinnamon stutter via lazy PNG gallery decoding + cached Cairo surfaces + batched settings sync (`_setSettings`) + grip-only hover styling + deduplicated file-monitor reloads, and replaced comma-separated `fontFamily` chains with single St-compatible families (`St-WARNING` clean).
- **Verification**:
  - Expanded `tests/native.js` to 17 CJS groups covering all 14 themes, seamless alpha rendering, axis-free geometry/hit-testing, auto-hide header chrome, guarded resize, fit-to-screen monitor adaptation, hover class isolation, and St single-family fonts; full Python unittest suite (`105` tests) passing.

## 1.5.0 · 2026-11-30

- **12-Theme Visual System (`desklet/lifeprint@phu/themes.js`, `calendar.js`, `desklet.js`, `stylesheet.css`)**:
  - Added 9 distinct visual themes alongside **Midnight Slate** (`dark`), **Daylight Clean** (`light`), and **Soft Monochrome** (`mono`): **Pure B&W (Light)** (`bw_minimal`, strictly 2-color `#FFFFFF`/`#0A0A0A` with geometric dot/frame/diagonal/cutout density patterns), **Pure B&W (Dark)** (`bw_noir`, strictly 2-color inverted `#0A0A0A`/`#FAFAFA`), **Toon Pop** (`cartoon`, comic outlines, glossy specular pills, hard drop shadows), **Ink Sketch** (`sketch`, notebook vellum, deterministic pen-wobble outlines, diagonal fountain-pen cross-hatching), **Cyber Chamfer** (`angular`, sharp dark HUD with 45° beveled octagons and `[ ]` brackets), **Brutalist Grid** (`brutalist`, raw concrete slabs with `0px` edges and hard black shadows), **Retro Pixel** (`retro_arcade`, 8-bit CRT midnight with beveled arcade cartridges), **Riso Print** (`riso`, risograph paper with federal blue off-register plates and halftone stippling), and **Clay Pastel** (`clay`, soft tactile 3D tiles).
  - Applied every theme cohesively across **Year**, **Month**, and **Week** Cairo heatmaps, desklet frame, toolbar, Overview summary card, tooltips, pinned day popovers, source dots, and Statistics dashboard (`tokens.css`, `app.js`, `stats_ui.py`, `analytics.py`, `charts.py`).
- **Illustrated Theme Gallery in Settings (`desklet/lifeprint@phu/theme_gallery.py`, `previews/*.png`, `scripts/generate-theme-previews.py`, `settings-schema.json`)**:
  - Added a dedicated **Visual Themes** section at the top of **Settings → Appearance** featuring `@2x` pre-rendered illustrated preview cards showing each theme's toolbar, mini Year heatmap, Month/Week number tiles, and color swatches, with category filtering (`All`, `Minimalist`, `Expressive`, `Geometric`, `Craft`, `Classic`) and two-way live synchronization with the `Theme` selector.
- **Verification**:
  - Expanded native CJS verification (`tests/native.js`, 16 groups) and Python test coverage (`tests/test_theme_gallery.py`, `tests/test_analytics.py`, `tests/test_release.py`) to validate all 12 themes across Year/Month/Week rendering, schema/gallery parity, preview PNG integrity, and release packaging.

## 1.4.0 · 2026-11-30

- **Security & Privacy Hardening**:
  - **Demo mode & local dashboard isolation (`stats_ui.py`, `analytics.py`, `app.js`, `__main__.py`)**: Demo analytics never open the live SQLite database, fail closed if desklet preferences are unreadable or malformed, block `/api/sync` (`403`), tear down and replace the `WebView` and loopback server across Live/Demo mode switches, and enforce full `Content-Security-Policy` headers (`default-src 'self'`, `frame-ancestors 'none'`, `form-action 'none'`), strict `Host`/`Origin` verification, `Content-Length` bounds, `NEW_WINDOW_ACTION` policy guards, NUL-safe static path checks, and strict external link validation (`web_link`).
  - **Export & sync scope isolation (`database.py`, `files.py`, `service.py`)**: Scoped default JSON event exports (`effective_event_rows`) to active accounts/decks/source paths (adding `--all-history` when older/superseded events are desired), pinned export transactions against mid-export config changes, tagged Anki cursors with selector hashes, and prevented mid-sync configuration changes from publishing stale streams.
  - **Bounded inputs & symlink/TOCTOU defenses (`inputs.py`, `config.py`, `files.py`, `journal.py`, `readest.py`, `activitywatch.py`, `local_git.py`)**: Added `open_input` (`O_NONBLOCK`, `O_NOFOLLOW`, `S_ISREG`), `read_stream` (`ctime`/`mtime` stability), pre-parse JSON depth/token limits (`decode_json`), streaming CSV line/row/byte bounds, `0600` forced permissions on exports and SQLite backups, `PRAGMA trusted_schema=OFF` + `query_only=ON` on external/internal SQLite connections, `os.fwalk`/`dir_fd` traversal for Obsidian vaults, unified symlink/FIFO/rollback-journal verified snapshots for Readest and ActivityWatch, and `core.fsmonitor=false` + `--end-of-options` for Local Git.
  - **Verified AnkiConnect credential delivery (`anki_auth.py`, `anki.py`)**: Binds credential delivery to `127.0.0.1` without proxies or redirects, verifies `/proc/net/tcp{,6}` socket ownership and installed Anki executables before looking up Secret Service keys, and validates ASCII/latin-1 header safety.
  - **Installer & reproducible release pipeline (`deploy.py`, `package-release.sh`, `.github/workflows/`)**: Enforced `0700`/`0600` user-owned permissions across managed directories, binaries, backups, and runtime state; rebuilt `package-release.sh` to package only allowlisted regular Git blobs from a single commit/tag with SHA-256 verification; and pinned GitHub Actions to commit SHAs with split least-privilege `build` and `publish` jobs.
- **Year, Month, and Week Desklet Views & Period Overview (`desklet/lifeprint@phu/`)**:
  - Added toolbar switching between **Year**, **Month**, and **Week** calendars, dynamic **Period overview** summary metrics, linked cross-heatmap date outlines, floating pinned day popovers with **View this week** and on-demand **Open daily note** (`obsidian://open`), and expanded native CJS tests (15 groups).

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
