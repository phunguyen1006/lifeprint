"""Bounded memoization cache for expensive SQLite event scans and derived analytics."""

from collections import OrderedDict
import threading

_LOCK = threading.Lock()
_CACHE: OrderedDict[tuple, object] = OrderedDict()
_MAX_ENTRIES = 24


def db_fingerprint(db, paths, cfg, demo: bool, domains=("heatmaps",)) -> tuple:
    """Build a revision key independent of sync-state and unrelated domain writes."""
    if demo:
        return ("demo", cfg.get("timezone", ""), cfg.get("anki-rollover", 4))
    stat = paths.db.stat()
    revisions = db.execute("SELECT domain, revision FROM analytics_revisions ORDER BY domain")
    return (
        "live", str(paths.db), stat.st_dev, stat.st_ino,
        tuple((domain, revision) for domain, revision in revisions if domain in domains),
        cfg.get("timezone", ""), cfg.get("anki-rollover", 4),
    )


def cached_call(key: tuple, compute_fn):
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
    value = compute_fn()
    with _LOCK:
        _CACHE[key] = value
        _CACHE.move_to_end(key)
        while len(_CACHE) > _MAX_ENTRIES:
            _CACHE.popitem(last=False)
    return value


def clear_analytics_cache():
    with _LOCK:
        _CACHE.clear()
