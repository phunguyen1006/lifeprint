# Quiet Precision QA

## Test evidence

| Check | Result |
| --- | --- |
| Python unit and integration suite | 130 passed. Includes profile-scoped keyring lookup and archiving/restoring a habit with recorded history. |
| Cinnamon native suite | 24 groups passed. Includes layout, leap years, day navigation, keyboard event inspection, task occurrence grouping, and command dispatch. |
| GTK3 and WebKit smoke | Heatmaps, Calendar, Tasks, Habits, and Weekly Review rendered with isolated Demo data. |
| Cairo repaint benchmark | Three year heatmaps per sample, 50 samples. Median 6.27 ms and p95 7.42 ms. This run measured repainting in isolation. |
| Visual review | Compared four primary views against supplied captures and synthetic baselines. Inspected Cinnamon at 1366×768 dark, 1920×1080 light, and 800×650 dark. Reviewed the month sidebar, command palette, and a multilingual overdue group. |

Fixture captures are available locally under `~/.cache/lifeprint-quiet-qa/` in `before-1366`, `after-1366`, `light-1920`, and `narrow-800`. Production images and test captures are excluded from Git. The release-size Calendar Month title was inspected after shortening its display text. Its accessible label still contains the full month name.

## Review ratings

The scores describe the reviewed workflows at the tested sizes. Short event tiles still elide text, and chart canvases still expose dates or events through an active cursor instead of a full screen-reader table.

| View | Hierarchy | Type | Spacing | Density | Consistency | Data clarity |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Heatmaps | 8 | 8 | 8 | 9 | 8 | 8 |
| Calendar | 8 | 7 | 8 | 8 | 8 | 8 |
| Tasks | 8 | 8 | 8 | 8 | 8 | 8 |
| Habits | 8 | 8 | 8 | 8 | 8 | 8 |

| View | Accessibility | Interaction | Keyboard | Responsiveness | Identity | Restraint |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Heatmaps | 7 | 8 | 8 | 8 | 8 | 9 |
| Calendar | 7 | 8 | 7 | 8 | 8 | 9 |
| Tasks | 8 | 8 | 8 | 8 | 8 | 9 |
| Habits | 8 | 8 | 7 | 8 | 8 | 9 |

- **Heatmaps.** A stronger axis, visible legend, and shared keyboard cursor support date lookup. The performance figure above applies to this surface.
- **Calendar.** Date paths and overlapping events keep their original geometry. Keyboard navigation and the day sidebar expose event titles. Dense weeks still use short tiles.
- **Tasks.** Today and Overdue have separate groups. The fixture kept Vietnamese and Chinese titles readable and preserved the individual IDs behind three same-title occurrences.
- **Habits.** The checklist remained within its intended width on the larger display. The recent-week cells have dates in their accessible names. Archive/restore preserves completion history.
- **Performance scope.** The app still renders native surfaces and loads dashboard domains on demand. No separate interaction-latency benchmark was run for Tasks, Habits, or Calendar.

## Validation incidents

- The first live baseline harness caused Cinnamon to exit while destroying a temporary scene. Cinnamon was restored and subsequent captures used an isolated Xephyr session with temporary config and Demo data.
- The initial full suite revealed an unscoped Secret Service lookup. One fixture task, `CLI offline task`, reached the live Super Productivity account. The user elected to keep it. The keyring is now namespaced by configuration profile, with the default live entry preserved. The full suite passed again after that fix.

## Live deployment

`deploy.py install` and `deploy.py check` passed. Cinnamon reported the desklet loaded and the user service active. The installed native files match the workspace. SQLite remains at schema v9 and `quick_check` returned `ok`. The default Super Productivity connection still works. The local branch is `main`, with the redesign left uncommitted and unpushed.

## 1.7.0 release checks

The updated suite passed 137 Python tests and 25 CJS groups. A GTK/WebKit test verified active tab text against the workspace foreground across all five tabs. The Weekly Review was rendered on an isolated display at 1366×768 and 1920×1080, and the target editor at 800×650. A temporary database received a target through the editor. Demo data cannot write targets. No production captures are included.
