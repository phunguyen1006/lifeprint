# Lifeprint UI audit

## Baseline

Reviewed the supplied 1366×768 Cinnamon captures with real user data. Those captures stay outside Git. The native surface uses CJS, St, and Cairo; Statistics uses GTK3, WebKit2, and ECharts. SQLite and provider adapters remain the authority for sync and persistence. The redesign stays on the existing branch and preserves its working tree.

| Surface | Priority | Observed problem | Direction | Complexity / risk | Reference |
| --- | --- | --- | --- | --- | --- |
| Shell | P1 | Two adjacent boxed controls carry equal weight. Icon-only sync gives little feedback. | Underline the primary tab, soften the contextual selector, surface sync conditions by view. | Medium · narrow toolbar and auto-hide | Impeccable, UI/UX Pro Max |
| Heatmaps | P1 | Month and day labels recede. Colors have no visible scale and focus is pointer-led. | Increase axis contrast, add a scale, provide a day cursor and restore pinned-day focus. | Medium · leap years and source coverage | Impeccable, UI/UX Pro Max |
| Calendar | P1 | Small calendar pills and short events crowd together. Inspecting a week relies on the pointer. | Keep calendar identity in color, distinguish Today, and offer keyboard access to event details. | Medium · preserve geometry and daylight-saving behavior | UI/UX Pro Max, UI Skills |
| Tasks | P1 | Repeated overdue tasks read like duplicates. Many outlined badges distract from titles. | Split Today and Overdue, group matching overdue titles for review, add search and an inline inspector. | Medium · preserve provider IDs and completion state | Impeccable, Better UI |
| Habits | P1 | Habit controls spread across the full desktop and the history strip has unlabeled days. | Bound the daily list, label recent history, use a visible progress track. | Medium · narrow controls and counter types | Impeccable, UI/UX Pro Max |
| Statistics | P2 | Outlined chrome and multiple tabs can feel detached from the desktop. | Apply the same hierarchy, focus treatment, and low-motion rules to the existing dashboard. | Low · WebKit rendering and chart tabs | Vercel Web Design Guidelines |
