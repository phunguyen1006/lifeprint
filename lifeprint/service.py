from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
import json
import logging
import os
import signal
import sqlite3
import subprocess
import threading
import time

from .adapters import activitywatch, anki, chess, gcal, github, journal, local_git, readest, super_productivity, super_productivity_habits, super_productivity_tasks
from .adapters.common import SyncError, Transport, signature
from .config import ALL_SOURCES, file_lock, get_zone, now, read_config, write_json
from .database import Stage, cursor_for, local_day, redate, transaction
from .statistics import publish


def interval(cfg, src):
    return cfg["interval-" + ("super_productivity" if src == "sp_tasks" else src)]


def selector(cfg, src):
    if src == "sp_tasks":
        return [cfg["sp-api-url"], cfg["super-productivity-path"]]
    if src == "gcal":
        return [bool(cfg.get("gcal-enabled", True))]
    if src == "chess":
        provider = cfg["chess-provider"]
        if provider == "both":
            return [provider, cfg["chesscom-user"], cfg["lichess-user"], cfg["chess-filter"]]
        return [provider, cfg["chesscom-user" if provider == "chess.com" else "lichess-user"]]
    if src == "anki":
        wanted = sorted({d.strip() for d in cfg["anki-decks"].splitlines() if d.strip()})
        return [wanted, cfg["anki-all-types"]]
    if src == "github":
        return [cfg["github-user"]]
    if src == "journal":
        return [cfg["journal-vault"]]
    if src == "readest":
        return [cfg["readest-path"]]
    if src == "super_productivity":
        return [cfg["super-productivity-path"]]
    if src == "activitywatch":
        return [cfg["activitywatch-path"], activitywatch.local_host()]
    return [cfg["local-repos"], cfg["local-email"]]


def inactive_status(cfg, src):
    if src == "local_git":
        if not cfg["local-git-enabled"]:
            return "disabled"
        if not cfg["local-repos"].strip():
            return "needs_configuration"
    if src == "gcal" and not cfg["gcal-enabled"]:
        return "disabled"
    return None


def initialize(db, cfg):
    from .sp_scope import activate_provider

    redate(db, cfg)
    with transaction(db):
        activate_provider(db, cfg)
        for src in ALL_SOURCES:
            values = selector(cfg, src)
            key = signature(*values)
            old = db.execute("SELECT selector, stream FROM source_config WHERE source=?", (src,)).fetchone()
            inactive = inactive_status(cfg, src)
            if inactive:
                # Retain the selected stream while paused, but detach it on a scope change.
                if not old or old[0] != key:
                    db.execute("INSERT OR REPLACE INTO source_config VALUES (?,?, '')", (src, key))
                note = "Select a local Git repository in Settings." if inactive == "needs_configuration" else ""
                db.execute("INSERT OR REPLACE INTO sync_state(source,status,note) VALUES (?,?,?)",
                           (src, inactive, note))
                continue
            if old and old[0] == key:
                db.execute("UPDATE sync_state SET status='pending', retry_at=0 WHERE source=? AND status='disabled'", (src,))
                if old[1] or src != "anki" or values[0] or not values[1]:
                    continue
            stream = ""
            if src == "gcal":
                stream = "gcal:eds" if values[0] else ""
                db.execute("INSERT OR REPLACE INTO source_config VALUES (?,?,?)", (src, key, stream))
                has_history = db.execute("SELECT 1 FROM calendar_sources").fetchone()
                state = "cached" if has_history else "pending"
                db.execute("INSERT OR REPLACE INTO sync_state(source,status) VALUES (?,?)", (src, state))
                continue
            if src == "chess":
                stream = chess.scope(cfg)
            elif src == "anki" and not values[0] and values[1]:
                prev = db.execute("SELECT stream FROM history WHERE stream LIKE 'anki:%' "
                                  "AND json_extract(cursor, '$.selector')=? ORDER BY last_success DESC LIMIT 1",
                                  (key,)).fetchone()
                stream = prev[0] if prev else ""
            elif src == "github" and values[0]:
                stream = "github:" + values[0]
            elif src == "journal" and values[0]:
                stream = journal.stream_for(values[0])
            elif src == "readest":
                stream = readest.stream_for(values[0])
            elif src == "super_productivity":
                stream = super_productivity.stream_for(values[0])
            elif src == "activitywatch":
                stream = activitywatch.stream_for(*values)
            db.execute("INSERT OR REPLACE INTO source_config VALUES (?,?,?)", (src, key, stream))
            missing = src == "chess" and (not values[1] or (values[0] == "both" and not values[2])) or src in ("journal", "local_git") and not values[0]
            has_history = db.execute("SELECT 1 FROM history WHERE stream=?", (stream,)).fetchone()
            state = "needs_configuration" if missing else ("cached" if has_history else "pending")
            db.execute("INSERT OR REPLACE INTO sync_state(source,status) VALUES (?,?)", (src, state))


