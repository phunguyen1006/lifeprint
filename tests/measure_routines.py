"""Measure isolated snapshot publication with detailed Anki events and overlapping filters."""
import argparse
import hashlib
import json
import statistics
import sys
import time
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_planner import NOW, TODAY, Planning
from lifeprint.database import Event, transaction
from lifeprint.statistics import publish


def benchmark(size, samples):
    fixture = Planning()
    fixture.setUp()
    try:
        db, paths, cfg = fixture.db, fixture.paths, fixture.cfg
        dates = [(TODAY - timedelta(days=i)).isoformat() for i in range(500)]
        start = time.perf_counter()
        fixture.ingest("anki", (
            Event(str(i), day=dates[i % 500], count=1, meta={"deck": "Study::A", "elapsed_ms": 8000})
            for i in range(size)
        ))
        ingest_ms = round((time.perf_counter() - start) * 1000, 2)

        def timed(cache):
            start = time.perf_counter()
            publish(db, paths, cfg, cache=cache)
            return round((time.perf_counter() - start) * 1000, 2)

        def digest():
            data = json.loads((paths.cache / "snapshot.json").read_text())
            # Ignore randomly assigned IDs, retain all computed rule and goal results.
            result = [data["planner"]["decks"], data["planner"]["insights"], data["habits"]["summary"]]
            for item in data["habits"]["items"] + data["planner"]["goals"]:
                item.pop("id")
                result.append(item)
            return hashlib.sha256(json.dumps(result, sort_keys=True).encode()).hexdigest()[:16]

        for variant in ("baseline", "rule", "rule+goal"):
            if variant == "rule":
                fixture.change("rule", id=fixture.habit(), mode="all",
                               conditions=[dict(metric="deck", query="Study", target=20)])
            if variant == "rule+goal":
                fixture.change("goal", title="Study", metric="deck", query="Study", target=200, period="month")
            cache = {}
            cold = timed(cache)
            expected = digest()
            warm = [timed(cache) for _ in range(samples)]
            assert digest() == expected
            row = dict(events=size, ingest_ms=ingest_ms, variant=variant, cold_ms=cold, median_ms=statistics.median(warm),
                       warm_ms=warm, result=expected)
            if variant == "rule+goal":
                start = time.perf_counter()
                with transaction(db):
                    db.execute("""UPDATE activity_events SET activity_count=activity_count+1
                                  WHERE stream='anki:unit' AND external_id='0'""")
                row["edit_ms"] = round((time.perf_counter() - start) * 1000, 2)
                row.update(changed_ms=timed(cache), changed_result=digest())
                assert row["changed_result"] != expected
            print(json.dumps(row), flush=True)
    finally:
        fixture.doCleanups()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sizes", type=int, nargs="+", default=[50000, 100000, 500000])
    parser.add_argument("--samples", type=int, default=5)
    args = parser.parse_args()
    with patch("lifeprint.statistics.now", return_value=NOW):
        for size in args.sizes:
            benchmark(size, args.samples)
