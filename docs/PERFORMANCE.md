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
cd /home/phu/Desktop/lifeprint
python3 tests/measure.py
LIFEPRINT_BENCHMARK=1 ./scripts/test-native.sh
```

To inspect the live user service resource usage:

```bash
pid=$(systemctl --user show -p MainPID --value lifeprint.service)
ps -p "$pid" -o pid,etime,rss,%cpu,comm
```
