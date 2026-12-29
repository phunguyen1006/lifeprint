"""A single view of durable Super Productivity tasks for goals and reports."""

import json
from datetime import datetime, time, timedelta

from .workspace import completion_day


def text_map(data):
    if not isinstance(data, dict):
        return {}
    return {key: value.strip() for key, value in data.items()
            if isinstance(key, str) and key and isinstance(value, str) and value.strip()}


def tag_ids(values):
    return [v for v in values if isinstance(v, str) and v.strip()] if isinstance(values, list) else []


def remember_completion(db, task):
    """Keep archived project and estimate fields alongside the v10 history row."""
    tid, title, project, parent, due, _, done, stamp, spent, estimate, tags, _, created, _ = task
    if tid.startswith("pending:") or not done or not stamp:
        return
    extra = json.dumps(dict(project_id=project or "INBOX_PROJECT", due_day=due, created=created,
                            time_spent=spent, time_estimate=estimate))
    changed = db.execute("""INSERT INTO app_state VALUES (?,?) ON CONFLICT(key) DO UPDATE
                            SET value=excluded.value WHERE value!=excluded.value""",
                         ("sp_history:" + tid, extra)).rowcount
    db.execute("""INSERT INTO routine_history VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                  done_on=excluded.done_on,title=excluded.title,tags=excluded.tags,parent_id=excluded.parent_id
                  WHERE ? OR (done_on,title,tags,parent_id) IS NOT
                             (excluded.done_on,excluded.title,excluded.tags,excluded.parent_id)""",
               (tid, stamp, title, tags, parent, changed))


def forget_completion(db, tid):
    db.execute("DELETE FROM routine_history WHERE id=?", (tid,))
    db.execute("DELETE FROM app_state WHERE key=?", ("sp_history:" + tid,))


def task_records(db, zone, *, include_open=False, details=False, week=None):
    """Active rows win even when reopened. Never count an optimistic temporary ID."""
    active = """SELECT id,title,project_id,parent_id,due_day,is_done,done_on,time_spent,
                       time_estimate,created,modified,tag_ids_json
                FROM sp_tasks WHERE id NOT LIKE 'pending:%'"""
    history = """SELECT h.id,h.done_on,h.title,h.tags AS tag_ids_json,h.parent_id"""
    if details:
        # Legacy completions can lack project metadata. Use their latest recorded
        # work if available. Never guess that unassigned history belongs to Inbox.
        history += """,m.value AS extra,CASE WHEN m.value IS NULL THEN (
                          SELECT project_id FROM sp_task_work WHERE task_id=h.id ORDER BY day DESC LIMIT 1
                       ) END AS inferred_project"""
    history += " FROM routine_history h"
    if details:
        history += " LEFT JOIN app_state m ON m.key='sp_history:'||h.id"
    history += """ WHERE h.id NOT LIKE 'pending:%'
                   AND NOT EXISTS (SELECT 1 FROM sp_tasks t WHERE t.id=h.id)"""

    params = ()
    if not include_open:
        active += " AND is_done=1"
    if week:
        # The current format is milliseconds. Older stores can contain seconds.
        start = int(datetime.combine(week, time.min, zone).timestamp())
        stop = int(datetime.combine(week + timedelta(days=7), time.min, zone).timestamp())
        params = (start, stop, start * 1000, stop * 1000)
        completed = """(parent_id='' AND ((done_on>=? AND done_on<? AND done_on<100000000000)
                        OR (done_on>=? AND done_on<? AND done_on>=100000000000)))"""
        active += " AND (is_done=0 OR " + completed + ")"
        history += " AND " + completed

    for row in db.execute(active, params):
        task = dict(row)
        task["done_day"] = completion_day(task["done_on"], zone) if task["is_done"] else None
        yield task

    for row in db.execute(history, params):
        task = dict(row, is_done=1, archived=True, done_day=completion_day(row["done_on"], zone))
        if details:
            extra = task.pop("extra")
            project = task.pop("inferred_project")
            if extra:
                task.update(json.loads(extra))
            else:
                task["project_id"] = project or "Unknown project"
        yield task
