# Configuration

Click the gear button on the desklet (or run `./scripts/configure.sh`) to open Settings. Visual options apply immediately. Chess usernames auto-save shortly after typing or immediately before syncing. For other source settings, sync intervals, and manual intensity thresholds, click the corresponding **Save** button. Right-click the desklet and choose **Sync diagnostics** to inspect `last_success`, `last_error`, `note`, and `retry_at` for every source.

| Page | Controls |
| --- | --- |
| Display | Grid layout and screen sizing (`Columns`, `Rows`, `Keep desklet within screen bounds`, `Width`, `Height`, `Fit to screen`, `Reset automatic size`), custom **Heatmap order** (`↑` / `↓` reorderable list and reset button), enable/pause Lifeprint, show/hide individual sources and totals, display year, demo mode, tooltips, click behavior |
| Appearance | Dark, Light, or Monochrome theme, per-source colors, opacity, desklet scale, font size, cell size, spacing, corner radius, section gap |
| Sources | Chess provider and usernames, AnkiConnect port/decks/rollover, Obsidian Journal vault, Readest path, Super Productivity backup path, ActivityWatch database, GitHub username, Local Git repos/email, time zone, CSV/JSON import |
| Sync | Automatic sync toggle, per-source sync intervals, maximum retry delay, manual sync, diagnostics |

**Grid layout and desktop resizing.** Set **Columns** (`1`–`6`) to arrange heatmaps side by side (for example `2` columns), or set **Columns** to `0` and **Rows** to `2` to automatically arrange all visible heatmaps into 2 rows. By default, **Keep desklet within screen bounds** automatically scales row heights and card width so all visible heatmaps stay inside your monitor's usable workarea without getting cut off. To resize interactively on the desktop, drag the right edge, bottom edge, or bottom-right corner of the desklet (`Esc` cancels an active drag; double-clicking any resize edge or choosing **Reset automatic size** returns to `0 × 0` automatic sizing). Clicking **Fit to screen** (in Settings or the right-click context menu) snaps and scales the desklet to the largest clean dimensions that fit your monitor's workarea.

**Year overview.** The top-left grid cell shows up to three statistics for the displayed year. Open **Display → Year overview** to choose each position, select **None** to use fewer, or turn the card off. **Active days** and the streaks count days with activity in any of the six core sources. For past years, **Year-end streak** shows the run ending on December 31. **Computer time** shows active hours and minutes recorded by ActivityWatch. A dash means the source has no data for that statistic. You can display a statistic even when its heatmap is hidden.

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
