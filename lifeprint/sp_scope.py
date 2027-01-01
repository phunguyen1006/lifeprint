"""Scope the existing Super Productivity projections without changing the database schema."""

import json

from .adapters.common import signature
from .database import transaction


def provider_scope(cfg):
    # A rotating backup's filename and stamp are cursors, never provider identities.
    return signature(cfg["sp-api-url"], cfg.get("super-productivity-path", ""))


def active_scope(db):
    row = db.execute("SELECT value FROM app_state WHERE key='sp_tasks_scope'").fetchone()
    return row[0] if row else None


# These tables have provider-local primary keys. Only the selected projection lives
# in them. Keep the queue in place (including sequence numbers and in-flight state).
_PROJECTIONS = {
    "sp_tasks": "",
    "sp_projects": "",
    "sp_task_work": "",
    "sp_task_id_map": "",
    "routine_history": "",
    "calendar_task_links": "",
    "sp_habits": " WHERE source='super_productivity'",
    "sp_habit_days": " WHERE habit_id NOT GLOB 'local:*'",
    "sp_habit_overrides": " WHERE habit_id NOT GLOB 'local:*'",
    "app_state": """ WHERE key IN ('task_tags','task_series','completion_dates') OR key GLOB 'sp_history:*'
                     OR (key GLOB 'habit:*' AND key NOT GLOB 'habit:local:*')""",
}


def _switch_local_links(db, previous, scope):
    """Only provider links move. Keep local habit logs, preferences and local blocks active."""
    owner = previous or "unassigned"
    for key, value in db.execute("SELECT key,value FROM app_state WHERE key GLOB 'habit:local:*'").fetchall():
        prefs = json.loads(value)
        if not (prefs.get("tasks") or prefs.get("_providerTasks")):
            continue
        parked = prefs.setdefault("_providerTasks", {})
        if prefs.get("tasks"):
            parked[owner] = prefs.pop("tasks")
        if scope in parked and not (prefs.get("auto") or prefs.get("rules")):
            prefs["tasks"] = parked.pop(scope)
        if not parked:
            del prefs["_providerTasks"]
        db.execute("UPDATE app_state SET value=? WHERE key=?", (json.dumps(prefs), key))

    row = db.execute("SELECT value FROM app_state WHERE key='time_blocks'").fetchone()
    blocks = json.loads(row[0]) if row else []
    local, provider = [], []
    for block in blocks:
        if block["kind"] == "habit" and block["target"].startswith("local:"):
            local.append(block)
        else:
            provider.append(block)
    if provider:
        db.execute("INSERT INTO app_state VALUES (?,?)", (f"sp_cache:{owner}:blocks", json.dumps(provider)))
    key = f"sp_cache:{scope}:blocks"
    saved = db.execute("SELECT value FROM app_state WHERE key=?", (key,)).fetchone()
    if saved or provider:
        if saved:
            local.extend(json.loads(saved[0]))
            db.execute("DELETE FROM app_state WHERE key=?", (key,))
        db.execute("INSERT OR REPLACE INTO app_state VALUES ('time_blocks',?)", (json.dumps(local),))


def _switch_cache(db, previous, scope):
    """Park and restore provider rows atomically. Never infer an unknown legacy owner."""
    _switch_local_links(db, previous, scope)
    for table, predicate in _PROJECTIONS.items():
        rows = [tuple(r) for r in db.execute(f"SELECT * FROM {table}" + predicate)]
        if rows:
            key = f"sp_cache:{previous or 'unassigned'}:{table}"
            db.execute("INSERT INTO app_state VALUES (?,?)", (key, json.dumps(rows)))
            db.execute(f"DELETE FROM {table}" + predicate)
        key = f"sp_cache:{scope}:{table}"
        saved = db.execute("SELECT value FROM app_state WHERE key=?", (key,)).fetchone()
        if saved:
            rows = json.loads(saved[0])
            params = ",".join("?" for _ in rows[0])
            db.executemany(f"INSERT INTO {table} VALUES ({params})", rows)
            db.execute("DELETE FROM app_state WHERE key=?", (key,))
    db.execute("DELETE FROM app_state WHERE key IN ('sp_api_state','sp_tasks_backup','sp_habits_backup')")
    db.execute("UPDATE analytics_revisions SET revision=revision+1 WHERE domain IN ('tasks','habits','schedule')")


def activate_provider(db, cfg):
    """Select before publishing a new configuration, even if its first sync fails."""
    if not db.in_transaction:
        with transaction(db):
            return activate_provider(db, cfg)
    scope = provider_scope(cfg)
    previous = active_scope(db)
    # v11 already recorded this exact selector. Bind legacy rows to the old
    # selector once, before switching. The URL must still match on every replay.
    if not db.execute("SELECT 1 FROM app_state WHERE key='sp_scoped'").fetchone():
        if previous:
            db.execute("""INSERT OR IGNORE INTO app_state SELECT 'sp_op:'||seq,?
                          FROM sp_pending_ops WHERE target_url!=''""", (previous,))
            db.execute("""INSERT OR IGNORE INTO app_state SELECT 'sp_focus:'||session,?
                          FROM focus_log WHERE kind='task' AND remote=0""", (previous,))
        db.execute("INSERT INTO app_state VALUES ('sp_scoped','1')")
    if previous != scope:
        _switch_cache(db, previous, scope)
        db.execute("INSERT OR REPLACE INTO app_state VALUES ('sp_tasks_scope',?)", (scope,))
    return scope


def retire(db, kind, rows):
    """Keep distinct removed provider values for inspection, outside all live queries."""
    scope = active_scope(db) or "unassigned"
    db.executemany("INSERT OR IGNORE INTO app_state VALUES (?,?)", (
        (f"sp_retired:{scope}:{kind}:{signature(*row)}", json.dumps(tuple(row))) for row in rows
    ))


# Keep scope metadata out of request bodies. Legacy edits without a known destination
# stay available for review, but must never be sent or overlaid on another profile.
PENDING = """SELECT o.*,s.value AS scope FROM sp_pending_ops o
             LEFT JOIN app_state s ON s.key='sp_op:'||o.seq"""


TIMER_EXPIRED = "The focus timer request expired. Start or stop the timer again."


def queue_change(db, cfg, op, task_id, payload, created_at):
    scope = provider_scope(cfg)
    if active_scope(db) not in (None, scope):
        raise ValueError("The Super Productivity source changed. Refresh Tasks and try again.")
    db.execute("INSERT OR IGNORE INTO app_state VALUES ('sp_tasks_scope',?)", (scope,))
    if op in ("track", "stop"):
        superseded = db.execute(PENDING + """
            WHERE s.value=? AND o.target_url=? AND task_id=? AND op IN ('track','stop')
              AND state='attention' AND error=?""", (scope, cfg["sp-api-url"], task_id, TIMER_EXPIRED)).fetchall()
        for change in superseded:
            remove_change(db, change["seq"])
    seq = db.execute(
        "INSERT INTO sp_pending_ops(op,task_id,payload_json,created_at,target_url) VALUES (?,?,?,?,?)",
        (op, task_id, json.dumps(payload, ensure_ascii=False), created_at, cfg["sp-api-url"]),
    ).lastrowid
    db.execute("INSERT INTO app_state VALUES (?,?)", (f"sp_op:{seq}", scope))


def remove_change(db, seq):
    db.execute("DELETE FROM sp_pending_ops WHERE seq=?", (seq,))
    db.execute("DELETE FROM app_state WHERE key=?", (f"sp_op:{seq}",))
