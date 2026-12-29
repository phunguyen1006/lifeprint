"""Bounded memoization with one concurrent computation per report and revision."""

from collections import OrderedDict
from concurrent.futures import Future
import threading

from ..config import SOURCES
from ..database import source_revisions

_LOCK = threading.Lock()
_CACHE: OrderedDict[tuple, object] = OrderedDict()
_PENDING: dict[tuple, Future] = {}
_MAX_ENTRIES = 24


def db_fingerprint(db, paths, cfg, demo: bool, domains=("heatmaps",)) -> tuple:
    """Match report inputs, without invalidating every view on a Bridge write or sync poll."""
    if demo:
        return ("demo", cfg.get("timezone", ""), cfg.get("anki-rollover", 4))
    stat = paths.db.stat()
    changes = []
    if domains:
        revisions = dict(db.execute("SELECT domain, revision FROM analytics_revisions"))
        changes.extend((name, revisions[name]) for name in domains if name != "heatmaps")
    if "heatmaps" in domains:
        streams = source_revisions(db)
        changes.extend((name, streams.get(name)) for name in SOURCES)
        # Empty connected sources differ from sources that have never recorded.
        configured = db.execute("""SELECT c.source FROM source_config c
            JOIN sync_state s USING(source) LEFT JOIN history h ON h.stream=c.stream
            WHERE s.status='connected' OR h.last_success IS NOT NULL ORDER BY c.source""")
        changes.append(("connected", tuple(r[0] for r in configured if r[0] in SOURCES)))
    elif "tasks" in domains:
        # Tasks falls back to a source summary when no project details are available.
        changes.append(("work", source_revisions(db, "super_productivity").get("super_productivity")))
    return ("live", str(paths.db), stat.st_dev, stat.st_ino, tuple(changes),
            cfg.get("timezone", ""), cfg.get("anki-rollover", 4))


def cached_call(key: tuple, compute_fn):
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key]
        flight = _PENDING.get(key)
        owner = flight is None
        if owner:
            flight = _PENDING[key] = Future()
    if not owner:
        return flight.result()
    try:
        value = compute_fn()
    except BaseException as exc:
        with _LOCK:
            if _PENDING.get(key) is flight:
                del _PENDING[key]
        flight.set_exception(exc)
        raise
    with _LOCK:
        # A refresh can invalidate an in-flight computation. Only existing callers
        # may consume its result, never a subsequent request.
        if _PENDING.get(key) is flight:
            del _PENDING[key]
            _CACHE[key] = value
            while len(_CACHE) > _MAX_ENTRIES:
                _CACHE.popitem(last=False)
    flight.set_result(value)
    return value


def clear_analytics_cache():
    with _LOCK:
        _CACHE.clear()
        _PENDING.clear()
