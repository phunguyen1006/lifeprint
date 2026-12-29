# Performance on Dell Vostro 3591

Measured on Linux Mint 22.3 with Python 3.12.3 and CJS 115.1 in an isolated XDG deployment tree:

| Metric | Observed result |
| --- | --- |
| Backend startup to first heartbeat (existing DB) | ~177 ms |
| Idle backend RSS over 20 s (11 samples) | ~26.5 MiB |
| Idle backend CPU over 20 s | 0.00–0.05% of one core |
| Snapshot publish across 5,478 daily rows (21 samples) | Median ~56 ms, p95 ~81 ms |
| Offscreen Cairo repaint of 3 full leap-year heatmaps (50 samples) | Median ~9.1 ms, p95 ~12.1 ms |

Both `journal` and `readest` cache file `[mtime_ns, ctime_ns, size]` stamps so unchanged 60-second poll ticks avoid re-parsing Markdown notes or re-copying `statistics.db`.

Re-run the benchmarks at any time with:

```bash
cd lifeprint
python3 tests/measure.py
LIFEPRINT_BENCHMARK=1 ./scripts/test-native.sh
```

To inspect the live user service resource usage:

```bash
pid=$(systemctl --user show -p MainPID --value lifeprint.service)
ps -p "$pid" -o pid,etime,rss,%cpu,comm
```

## 1.7.0 measurements

The isolated idle run now disables automatic polling so it cannot connect to a running user's Anki or Super Productivity instance. The daemon still watches requests, checks its schedule and writes heartbeats. Real sync CPU usage depends on the sources and polling intervals.

| Measurement | Result |
| --- | --- |
| Startup to heartbeat | 155 ms |
| Idle RSS, 11 samples over 20 seconds | 26.66 MiB |
| Idle CPU over that interval | 0 measured ticks |
| Full snapshot, 5,478 daily rows, 21 samples | Median 66.17 ms, p95 72.27 ms |
| Same snapshot with unchanged heatmap revision, 21 samples | Median 6.63 ms, p95 8.00 ms |
| Three Cairo year surfaces, 50 samples | Median 5.14 ms, p95 5.71 ms |

The daemon keeps one derived heatmap snapshot, invalidated by changes to the source selection, activity revision, day, study day, time zone or thresholds. Sync state, task queue, schedule and habits are read again for each publication. No-op polls avoid updating the source selector. Each scheduler pass reads all source deadlines in a single query. Desktop tabs skip redraws for unrelated task, habit or heatmap updates.

## Smart Habits and Goals · 2026-12-17

Run `python3 tests/measure_routines.py` to repeat the isolated benchmark. The same script ran on commit `cb7a8b2` and the optimized backend with Python 3.12 and SQLite 3.45.1. Each temporary database has 500 study days, one Anki subdeck and a fixed clock. The rule requires 20 reviews and the monthly goal requires 200 reviews in the same parent deck. The timings include snapshot generation and atomic JSON publication. Provider polling and Cinnamon rendering are outside the measurement.

### Unchanged data

Median of five consecutive publications after a separate first publication, in milliseconds. Each cell shows before → after.

| Reviews | No filters | One rule | One rule + one goal |
| ---: | ---: | ---: | ---: |
| 50,000 | 74.37 → 4.32 | 1,252.95 → 4.47 | 1,272.98 → 4.37 |
| 100,000 | 185.15 → 3.91 | 2,281.70 → 4.45 | 2,774.74 → 4.36 |
| 500,000 | 1,116.03 → 6.74 | 8,852.62 → 7.61 | 12,695.87 → 8.57 |

### First publication and updates

Single observations in milliseconds with both filters. The first publication starts with an empty in-memory cache after ingestion. The edit changes the count on one review in a transaction. The last column measures the subsequent publication separately.

| Reviews | First publication | Edit commit | Publication after edit |
| ---: | ---: | ---: | ---: |
| 50,000 | 2,225.74 → 12.46 | 0.87 → 1.12 | 1,250.02 → 14.77 |
| 100,000 | 3,632.01 → 13.15 | 0.89 → 1.42 | 2,733.18 → 13.65 |
| 500,000 | 13,868.09 → 33.54 | 48.25 → 7.40 | 13,396.39 → 24.14 |

Building daily summaries adds work during ingestion. Loading 500,000 synthetic events took 11.17 s before and 14.89 s after. Wall times vary with system load. More distinct days, decks or filters can increase cost even for equal review counts.

The output digests matched across both runs for all nine cases and three edits. Digests cover habit values, goals, deck names, insights and the habit summary after removing generated IDs. The regression tests in `tests/test_routine_cache.py` also check source changes, missing readings, rollback, migration and the number of days rebuilt.

## Dashboard summaries and event details

Run `python3 tests/measure_reports.py --size 500000 --samples 3`. The fixture spans 500 days and one Anki deck. Each event has a fixed study date and recorded duration. The figures below are the median of three pairs of calls on the development desktop, with the report cache cleared before each pair. The measurement ends before JSON serialization, HTTP transfer and rendering.

| Compact report | First call (ms) | Cached call (ms) |
| --- | ---: | ---: |
| Planner, 30 days | 3.13 | 2.15 |
| Life Overview, 30 days | 28.24 | 0.99 |
| Heatmaps overview, all dates | 41.81 | 1.14 |
| Life Overview, all dates | 57.12 | 2.44 |
| Heatmaps with event details, all dates | 3,998.44 | 1.63 |

The earlier all-date requests loaded every event even for the summary. They took 4,638 ms for Heatmaps and 4,649 ms for Life Overview on the same fixture. Process peak memory reached 274 MiB in that run. In the new run it rose from 37.7 MiB after ingestion to 38.9 MiB across the reports including the detail scan. More distinct card IDs, decks, timestamps and metadata can increase the cost. The all-date detail view still scans the selected date range on its first load.

Summary views use precomputed daily durations. Detailed Heatmaps views request hourly data and breakdowns by book or deck when needed. The default HTTP Heatmaps request includes details for existing clients. Add `details=0` to request a summary. Tests check the shared totals, genuine timestamp buckets, cache invalidation after imports and reuse after language-only updates.
