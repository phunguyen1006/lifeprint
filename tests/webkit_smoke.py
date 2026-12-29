"""Exercise the dashboard through its real GTK and WebKit entry point."""

import contextlib
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lifeprint.config import Paths, configure
from lifeprint.database import Event, Stage, connect, transaction
from lifeprint.service import initialize
from lifeprint.stats_ui import DASHBOARD_FILTER_LIMITS, GLib, StatsWindow, WebKit2


def check_refresh(paths):
    cfg = configure(paths, {"auto-sync": False, "timezone": "UTC", "chess-provider": "both",
                            "chesscom-user": "one", "lichess-user": "two"})
    with contextlib.closing(connect(paths.db)) as db:
        initialize(db, cfg)
        from datetime import datetime, timezone
        for stream, provider in (("chess:chess.com:one", "Chess.com"), ("chess:lichess:two", "Lichess")):
            stage = Stage(db, cfg, "chess")
            stage.add(Event("example", at=datetime.now(timezone.utc),
                            meta=dict(provider=provider, rating=1502, result="win", speed="rapid")))
            with transaction(db):
                stage.publish(stream)
        for table, label in (("sp_projects", "Project"), ("sp_habits", "Habit")):
            db.executemany(f"INSERT INTO {table}(id,title,updated_at) VALUES (?,?,0)",
                           [(str(i), f"{label} {i}") for i in range(16)])
        db.execute("INSERT INTO sp_tasks(id,title,project_id) VALUES ('read','Read','0')")
        db.execute("INSERT INTO calendar_sources(id,name,color,backend,updated_at) VALUES ('c','Work','','gcal','')")
        db.execute("INSERT INTO calendar_sources(id,name,color,backend,updated_at) VALUES (?,'Study','','gcal','')",
                   ("long" + "&" * 180,))
        db.execute("""INSERT INTO calendar_events(calendar_id,id,summary,start_utc,end_utc,start_date,end_date)
                      VALUES ('c','e','Study','2025-05-05T08:00Z','2025-05-05T09:00Z','2025-05-05','2025-05-05')""")

    # The test drives revision notifications explicitly to control their timing.
    with patch.object(StatsWindow, "_setup_monitors"):
        window = StatsWindow(None, paths, tab="review", week="2025-05-05")
    script = Path(__file__).with_name("dashboard_refresh.js").read_text()
    loop = GLib.MainLoop()
    problem = ["Timed out waiting for dashboard refresh checks."]

    def checked(view, result, _):
        try:
            if view.call_async_javascript_function_finish(result).to_boolean():
                problem.clear()
        except GLib.Error as exc:
            problem[0] = str(exc)
        loop.quit()

    def loaded(view, event):
        if event == WebKit2.LoadEvent.FINISHED:
            view.call_async_javascript_function("return (" + script + ")()", -1, None, None, None, None, checked, None)

    window.webview.connect("load-changed", loaded)
    window.show_all()
    GLib.timeout_add_seconds(30, loop.quit)
    try:
        loop.run()
    finally:
        window.destroy()
    if problem:
        raise RuntimeError(problem[0])
    print("OK  WebKit preserves drafts, filters and Heatmaps detail level")


