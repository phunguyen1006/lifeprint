# Lifeprint · Quiet Precision

Lifeprint is a desktop work surface for seeing what happened and deciding what to do next. Give priority to names, dates, and recorded values. Put secondary details beside the item they describe.

## Surfaces and type

| Role | Dark | Light |
| --- | --- | --- |
| Raised work area | `#171a1e` | `#f6f7f7` |
| Primary text | `#e9edf0` | `#20262b` |
| Secondary text | `#a7afb8` | `#525f6a` |
| Focus | `#90b9e5` | `#315f91` |
| Overdue | `#e6b283` | `#805125` |

Seamless themes keep the monitor wallpaper visible. Local work surfaces use a restrained tint. Use source accents for heatmap intensity, project dots, and event color markers, with labels and selection outlines for meaning. Keep explicit black-and-white and expression themes distinct.

Use Cinnamon and Pango typography on the desklet. Keep the dashboard’s bundled Inter and system-script fallback. Use regular or medium weights for row content, semibold for titles, and aligned numerals for quantities. Keep multilingual titles intact and allow them to wrap where a title carries the action. Use 4, 8, 12, and 16 px as typical spacing increments. Use compact controls with a visible focus boundary.

## Components and behavior

- **Shell.** Use Lifeprint, Heatmaps, Calendar and Habits in that order. Lifeprint opens Today. Display → Desktop tabs controls visibility without changing the order. Keep at least one tab visible. Underline the active tab, including Lifeprint, on a shared baseline. The contextual view selector uses a low-emphasis fill. Keep navigation separate from commands. Use one toolbar wrap threshold across tabs, including both Day and Today labels. Size the Cinnamon host and inner frame together. Keep the same frame, content origin and gutters across workspaces. Scroll long lists inside the frame.
- **Heatmaps.** Fit every enabled source, the summary, and the intensity legend within the monitor work area. Center the grid at the width used by its cells. Align headings and chart origins, with equal spacing between rows. Use Year only. Preserve source order and theme preferences. Use additional columns on short displays when the preferred layout would make day cells unreadable. Hover, keyboard focus, Today, and a pinned date each have a distinct treatment. Dates with unavailable recordings use the underlying source semantics.
- **Control states.** Keep tabs and buttons visually static when the pointer passes over them. Use fills and focus rings for press, selection, and keyboard focus while keeping the control bounds fixed.
- **Calendar.** Keep date navigation close to Calendar controls. Position the current-time line and overlapping events using their actual times. Use a color stripe and readable text. Expose event details via both the grid and the list.
- **Task management.** Keep task controls in Pulse. On the desktop show progress totals, preserve Focus targets and let Calendar schedule work. Keep the Tasks report in Statistics.
- **Shared controls.** Use the native helpers in `desklet/lifeprint@phu/workspace.js` for titles, square checks, quick entry, timer buttons, detail actions, tooltips, month grids and inspector sizing. Keep compact rows around 38 logical pixels high. Allow longer titles to wrap. Keep the check, title and contextual actions separate so inspecting an item never changes its value.
- **Shared day.** The toolbar date picker, calendar cells and day links set a session date. Carry it between Heatmaps, Calendar and Habits. Today always shows the current local day and preserves the selected date in the other tabs. Switching a top-level tab preserves its view and filters. Heatmaps cap the report at today while retaining any future date selected in Calendar. Opening a related item can temporarily show the relevant day view. Keep saved defaults intact. Return to Today with one action. Show recorded activity only through today.
- **Habits.** Use Today, Week, History, Insights and Rules. Show one summary, quick entry and checkboxes, 16 px outline icons, a seven-day strip and controls appropriate to each goal. Use a check for completion, a partial mark for progress, a dash for skips and an outline for the selected date. Use the source accent for automatic values. Keep automatic and task-completed goals read-only where their values are derived. A manual single-goal cell changes the log and shows a hand cursor. A value cell opens details. Give check-ins a dated Undo action without shifting the list. Preserve keyboard focus and respect theme and animation preferences.
- **Details.** Use the same collapsible day inspector across workspaces. Hide the toggle when an inline editor owns the detail column. At 815 logical pixels of content width and above use roughly 27% of the available width, bounded to 260–350 px. Keep Heatmaps fixed when a day is pinned. Float details on the edge opposite the selected cell on wide desktops, keeping the toolbar accessible. Scroll long lists of records inside the panel. On smaller surfaces stack list details and the calendar agenda, and use a bounded popup for cells and events. Keep archiving and unlinking separate from navigation.
- **Progress.** Show scheduled time, recorded focus, completed and due tasks, and habit progress for one date. Count visible timed intervals once and preserve unknown coverage. Resolve related items by identity even when the current list excludes them. Reuse source colors on automatic habits and their calendar blocks. Keep provider colors for calendar events and projects.
- **Keyboard.** In heatmaps, arrows move the day, Home returns to Today, and Enter uses the configured click action. Text-entry fields keep their native keys.
- **Feedback.** Retain the last good snapshot during sync. Name errors and recovery actions. Prefer immediate feedback for daily actions. Keep motion optional and brief. Reuse unchanged rows and charts. Keep data refreshes independent of changes to sync timestamps.
- **Desktop verification.** Test at 1366×768 and a larger size. Check both light and dark contrast and a narrow layout. Use isolated Demo fixtures for publishable screenshots.

