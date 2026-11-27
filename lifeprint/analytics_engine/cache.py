"""Bounded memoization cache for expensive SQLite event scans and derived analytics."""

from collections import OrderedDict
import threading

_LOCK = threading.Lock()
_CACHE: OrderedDict[tuple, object] = OrderedDict()
_MAX_ENTRIES = 24


def db_fingerprint(db, paths, cfg, demo: bool) -> tuple:
    """Build a fast O(1) state signature so unchanged filter switches avoid re-scanning SQLite."""
    if demo:
        return ("demo", cfg.get("timezone", ""), cfg.get("anki-rollover", 4))
    try:
        db_stat = paths.db.stat()
        wal_path = paths.db.with_name(paths.db.name + "-wal")
        wal_stat = wal_path.stat() if wal_path.exists() else None
        file_sig = (
            db_stat.st_mtime_ns,
            db_stat.st_size,
            wal_stat.st_mtime_ns if wal_stat else 0,
            wal_stat.st_size if wal_stat else 0,
        )
    except OSError:
        file_sig = (0, 0, 0, 0)
    rows = db.execute(
        "SELECT source, stream FROM source_config ORDER BY source"
    ).fetchall()
    data_ver = db.execute("PRAGMA data_version").fetchone()[0]
    return (
        "live",
        file_sig,
        data_ver,
        tuple((r[0], r[1]) for r in rows),
        cfg.get("timezone", ""),
        cfg.get("anki-rollover", 4),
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
