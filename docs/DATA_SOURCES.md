# Data Sources

## Chess

Each finished game contributes `1` game on its completion date. Choose **Settings → Sources → Chess → Both accounts** to fetch Chess.com and Lichess concurrently. Choose **All**, **Chess.com** or **Lichess** under **Games shown when syncing both accounts**. The selection changes the Chess heatmap, reports, daily goals and scoped exports. Both accounts continue syncing. Combined counts Chess once on a day played on either platform. Earlier accounts stay in SQLite.

The first sync refreshes older archives once to add player results and ratings. Each provider commits its own history and cursor only after a complete read. A failed provider keeps its previous data. **Heatmaps → Sources → Chess** shows wins, draws, losses and win rates among games with a known result. The latest recorded rating is shown separately for each platform and time control, excluding unrated games.

Public Lichess history requires only a username. To use a personal access token, choose **Set or remove Lichess API token (optional)** in the Chess settings. The masked dialog saves the token in Secret Service under a separate account. **Remove token** restores anonymous requests. The token is sent only to Lichess and never included in settings or exports.

| Provider | Initial backfill | Incremental sync | Timestamp used |
| --- | --- | --- | --- |
| Chess.com | Reads the official monthly archive index and fetches monthly game lists | Skips closed historical months; checks the archive index, current month, and previous month with `ETag` / `Last-Modified` | `end_time` |
| Lichess | Streams account NDJSON and separates ongoing, aborted, and finished games | Fetches from the saved cursor with a 2-day overlap and polls previously ongoing game IDs until completion | `lastMoveAt` |

