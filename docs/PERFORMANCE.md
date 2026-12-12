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
