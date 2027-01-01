# Configuration

Click the gear button on the desklet (or run `./scripts/configure.sh`) to open Settings. Visual options apply immediately. Chess usernames auto-save shortly after typing or immediately before syncing. For other source settings, sync intervals, and manual intensity thresholds, click the corresponding **Save** button. Right-click the desklet and choose **Sync diagnostics** to inspect `last_success`, `last_error`, `note`, and `retry_at` for every source.

| Page | Controls |
| --- | --- |
| Display | Grid layout and screen sizing (`Columns`, `Rows`, `Always fit to screen`, `Lock widget position on desktop`, `Allow resizing by dragging edges on desktop`, `Width`, `Height`, `Reset automatic size`), tab switcher (`Lifeprint` / `Heatmaps` / `Calendar` / `Habits`), annual heatmaps and inline statistics, calendar tab (`Month`, `Week`, weekends toggle, `Auto-hide top bar`, `Show month & weekday labels`), custom **Heatmap order** (`↑` / `↓` reorderable list and reset button), enable/pause Lifeprint, show/hide individual sources and totals, display year, demo mode, tooltips, click behavior |
| Appearance | Visual theme selector + interactive `@2x` **Theme gallery** with category filters across 14 themes (`Midnight Slate`, `Daylight Clean`, `Seamless Black`, `Seamless White`, `Soft Monochrome`, `Pure B&W (Light)`, `Pure B&W (Dark)`, `Toon Pop`, `Ink Sketch`, `Cyber Chamfer`, `Brutalist Grid`, `Retro Pixel`, `Riso Print`, `Clay Pastel`), per-source colors, opacity, desklet scale, font size, cell size, spacing, corner radius, section gap |
| Sources | Google Calendar sync toggle & hidden calendar filter, Chess provider, usernames, combined account filter and optional Lichess token, AnkiConnect port/decks/rollover, Obsidian Journal vault, Readest path, Super Productivity backup path + Local REST API URL (`127.0.0.1`) & Access Token, ActivityWatch database, GitHub username, Local Git repos/email, time zone, CSV/JSON import |
| Sync | Automatic sync toggle, per-source & Google Calendar sync intervals, maximum retry delay, manual sync, diagnostics |

**Grid layout and desktop resizing.** Set **Columns** (`1`–`6`) to arrange heatmaps side by side (for example `2` columns), or set **Columns** to `0` and **Rows** to `2` to automatically arrange all visible heatmaps into 2 rows. **Always fit to screen** automatically scales row heights and card width on startup or monitor changes so all visible heatmaps stay inside your monitor's usable workarea. All tabs share the same desklet size. **Lock widget position on desktop** is on by default (also toggleable from the desklet's right-click menu) to prevent accidentally dragging or moving the desklet by its top bar or edges when hovering/clicking on it. **Allow resizing by dragging edges on desktop** is off by default to prevent accidental drags; enable it when you want to drag the right edge, bottom edge, or bottom-right corner at 60 fps (`Esc` cancels an active drag; double-clicking an edge or choosing **Reset automatic size** returns to `0 × 0` auto-fit).

**Calendar view & minimal seamless mode.** Use the fixed left-hand **Year**, **Month**, or **Week** buttons in the header to switch all visible heatmaps, and toggle individual view buttons on or off under **Display → Calendar**. Turn on **Auto-hide top bar** to fade the top controls in only on hover or when a day is pinned, and toggle **Show month & weekday labels** off for an axis-free pure cell grid. The arrows move by one period, clicking the period title returns to the current period, and a pinned date anchors view changes when available.

**Period overview.** Under **Display → Overview**, choose up to three statistics per period and set unused slots to **None**. The overview matches the active calendar view (Year, Month, or Week). Month defaults to active days, journal words, and ActivityWatch computer time. Year counts active days and streaks across the six core sources. Week defaults to distinct Anki study days, Readest reading time, and Super Productivity task time. The current week starts on Monday and includes today's activity in the headline. The change compares completed weekdays with their counterparts a week earlier. Hover a statistic to see the exact ranges. Past weeks compare all seven days, including weeks that span years. Anki follows its study-day rollover. ActivityWatch shows recorded totals and needs coverage on every compared date to show a change.

