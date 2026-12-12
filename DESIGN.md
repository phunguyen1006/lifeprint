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

- **Shell.** Four horizontal primary tabs. The active tab has an underline. The contextual view selector uses a low-emphasis fill. Keep navigation separate from commands. Collapse toolbar rows based on measured width.
- **Heatmaps.** Fit every enabled source, the summary, and the intensity legend within the monitor work area. Preserve source order, period, and theme preferences. Use additional columns on short displays when the preferred layout would make day cells unreadable. Hover, keyboard focus, Today, and a pinned date each have a distinct treatment. Dates with unavailable recordings use the underlying source semantics.
- **Control states.** Keep tabs and buttons visually static when the pointer passes over them. Use fills and focus rings for press, selection, and keyboard focus while keeping the control bounds fixed.
- **Calendar.** Keep date navigation close to Calendar controls. Position the current-time line and overlapping events using their actual times. Use a color stripe and readable text. Expose event details via both the grid and the list.
- **Tasks.** Name first, status and actions second. Use Today and Overdue groups. Repeated titles can be reviewed together with every occurrence available independently. Retain the existing task and project provider semantics.
- **Habits.** Keep check-ins, the seven-day strip, and steppers within a bounded reading width. Label the days and display today’s progress without a duplicate counter.
- **Keyboard.** Within the desklet, Ctrl+K opens commands; arrows select, Enter runs, and Escape restores focus. In heatmaps, arrows move the day, Home returns to Today, and Enter uses the configured click action. Text-entry fields keep their native keys.
- **Feedback.** Retain the last good snapshot during sync. Name errors and recovery actions. Prefer immediate feedback for daily actions. Keep motion optional and brief.
- **Desktop verification.** Test at 1366×768 and a larger size. Check both light and dark contrast and a narrow layout. Use isolated Demo fixtures for publishable screenshots.

## Weekly Review

Keep all seven days in chronological order, wrapping to four columns on narrow windows. The selected tab uses primary text and an underline on the actual workspace background. Keep the target editor inline with visible units, native inputs and a Cancel action. Distinguish an unrecorded value from zero and show the number of matched days beside a comparison. Preserve in-progress edits during background data updates.
