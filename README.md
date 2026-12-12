<p align="center">
  <img src="docs/images/icon.png" alt="Lifeprint logo" width="112" height="112" />
</p>

<h1 align="center">Lifeprint</h1>

<p align="center">
  A minimalist annual activity heatmap desklet for <strong>Linux Mint &amp; Cinnamon</strong> — uniting <strong>Chess.com / Lichess</strong>, <strong>Anki</strong>, <strong>GitHub &amp; Local Git</strong>, <strong>Obsidian Journal</strong>, <strong>Readest</strong>, <strong>Super Productivity</strong>, and <strong>ActivityWatch</strong> right on your desktop.
</p>

<p align="center">
  <a href="https://github.com/phunguyen1006/lifeprint/releases/latest"><strong>Download the latest release (v1.7.0)</strong></a>
  · <a href="#what-you-can-do">Features</a>
  · <a href="#preview">Preview</a>
  · <a href="#installation">Installation</a>
  · <a href="#connecting-data-sources">Data Sources</a>
  · <a href="https://github.com/phunguyen1006/lifeprint/issues">Report an issue</a>
</p>

<p align="center">
  <a href="https://github.com/phunguyen1006/lifeprint/actions/workflows/ci.yml"><img src="https://github.com/phunguyen1006/lifeprint/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/phunguyen1006/lifeprint/releases"><img src="https://img.shields.io/github/v/release/phunguyen1006/lifeprint?color=84B99B" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7BA7E1" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/Cinnamon-Desklet-D7AB74" alt="Cinnamon Desklet" />
  <img src="https://img.shields.io/badge/Python-3.10%2B%20stdlib-AD98DC" alt="Python 3.10+ standard library" />
</p>

![Five personal habits united on one Cinnamon desktop](docs/images/hero-banner.png)

See your daily consistency at a glance across your games, flashcards, code, writing, and reading. Lifeprint runs a lightweight, zero-dependency Python background service that caches activity locally in SQLite (WAL mode) and publishes atomic JSON snapshots to a native CJS + Cairo Cinnamon desklet — keeping every calendar fast, crisp, and fully interactive even when offline or when desktop apps like Anki are closed.

## What you can do

- **Track six core habits (plus Local Git & Combined).** View dedicated annual calendars for **Chess** (Chess.com or Lichess), **Anki** (AnkiConnect), **GitHub** (`gh` GraphQL), **Journal** (Obsidian Journal Insights daily notes), **Readest** (local SQLite reading telemetry), **Super Productivity** (tracked minutes and tasks), optional **Local Git** repositories, and a **Combined** multi-habit consistency calendar.
- **See active computer time with ActivityWatch.** Darker squares show longer use. Hover over a day for hours and minutes or open **Statistics → Sources → ActivityWatch** for daily totals, peak usage and weekday averages.
- **Year, Month, and Week calendars.** Switch the full desklet from the fixed left-hand toolbar (`[Year | Month | Week]`) and show/hide individual mode buttons under **Display → Calendar**. Enable **Auto-hide top bar** or turn off **Show month & weekday labels** for an ultra-minimal wallpaper-native layout across **14 themes** (including borderless transparent **Seamless Black** and **Seamless White**).
- **Desktop Google Calendar tab (`Month | Week | Agenda`).** Switch between **Heatmaps**, **Calendar**, **Tasks**, and **Habits** on the desktop top bar to inspect synced GNOME Online Accounts / Evolution Data Server (`gcalendar` CLI fallback) schedules in a minimalist black-and-white Month grid + Day Inspector, 7-day Week timeline, or Agenda stream while preserving each calendar's authentic color markers and live filter pills.
- **Desktop Super Productivity Tasks tab (`Today | Open | Done`).** View, add, complete, move between projects, and focus-track Super Productivity tasks right on your desktop in a minimalist black-and-white workspace keeping authentic project colors. Connects two-way to Super Productivity's Local REST API (`http://127.0.0.1:3876`) when running, or reads automatic backups offline with a persistent SQLite queue that the service replays after reconnecting. An unconfirmed creation is held for review before it can be sent again.
- **Period overview.** The first grid cell follows Year, Month, and Week automatically. Choose three statistics per period under **Display → Overview**. Weekly changes compare the same completed weekdays.
- **Persistent fit-to-screen, custom heatmap order & guarded desktop resizing.** Arrange heatmaps in 1 column, 2 columns, or any multi-row/multi-column grid, and reorder heatmaps under **Display → Heatmap order**. **Fit to screen** automatically scales and snaps the desklet to each monitor's workarea on launch or display change, while **Allow dragging desktop edges to resize** stays disabled by default to prevent accidental drags (enable it anytime to drag any edge or corner smoothly at 60 fps).
- **Monochrome Personal Analytics Dashboard (`stats-ui`).** Click the bar-chart button next to Sync (`↻`) or run `./scripts/stats.sh` to open the standalone GTK3 + WebKit2 analytics dashboard powered by Apache ECharts — featuring global date presets (`7 Days`–`All Time`/`Custom`), prior-period comparison, synchronized timelines, `24h × Mon–Sun` circadian heatmaps, duration-pure breakdowns, Spearman/Pearson correlations, Tukey box plots, personal records with a click-to-inspect **Daily Detail Drawer**, per-source deep-dives, and 5-branch Character XP analytics.
- **Weekly Review.** Open a pinned day and choose **Weekly review**, or open the tab in Statistics. Review scheduled time, recorded work, completed tasks, and habit goals for the same Monday–Sunday week. Link a synced task to an individual calendar event locally. Set daily minimums or maximums under **Edit targets** and open **Week comparison** to see changes across matching recorded weekdays.
- **Explore a day across heatmaps.** Hover any cell to outline that date across every visible calendar and preview counts from all visible heatmaps in one combined tooltip. Click to pin a day and inspect source totals, recorded events, and links in a floating panel (**Open daily note**, **View this week**, or **Esc** to close).
- **Offline-first & instant rendering.** Synced history persists locally in `~/.local/share/lifeprint/lifeprint.sqlite3`. Closing Anki or disconnecting from Wi-Fi never blanks your heatmaps; when Anki opens again, new reviews sync incrementally within 60 seconds.
- **Import, export, and back up freely.** Import historical CSV/JSON counts with conflict-checked previews, export filtered records to JSON or CSV, and create online SQLite backups via `lifeprintctl`.