**Linked days & multi-heatmap tooltips.** Hover a cell to outline that date on every visible heatmap and inspect a combined tooltip listing counts from all visible heatmaps for that day. Click to pin the day and see per-source totals and records for the clicked source. Details float over the grid so the cells keep their size and position. On wide desktops the panel opens on the side opposite the selected cell. Scroll inside it to read longer lists. Click another day to move the pin, or press **Esc** or click the pinned day again to close. **Open daily note** opens the matching file in your configured Obsidian vault. From Year or Month, **View this week** switches to the Week view for that date. The **Select day** click setting shows the outline alone, and **Do nothing** disables pinning.

### Statistics

In **Heatmaps**, choose **Statistics** in the toolbar to see Overview, Sources and Insights in the same frame. Use **Heatmaps** to return to the grid. The period controls change the headline figures. The calendar and trend always show a year and 30 days respectively.

In Lifeprint and Habits, click the chart beside Sync to open the current report. A second launch reuses the window. Click a filter to isolate it, click it again to restore the defaults, or Shift-click to compare selections. Filters apply only to the report.

- **Heatmaps** carries the visible period and opens Sources for a selected activity. Peak hours require actual timestamps. Daily totals such as Readest minutes support day trends.
- **Calendar** shows events on the desktop. Double-click a linked event to edit it in Google Calendar.
- **Tasks** in Statistics lets you filter by project. Completed counts use the local completion date. Completion rate counts tasks due in range that are now done. On time uses completions in range with a due date. Backlog change is created minus completed. The open list reflects the current cache.
- **Habits** carries a selected routine. Its report includes 7, 30 and 90 day rates, recovery on the next scheduled day, missed weekdays and milestones. Skipped days and missing automatic observations do not count as misses.

Open **Life Overview** from the grid beside Lifeprint, the command palette, a focused report or `./scripts/stats.sh --tab life`. The return button restores the previous report when opened from one. Select a daily bar to inspect that date. Longer ranges group the chart by month.

**Weekly Review** includes open tasks due in the selected week, missed goals and tasks due the next week. **Connections** shows group averages through yesterday with at least three observations per group. Check the sample sizes before interpreting associations. **Records** uses the selected period for personal records and all available history for habit milestones. In **Year in Review**, choose a year and use **Print or save PDF** → **Print to File** for a local copy.

### Display and time settings

Use **Display → Desktop tabs** to show or hide Lifeprint, Heatmaps, Calendar and Habits. Hiding the active tab opens the first visible tab. Keep at least one visible. Hidden tabs disappear from the command palette too. Tracking, sync, saved records and Statistics are unaffected.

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