def _select_stream(db, src, key, stream):
    # A no-op update fires the heatmap revision trigger and invalidates all clients.
    db.execute("""UPDATE source_config SET selector=?,stream=? WHERE source=?
                  AND (selector!=? OR stream!=?)""", (key, stream, src, key, stream))


def _retire_missing(db, src, stream, cursor, complete):
    """Keep confirmed removals in full-history exports, outside the active stream."""
    retire = """UPDATE activity_events SET stream=? WHERE stream=? AND kind='event'
                AND external_id NOT IN (SELECT external_id FROM incoming)"""
    params = (stream + ":retired:" + complete, stream)
    if src == "github":
        # One event represents an entire repository-day. A rewrite can reduce
        # its count without removing the external ID from the next page.
        reduced = """SELECT i.external_id FROM incoming i JOIN activity_events e
                     ON e.stream=? AND e.external_id=i.external_id
                     WHERE e.kind='event' AND e.activity_count>i.activity_count"""
        if cursor.pop("limited", False):
            # Fewer visible commits on a day are not evidence of a rewrite.
            db.execute(f"DELETE FROM temp.incoming WHERE external_id IN ({reduced})", (stream,))
            return
        db.execute(f"UPDATE activity_events SET stream=? WHERE stream=? AND external_id IN ({reduced})",
                   (*params, stream))
        # A missing private repository can indicate loss of access even without
        # a restricted-contributions flag. Require evidence it is still visible.
        windows = cursor.pop("verified_windows", ())
        if windows:
            db.executemany(retire + """
                AND substr(occurred_at_utc,1,10) BETWEEN ? AND ?
                AND (json_extract(metadata_json,'$.private')=0 OR
                     json_extract(metadata_json,'$.repository_id') IN (
                        SELECT json_extract(metadata_json,'$.repository_id') FROM incoming))""",
                [(*params, start, end) for start, end in windows])
    # An empty Anki response is not confirmation of removal.
    elif src in ("local_git", "anki") and cursor.get("complete") and (
            src == "local_git" or db.execute("SELECT 1 FROM incoming LIMIT 1").fetchone()):
        db.execute(retire, params)


class StopSync(Exception):
    pass


def _sync_chess_pair(db, paths, cfg, net, checkpoint, selected_at_start):
    """Fetch on separate connections. Only the caller thread reads or commits SQLite."""
    from .sp_credentials import lookup
    providers = (("Chess.com", chess.chesscom, "chess:chess.com:" + cfg["chesscom-user"]),
                 ("Lichess", chess.lichess, "chess:lichess:" + cfg["lichess-user"]))
    cursors = {stream: cursor_for(db, stream) for _, _, stream in providers}
    token = lookup(paths, "lichess") if not net and cfg["lichess-user"] else ""

    def fetch(adapter, stream):
        rows = []
        http = net or Transport(checkpoint, lichess_token=token if adapter is chess.lichess else "")

        def collect(event):
            checkpoint()
            rows.append(event)

        result = adapter(cfg, http, cursors.get, collect)
        return result, rows

    failures, notes = [], []
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = []
        for label, adapter, stream in providers:
            limit_key = "rate:" + stream
            deadline = db.execute("SELECT value FROM app_state WHERE key=?", (limit_key,)).fetchone()
            if deadline and float(deadline[0]) > time.time():
                failures.append((label, SyncError("rate_limited", "Waiting before retrying.",
                                                  max(1, int(float(deadline[0]) - time.time())))))
                continue
            requests.append((label, limit_key, pool.submit(fetch, adapter, stream)))
        for label, limit_key, request in requests:
            try:
                (stream, cursor, note), events = request.result()
                stage = Stage(db, cfg, "chess")
                for event in events:
                    checkpoint()
                    stage.add(event)
            except SyncError as exc:
                if exc.status == "rate_limited":
                    db.execute("INSERT OR REPLACE INTO app_state VALUES (?,?)", (limit_key, time.time()+exc.wait))
                failures.append((label, exc))
                continue
            except (ValueError, KeyError, TypeError, AttributeError, IndexError, OverflowError, OSError):
                failures.append((label, SyncError("error", "Could not read the game history.")))
                continue
            checkpoint()
            with transaction(db):
                if db.execute("SELECT selector FROM source_config WHERE source='chess'").fetchone()[0] != selected_at_start:
                    raise StopSync
                stage.publish(stream)
                db.execute("DELETE FROM app_state WHERE key=?", (limit_key,))
                db.execute("INSERT OR REPLACE INTO history VALUES (?,?,?)",
                           (stream, json.dumps(cursor), now().isoformat()))
                _select_stream(db, "chess", signature(*selector(cfg, "chess")), chess.scope(cfg))
            notes.append(note)
    if failures:
        _, error = max(failures, key=lambda pair: pair[1].wait)
        message = " · ".join([*notes, *(f"{name}: {err}" for name, err in failures)])
        if notes:
            # Preserve normal polling for the successful side. Provider limits are checked above.
            raise SyncError("cached", message)
        raise SyncError(error.status, message, error.wait)
    return chess.scope(cfg), {}, " · ".join(notes)


