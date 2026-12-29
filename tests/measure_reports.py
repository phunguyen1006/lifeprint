"""Compare cold and warm report calculations on a synthetic 500-day Anki history."""
import argparse
import json
import resource
import sys
import time
from datetime import timedelta
from pathlib import Path
from statistics import median

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_planner import NOW, TODAY, Planning
from lifeprint.analytics import compute_dashboard_analytics
from lifeprint.analytics_engine.cache import clear_analytics_cache
from lifeprint.database import Event


def peak_mib():
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)


def benchmark(size, samples):
    store = Planning()
    store.setUp()
    try:
        dates = [(TODAY - timedelta(days=i)).isoformat() for i in range(500)]
        store.ingest("anki", (Event(str(i), day=dates[i % 500], meta={"deck": "Study::A", "elapsed_ms": 8000})
                              for i in range(size)))
        baseline = peak_mib()
        for tab, preset, details in (("planner", "30d", False), ("life", "30d", False),
                                     ("heatmaps", "all", False), ("life", "all", False),
                                     ("heatmaps", "all", True)):
            times = []
            for _ in range(samples):
                clear_analytics_cache()
                pair = []
                for _ in range(2):
                    start = time.perf_counter()
                    result = compute_dashboard_analytics(store.db, store.paths, store.cfg, tab=tab, preset=preset,
                                                         compact=True, moment=NOW, sources="anki", details=details)
                    pair.append(round((time.perf_counter() - start) * 1000, 2))
                times.append(pair)
            print(json.dumps(dict(events=size, tab=tab, preset=preset, details=details, days=result["window"]["days"],
                                  cold_ms=median(a for a, _ in times), warm_ms=median(b for _, b in times),
                                  samples=times, initial_peak_mib=baseline, process_peak_mib=peak_mib())), flush=True)
    finally:
        clear_analytics_cache()
        store.doCleanups()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", type=int, default=50000)
    parser.add_argument("--samples", type=int, default=3)
    args = parser.parse_args()
    if min(args.size, args.samples) < 1:
        parser.error("Size and samples must be positive.")
    benchmark(args.size, args.samples)