Game IDs deduplicate repeated records. Lifeprint is independent and not affiliated with Chess.com. See the [Chess.com Published Data API](https://support.chess.com/en/articles/9650547-what-is-the-pubapi-and-how-do-i-use-it) and [Lichess API](https://lichess.org/api#tag/Games/operation/apiGamesUser).

## Anki

Lifeprint sends read-only requests to `127.0.0.1` (default port `8765`). Deck names come from `deckNames`, and `apiReflect` is used when available to detect `version`, `deckNames`, `getNumCardsReviewedToday`, `getNumCardsReviewedByDay`, `cardReviews`, `getLatestReviewID`, and `getActiveProfile`.

1. **Read-only JSON-RPC (`/api/v1` `reviews.list`)**: Preferred when exposed by AnkiConnect, paginated via `nextCursor` (up to 1,000 items/page). Blank deck filters read full history in one stream; selected decks include subdecks by name.
2. **Legacy API v6 (`cardReviews(deck, startID)`)**: Uses `getLatestReviewID` when available to skip unchanged decks. Unix-millisecond review IDs deduplicate parent/child deck overlaps, and a full reconciliation runs every 7 days to catch late-synced reviews from other devices.
3. **Daily summary fallback (`getNumCardsReviewedByDay`)**: Used only when detailed review actions are unavailable, all decks are selected, and all review types are included.

Reviews respect the configured **Anki day rollover hour** (default `4`: a review at `03:59` counts toward the previous study day). If Anki switches profiles mid-sync, the batch is rolled back and retried.

Each day shows both the review count and total study time (whole minutes summed from review durations in `/api/v1` `reviews.list` or `cardReviews`, showing `<1 minute` when under a minute; `study time unavailable` when only daily summary counts are available). CSV and JSON exports include `study_minutes` alongside `count`.

## Obsidian Journal

Lifeprint reads `.md` notes inside the Daily folder configured in `.obsidian/plugins/journal-insights/data.json` (default `01 Daily`), excluding nested Weekly, Monthly, Quarterly, and Yearly folders and ignoring symlinks and dotfiles.

- Note dates resolve from an ISO filename prefix (`YYYY-MM-DD`), frontmatter `journal-date` / `date`, or an English calendar date in the filename.
- Word counts match **Journal Insights 0.8**: YAML frontmatter, fenced code blocks, Templater tags, hidden HTML blocks, embedded images, Journal callouts, template headings, and markdown syntax are stripped before counting Unicode words.
- Only daily word counts (and file `[mtime_ns, ctime_ns, size]` cursors keyed by SHA-256 path hashes) are persisted—note prose is never stored in SQLite or snapshots. When multiple files map to the same date, the longest version wins, and deleted or edited notes reconcile automatically.

## Readest

Lifeprint reads Readest's KOReader-compatible `statistics.db` (`book` and `page_stat_data`).

- When **Readest statistics.db or folder** is blank, Lifeprint checks `~/.config/com.bilingify.readest/settings.json` (`customRootDir` and `localBooksDir`), then `~/.local/share/com.bilingify.readest/Readest/statistics.db` (and the Flatpak data path when applicable). You can also point it directly to any `statistics.db` file or Readest directory.
- Because Readest's Turso/SQLite engine keeps recent page events in `statistics.db-wal` until checkpointed, Lifeprint copies `statistics.db` and `statistics.db-wal` into a private temporary directory before querying—never locking or modifying Readest's live files. When neither file's `[mtime_ns, ctime_ns, size]` nor the configured time zone has changed, syncing completes without re-copying the database.
- Matching Readest's own heatmap (`readingStats.ts`), `page_stat_data` durations are grouped into 15-minute UTC buckets (`start_time / 900`), folded into local calendar days in the configured time zone, and converted to whole reading minutes (`seconds // 60`). Days under 60 seconds (`0` minutes) do not count toward active reading streaks. Clicking a day lists the books read that day ordered from longest to shortest reading time.

## Super Productivity

Lifeprint checks Super Productivity's desktop backups every 60 seconds. It reads the newest `YYYY-MM-DD_HHmmss.json` from `$XDG_CONFIG_HOME/superProductivity/backups` (normally `~/.config/superProductivity/backups`) or `~/.var/app/com.super_productivity.SuperProductivity/config/superProductivity/backups`. The **Sources** setting also accepts a custom folder or full JSON export. Updates appear after a backup is written. Selecting an exported file shows the data in that file.

Each day shows the total tracked minutes and the number of distinct tasks with positive logged time. Lifeprint reads `timeSpentOnDay` from active tasks and both archive tiers. It counts leaf tasks once per ID per day and rounds down after adding all milliseconds for the day. A day with less than one minute of work still counts toward streaks and Combined. Its tooltip shows `<1 minute` and the task count.

Lifeprint stores daily totals in SQLite. Editing or removing logged time updates the corresponding days after the next valid backup. CSV and JSON daily exports use `count` for whole minutes and `task_count` for tracked tasks. A minutes-only import displays the task count as unavailable.

Task editing uses the Local REST API independently of backup availability. Enable it in Super Productivity and choose **Set Super Productivity Access Token** under Lifeprint **Settings → Sources**. Offline edits show **Pending** or **Retrying**. If a change shows **Needs attention**, use the queue number returned by `task queue`.

```bash
"$lp" task queue
"$lp" task resolve 42 --link REMOTE_TASK_ID
"$lp" task resolve 42 --retry
"$lp" task resolve 42 --discard
```

Choose **link** after confirming which remote task was created. Use **retry** after verifying the earlier action did not reach Super Productivity. A discarded edit is removed from the queue. The next live refresh restores the task state from Super Productivity. Focus timer commands expire after one minute.

Tasks Statistics uses `timeSpentOnDay` for focus time. Completion charts use task completion dates. **Weekly Review** shows both measures alongside scheduled time and habit goals.

## Calendar

Lifeprint reads Evolution Data Server calendars covering the prior 90 and next 120 days. The CLI fallback reads upcoming events. Successful syncs reconcile only the returned calendars within their covered range. A calendar with a temporary read failure shows cached events and its last successful sync. Weekly Review marks incomplete coverage and merges overlapping timed events when calculating scheduled time.

## ActivityWatch

Lifeprint checks the local ActivityWatch database every 60 seconds. Under `$XDG_DATA_HOME/activitywatch` (usually `~/.local/share/activitywatch`), it looks for `aw-server/peewee-sqlite.v2.db` and `aw-server-rust/sqlite.db`. When both exist, it uses the most recently updated database or write-ahead log. **Settings → Sources → ActivityWatch** accepts a specific database file.

Lifeprint reads the AFK watcher buckets matching this computer's hostname. It splits intervals at midnight in the Lifeprint time zone, merges overlapping `not-afk` intervals and rounds down to whole minutes after adding the day's active time. An idle-only day shows `0m active`. A day without watcher coverage shows **No recording**. By default Lifeprint stores one daily total. Previously synced days stay visible if the source becomes unavailable. Daily CSV and JSON exports use `count` for whole active minutes.

An app or website condition in Smart Habits or Goals opts into matching local `currentwindow` or `web.tab.current` buckets. Enter an exact app identifier such as `code` or a domain such as `example.org` without a URL path. Domain matching includes subdomains. Lifeprint intersects matching intervals with active time and stores the requested filter names and daily minute totals. It does not save page URLs or window titles. Without a matching watcher on this host, the measurement is unavailable.

The four active heatmap shades change above 120, 240 and 360 minutes by default. The ActivityWatch tab in **Statistics → Sources** shows total computer time, mean time per recorded day, peak usage and weekday averages for the selected dates. Anki, Readest and Super Productivity timers can run during computer use, so ActivityWatch has its own time total. Combined and XP continue to use the six core habits.

## GitHub and Local Git

GitHub queries `contributionsCollection` through `gh api graphql`, summing `commitCount` per repository and day from `commitContributionsByRepository`. On first sync it discovers `contributionYears`; subsequent syncs recheck the last 7 days plus the current year, with a full reconciliation every 30 days. Multi-repository pagination automatically bisects date windows so Relay cursors are only used for single-repository pages.

Local Git reads `refs/heads` via `git -C`, filters commits by exact author email (`user.email` when left blank), and deduplicates shared commits across repositories by commit hash. Local Git appears on its own optional heatmap and is excluded from the Combined heatmap so GitHub commits are not double-counted.

## Importing and Exporting Files

Minimal CSV imports require `date,count` (plus `--source` or an explicit `source` column):

```csv
date,count
2026-01-01,25
2026-01-02,10
2026-01-03,0
```

Daily JSON imports can declare the source inline:

```json
{"source":"readest","activities":[{"date":"2026-01-01","count":25}]}
```

Exported `Snapshot.games` files from `chess-heatmap` are also accepted directly for the `chess` source.

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" import "$HOME/Downloads/activity.csv" --source readest --preview
"$lp" import "$HOME/Downloads/activity.csv" --source readest
"$lp" day readest 2026-01-01
```

Dates must be valid `YYYY-MM-DD` and counts must be non-negative integers. Identical records are idempotent; conflicting counts or malformed rows abort the entire import transaction. Live source data takes precedence over imported daily totals on dates where both exist.

## Reconciliation in 1.7

On the first sync after upgrade and weekly thereafter, a complete, nonempty AnkiConnect RPC scan of a verified profile with no deck filter moves absent review events to a retired stream. Full-history JSON exports retain those records. Incremental, failed, unverified, filtered and legacy reads do not retire reviews. Anki study dates follow the configured rollover.

A partial Super Productivity export without a complete counter collection keeps the last habit snapshot. Tracked time is attributed to leaf tasks. Missing durations are distinct from explicit zeros. Task links live in the local database and reference one calendar occurrence by calendar ID, event ID and start time. A cancelled occurrence is omitted from the desktop schedule and review.