Use [Pulse](#lifeprint-pulse) for daily tasks and [Habits](#habits) for local and synced routines.

### Chess accounts

Choose **Sources → Chess → Both accounts** for parallel Chess.com and Lichess sync. **Games shown when syncing both accounts** filters the displayed games while both accounts continue syncing. Public Lichess history needs only a username. **Set or remove Lichess API token (optional)** stores the token in Secret Service. See [Data sources](DATA_SOURCES.md).

## Optional sources and daily targets

Under **Sources**, clear the Local Git repository list to skip polling or turn off **Sync local Git repositories** to pause while keeping the paths. Save the source settings. The display toggle controls visibility independently. Local Git and GitHub stay separate. Combined counts GitHub only. The Creation XP calculation uses the larger daily count because GitHub contribution totals lack individual commit hashes.

Open **Life Overview → Weekly Review → Edit targets**. Set a daily minimum or maximum for any of the seven activities. Leave a field blank to remove its target. These local targets apply to all weeks, including historical weeks. They do not edit Super Productivity habits. Demo uses sample targets and cannot save changes.

**Week comparison** compares the same weekdays in the preceding week. It shows changes only where both weeks have at least three matching recorded days, excluding today and future dates. A dash means that no value was recorded. An explicit zero counts as a recording. A missing day cannot satisfy a maximum. A target describes the selected measure, such as tracked minutes, without assigning a productivity score.

## Lifeprint Pulse

Click the middle of the top Cinnamon panel, then the **Settings** gear. Choose **Auto**, **Light** or **Dark**. Auto follows the panel. Hide titles or estimates independently. Privacy keeps the panel and tooltip generic until you open the popup.

The panel shows remaining / total tasks for Today. **2/5 left** means three completed. Hover for the completed count. Today counts root tasks once. Complete unfinished children before completing the parent. Click a task name to start tracking. The checkmark completes that task. The clock shows accumulated task time, including earlier work. Focus takes precedence over provider tracking. Stop Focus before switching or completing tasks.

Each feature has its own switch in Settings.

- **Task details** works in Today and Backlog. A single HTTP(S) link opens in the default browser. YouTube, GitHub, Google Drive (including Docs) and Notion have dedicated icons. Other links use an outward arrow. Multiple links open a chooser. Right-click the icon to read notes, or use the info icon on tasks without links. Pulse checks the latest title, notes and URL attachments through the local Super Productivity API before opening a link. If the source type changed, review the new destination first. Only a source label is added to each snapshot item. Opening a link never starts tracking.
- **Backlog** starts collapsed below Today. Expand it to search unscheduled tasks by title or project, with or without accents. The count reflects matching standalone tasks. Use **+** to schedule a task for today. While expanded, **−** on a Today task clears its scheduled day, including an overdue date. Deadlines and projects stay intact. Manage grouped tasks, future dates, reminders and timed schedules in Super Productivity. Active and pending tasks are read-only. The Settings switch hides the section without stopping sync.
- **Drag and drop** moves a task by its right handle. Drop on another row, including an idle suggestion, or use Up and Down on the handle. Switch off for arrow buttons. Active timers stay pinned. Priority is local to Pulse, the source and the day.
- **Quick Add** opens a title field with **+**. Press Enter or the checkmark to add to today's Inbox through Lifeprint's Super Productivity queue.
- **Smart Quick Add** previews trailing dates and estimates such as `Đọc sách mai 30m`, `Run 1h30m next Monday` and `Study 2027-04-20`. Start with a backslash for a literal title. Disable parsing to keep every title unchanged.
- **Inline editing** opens from a right-click on an eligible task title. Edit the title, minutes and destination project. Clear minutes for no estimate.
- **Completed history** lists available top-level completions, newest first. Use the info icon for details, the arrow to reopen in Super Productivity or the calendar to correct the day in Lifeprint. Archived tasks outside the live task list are unavailable.
- **Manage overdue tasks** opens a selection list for overdue standalone tasks. Select up to 100 and choose Today, Tomorrow or a calendar date. Lifeprint validates the selection together, then Super Productivity processes each change separately. Conflicts may leave some tasks unchanged.
- **Shortcuts** enables Super + Alt + P for Pulse and Super + Alt + A for Quick Add. Turning off Quick Add releases its shortcut.
- **Undo completion** delays a Pulse completion by five seconds. Click Undo to cancel. The timer continues during the delay. Reloading the applet cancels an unsubmitted completion.
- **Date management** lets you right-click a task title in Today or Backlog. Choose tomorrow, next Monday, a calendar date, Today or Backlog. The calendar icon opens Upcoming when future tasks exist. Dates follow Lifeprint's time zone. Pause active work first. Change timed tasks, reminders and subtasks in Super Productivity.
- **Completed yesterday** and **Completed on…** ask for confirmation. Super Productivity v20.1 accepts the completed flag and supplies its own completion timestamp. Lifeprint retains the selected day for task reports and linked habits, bound to that specific provider completion. Reopening the task or changing its completion timestamp supersedes this correction. Recorded work minutes and backup-based heatmaps stay unchanged.
- **Smart Sync** requests a task refresh through the existing Lifeprint service after 12 seconds while tracking or viewing the popup, otherwise 30 seconds. It requires automatic sync and a live API connection. Turning it off keeps the normal provider interval.
- **Auto Next** is off initially. When enabled, completing the featured task starts the next eligible task only after Super Productivity confirms completion and the prior timer has stopped. An offline source, changed priority, another timer or a 35-second timeout cancels the handoff.

For live controls open Super Productivity with its Local REST API enabled and configure its token in Lifeprint. Review pending changes with `"$lp" task queue`. From the checkout, run `python3 scripts/deploy.py pulse-off` to remove only Pulse from the panel or `python3 scripts/deploy.py pulse-on` to restore it. Upgrades respect removal. Panel changes save the previous list in the Lifeprint backups directory as `panel.json`.

## Daily planner

Click **Lifeprint** to open Today or use **Ctrl+K → Open Today**. Today shows task progress, scheduled habits and recorded focus for the current local day. Check off manual counters here. Use Pulse to manage tasks. The Focus target follows **Weekly Review → Edit targets → Tracked work**. Demo is read-only.

### Plan

Open **Calendar → Plan** or select **Plan** on a habit. The planner carries the selected calendar date. Drag an item to a 15-minute slot, drag a local block to move it, or drag its lower edge to resize. For precise times select the item, enter the start and duration, and save. Select an existing block to edit or remove it. A conflicting drop opens the editor for review before saving. The date range runs from 90 days ago through 120 days ahead.

Open time considers visible timed events between 07:00 and 23:00 and lists remaining gaps of 15 minutes or more. Earlier and later times work in the form. Hidden calendars, all-day entries and unsynced calendars may contain other commitments. Planned totals merge overlapping time. Each item compares its scheduled duration with recorded time on that date. A dash indicates missing data. Blocks stay in Lifeprint and leave external calendars and task due dates unchanged. Edit recurring habit schedules under Habits.

### Focus

Choose a task, a habit or open focus. Use 25/5, 50/10, custom work and break minutes, or a stopwatch. The countdown appears in the center of the desklet. Select **Mini** or press **Escape** while the desklet has focus to continue working. Click the toolbar timer to restore the full clock. The background service starts a break at the end of work and sends desktop notifications when available. Start the next round when ready. A stopwatch continues until paused or stopped.

Lifeprint records local minutes on pause, stop and work completion, splitting sessions at local midnight. A timer habit receives its elapsed time. For a manual counter, select **Count each full timed round as one check-in** to count completed intervals. Automatic habits follow their own rules. A linked task contributes its recorded minutes to linked timer habits. Linked counters use task completion.

**Track in Super Productivity** is available for a connected task. Start, pause and stop go through the existing local sync queue. The provider supplies the time for that session. Allow time for sync and run `"$lp" task queue` for any requests needing attention. With tracking off, the time stays in Lifeprint. Stop a running external task before starting a local timer.

### Smart Habits

Select **Rules** on an active counter without task links, or open **Habits → Rules**. Combine up to eight minimum thresholds with **All** or **Any**. For example, require both 20 reviews in an Anki deck and 15 minutes in a Super Productivity project. Select a recurring task to follow its series across occurrences. Tag names come from backups and tag IDs work directly. Title matching ignores case.

Rules start today. Changing conditions recalculates from the original start date. Check-ins remain local. Turn off the rule to restore the previous tracking method and original manual entries. Missing readings stay unknown unless the other conditions settle the result. Filtered metrics need detail from the provider. Anki daily summaries have no deck information. A deck includes subdecks. App and website conditions need corresponding [ActivityWatch watchers](DATA_SOURCES.md#activitywatch).

### Goals and Insights

In **Lifeprint → Goals**, set a goal for the current week (Monday through Sunday), month, quarter or year. Goals renew with the calendar. Progress uses available history from the period start. Hover over each heatmap cell for its date and value. Average pace divides the recorded total by elapsed calendar days. The projection assumes that pace continues. The required daily average includes today. Ratings use the last recorded value in the period.

Use **Daily log** for books finished, puzzles solved or chess rating. Saving a daily total replaces that date’s previous value. These entries are independent of reading minutes and game counts. **Lifeprint → Insights** compares matching recorded reading dates in consecutive months, finds repeated missed weekdays, summarizes focus by local hour and compares elapsed time against estimates. Patterns need at least three observations. Daily pace suggestions use your goal and its deadline.

## Shared dates

Use the calendar icon in the toolbar, or press **Ctrl+K** and choose **Choose date**. The selected day follows you between Heatmaps, Calendar and Habits. Switching tabs keeps the current view in each tab. A direct date link may temporarily open Day. Use **Today** to return. Heatmaps end today and keep a future planning date for the other tabs. Calendar and Habits can also show future plans. The desklet loads calendar events from the previous 90 days through the next 120 days.

Use the split panel button beside the date picker to show or hide day details. The day summary shows open tasks due on the selected date, completions, habit progress, planned time and recorded focus. Task totals are read-only. Visible timed blocks count once when they overlap. All-day events add no minutes. Partial coverage shows the visible total with **shown**. **No recording** means that no focus value was available.

Task totals span all projects. A task counts as completed on its actual completion day in the configured time zone. Open **Statistics → Tasks** to review individual projects.

## Habits

- Open **Today**. Click the square to check off a goal or undo it. Click the name to inspect a habit without changing progress. Use the counter buttons for partial progress. **Hide completed** applies to the current session. Drag the handle on the right within a group, or use the arrows in the habit details.
- In **Add a habit…**, enter a name and press Enter for a quick counter, or open **Options…** to choose an icon, color, tracking mode, goal and schedule. Click an existing name or its **⋯** button and choose **Edit**. Goals and schedules control how recorded values are evaluated, including historical values. Earlier entries remain stored.
- **Timer** goals use minutes. Start and stop from Today. Time is saved on stop and split at midnight in your configured time zone. Stop a running timer before editing or archiving. Create a separate habit to switch between a timer and a counter.
- Select weekdays and optionally a number of days per week. A weekly streak counts weeks where the target was reached, starting on Monday. **Skip day** removes a day from daily requirements and hides its check-in. **Resume** restores it. Skipping does not reduce a weekly target.
- Pick a date on the month calendar to review it. Clicking a manual single-goal cell in the seven-day strip or **Week** toggles that day. An editable cell has a hand cursor and a check-in or undo tooltip. After a change, the header briefly shows the date, habit name and **Undo**. A newer edit or provider correction takes priority over Undo. Click a counter cell to inspect its value. **History** shows activity over time. **Insights** compares current and best streaks, check-ins and adherence. Archive from details and restore from **Archived**.
- Automatic tracking uses existing Readest minutes, Anki reviews, GitHub commits, Journal words, Chess games or Super Productivity work minutes. Choose the source in **Tracking**. You must already have activity available in Lifeprint. Automatic mode displays that source from the date selected, with **No data** for a missing recording. These values are read-only and derived on refresh. Switching back to Manual shows the saved manual values. Changing the source restarts automatic tracking from today.
- Changes to synced routines are local to Lifeprint. A new value in a Super Productivity backup takes precedence over a local check-in for the same date. Demo changes are temporary and the full editor and running timer require live mode.

### Connect a habit

- **Linked tasks.** To connect an active manual habit to a synced task, run `"$lp" habit link -- HABIT_ID TASK_ID`. For a counter, each completed linked task contributes one check-in on its completion date. Reopening the task removes that contribution. A timer uses recorded work for each day, including work on open tasks. Manual and linked progress use the larger of the two totals to avoid counting the same work twice. Use **Manage** to reveal **Unlink**. Removing a link keeps manual logs.
- **Habits → habit name → Schedule.** In **Calendar**, enable **Show at**, enter a local time in HH:MM format and a duration ending by midnight, then save. Click the block in Calendar to reopen the habit. A check on a scheduled block means the goal was met on that date. Blocks respect scheduled weekdays, weekly targets and skips. They belong to the local **Lifeprint habits** calendar. Hide it with the calendar filter. Editing a time replaces the plan starting today. Archiving or clearing the schedule removes the blocks. Planned minutes stay separate from recorded work.
- **Habits → automatic habit → source name.** Open that day in Heatmaps. The source controls the displayed color. A missing recording stays distinct from a recorded zero.
- **Habits → Statistics → Activity on goal days.** Compare average activity on scheduled days when a goal was met and when it was missed. Each group needs at least three recorded days. The comparison excludes a habit’s own automatic source and excludes Super Productivity for task-linked habits. These comparisons describe patterns and cannot establish causation.
