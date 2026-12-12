# Configuration

Click the gear button on the desklet (or run `./scripts/configure.sh`) to open Settings. Visual options apply immediately. Chess usernames auto-save shortly after typing or immediately before syncing. For other source settings, sync intervals, and manual intensity thresholds, click the corresponding **Save** button. Right-click the desklet and choose **Sync diagnostics** to inspect `last_success`, `last_error`, `note`, and `retry_at` for every source.

| Page | Controls |
| --- | --- |
| Display | Grid layout and screen sizing (`Columns`, `Rows`, `Always fit to screen`, `Lock widget position on desktop`, `Allow resizing by dragging edges on desktop`, `Width`, `Height`, `Reset automatic size`), tab switcher (`Heatmaps` / `Calendar` / `Tasks` / `Habits`), heatmap views (`Year`, `Month`, `Week`, visibility toggles), calendar tab (`Month`, `Week`, `Agenda`, weekends toggle, `Auto-hide top bar`, `Show month & weekday labels`), tasks tab default view (`Today`, `Open`, `Done`), custom **Heatmap order** (`↑` / `↓` reorderable list and reset button), enable/pause Lifeprint, show/hide individual sources and totals, display year, demo mode, tooltips, click behavior |
| Appearance | Visual theme selector + interactive `@2x` **Theme gallery** with category filters across 14 themes (`Midnight Slate`, `Daylight Clean`, `Seamless Black`, `Seamless White`, `Soft Monochrome`, `Pure B&W (Light)`, `Pure B&W (Dark)`, `Toon Pop`, `Ink Sketch`, `Cyber Chamfer`, `Brutalist Grid`, `Retro Pixel`, `Riso Print`, `Clay Pastel`), per-source colors, opacity, desklet scale, font size, cell size, spacing, corner radius, section gap |
| Sources | Google Calendar sync toggle & hidden calendar filter, Chess provider and usernames, AnkiConnect port/decks/rollover, Obsidian Journal vault, Readest path, Super Productivity backup path + Local REST API URL (`127.0.0.1`) & Access Token, ActivityWatch database, GitHub username, Local Git repos/email, time zone, CSV/JSON import |
| Sync | Automatic sync toggle, per-source & Google Calendar sync intervals, maximum retry delay, manual sync, diagnostics |

**Grid layout and desktop resizing.** Set **Columns** (`1`–`6`) to arrange heatmaps side by side (for example `2` columns), or set **Columns** to `0` and **Rows** to `2` to automatically arrange all visible heatmaps into 2 rows. **Always fit to screen** automatically scales row heights and card width on startup or monitor changes so all visible heatmaps stay inside your monitor's usable workarea. **Lock widget position on desktop** is on by default (also toggleable from the desklet's right-click menu) to prevent accidentally dragging or moving the desklet by its top bar or edges when hovering/clicking on it. **Allow resizing by dragging edges on desktop** is off by default to prevent accidental drags; enable it when you want to drag the right edge, bottom edge, or bottom-right corner at 60 fps (`Esc` cancels an active drag; double-clicking an edge or choosing **Reset automatic size** returns to `0 × 0` auto-fit).

**Calendar view & minimal seamless mode.** Use the fixed left-hand **Year**, **Month**, or **Week** buttons in the header to switch all visible heatmaps, and toggle individual view buttons on or off under **Display → Calendar**. Turn on **Auto-hide top bar** to fade the top controls in only on hover or when a day is pinned, and toggle **Show month & weekday labels** off for an axis-free pure cell grid. The arrows move by one period, clicking the period title returns to the current period, and a pinned date anchors view changes when available.

**Period overview.** Under **Display → Overview**, choose up to three statistics per period and set unused slots to **None**. The overview matches the active calendar view (Year, Month, or Week). Month defaults to active days, journal words, and ActivityWatch computer time. Year counts active days and streaks across the six core sources. Week defaults to distinct Anki study days, Readest reading time, and Super Productivity task time. The current week starts on Monday and includes today's activity in the headline. The change compares completed weekdays with their counterparts a week earlier. Hover a statistic to see the exact ranges. Past weeks compare all seven days, including weeks that span years. Anki follows its study-day rollover. ActivityWatch shows recorded totals and needs coverage on every compared date to show a change.

