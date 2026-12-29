<p align="center">
  <img src="docs/images/icon.png" alt="Lifeprint logo" width="112" height="112" />
</p>

<h1 align="center">Lifeprint</h1>

<p align="center">
  Track activity, plan your week and check off habits on your <strong>Linux Mint or Cinnamon desktop</strong>.
  Your history stays on your machine.
</p>

<p align="center">
  <a href="#installation"><strong>Install Lifeprint</strong></a>
  · <a href="#what-you-can-do">Features</a>
  · <a href="#preview">Screenshots</a>
  · <a href="#connecting-data-sources">Data sources</a>
  · <a href="https://github.com/phunguyen1006/lifeprint/releases/latest">Latest release</a>
  · <a href="https://github.com/phunguyen1006/lifeprint/issues">Report an issue</a>
</p>

<p align="center">
  <a href="https://github.com/phunguyen1006/lifeprint/actions/workflows/ci.yml"><img src="https://github.com/phunguyen1006/lifeprint/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/phunguyen1006/lifeprint/releases"><img src="https://img.shields.io/github/v/release/phunguyen1006/lifeprint?color=84B99B" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7BA7E1" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/Cinnamon-Desklet-D7AB74" alt="Cinnamon Desklet" />
  <img src="https://img.shields.io/badge/Python-3.10%2B%20stdlib-AD98DC" alt="Python 3.10+ standard library" />
</p>

![Lifeprint Heatmaps showing a year of chess, Anki, GitHub, writing, reading, focused work and computer use](docs/images/heatmap-dark.png)

## What you can do

Pick a date once and move between **Heatmaps**, **Calendar**, **Tasks** and **Habits**. Each tab keeps its own view. The side panel brings together the day's plans, completed tasks, habit goals and recorded focus time.

| Tab | On the desktop | In Statistics |
| --- | --- | --- |
| **Lifeprint** (Today) | Check off tasks and habits, start Focus, set goals and review insights. | Open Life Overview for a combined report. |
| **Heatmaps** | Explore a year, month or week. Pin a day to see activity across sources. | Compare trends or open a source such as Readest to see reading time by book. |
| **Calendar** | Review your week or month and drag tasks or habits onto the day in Plan. | See free time, overlapping events and how planned time compares with recorded focus. |
| **Tasks** | Add and complete Super Productivity tasks, filter by project and start a focus timer. | Track backlog changes, on-time completion and estimated versus actual time. |
| **Habits** | Check off a routine, count progress or run a timer. Set weekdays or a weekly target. | See 7, 30 and 90 day completion rates, streaks and how often you return after a missed day. |