## Preview

<table>
  <tr>
    <td align="center"><strong>Dark appearance</strong></td>
    <td align="center"><strong>Light appearance</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/heatmap-dark.png" alt="Lifeprint in dark appearance" /></td>
    <td><img src="docs/images/heatmap-light.png" alt="Lifeprint in light appearance" /></td>
  </tr>
</table>

<details>
<summary><strong>View 2-column layout &amp; consolidated Statistics overview</strong></summary>
<br />

![Two-column grid layout with yearly Statistics overview open](docs/images/layout-2col-stats.png)

</details>

<details>
<summary><strong>View interactive Day Detail panel</strong></summary>
<br />

![Expanded Day Detail panel showing recorded activity across five sources](docs/images/day-detail.png)

</details>

### Personal Analytics Dashboard (`stats-ui`)

<table>
  <tr>
    <td align="center"><strong>Overview — Dark Theme</strong></td>
    <td align="center"><strong>Overview — Light Theme</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/stats-overview-dark.png" alt="Personal Analytics Dashboard Overview in Dark Theme" /></td>
    <td><img src="docs/images/stats-overview-light.png" alt="Personal Analytics Dashboard Overview in Light Theme" /></td>
  </tr>
</table>

<details>
<summary><strong>View Patterns, Correlations, XP Analytics &amp; Daily Detail Drawer</strong></summary>
<br />

<table>
  <tr>
    <td align="center"><strong>Circadian &amp; Day-of-Week Patterns</strong></td>
    <td align="center"><strong>Correlations, Scatter Explorer &amp; Co-occurrence</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/stats-patterns-dark.png" alt="Activity Patterns: 24h Hourly Heatmap, Weekday Rhythm, and Calendar Density" /></td>
    <td><img src="docs/images/stats-correlations-dark.png" alt="Cross-Activity Analytics: Correlation Matrix, Scatter Explorer, and UpSet Overlap" /></td>
  </tr>
  <tr>
    <td align="center"><strong>Personal Records &amp; Daily Detail Drawer</strong></td>
    <td align="center"><strong>Monochrome XP &amp; Skill Branches</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/stats-day-drawer.png" alt="Personal Records Ledger and Slide-Over Daily Detail Drawer" /></td>
    <td><img src="docs/images/stats-xp-light.png" alt="Monochrome XP Analytics and 5-Branch Character Progression" /></td>
  </tr>
</table>

</details>

## Installation

Lifeprint runs natively on **Linux Mint** and other **Cinnamon** desktop distributions using Python 3.10+ (standard library only — no `pip` packages or `sudo` required).

### Option 1 — Install from the latest release

