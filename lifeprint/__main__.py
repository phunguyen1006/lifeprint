import argparse
import contextlib
import json
import logging
import os
import sqlite3
import sys
from pathlib import Path

from . import __version__
from .config import ALL_SOURCES, CORE, SOURCES, Paths, configure, desklet_settings, enqueue, file_lock, read_config
from .database import backup, connect, detail, valid_day


def parser():
    cli = argparse.ArgumentParser(prog="lifeprintctl", description="Lifeprint desktop activity journal")
    cli.add_argument("--version", action="version", version=__version__)
    sub = cli.add_subparsers(dest="cmd", required=True)
    init = sub.add_parser("init")
    init.add_argument("--prepare", action="store_true", help=argparse.SUPPRESS)
    init.add_argument("--restore-chess", action="store_true", help=argparse.SUPPRESS)
    init.add_argument("--journal-vault", help="Path to the Obsidian vault to connect")
    init.add_argument("--readest-path", help="Path to Readest statistics.db or data directory")
    for cmd in ("serve", "status", "snapshot"):
        sub.add_parser(cmd)
    for cmd in ("refresh", "sync"):
        p = sub.add_parser(cmd)
        p.add_argument("source", choices=("all", *ALL_SOURCES), default="all", nargs="?")
    config = sub.add_parser("config")
    config.add_argument("--patch", help="JSON object with the settings to update")
    token = config.add_mutually_exclusive_group()
    token.add_argument("--lichess-token-prompt", action="store_true", help="Set or remove a Lichess token")
    token.add_argument("--sp-token-stdin", action="store_true", help="Save the Super Productivity token from standard input")
    token.add_argument("--sp-token-prompt", action="store_true", help="Open the Super Productivity token dialog")
    day = sub.add_parser("day")
    day.add_argument("source", choices=(*SOURCES, "combined"))
    day.add_argument("date", type=valid_day)
    day.add_argument("--journal-note", action="store_true", help="Include the existing daily note path, if available")
    imp = sub.add_parser("import")
    imp.add_argument("path", type=Path)
    imp.add_argument("--source", choices=SOURCES)
    imp.add_argument("--preview", action="store_true")
    exp = sub.add_parser("export")
    exp.add_argument("format", choices=("json", "csv"))
    exp.add_argument("path", type=Path)
    exp.add_argument("--source", choices=SOURCES)
    exp.add_argument("--year", type=int)
    exp.add_argument("--all-history", action="store_true",
                     help="Include events from previous accounts and filters in the JSON events list")
    an = sub.add_parser("analytics")
    an.add_argument("--year", type=int, default=0)
    an.add_argument("--preset", default="")
    an.add_argument("--start", default=None)
    an.add_argument("--end", default=None)
    an.add_argument("--sources", default=None)
    an.add_argument("--tab", default="heatmaps")
    an.add_argument("--peak-hour", action="store_true")
    an.add_argument("--dashboard", action="store_true")
    an.add_argument("--demo", action="store_true")
    sui = sub.add_parser("stats-ui")
    sui.add_argument("--year", type=int, default=0)
    sui.add_argument("--preset", default="")
    sui.add_argument("--tab", default="heatmaps")
    sui.add_argument("--context", default="{}")
    sui.add_argument("--week", type=valid_day)
    sui.add_argument("--demo", action="store_true")
    sui.add_argument("--self-test", action="store_true", help=argparse.SUPPRESS)
    sub.add_parser("backup").add_argument("path", type=Path)
    planner = sub.add_parser("planner")
    planner.add_argument("request")
    tsk = sub.add_parser("task")
    tsk_sub = tsk.add_subparsers(dest="task_action", required=True)
    info = tsk_sub.add_parser("details")
    info.add_argument("source")
    info.add_argument("task_id")
    t_add = tsk_sub.add_parser("add")
    t_add.add_argument("title")
    t_add.add_argument("--project", default="")
    t_add.add_argument("--due", default="")
    t_tog = tsk_sub.add_parser("toggle")
    t_tog.add_argument("task_id")
    t_tog.add_argument("--done", choices=("0", "1"), required=True)
    t_mov = tsk_sub.add_parser("move")
    t_mov.add_argument("task_id")
    t_mov.add_argument("--project", required=True)
    t_trk = tsk_sub.add_parser("track")
    t_trk.add_argument("task_id")
    tsk_sub.add_parser("stop")
    tsk_sub.add_parser("sync")
    tsk_sub.add_parser("queue", help="List pending changes and items that need attention")
    t_resolve = tsk_sub.add_parser("resolve")
    t_resolve.add_argument("seq", type=int)
    choices = t_resolve.add_mutually_exclusive_group(required=True)
    choices.add_argument("--link", metavar="TASK_ID", help="Link a confirmed remote task")
    choices.add_argument("--discard", action="store_true", help="Discard the pending change")
    choices.add_argument("--retry", action="store_true", help="Retry after verifying the remote change did not happen")
    hbt = sub.add_parser("habit")
    hbt_sub = hbt.add_subparsers(dest="habit_action", required=True)
    h_tog = hbt_sub.add_parser("toggle")
    h_tog.add_argument("habit_id")
    h_tog.add_argument("--day", default="")
    h_stp = hbt_sub.add_parser("step")
    h_stp.add_argument("habit_id")
    h_stp.add_argument("--delta", type=int, default=None)
    h_stp.add_argument("--day", default="")
    h_undo = hbt_sub.add_parser("undo")
    h_undo.add_argument("habit_id")
    h_undo.add_argument("token")
    h_undo.add_argument("--day", required=True)
    h_set = hbt_sub.add_parser("set")
    h_set.add_argument("habit_id")
    h_set.add_argument("--value", type=int, required=True)
    h_set.add_argument("--day", default="")
    h_add = hbt_sub.add_parser("add")
    h_add.add_argument("title")
    h_add.add_argument("--type", default="ClickCounter", choices=("ClickCounter", "StopWatch", "RepeatedCountdownReminder"))
    h_add.add_argument("--goal", type=int, default=1)
    h_del = hbt_sub.add_parser("delete")
    h_del.add_argument("habit_id")
    h_en = hbt_sub.add_parser("enable")
    h_en.add_argument("habit_id")
    h_en.add_argument("--enabled", choices=("0", "1"), default=None)
    for action in ("edit", "skip", "move", "timer", "link", "unlink"):
        command = hbt_sub.add_parser(action)
        command.add_argument("habit_id", nargs="?", default="")
        command.add_argument("argument", nargs="?", default="")
        if action == "edit":
            command.add_argument("--timer", action="store_true")
            command.add_argument("--goal", type=int, default=1)
    hbt_sub.add_parser("sync")
    return cli


