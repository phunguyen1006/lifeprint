# Lifeprint

Lifeprint places five personal activity heatmaps directly on the Cinnamon desktop. Each cell represents one calendar day:

- **Chess** — finished games on Chess.com or Lichess
- **Anki** — card reviews through AnkiConnect
- **GitHub** — commit contributions visible through GitHub CLI
- **Journal** — daily word counts from Obsidian's Journal Insights Daily folder
- **Readest** — daily reading minutes from Readest's local `statistics.db`

Hover a cell to inspect its daily count, click a day to view recorded events (with direct links for Chess and GitHub, or per-book reading time for Readest), use the header arrows to switch years, or click the year number to jump back to the current year.

## Install on Linux Mint / Cinnamon

Run the installer from a terminal inside your Cinnamon session:

```bash
cd /home/phu/Desktop/lifeprint && ./scripts/install.sh --journal-vault "/home/phu/Documents/Phu's Journaling"
```

The installer deploys into your user XDG folders, starts `lifeprint.service`, connects your Obsidian vault and local Readest database, and registers the desklet on your Cinnamon desktop. If the desklet is not yet visible, open **Menu → System Settings → Desklets → Manage**, select **Lifeprint**, and click **+**. Drag the header bar to reposition it. Full lifecycle details are in [docs/INSTALLATION.md](docs/INSTALLATION.md).

## Connecting Data Sources

Click the gear button on Lifeprint and open **Sources**. Chess usernames save automatically after typing; for other source changes, click **Save source settings**. Click the refresh button (`↻`) in the toolbar to sync immediately.

| Source | Setup | Calendar unit |
| --- | --- | --- |
| Chess.com or Lichess | Choose a provider and enter your public username | Finished games on the game end / last-move date |
| Anki | Keep Anki Desktop open with AnkiConnect (default port `8765`). Leave deck names blank to include all decks | Review events (one card can be reviewed multiple times) |
| GitHub | Run `gh auth status` (or `gh auth login --hostname github.com`). Leave username blank to use the signed-in account | Commits counted by GitHub per repository and day |
| Obsidian Journal | Enter the full path to an Obsidian vault with Journal Insights installed | Words written in the configured Daily folder |
| Readest | Automatic on Linux (`~/.local/share/com.bilingify.readest/Readest/statistics.db`), or set a custom `statistics.db` / folder path | Whole reading minutes (`>= 1` minute per active day) |
| Local Git | Optional. List local repository paths and author email, then enable **Local Git** under **Display** | Unique commits authored across local branches |

Lifeprint is an independent project and is not affiliated with Chess.com. Synthetic sample data only appears when **Show demo data** is explicitly enabled. Source details are documented in [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

## Syncing and Appearance

The Python background service polls each source sequentially, writes to SQLite in WAL mode, and publishes `~/.cache/lifeprint/snapshot.json` via atomic file replacement. The Cinnamon desklet renders cached snapshots with CJS, St, and Cairo, so historical calendars remain interactive when Anki is closed or the machine is offline. By default, Anki, Journal, and Readest check every minute, Local Git every 5 minutes, Chess every 15 minutes, and GitHub every 30 minutes.

Under **Display**, adjust **Layout and size** (`Columns`, `Rows`, `Keep desklet within screen bounds`, custom `Width` / `Height`, or click **Fit to screen**), toggle individual heatmaps, filter to a single source, or enable the **Combined heatmap** (counting how many core sources were active each day). You can also **resize Lifeprint directly on the desktop** by dragging its right edge, bottom edge, or bottom-right corner (double-click any resize edge to reset to automatic size, or right-click the desklet and choose **Fit to screen**). Click the **Statistics** chart icon next to Sync (`↻`) in the toolbar to open the consolidated yearly statistics table (streaks, averages, and monthly totals across all visible sources). **Appearance** controls theme (Dark, Light, Monochrome), colors, cell size, spacing, corner radius, scale, and opacity. See [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

## Inspect, Back Up, and Export

```bash
cd /home/phu/Desktop/lifeprint
./scripts/check.sh
systemctl --user status lifeprint.service
journalctl --user -u lifeprint.service -n 50 --no-pager
```

Once installed, `lifeprintctl` works from any directory:

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" refresh all
"$lp" backup "$HOME/lifeprint-$(date +%Y%m%d-%H%M%S).sqlite3"
"$lp" export json "$HOME/lifeprint-events.json"
"$lp" export csv "$HOME/lifeprint-readest-2026.csv" --source readest --year 2026
```

To import historical counts, choose a CSV or JSON file under **Sources**, click **Preview import**, and then click **Import records** (or use `lifeprintctl import --preview`).

## Start, Stop, and Uninstall

```bash
systemctl --user start lifeprint.service
systemctl --user stop lifeprint.service
/home/phu/Desktop/lifeprint/scripts/uninstall.sh
```

A standard uninstall removes the desklet and service while keeping your SQLite database, backups, and settings (`--purge` deletes all stored data after confirmation).

## Documentation

- [Environment](docs/ENVIRONMENT.md)
- [Testing and Desktop Verification](docs/TESTING.md)
- [Performance Measurements](docs/PERFORMANCE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Data Sources](docs/DATA_SOURCES.md)
- [Configuration](docs/CONFIGURATION.md)
- [Installation and Lifecycle](docs/INSTALLATION.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Security and Privacy](docs/SECURITY.md)
- [Changelog](docs/CHANGELOG.md)