def main():
    stages = [
        ("heatmaps", "#kpi-strip .kpi-cell", ""),
        ("planner", "#sec-today .pl-overview", "document.querySelector('#planner-home').click()"),
        ("planner", "#pl-grid", "document.querySelector('[data-subview=sec-plan]').click()"),
        ("planner", "#pl-setup", "document.querySelector('[data-subview=sec-focus]').click()"),
        ("planner", "#plan-status:not(:empty)", "document.querySelector('#pl-setup .pl-primary').click()"),
        ("planner", "#pl-rule .metric", "document.querySelector('[data-subview=sec-rules]').click()"),
        ("planner", "#pl-checks .pl-condition:nth-child(2)", "document.querySelector('#pl-rule .pl-tools button').click()"),
        ("planner", "#sec-goals .pl-heat", "document.querySelector('[data-subview=sec-goals]').click()"),
        ("planner", "#sec-insights .pl-observation", "document.querySelector('[data-subview=sec-insights]').click()"),
        ("life", "#report-day button", "document.querySelector('#scope-home').click()"),
        ("life", "#sec-languages summary", "document.querySelector('[data-subview=sec-languages]').click()"),
        ("planner", "#sec-insights h2", "document.querySelector('#scope-home').click()"),
        ("life", "#sec-languages summary", """LP_APP.navigate('life',null,
            {preset:'custom',context:'{"languages":true,"start":"2025-05-05","end":"2025-05-05"}'})"""),
        ("heatmaps", ".js-src-tab[data-src=readest][aria-pressed=true]",
         """LP_APP.navigate('heatmaps',null,{year:2025,preset:'year',context:'{"source":"readest"}'})"""),
        ("schedule", "#load-results .report-strip", """LP_APP.navigate('schedule',null,
            {preset:'custom',context:'{"start":"2025-05-05","end":"2025-05-11"}'})"""),
        ("tasks", ".js-proj-chip[data-proj=proj_chinese][aria-pressed=true]",
         """LP_APP.navigate('tasks',null,{context:'{"project":"proj_chinese"}'})"""),
        ("habits", "#habits-extra meter", """LP_APP.navigate('habits',null,{context:'{"habit":"demo_read"}'})"""),
        ("life", "#report-day button", "document.querySelector('#scope-home').click()"),
        ("life", "#life-pairs meter", "document.querySelector('[data-subview=sec-correlations]').click()"),
        ("life", "#sec-best meter", "document.querySelector('[data-subview=sec-best]').click()"),
        ("life", "#sec-year .month-list", "document.querySelector('[data-subview=sec-year]').click()"),
        ("life", "#sec-year .year-heading", """(() => {
            const sel = document.getElementById('review-year');
            sel.selectedIndex = 1;
            sel.dispatchEvent(new Event('change'));
        })()"""),
        ("life", "#sec-xp .section-body", "document.querySelector('[data-subview=sec-xp]').click()"),
        ("habits", "#habits-extra meter", "document.querySelector('#scope-home').click()"),
        ("life", "#report-day button", "document.querySelector('#scope-home').click()"),
        ("review", "#review-week .review-day-picker:nth-child(7)", "document.querySelector('[data-subview=sec-review]').click()"),
    ]
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        paths = Paths(root / "data", root / "config", root / "cache")
        paths.init()
        window = StatsWindow(None, paths, demo=True)
        if window.webview is None:
            raise RuntimeError("GTK3 with WebKit2 and a graphical session is required.")
        window.show_all()
        loop = GLib.MainLoop()
        stage = 0
        problem = []
        busy = False

        def evaluate(script, callback):
            window.webview.evaluate_javascript(script, -1, None, None, None, callback, None)

        def drive():
            nonlocal busy
            if not busy:
                busy = True
                tab, selector, _ = stages[stage]
                evaluate(
                    f"""document.body.dataset.report === '{tab}'
                        && document.querySelectorAll('.domain-workspace:not([hidden])').length===1
                        && !!document.querySelector('[data-domain="{tab}"][aria-current="page"]')
                        && !!document.querySelector('{selector}')?.getClientRects().length
                        && ('{selector}' !== '#sec-languages summary' ||
                            (document.querySelectorAll('#sec-languages .language-group').length===2
                             && document.querySelector('{selector} .language-score b')?.textContent==='24/30'
                             && document.querySelector('{selector} .language-score small')?.textContent==='82.8% accuracy'))
                        && ('{selector}' !== '#sec-year .year-heading' ||
                            document.querySelector('#sec-year h2').textContent.startsWith(
                                document.querySelector('#review-year').options[1].value))
                        && ('{tab}'!=='schedule' || document.querySelector('#period-caption').textContent.includes('2025-05-05'))""",
                    checked,
                )
            return GLib.SOURCE_CONTINUE

        def checked(view, result, _):
            nonlocal stage, busy
            try:
                ready = view.evaluate_javascript_finish(result).to_boolean()
                if ready:
                    print("OK  WebKit renders", stages[stage][0])
                    stage += 1
                    if stage == len(stages):
                        evaluate("""document.querySelector('#review-week button').click();
                                    !!document.querySelector('#review-day h3')?.textContent
                                    && document.querySelectorAll('#review-brief section').length === 3
                                    && !!document.querySelector('#review-goals li')
                                    && !document.querySelector('#edit-goals')""", check_day)
                        return
                    evaluate(stages[stage][2], None)
            except GLib.Error as exc:
                if "Unsupported result type" not in str(exc):
                    problem.append(str(exc))
                    loop.quit()
            busy = False

        def check_day(view, result, _):
            try:
                if not view.evaluate_javascript_finish(result).to_boolean():
                    problem.append("The selected review day did not render.")
            except GLib.Error as exc:
                problem.append(str(exc))
            loop.quit()

        def timeout():
            name = str(stages[min(stage, len(stages) - 1)])
            problem.append(f"Timed out waiting for {name} in WebKit.")
            loop.quit()
            return GLib.SOURCE_REMOVE

        def loaded(_view, event):
            if event == WebKit2.LoadEvent.FINISHED:
                GLib.timeout_add(100, drive)

        window.webview.connect("load-changed", loaded)
        GLib.timeout_add_seconds(45, timeout)
        try:
            loop.run()
        finally:
            window.destroy()
        if problem:
            raise RuntimeError(problem[0])
        if paths.db.exists():
            raise RuntimeError("Demo mode unexpectedly opened the activity database.")
        # Exercise both limits without generating hundreds of extra fixture rows.
        with patch.dict(DASHBOARD_FILTER_LIMITS, ids=15, query_bytes=512):
            check_refresh(paths)


if __name__ == "__main__":
    main()