def main(argv=None):
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    args = parser().parse_args(argv)
    caller = os.environ.pop("LIFEPRINT_CALLER_DIR", None)
    if caller and args.cmd in ("backup", "export", "import"):
        args.path = Path(caller) / args.path.expanduser()
    if caller and args.cmd == "init":
        for field in ("journal_vault", "readest_path"):
            value = getattr(args, field)
            if value:
                setattr(args, field, str(Path(caller) / Path(value).expanduser()))
    paths = Paths.current()
    paths.init()
    if args.cmd == "config":
        from .sp_credentials import lookup, migrate, store
        if args.lichess_token_prompt:
            from .sp_token_dialog import prompt
            from .sp_credentials import clear_lichess
            if args.patch is not None:
                raise ValueError("Choose one configuration action.")
            token = prompt(lichess=True)
            if token is None:
                return {"saved": False}
            if token is False:
                clear_lichess(paths)
            else:
                store(paths, token, "lichess")
            enqueue(paths, "chess")
            return {"saved": True, "removed": token is False}
        if args.sp_token_stdin or args.sp_token_prompt:
            if args.patch is not None:
                raise ValueError("Choose one configuration action.")
            if args.sp_token_prompt:
                from .sp_token_dialog import prompt
                token = prompt()
                if token is None:
                    return {"saved": False}
            else:
                token = sys.stdin.read(8193)
            store(paths, token)
            migrate(paths, authoritative=True)
            enqueue(paths, "sp_tasks")
            return {"saved": True}
        if args.patch is None:
            cfg = read_config(paths)
        else:
            patch = json.loads(args.patch)
            if not isinstance(patch, dict) or "sp-api-token" in patch:
                raise ValueError("Use --sp-token-stdin to store a Super Productivity token.")
            cfg = configure(paths, patch)
        return {**{key: value for key, value in cfg.items() if key != "sp-api-token"},
                "sp-api-configured": bool(lookup(paths))}
    if args.cmd == "refresh" or (args.cmd == "task" and args.task_action == "sync"):
        source = args.source if args.cmd == "refresh" else "sp_tasks"
        enqueue(paths, source)
        return {"queued": source}
    # A disposable installation preview must never transfer credentials to a temporary profile.
    if args.cmd == "serve" or (args.cmd == "init" and not args.prepare):
        from .sp_credentials import migrate
        try:
            migrate(paths)
        except ValueError:
            logging.warning("Unlock Secret Service and reopen Super Productivity token settings to migrate the saved token.")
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
    if args.cmd == "task" and args.task_action == "details":
        from .task_details import read_details
        return read_details(paths, cfg, args.source, args.task_id)
    if args.cmd == "stats-ui":
        from .stats_ui import run_stats_ui
        run_stats_ui(paths, year=args.year, preset=args.preset, demo=args.demo, tab=args.tab, self_test=args.self_test, week=args.week, context=args.context)
        return
    if args.cmd == "planner" and desklet_settings(paths)[1]:
        raise ValueError("Demo data is read-only.")
    demo_analytics = args.cmd == "analytics" and (args.demo or desklet_settings(paths)[1])
    if args.cmd in ("init", "serve", "sync", "export"):
        from .service import daemon, initialize, run_source, selector
    if args.cmd in ("init", "planner", "snapshot", "import", "task", "habit"):
        from .statistics import publish
    with (contextlib.nullcontext() if demo_analytics else contextlib.closing(connect(paths.db))) as db:
        if args.cmd == "serve":
            daemon(db, paths)
            return
        if args.cmd == "analytics":
            if db is not None:
                db.execute("BEGIN")
            if args.peak_hour:
                if demo_analytics:
                    return {"hour": None, "events": 0}
                from .analytics_engine.sources import peak_hour
                from .config import get_zone
                return peak_hour(db, get_zone(cfg["timezone"]), valid_day(args.start), valid_day(args.end),
                                 args.sources.split(",") if args.sources else SOURCES)
            from .analytics import compute_analytics, compute_dashboard_analytics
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
                    tab=args.tab,
                    demo=demo_analytics,
                )
            return compute_analytics(db, paths, cfg, year=args.year, demo=demo_analytics)
        if args.cmd == "planner":
            from .planner import change
            raw = sys.stdin.read(65537) if args.request == "-" else args.request
            if len(raw) > 65536:
                raise ValueError("Planner request too large.")
            change(db, paths, cfg, json.loads(raw))
            publish(db, paths, cfg)
            return {"ok": True}
        if args.cmd == "init":
            initialize(db, cfg)
            publish(db, paths, cfg)
            return {"database": str(paths.db), "config": str(paths.settings)}
        if args.cmd == "sync":
            try:
                with file_lock(paths.cache / "daemon.lock", nonblock=True):
                    initialize(db, cfg)
                    targets = ALL_SOURCES if args.source == "all" else [args.source]
                    if args.source == "super_productivity":
                        targets = ["sp_tasks", args.source]
                    return {s: run_source(db, paths, cfg, s) for s in targets}
            except BlockingIOError:
                enqueue(paths, args.source)
                return {"queued": args.source}
        if args.cmd == "day":
            data = {s: detail(db, s, args.date) for s in (CORE if args.source == "combined" else (args.source,))}
            result = {"date": args.date, "source": args.source, "details": data}
            if args.journal_note:
                from .adapters.journal import daily_note_path
                result["journal_note"] = daily_note_path(db, cfg["journal-vault"], args.date)
            return result
        if args.cmd == "status":
            try:
                with file_lock(paths.cache / "daemon.lock", nonblock=True):
                    running = False
            except BlockingIOError:
                pulse = paths.cache / "service.json"
                state = json.loads(pulse.read_text()) if pulse.is_file() else {}
                running = bool(state.get("running") and type(state.get("pid")) is int
                               and Path("/proc", str(state["pid"])).is_dir())
            from .database import calendar_status, source_status
            db.execute("BEGIN")
            return {"service_running": running, "database": str(paths.db),
                    "sources": source_status(db, cfg),
                    "tasks": dict(db.execute("SELECT status,note,last_sync_completed FROM sync_state WHERE source='sp_tasks'").fetchone() or {}),
                    "schedule": calendar_status(db)}
        if args.cmd == "snapshot":
            publish(db, paths, cfg)
            return {"snapshot": str(paths.cache / "snapshot.json")}
        if args.cmd == "import":
            from .files import import_file
            result = import_file(db, cfg, args.path, args.source, args.preview)
            if not args.preview:
                publish(db, paths, cfg)
                enqueue(paths, "snapshot")
            return result
        if args.cmd == "export":
            from .adapters.common import signature
            from .files import export_file
            initialize(db, cfg)
            db.execute("BEGIN")
            # Pin a read snapshot and verify that it still matches the requested settings.
            for src, key in db.execute("SELECT source, selector FROM source_config"):
                if src in SOURCES and (not args.source or src == args.source) and key != signature(*selector(cfg, src)):
                    raise ValueError("Source settings changed during export. Try again.")
            return export_file(db, args.path, args.format, args.source, args.year, all_history=args.all_history)
        if args.cmd == "backup":
            backup(db, args.path.expanduser())
            return {"backup": str(args.path)}
        if args.cmd == "task":
            from .adapters import super_productivity_tasks as sp_tasks
            if args.task_action == "queue":
                return {"changes": [dict(r) for r in db.execute(
                    """SELECT o.seq,o.task_id,o.op,o.state,o.error,t.title
                       FROM sp_pending_ops o LEFT JOIN sp_tasks t ON t.id=o.task_id ORDER BY o.seq"""
                )]}
            if args.task_action == "resolve":
                res = sp_tasks.resolve_operation(db, args.seq, args.link, args.retry, target_url=cfg["sp-api-url"])
                enqueue(paths, "sp_tasks")
            elif args.task_action == "add":
                res = sp_tasks.perform_task_action(
                    db, paths, cfg, "add", title=args.title, project_id=args.project, due_day=args.due or None,
                )
            elif args.task_action == "toggle":
                res = sp_tasks.perform_task_action(
                    db, paths, cfg, "toggle", task_id=args.task_id, done=args.done == "1",
                )
            elif args.task_action == "move":
                res = sp_tasks.perform_task_action(
                    db, paths, cfg, "move", task_id=args.task_id, project_id=args.project,
                )
            elif args.task_action == "track":
                res = sp_tasks.perform_task_action(db, paths, cfg, "track", task_id=args.task_id)
            else:
                res = sp_tasks.perform_task_action(db, paths, cfg, "stop")
            publish(db, paths, cfg)
            return res
        if args.cmd == "habit":
            from .adapters import super_productivity_habits as sp_habits
            if args.habit_action == "edit":
                from .habit_editor import edit
                if not edit(db, cfg, args.habit_id, args.argument, timer=args.timer, goal=args.goal):
                    return {"cancelled": True}
                res = {"ok": True}
            elif args.habit_action in ("skip", "move", "timer", "link", "unlink"):
                from .habits import action
                action(db, cfg, args.habit_action, args.habit_id, args.argument)
                res = {"ok": True}
            elif args.habit_action == "sync":
                res = sp_habits.sync_habits_state(db, paths, cfg)
            elif args.habit_action == "undo":
                res = sp_habits.perform_habit_action(
                    db, paths, cfg, "undo", habit_id=args.habit_id, day=args.day, token=args.token,
                )
            elif args.habit_action == "toggle":
                res = sp_habits.perform_habit_action(
                    db, paths, cfg, "toggle", habit_id=args.habit_id, day=args.day or None,
                )
            elif args.habit_action == "step":
                res = sp_habits.perform_habit_action(
                    db, paths, cfg, "step", habit_id=args.habit_id, delta=args.delta, day=args.day or None,
                )
            elif args.habit_action == "set":
                res = sp_habits.perform_habit_action(
                    db, paths, cfg, "set", habit_id=args.habit_id, value=args.value, day=args.day or None,
                )
            elif args.habit_action == "add":
                res = sp_habits.perform_habit_action(
                    db, paths, cfg, "add", title=args.title, habit_type=args.type, streak_min_value=args.goal,
                )
            elif args.habit_action == "delete":
                res = sp_habits.perform_habit_action(db, paths, cfg, "delete", habit_id=args.habit_id)
            else:
                en_flag = None if args.enabled is None else (args.enabled == "1")
                res = sp_habits.perform_habit_action(db, paths, cfg, "enable", habit_id=args.habit_id, enabled=en_flag)
            publish(db, paths, cfg)
            return res


if __name__ == "__main__":
    try:
        out = main()
        if out is not None:
            print(json.dumps(out, ensure_ascii=False, indent=2))
    except BlockingIOError:
        sys.exit("A Lifeprint service is already running.")
    except (ValueError, KeyError, TypeError, OSError, sqlite3.Error) as err:
        sys.exit("Lifeprint: " + str(err))