def run_source(db, paths, cfg, src, *, adapter=None, net=None, stop=None, cache=None, defer_publish=False):
    if inactive_status(cfg, src):
        return False
    key = signature(*selector(cfg, src))
    selected_at_start = db.execute("SELECT selector FROM source_config WHERE source=?", (src,)).fetchone()[0]
    if (selected_at_start != key and paths.settings.exists()
            and signature(*selector(read_config(paths, recover=True), src)) != key):
        return False
    row = db.execute("SELECT * FROM sync_state WHERE source=?", (src,)).fetchone()
    if row["status"] == "rate_limited" and row["retry_at"] > time.time():
        return False
    db.execute("UPDATE sync_state SET status='syncing',last_sync_started=? WHERE source=?", (now().isoformat(), src))
    # sp_tasks has no intermediate status in the snapshot. Its provider
    # updates its own tables, as does Calendar, without staging heatmap events.
    if not defer_publish and src != "sp_tasks":
        publish(db, paths, cfg, cache=cache, data_changed=False)
    stage = None if src in ("sp_tasks", "gcal") and adapter is None else Stage(db, cfg, src)
    history = lambda stream: cursor_for(db, stream)
    def checkpoint():
        if stop is not None and stop.is_set():
            raise StopSync

    def add(event):
        checkpoint()
        stage.add(event)

    def gh_query(query, variables):
        checkpoint()
        return github.graphql(query, variables)

    try:
        if src in ("gcal", "sp_tasks"):
            status = "connected"
            if adapter:
                note = adapter(cfg, history, add)
            elif src == "gcal":
                def check_calendar():
                    if paths.settings.exists() and selector(read_config(paths, recover=True), src) != selector(cfg, src):
                        raise StopSync
                note = gcal.sync(db, cfg, checkpoint, before_commit=check_calendar)
            else:
                result = super_productivity_tasks.sync_tasks_state(db, paths, cfg)
                if not result["connected"]:
                    status = "cached"
                note = result.get("error") or ("Live tasks" if result["connected"] else "Cached tasks")
            checkpoint()
            complete = now().isoformat()
            with transaction(db):
                current = db.execute("SELECT selector FROM source_config WHERE source=?", (src,)).fetchone()
                if current[0] != selected_at_start:
                    return False
                _select_stream(db, src, key, "gcal:eds" if src == "gcal" else "")
                db.execute("""UPDATE sync_state SET status=?,consecutive_failures=0,
                  last_error='',last_sync_completed=?,note=?,retry_at=? WHERE source=?""",
                           (status, complete, note, time.time() + interval(cfg, src), src))
            if not defer_publish:
                publish(db, paths, cfg, cache=cache)
            return True
        http = net or Transport(checkpoint)
        if adapter:
            result = adapter(cfg, history, add)
        elif src == "chess" and cfg["chess-provider"] == "both":
            result = _sync_chess_pair(db, paths, cfg, net, checkpoint, selected_at_start)
            stage.unchanged = True
        elif src == "chess":
            if not net and cfg["chess-provider"] == "lichess" and cfg["lichess-user"]:
                from .sp_credentials import lookup
                http = Transport(checkpoint, lichess_token=lookup(paths, "lichess"))
            fetch = chess.chesscom if cfg["chess-provider"] == "chess.com" else chess.lichess
            result = fetch(cfg, http, history, add)
        elif src == "anki":
            from .routines import active_filters
            decks = {q for _, q in active_filters(db, 'deck')}
            result = anki.anki(cfg, http, history, add, deck_filters=decks)
        elif src == "github":
            result = github.github(cfg, history, add, gh_query)
        elif src == "journal":
            result = journal.sync(cfg, history, add, checkpoint, stage=stage)
        elif src == "readest":
            result = readest.sync(cfg, history, add, checkpoint, paths=paths, stage=stage)
        elif src == "super_productivity":
            result = super_productivity.sync(cfg, history, add, checkpoint, paths=paths, stage=stage)
        elif src == "activitywatch":
            result = activitywatch.sync(cfg, history, add, checkpoint, paths=paths, stage=stage)
        else:
            result = local_git.local_git(cfg, history, add)
        checkpoint()
        stream, cursor, note = result
        if src == "anki":
            cursor = {**cursor, "selector": key}
        complete = now().isoformat()
        with transaction(db):
            current = db.execute("SELECT selector FROM source_config WHERE source=?", (src,)).fetchone()
            if current[0] != selected_at_start:
                return False  # A configuration change already installed a different scope and sync state.
            _retire_missing(db, src, stream, cursor, complete)
            stage.publish(stream)
            if src in ("journal", "readest", "super_productivity", "activitywatch"):
                stage.remove_missing(stream)
            _select_stream(db, src, key, stream)
            # A filtered pair points at one real stream. Never overwrite its incremental cursor.
            if not (src == "chess" and cfg["chess-provider"] == "both" and not stream.startswith("chess:both:")):
                db.execute("INSERT OR REPLACE INTO history VALUES (?,?,?)", (stream, json.dumps(cursor), complete))
            db.execute("""UPDATE sync_state SET status='connected',consecutive_failures=0,
              last_error='',last_sync_completed=?,note=?,retry_at=? WHERE source=?""",
                       (complete, note, time.time() + cfg["interval-" + src], src))
        if src == "super_productivity" and not adapter:
            super_productivity_habits.sync_habits_state(db, paths, cfg)
        ok = True
    except StopSync:
        db.execute("UPDATE sync_state SET status='cached',retry_at=0 WHERE source=? AND EXISTS "
                   "(SELECT 1 FROM source_config WHERE source=? AND selector=?)", (src, src, selected_at_start))
        ok = False
    except (SyncError, ValueError, TypeError, KeyError, IndexError, AttributeError, OverflowError,
            OSError, sqlite3.Error, subprocess.SubprocessError) as exc:
        if isinstance(exc, SyncError):
            status, message, wait = exc.status, str(exc), exc.wait
        elif isinstance(exc, (OSError, subprocess.TimeoutExpired)):
            status, message, wait = "disconnected", "The source could not be read or the request timed out.", 0
        else:
            status, message, wait = "error", "Invalid source data or response (" + type(exc).__name__ + ").", 0
        failures = row["consecutive_failures"] + 1
        if src == "chess" and cfg["chess-provider"] == "both" and status == "cached":
            delay = cfg["interval-chess"]
        elif src == "anki" and status == "disconnected":
            # AnkiConnect is a local 127.0.0.1 socket that is normally closed until Anki opens;
            # poll gently at interval-anki instead of backing off for hours so opening Anki syncs promptly.
            delay = cfg["interval-anki"]
        else:
            delay = min(cfg["retry-max"], interval(cfg, src) * 2 ** min(failures - 1, 12))
            if status in ("needs_configuration", "authentication_required"):
                delay = max(delay, 900)
        db.execute("""UPDATE sync_state SET status=?,last_error=?,consecutive_failures=?,
            last_sync_completed=?,retry_at=? WHERE source=? AND EXISTS
            (SELECT 1 FROM source_config WHERE source=? AND selector=?)""",
                   (status, message, failures, now().isoformat(), time.time() + max(wait, delay),
                    src, src, selected_at_start))
        logging.info("%s · %s · %s", src, status, message)
        ok = False
    finally:
        if stage is not None:
            db.execute("DROP TABLE IF EXISTS temp.incoming")
    if not defer_publish:
        publish(db, paths, cfg, cache=cache)
    return ok