## Lifeprint Pulse

Right-click a task title to open date actions in place. Keep link actions independent. Show the day count for overdue tasks and an Upcoming calendar button only when future tasks exist. Confirm past completions with a short explanation of which date each application records.

Use one monochrome task action for links or notes. Single links use a recognizable source icon or an outward arrow. A list opens a chooser with host names and URLs. The info icon opens notes. Right-click any of these icons to read details. Keep tracking, completion and scheduling separate.

Backlog is a collapsed row beneath Today. Expand it in place with a search field, muted project names and three to five results per page depending on the space taken by Today. Show return actions only while expanded.

Reserve the middle of the top panel for one ellipsized title and a clock with stable digits. Use only black, white and neutral grays in Pulse. Show remaining / total on the panel and beside Today and keep Refresh and the Settings gear in the header even when offline. Align playback, completion and next actions with the current task. Separate queue completion, title activation and reordering. Keep the running timer pinned. Use a single drag handle per movable row and keep arrow controls available in Settings. Keep Quick Add and Undo inside the popup. Give every icon button an accessible name, a tooltip and a visible focus state. Invert the main playback button and selected theme. Keep Auto, Light and Dark labeled, and show switch state through thumb position. Update digits in place and keep task names private until the popup opens when privacy is enabled.

## Daily planner

Today contains Overview, Focus, Goals and Insights. Calendar offers Month and Week. Open the Plan editor from a related item. Habits owns Rules. Open each directly inside the native desklet, including from task and habit shortcuts. Clicking the Lifeprint tab returns to Today’s Overview. The overview icon opens Life Overview. Keep reports separate from daily actions. Show progress once, place unfinished actions first and keep the next scheduled item beside them. Keep planned time, provider time and local focus distinct.

Plan carries the selected date and item. Pair the draggable grid with a labeled keyboard form, warn before saving conflicting drops and preserve provider events. At narrow widths let the editor replace the item list and keep the grid visible. Center the large countdown in the desktop work area with the target and round above, progress and controls below. Mini keeps a live clock in the shared toolbar and preserves the active workspace. Update the digits and progress in place. Automatic check-ins display their source and stay separate from manual actions. Keep missing data distinct from zero and show the sample size beside observations.

## Statistics

Heatmaps switches between the grid and Statistics in the same frame. Keep source headings static and the grid fixed. Show source details in Statistics. Use the existing daily snapshot and two native drawing surfaces. Read timed events only on demand in Insights. The chart beside Sync opens the report for Lifeprint and Habits. Hide it in Calendar and Heatmaps. Keep scheduled time in Life Overview and Weekly Review. The grid beside Lifeprint opens Life Overview. Reuse the same window and keep just one row of report sections. A report opened from the desklet starts with its current selection. Entering Life Overview inside that window preserves the originating view and filters for the return trip. Keep filters local to Statistics.

Use the desklet theme, source colors and shared date controls. Reserve color for data and selection. Keep XP in its own view. Show work recorded on the day, tasks by completion date and planned time by visible intervals. A missing observation is distinct from a recorded zero. Show the sample size for each comparison and describe associations without inferring cause.

## Weekly Review

Keep all seven days in chronological order, wrapping to four columns on narrow windows. The selected tab uses primary text and an underline on the actual workspace background. Keep the target editor inline with visible units, native inputs and a Cancel action. Distinguish an unrecorded value from zero and show the number of matched days beside a comparison. Preserve in-progress edits during background data updates.

## Languages

The first heatmap cell switches between Overview and Languages without adding a row. Default to Overview and remember the chosen filter. Keep the other sources at their existing coordinates. A language cell measures completed HSK and IELTS attempts. Anchor the view switch at the right edge. Keep the chart title steady and show All, HSK and IELTS beside it. Show separate source counts on selection. Use a cycling filter in narrow columns.

Languages belongs in Life Overview and follows its date range. Use parallel HSK and IELTS lists, stacked in narrow windows. Keep exam names and dates on the left and marks or bands on the right. Show accuracy on a secondary line. Keep daily progress separate from individual attempts. Label inferred years and fallback observation dates. Put breakdowns and record IDs in expandable rows. The Bridge popup shows the connection, last sync by source and pending count. Keep setup instructions and the current browser session ID under Sync details.

### Pulse task management

Overdue and Completed use compact disclosure rows below the queue. Each opens in place of the queue to keep the popup within a 768 px desktop. Dates and selection state use text and checkmarks in both themes. Quick Add previews the interpreted day, minutes and title before submission. Editing and bulk changes reuse the existing native fields and date picker. A completion correction explicitly names Lifeprint as its scope.

### Activity Statistics

Use Overview, Sources and Insights. Count each active date once across selected sources. Scope the four headline values to the selected period. Show a rolling 365-day calendar for periods ending today and the corresponding calendar year for historical views. End the 30-day trend at the selected end date. Use active source counts so unlike units are never added. Keep daily drill-down available. Show one source at a time in Sources. Insights uses timestamped events for the peak hour, active dates for weekday and matched month comparisons, and separate period and historical records.
