"""Exercise the dashboard through its real GTK and WebKit entry point."""

from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lifeprint.config import Paths
from lifeprint.stats_ui import GLib, StatsWindow, WebKit2


def main():
    stages = [
        ("heatmaps", "#kpi-strip .kpi-cell"),
        ("schedule", "#sched-kpi-strip .kpi-cell"),
        ("tasks", "#tasks-kpi-strip .kpi-cell"),
        ("habits", "#habits-kpi-strip .kpi-cell"),
        ("review", "#review-week .review-day-picker:nth-child(7)"),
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
                tab, selector = stages[stage]
                evaluate(
                    f"""!!document.querySelector('[data-domain="{tab}"][aria-selected="true"]')
                        && getComputedStyle(document.querySelector('[data-domain="{tab}"][aria-selected="true"]')).color
                           === getComputedStyle(document.body).color
                        && !!document.querySelector('{selector}')?.getClientRects().length""",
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
                                    && !!document.querySelector('#review-goals li')
                                    && !document.querySelector('#edit-goals')""", check_day)
                        return
                    tab, _ = stages[stage]
                    evaluate(f"""document.querySelector('.domain-tab[data-domain="{tab}"]').click()""", None)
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
            name = stages[min(stage, len(stages) - 1)][0]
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


if __name__ == "__main__":
    main()