**Linked days & multi-heatmap tooltips.** Hover a cell to outline that date on every visible heatmap and inspect a combined tooltip listing counts from all visible heatmaps for that day. Click to pin a floating panel with per-source totals and records for the clicked source. Click another day to move the pin, or press **Esc** or click the pinned day again to close. **Open daily note** opens the matching file in your configured Obsidian vault. From Year or Month, **View this week** switches to the Week view for that date. The **Select day** click setting shows the outline alone, and **Do nothing** disables pinning.

**Standalone Personal Analytics Dashboard.** Click the **Statistics** icon next to Sync (`↻`) in the header (or run `./scripts/stats.sh`) to open the dedicated monochrome **Lifeprint · Statistics** window featuring global date presets (`7 Days`–`All Time`/`Custom`), prior-period comparison, global source chips, synchronized timeline modes, `24h × Mon–Sun` intra-day heatmaps, variability box plots & histograms, Spearman/Pearson correlations & scatter explorer, personal records with click-to-inspect **Daily Detail Drawer**, per-source deep-dives, and 5-branch Character XP analytics.

**Year selection.** Display year `0` follows the current calendar year. The `<` and `>` buttons step one year at a time down to `2023`, and clicking the year number resets to `0`. **Combined** counts how many of the six core sources (`Chess`, `Anki`, `GitHub`, `Journal`, `Readest`, `Super Productivity`) were active on each day.

**Intensity thresholds.** Lifeprint normally computes the 25%, 50%, and 75% quantiles of active days in the displayed year. Journal defaults to `99, 299, 699` words. ActivityWatch defaults to `120, 240, 360` active minutes and uses progressively darker shades. Entering `2,5,10` sets the four active color levels to `1–2`, `3–5`, `6–10`, and `11+`.

**Time zone and Anki rollover.** Leaving **IANA time zone** blank uses the system zone (for example `Asia/Ho_Chi_Minh`). With **Anki day rollover hour** set to `4`, reviews at `03:59` belong to the previous day and reviews at `04:00` start the new day. Changing the time zone re-indexes timestamped events in SQLite and re-buckets Readest quarter-hour reading totals on the next sync.

**Streaks.** In the current year, `current` ends today when today already has activity, or yesterday if today has no activity yet (and can cross New Year's Eve). `longest` measures consecutive active days within the displayed year. Readest requires at least 1 whole minute (`60` seconds) of reading for a day to count as active.

Settings can also be inspected or updated from the terminal:

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" config
"$lp" config --patch '{"journal-vault":"/path/to/your/ObsidianVault"}'
"$lp" config --patch '{"timezone":"Asia/Ho_Chi_Minh","anki-rollover":4}'
"$lp" refresh all
"$lp" status
```

**Keyboard on the desklet.** Use the search icon or **Ctrl+K** while the desklet has focus. Type a command, choose it with the arrow keys, and press **Enter**. In Heatmaps, move the date with the arrow keys, use **Home** to return to today, and press **Enter** to open the selected date. In Calendar Week, use the horizontal arrows to select a day and the vertical arrows to select a visible event.

**Tasks and Habits.** Click a task title to inspect its due date, project, completion, and recorded time. The Tasks search follows the active view and project. In Today, matching overdue titles are grouped by project. Open a group to act on its individual tasks. Archive local habits from the checklist and restore them with **Archived**.

## Optional sources and daily targets

Under **Sources**, clear the Local Git repository list to skip polling or turn off **Sync local Git repositories** to pause while keeping the paths. Save the source settings. The display toggle controls visibility independently. Local Git and GitHub stay separate. Combined counts GitHub only. The Creation XP calculation uses the larger daily count because GitHub contribution totals lack individual commit hashes.

Open **Statistics → Weekly Review → Edit targets**. Set a daily minimum or maximum for any of the seven activities. Leave a field blank to remove its target. These local targets apply to all weeks, including historical weeks. They do not edit Super Productivity habits. Demo uses sample targets and cannot save changes.

**Week comparison** compares the same weekdays in the preceding week. It shows changes only where both weeks have at least three matching recorded days, excluding today and future dates. A dash means that no value was recorded. An explicit zero counts as a recording. A missing day cannot satisfy a maximum. A target describes the selected measure, such as tracked minutes, without assigning a productivity score.