def _poll_sources(db, paths, cfg, wanted, stop, cache):
    """Combine adjacent automatic file scans. Keep manual and remote syncs visible."""
    deadlines = dict(db.execute("SELECT source,retry_at FROM sync_state"))
    pending = False
    for src in ALL_SOURCES:
        if stop.is_set():
            break
        if inactive_status(cfg, src):
            continue
        manual = "all" in wanted or src in wanted or (src == "sp_tasks" and "super_productivity" in wanted)
        if not manual and not (cfg["auto-sync"] and deadlines[src] <= time.time()):
            continue
        batch = not manual and src in ("journal", "readest", "super_productivity", "activitywatch")
        if pending and not batch:
            publish(db, paths, cfg, cache=cache)
        run_source(db, paths, cfg, src, stop=stop, cache=cache, defer_publish=batch)
        pending = batch
    if pending:
        publish(db, paths, cfg, cache=cache)


@contextmanager
def request_wakeup(directory, stop):
    """Wake the same worker on atomic request renames. Polling remains the fallback."""
    with ExitStack() as resources:
        try:
            wait = _watch_requests(resources, directory, stop)
        except (ImportError, AttributeError, OSError, ValueError):
            resources.close()
            wait = stop.wait
        yield wait


def _watch_requests(resources, directory, stop):
    # No additional thread or desktop session. Ignore temporary files and our own unlinks.
    import ctypes
    import select
    libc = ctypes.CDLL(None)
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if fd < 0:
        raise OSError("Could not initialize inotify")
    resources.callback(os.close, fd)
    if libc.inotify_add_watch(fd, os.fsencode(directory), 0x80) < 0:  # IN_MOVED_TO
        raise OSError("Could not watch the request directory")
    poll = select.poll()
    poll.register(fd, select.POLLIN)
    # A normal service stop should interrupt the wait immediately, too.
    reader, writer = os.pipe2(os.O_NONBLOCK | os.O_CLOEXEC)
    resources.callback(os.close, reader)
    resources.callback(os.close, writer)
    poll.register(reader, select.POLLIN)
    previous = signal.set_wakeup_fd(writer)
    resources.callback(signal.set_wakeup_fd, previous)

    def wait(seconds):
        if not stop.is_set():
            for ready, _ in poll.poll(int(seconds * 1000)):
                try:
                    os.read(ready, 65536)
                except BlockingIOError:
                    pass

    return wait