Click **Lifeprint** to open Today or press **Ctrl+K → Open Today**. Start a session in **Lifeprint → Focus** and select **Mini** to keep the countdown visible while you work. Use **Calendar → Plan** to make time for a task and **Habits → Rules** to automate check-ins. These actions run directly on the Cinnamon desktop. [Set up the planner](docs/CONFIGURATION.md#daily-planner).

**Try a reading goal.** Create a habit in **Habits → Options**, select Readest under **Tracking** and set a target of 15 minutes. Schedule a reading block in Calendar. Once Readest records enough time, Lifeprint marks the goal as met. Open the habit and select its source to see that day in Heatmaps. You can also [link a manual habit to a task](docs/CONFIGURATION.md#connect-a-habit).

### Lifeprint Pulse

Click a task’s source icon to open its single web link. For multiple links, choose a destination from the list. Right-click the icon to read notes. Super Productivity can stay in the background with its Local REST API enabled.

Expand **Backlog** below Today to search across projects. Use **+** to bring a task into Today or **−** on a Today row to return it. Both changes sync with Super Productivity. Hide the section in **Settings → Backlog**.

The center of the top Cinnamon panel shows the active task and clock. Click to pause, resume, complete or switch tasks. When idle, Pulse suggests work from Today. Drag the handle to prioritize tasks, use **+** to add one and select **Undo** within five seconds of checking a task. The **Settings** gear controls these shortcuts, Smart Sync, Auto Next, theme and privacy. [Timer behavior, offline mode and removal](docs/CONFIGURATION.md#lifeprint-pulse).

## Preview

These screenshots use sample data on Cinnamon. Open any image for a closer look.

### Daily planner

![Today in Lifeprint 1.9.1 with tasks, habits, the next event and goal progress](docs/images/planner-today.png)

![A large centered countdown with Pause, Stop and Mini controls](docs/images/planner-focus.png)

![Calendar Plan with local blocks, open time and recorded minutes](docs/images/planner-plan.png)

### Daily habits

Click a square to check in or a name to see the habit's history. Use **Skip day** for a planned break and **Undo** to reverse a manual check-in.

![Habits with daily check-ins, a weekly running target, a meditation timer and a water counter at five of eight cups](docs/images/habits-today.png)

<details>
<summary><strong>Calendar and Tasks on the same day</strong></summary>

The calendar shows the day's events alongside the week. Open a task to check its estimate, start tracking time or jump to its due date.

![Calendar week with timed events and a side panel for Saturday](docs/images/calendar-week.png)

![Open tasks across projects with a reading task selected and its estimate in the side panel](docs/images/tasks-open.png)

</details>

### Statistics for the current tab

Click the **bar chart beside Sync**. The report opens in one reusable window with the selected source, calendar range, project or habit. Click a filter to isolate it, click again to restore defaults, or Shift-click to compare.

![Daily Reading statistics showing completion rates, recovery after missed days and progress toward milestones](docs/images/stats-habit.png)

<details>
<summary><strong>Heatmaps, Calendar and Tasks reports</strong></summary>

**Heatmaps** · Select Readest to see daily reading minutes, cumulative time and the books you spent the most time reading.

![Readest activity by day and by book](docs/images/stats-readest.png)

**Calendar** · Choose the hours you want to count. Free time uses days with full calendar coverage and counts overlapping intervals once.

![Calendar report showing available time, schedule density and planned versus recorded hours](docs/images/stats-calendar.png)

**Tasks** · Select a project to review its workload, completion rate and focus time.

![Task report filtered to the Chinese HSK project](docs/images/stats-tasks.png)

</details>

### Life Overview

Click the **grid beside Lifeprint** or choose **Life Overview** inside a report. Select a bar to inspect a day. Return to the original report with its filters intact.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/stats-overview-light.png">
  <img src="docs/images/stats-overview-dark.png" alt="Life Overview with active days, recorded focus, tasks completed, habit consistency and a daily chart">
</picture>

<details>
<summary><strong>Weekly Review, Connections, Records and Year in Review</strong></summary>

**Weekly Review** brings together the week's open tasks, missed goals and upcoming deadlines. Pick a day to review its schedule and edit daily targets.

![Seven days of planned time and tracked focus with open tasks and missed goals](docs/images/stats-weekly.png)

**Connections** compares days when you met a goal with days when you missed it. Each group needs at least three observations. The sample counts help you judge how much evidence supports a pattern.

![Connections comparing focus, completed tasks and Anki reviews across groups of days](docs/images/stats-connections.png)

**Records** shows personal bests for the selected period and milestones across your habit history.

![Personal records with check-in milestones and streaks](docs/images/stats-records.png)

**Year in Review** summarizes each month. Pick a year and choose **Print or save PDF** to keep a local copy.

![Annual report with monthly totals and personal records](docs/images/stats-year.png)

</details>

See [Statistics settings](docs/CONFIGURATION.md#statistics) for date ranges, filters and how the reports handle missing data.

## Installation

Lifeprint runs in a Cinnamon desktop session with Python 3.10 or newer. The backend uses the Python standard library. The Statistics window uses GTK 3 and WebKitGTK through the system Python bindings.

### Install from the main branch

```bash
git clone https://github.com/phunguyen1006/lifeprint.git
cd lifeprint
./scripts/install.sh
./scripts/check.sh
```

### Install a packaged release

Download the full `lifeprint-vX.Y.Z.tar.gz` archive from [GitHub Releases](https://github.com/phunguyen1006/lifeprint/releases/latest). Extract it, open the resulting folder in a terminal and run `./scripts/install.sh`. The packaged version may differ from the screenshots on `main`.

To connect an Obsidian vault during either installation, run `./scripts/install.sh --journal-vault "/path/to/your/ObsidianVault"`.

The installer deploys the desklet to `~/.local/share/cinnamon/desklets/lifeprint@phu/`, installs the backend to `~/.local/share/lifeprint/app/`, enables and starts `lifeprint.service` (`systemd --user`, with XDG Autostart fallback), and loads **Lifeprint** onto your Cinnamon desktop. If Cinnamon does not place it automatically, open **System Settings → Desklets → Manage**, select **Lifeprint**, and click **+**.

To upgrade an existing installation while preserving all stored history and settings, simply re-run `./scripts/install.sh` from the newer version. Full lifecycle details are in [docs/INSTALLATION.md](docs/INSTALLATION.md).

## Connecting Data Sources

Click the gear icon (`⚙`) on the Lifeprint toolbar and open **Sources**. Chess usernames save automatically shortly after typing. For other source changes, click **Save changes** and press Sync (`↻`).

| Source | Setup | What Lifeprint shows |
| --- | --- | --- |
| **Calendar** | Add your calendar to GNOME Online Accounts and enable calendar sync in Lifeprint | Events from Evolution Data Server, shown in Calendar |
| **Chess.com and Lichess** | Choose **Both accounts** or one platform, enter the corresponding usernames and optionally add a Lichess token | Finished games, win rates and recorded ratings by platform and time control |
| **Anki** | Install [AnkiConnect](https://ankiweb.net/shared/info/2055492159) (`2055492159`, default port `8765`). History stays cached while Anki is closed and syncs automatically when Anki opens | Review events (respects your configured rollover hour, default `04:00`) |
| **GitHub** | Sign in with GitHub CLI (`gh auth login --hostname github.com`). Leave username blank to use the active `gh` account | Commit contributions per repository and day |
| **Obsidian Journal** | Enter the full path to an Obsidian vault with the **Journal Insights** plugin installed | Daily note word count in the configured Daily folder (default cuts `99, 299, 699`) |
| **Readest** | Automatic on Linux (`~/.local/share/com.bilingify.readest/Readest/statistics.db`), or specify a custom `statistics.db` / folder path | Whole reading minutes (`>= 1` minute per active day) |
| **Super Productivity** | Use automatic backups or select a backup in **Sources**. For live task edits and timers, enable the Local REST API and choose **Set Super Productivity Access Token** in Lifeprint | Tracked minutes & distinct tasks in Heatmaps, plus interactive Projects & Tasks workspace in the **Tasks** tab |
| **ActivityWatch** | Automatically reads the local ActivityWatch server database. A custom database file can be selected in **Sources** | Active computer time per day, shown in hours and minutes. The default shade changes above 2, 4 and 6 hours. |
| **Local Git** *(optional)* | Add local repository folder paths (one per line) and author email, then enable **Local Git** under **Display** | Unique commits authored across local branches |

Detailed adapter behavior and data semantics are documented in [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

### Lifeprint Bridge for Chrome

Open Chrome at least once before installing Lifeprint on Linux. In `chrome://extensions`, enable **Developer mode**, choose **Load unpacked** and select `~/.local/share/lifeprint/app/lifeprint/bridge` (press Ctrl+L to enter the path). Keep that folder in place. The extension icon should show **Connected to Lifeprint**. Reload open study tabs after installation.

Open an HSK test or result on STUDY4 or open Today and the test history under Progress on Metro IELTS. View captured results in **Life Overview → Languages**. Choose **All Time** for older results. See [Bridge setup, coverage and troubleshooting](docs/BRIDGE.md).

## Privacy and storage

- **100% local-first.** All activity history, sync cursors, and aggregates live on your machine under `~/.local/share/lifeprint/lifeprint.sqlite3`, `~/.config/lifeprint/config.json`, and `~/.cache/lifeprint/`. There is zero telemetry and no external intermediary server.
- **Credentials in your keyring.** GitHub queries delegate authentication to `gh api graphql`. The AnkiConnect key and Super Productivity Access Token use Linux Secret Service. Upgrading migrates a previously saved Super Productivity token when the keyring is available.
- **Read-only local adapters.** AnkiConnect requests bind strictly to `127.0.0.1` with proxies and redirects disabled; Readest's `statistics.db` (+ `-wal`) is copied to a private temporary file before querying so Lifeprint never locks your active reader.
- See [docs/SECURITY.md](docs/SECURITY.md) for the full security and privacy model.

## CLI, Testing, and Packaging

Once installed, `lifeprintctl` manages syncing, backups, imports, and exports from your terminal.

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" status
"$lp" stats-ui --tab life
"$lp" refresh all
"$lp" backup "$HOME/lifeprint-$(date +%Y%m%d-%H%M%S).sqlite3"
"$lp" export json "$HOME/lifeprint-events.json"
"$lp" export csv "$HOME/lifeprint-readest-2026.csv" --source readest --year 2026
```

| Command | Purpose |
| --- | --- |
| `python3 -m unittest discover -s tests -v` | Run the Python backend, SQLite, migration, and adapter tests |
| `./scripts/test-native.sh` | Run the native Cinnamon CJS + Cairo + St test groups (146,097 annual calendar days verified) |
| `/usr/bin/python3 tests/webkit_smoke.py` | Exercise report navigation and filters in a graphical session with WebKitGTK |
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
