import argparse
import contextlib
import json
import logging
import os
import sqlite3
import sys
from pathlib import Path

from . import __version__
from .analytics import compute_analytics, compute_dashboard_analytics
from .config import CORE, SOURCES, Paths, configure, file_lock, read_config
from .database import backup, connect, detail, valid_day
from .files import export_file, import_file
from .service import daemon, enqueue, initialize, run_source
from .statistics import publish, snapshot


def parser():
    cli = argparse.ArgumentParser(prog="lifeprintctl", description="Lifeprint desktop activity journal")
    cli.add_argument("--version", action="version", version=__version__)
    sub = cli.add_subparsers(dest="cmd", required=True)
    init = sub.add_parser("init")
    init.add_argument("--restore-chess", action="store_true", help=argparse.SUPPRESS)
    init.add_argument("--journal-vault", help="Path to the Obsidian vault to connect")
    init.add_argument("--readest-path", help="Path to Readest statistics.db or data directory")
    for cmd in ("serve", "status", "snapshot"):
        sub.add_parser(cmd)
    for cmd in ("refresh", "sync"):
        p = sub.add_parser(cmd)
        p.add_argument("source", choices=("all", *SOURCES), default="all", nargs="?")
    config = sub.add_parser("config")
    config.add_argument("--patch", help="JSON object with the settings to update")
    day = sub.add_parser("day")
    day.add_argument("source", choices=(*SOURCES, "combined"))
    day.add_argument("date", type=valid_day)
    imp = sub.add_parser("import")
    imp.add_argument("path", type=Path)
    imp.add_argument("--source", choices=SOURCES)
    imp.add_argument("--preview", action="store_true")
    exp = sub.add_parser("export")
    exp.add_argument("format", choices=("json", "csv"))
    exp.add_argument("path", type=Path)
    exp.add_argument("--source", choices=SOURCES)
    exp.add_argument("--year", type=int)
    an = sub.add_parser("analytics")
    an.add_argument("--year", type=int, default=0)
    an.add_argument("--preset", default="")
    an.add_argument("--start", default=None)
    an.add_argument("--end", default=None)
    an.add_argument("--sources", default=None)
    an.add_argument("--dashboard", action="store_true")
    an.add_argument("--demo", action="store_true")
    sui = sub.add_parser("stats-ui")
    sui.add_argument("--year", type=int, default=0)
    sui.add_argument("--preset", default="")
    sui.add_argument("--demo", action="store_true")
    sui.add_argument("--self-test", action="store_true", help=argparse.SUPPRESS)
    sub.add_parser("backup").add_argument("path", type=Path)
    return cli


def main(argv=None):
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = parser().parse_args(argv)
    paths = Paths.current()
    paths.init()
    if args.cmd == "config":
        if args.patch is None:
            return read_config(paths)
        patch = json.loads(args.patch)
        if not isinstance(patch, dict):
            raise ValueError("Settings must be a JSON object.")
        return configure(paths, patch)
    if args.cmd == "refresh":
        enqueue(paths, args.source)
        return {"queued": args.source}
    restore_chess = args.cmd == "init" and args.restore_chess
    updates = {}
    if args.cmd == "init":
        if args.journal_vault is not None:
            updates["journal-vault"] = args.journal_vault
        if args.readest_path is not None:
            updates["readest-path"] = args.readest_path
    if restore_chess or updates or not paths.settings.exists():
        cfg = configure(paths, updates, restore_chess=restore_chess)
    else:
        cfg = read_config(paths, recover=True)
    if args.cmd == "stats-ui":
        with contextlib.closing(connect(paths.db)):
            pass
        from .stats_ui import run_stats_ui
        run_stats_ui(paths, year=args.year, preset=args.preset, demo=args.demo, self_test=args.self_test)
        return
    with contextlib.closing(connect(paths.db)) as db:
        if args.cmd == "serve":
            daemon(db, paths)
            return
        if args.cmd == "analytics":
            db.execute("BEGIN")
            if args.dashboard or args.preset or args.start or args.end or args.sources:
                return compute_dashboard_analytics(
                    db,
                    paths,
                    cfg,
                    preset=args.preset or ("year" if args.year else "30d"),
                    year=args.year,
                    start_date=args.start,
                    end_date=args.end,
                    sources=args.sources,
                    demo=args.demo,
                )
            return compute_analytics(db, paths, cfg, year=args.year, demo=args.demo)
        if args.cmd == "init":
            initialize(db, cfg)
            publish(db, paths, cfg)
            return {"database": str(paths.db), "config": str(paths.settings)}
        if args.cmd == "sync":
            try:
                with file_lock(paths.cache / "daemon.lock", nonblock=True):
                    initialize(db, cfg)
                    return {s: run_source(db, paths, cfg, s) for s in
                            (SOURCES if args.source == "all" else [args.source])}
            except BlockingIOError:
                enqueue(paths, args.source)
                return {"queued": args.source}
        if args.cmd == "day":
            data = {s: detail(db, s, args.date) for s in (CORE if args.source == "combined" else (args.source,))}
            return {"date": args.date, "source": args.source, "details": data}
        if args.cmd == "status":
            try:
                with file_lock(paths.cache / "daemon.lock", nonblock=True):
                    running = False
            except BlockingIOError:
                pulse = paths.cache / "service.json"
                state = json.loads(pulse.read_text()) if pulse.is_file() else {}
                running = bool(state.get("running") and type(state.get("pid")) is int
                               and Path("/proc", str(state["pid"])).is_dir())
            states = snapshot(db, cfg)["sources"]
            return {"service_running": running, "database": str(paths.db),
                    "sources": {s: {k: v for k, v in states[s].items() if k not in ("days", "task_counts", "study_minutes", "years")}
                                for s in SOURCES}}
        if args.cmd == "snapshot":
            publish(db, paths, cfg)
            return {"snapshot": str(paths.cache / "snapshot.json")}
        if args.cmd == "import":
            result = import_file(db, cfg, args.path, args.source, args.preview)
            if not args.preview:
                publish(db, paths, cfg)
                enqueue(paths, "snapshot")
            return result
        if args.cmd == "export":
            db.execute("BEGIN")
            return export_file(db, args.path, args.format, args.source, args.year)
        if args.cmd == "backup":
            backup(db, args.path.expanduser())
            return {"backup": str(args.path)}


if __name__ == "__main__":
    try:
        out = main()
        if out is not None:
            print(json.dumps(out, ensure_ascii=False, indent=2))
    except BlockingIOError:
        sys.exit("A Lifeprint service is already running.")
    except (ValueError, KeyError, TypeError, OSError, sqlite3.Error) as err:
        sys.exit("Lifeprint: " + str(err))