def daemon(db, paths):
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    with file_lock(paths.cache / "daemon.lock", nonblock=True), request_wakeup(paths.requests, stop) as wait:
        cfg = read_config(paths, recover=True)
        initialize(db, cfg)
        db.execute("UPDATE sync_state SET status='cached',retry_at=0 WHERE status='syncing'")
        cache = {}
        config_time = 0
        previous_clock = None
        last_pulse = 0
        try:
            while not stop.is_set():
                queue = {}
                for request in sorted(paths.requests.glob("*.json")):
                    try:
                        which = json.loads(request.read_text())["source"]
                        if which not in ("all", "snapshot", *ALL_SOURCES):
                            raise ValueError
                        queue[request] = which
                    except (ValueError, TypeError, KeyError, OSError):
                        request.unlink(missing_ok=True)
                # A refresh may follow a settings write. Collect requests before reading config.
                mtime = paths.settings.stat().st_mtime_ns if paths.settings.exists() else 0
                changed = mtime != config_time
                if changed:
                    config_time = mtime
                    try:
                        new = read_config(paths)
                        initialize(db, new)
                        # A new schedule takes effect immediately; API rate-limit deadlines survive edits.
                        for src in ALL_SOURCES:
                            if interval(new, src) != interval(cfg, src):
                                db.execute("UPDATE sync_state SET retry_at=0 WHERE source=? AND status!='rate_limited'", (src,))
                        if new["anki-port"] != cfg["anki-port"]:
                            db.execute("UPDATE sync_state SET retry_at=0 WHERE source='anki' AND status!='rate_limited'")
                        cfg = new
                    except (OSError, ValueError):
                        logging.warning("Invalid configuration. The service is using the previous valid settings.")
                moment, zone = now(), get_zone(cfg["timezone"])
                from .focus import tick
                focus_changed = tick(db, paths, cfg, moment)
                clock = (moment.astimezone(zone).date(), local_day(moment, zone, cfg["anki-rollover"]))
                wanted = set(queue.values())
                if changed or clock != previous_clock or focus_changed or "snapshot" in wanted:
                    publish(db, paths, cfg, cache=cache)
                    previous_clock = clock
                if time.monotonic() - last_pulse >= 30 or not last_pulse:
                    write_json(paths.cache / "service.json", {"pid": os.getpid(), "running": True, "at": now().isoformat()})
                    last_pulse = time.monotonic()
                if cfg["enabled"]:
                    _poll_sources(db, paths, cfg, wanted, stop, cache)
                if not stop.is_set():
                    for request in queue:
                        request.unlink(missing_ok=True)
                wait(2)
        finally:
            write_json(paths.cache / "service.json", {"pid": os.getpid(), "running": False, "at": now().isoformat()})