1. Download `lifeprint-v1.7.0.tar.gz` from the [latest release](https://github.com/phunguyen1006/lifeprint/releases/latest).
2. Extract the archive and run the user-level installer inside your Cinnamon desktop session:
   ```bash
   tar -xzf lifeprint-v1.7.0.tar.gz
   cd lifeprint-1.7.0
   ./scripts/install.sh
   ```
3. Optional flags let you pre-connect your Obsidian vault or custom Readest folder during install:
   ```bash
   ./scripts/install.sh --journal-vault "/path/to/your/ObsidianVault"
   ```

### Option 2 — Clone from GitHub

```bash
git clone https://github.com/phunguyen1006/lifeprint.git
cd lifeprint
./scripts/install.sh
```

The installer deploys the desklet to `~/.local/share/cinnamon/desklets/lifeprint@phu/`, installs the backend to `~/.local/share/lifeprint/app/`, enables and starts `lifeprint.service` (`systemd --user`, with XDG Autostart fallback), and loads **Lifeprint** onto your Cinnamon desktop. If Cinnamon does not place it automatically, open **System Settings → Desklets → Manage**, select **Lifeprint**, and click **+**.

To upgrade an existing installation while preserving all stored history and settings, simply re-run `./scripts/install.sh` from the newer version. Full lifecycle details are in [docs/INSTALLATION.md](docs/INSTALLATION.md).

## Connecting Data Sources

Click the gear icon (`⚙`) on the Lifeprint toolbar and open **Sources**. Chess usernames save automatically shortly after typing; for other source changes, click **Save changes** and press Sync (`↻`).

| Source | Setup | Calendar unit |
| --- | --- | --- |
| **Chess.com or Lichess** | Choose a provider and enter your public username | Finished games on the game end / last-move date |
| **Anki** | Install [AnkiConnect](https://ankiweb.net/shared/info/2055492159) (`2055492159`, default port `8765`). History stays cached while Anki is closed and syncs automatically when Anki opens | Review events (respects your configured rollover hour, default `04:00`) |
| **GitHub** | Sign in with GitHub CLI (`gh auth login --hostname github.com`). Leave username blank to use the active `gh` account | Commit contributions per repository and day |
| **Obsidian Journal** | Enter the full path to an Obsidian vault with the **Journal Insights** plugin installed | Daily note word count in the configured Daily folder (default cuts `99, 299, 699`) |
| **Readest** | Automatic on Linux (`~/.local/share/com.bilingify.readest/Readest/statistics.db`), or specify a custom `statistics.db` / folder path | Whole reading minutes (`>= 1` minute per active day) |
| **Super Productivity** | Detects desktop/Flatpak automatic backups (or select a backup/JSON file in **Sources**); optionally enable Local REST API in Super Productivity, then choose **Set Super Productivity Access Token** in Lifeprint settings for live two-way task sync & focus timer | Tracked minutes & distinct tasks in Heatmaps, plus interactive Projects & Tasks workspace in the **Tasks** tab |
| **ActivityWatch** | Automatically reads the local ActivityWatch server database. A custom database file can be selected in **Sources** | Active computer time per day, shown in hours and minutes. The default shade changes above 2, 4 and 6 hours. |
| **Local Git** *(optional)* | Add local repository folder paths (one per line) and author email, then enable **Local Git** under **Display** | Unique commits authored across local branches |

Detailed adapter behavior and data semantics are documented in [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

## Privacy and storage

- **100% local-first.** All activity history, sync cursors, and aggregates live on your machine under `~/.local/share/lifeprint/lifeprint.sqlite3`, `~/.config/lifeprint/config.json`, and `~/.cache/lifeprint/`. There is zero telemetry and no external intermediary server.
- **Credentials in your keyring.** GitHub queries delegate authentication to `gh api graphql`. The AnkiConnect key and Super Productivity Access Token use Linux Secret Service. Upgrading migrates a previously saved Super Productivity token when the keyring is available.
- **Read-only local adapters.** AnkiConnect requests bind strictly to `127.0.0.1` with proxies and redirects disabled; Readest's `statistics.db` (+ `-wal`) is copied to a private temporary file before querying so Lifeprint never locks your active reader.
- See [docs/SECURITY.md](docs/SECURITY.md) for the full security and privacy model.

## CLI, Testing, and Packaging

Once installed, `lifeprintctl` manages syncing, backups, imports, and exports from any terminal:

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" status
"$lp" refresh all
"$lp" backup "$HOME/lifeprint-$(date +%Y%m%d-%H%M%S).sqlite3"
"$lp" export json "$HOME/lifeprint-events.json"
"$lp" export csv "$HOME/lifeprint-readest-2026.csv" --source readest --year 2026
```

| Command | Purpose |
| --- | --- |
| `python3 -m unittest discover -s tests -v` | Run the Python backend, SQLite, migration, and adapter tests |
| `./scripts/test-native.sh` | Run the native Cinnamon CJS + Cairo + St test groups (146,097 annual calendar days verified) |
| `./scripts/check.sh` | Verify installed files, `systemd --user` health, and live Cinnamon desklet status |
| `./scripts/package-release.sh` | Build from committed HEAD (or pass `--tag vX.Y.Z`) to produce `releases/lifeprint-vX.Y.Z.tar.gz`, `lifeprint@phu-desklet-vX.Y.Z.zip`, and `SHA256SUMS.txt` |
| `./scripts/uninstall.sh` | Remove the desklet and service while keeping your database and settings (`--purge` deletes all data) |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Data Sources](docs/DATA_SOURCES.md)
- [Configuration & Resizing](docs/CONFIGURATION.md)
- [Installation, Backup & Uninstall](docs/INSTALLATION.md)
- [Testing & Verification](docs/TESTING.md)
- [Performance Measurements](docs/PERFORMANCE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Security & Privacy](docs/SECURITY.md)
- [Verified Environment](docs/ENVIRONMENT.md)
- [Changelog](docs/CHANGELOG.md)

## Contributing and license

Bug reports, feature ideas, and pull requests are welcome! Open an [issue](https://github.com/phunguyen1006/lifeprint/issues) or read [CONTRIBUTING.md](CONTRIBUTING.md) for development and testing guidelines.

Released under the [MIT License](LICENSE). Lifeprint is an independent open-source project and is not affiliated with Chess.com, Lichess, Anki, GitHub, Obsidian, or Readest.
