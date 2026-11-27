import csv
import hashlib
import io
import json
import os
import tempfile
from pathlib import Path

from .adapters.common import name, sequence, web_link
from .config import SOURCES, get_zone, now
from .database import COLUMNS, Event, anki_days, effective, integer, productivity_days, stamp, transaction, valid_day


def source_name(value):
    if value not in SOURCES:
        raise ValueError("Select one of " + ", ".join(SOURCES) + ".")
    return value


def import_count(value):
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    return integer(value)


def parse_file(path, selected):
    path = path.expanduser().resolve(strict=True)
    if not path.is_file() or path.suffix.lower() not in (".csv", ".json"):
        raise ValueError("Choose a regular CSV or JSON file.")
    raw = path.read_bytes()
    data = raw.decode("utf-8-sig")
    events = {}
    if path.suffix.lower() == ".csv":
        rows = list(csv.DictReader(io.StringIO(data)))
    else:
        obj = json.loads(data)
        if isinstance(obj, dict) and "games" in obj:
            if selected not in (None, "chess"):
                raise ValueError("Import the chess snapshot into the Chess source.")
            for game in sequence(obj["games"]):
                provider = game.get("platform") or "chesscom"
                if provider not in ("chesscom", "lichess"):
                    raise ValueError("Unknown chess provider.")
                url = web_link(game.get("url"), {"www.chess.com", "chess.com", "lichess.org"})
                uid = provider + ":" + name(game["id"])
                label = game.get("opponentUsername") or game.get("timeClass") or "Chess game"
                ev = Event(uid, at=stamp(game["endTime"]), title=str(label), url=url, meta={"provider": provider})
                if ("chess", uid) in events and events["chess", uid] != ev:
                    raise ValueError("Two games share an ID but contain different data.")
                events["chess", uid] = ev
            return hashlib.sha256(raw).hexdigest(), events
        if isinstance(obj, dict):
            rows = sequence(obj["activities"])
            selected_default = obj.get("source")
        else:
            rows = sequence(obj)
            selected_default = None
        if selected and selected_default and selected != selected_default:
            raise ValueError("The JSON file names a different source.")
        selected = selected or selected_default
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Each row must describe one activity.")
        src = source_name(row.get("source") or selected)
        if selected and src != selected:
            raise ValueError("The file contains a different source.")
        day = valid_day(row["date"])
        count = import_count(row["count"])
        meta = {}
        if src == "super_productivity" and row.get("task_count") not in (None, ""):
            meta["task_count"] = import_count(row["task_count"])
            if count and not meta["task_count"]:
                raise ValueError("Tracked minutes must belong to at least one task.")
        if src == "anki" and row.get("study_minutes") not in (None, ""):
            meta["study_minutes"] = import_count(row["study_minutes"])
        ev = Event("day:" + day, day=day, count=count, kind="summary", title="Imported daily total", meta=meta)
        if (src, ev.uid) in events and events[src, ev.uid] != ev:
            raise ValueError("The file lists two different totals for the same day.")
        events[src, ev.uid] = ev
    return hashlib.sha256(raw).hexdigest(), events


def import_file(db, cfg, path, selected=None, preview=False):
    digest, records = parse_file(path, selected)
    if not records:
        return {"records": 0, "inserted": 0, "days": 0, "preview": preview}
    zone = get_zone(cfg["timezone"])
    days, sources = set(), set()
    inserted = 0
    with transaction(db):
        for (src, uid), event in records.items():
            row = event.row(zone, cfg["anki-rollover"] if src == "anki" else 0)
            stream = "import:" + src
            sources.add(src)
            days.add((src, row[2]))
            previous = db.execute(f"SELECT {COLUMNS} FROM activity_events WHERE stream=? AND external_id=?",
                                  (stream, uid)).fetchone()
            if previous:
                if tuple(previous) != row:
                    raise ValueError(f"This conflicts with an earlier import for {src} on {row[2]}. The earlier data is available.")
                continue
            inserted += 1
            if not preview:
                db.execute(f"INSERT INTO activity_events(stream,{COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?)",
                           (stream, *row))
        if not preview:
            for src in sources:
                db.execute("INSERT OR IGNORE INTO import_history VALUES (?,?,?,?,?)",
                           (src, digest, path.name, sum(s == src for s, _ in records), now().isoformat()))
    return {"records": len(records), "inserted": inserted, "duplicates": len(records) - inserted,
            "days": len(days), "sources": sorted(sources), "preview": preview}


def export_file(db, dest, fmt, source=None, year=None):
    dest = dest.expanduser().absolute()
    selected = [source_name(source)] if source else SOURCES
    activities = []
    for src in selected:
        if src == "super_productivity":
            totals = productivity_days(db)
            extra_key = "task_count"
        elif src == "anki":
            totals = anki_days(db)
            extra_key = "study_minutes"
        else:
            totals = {day: (count, None) for day, count in effective(db, src).items()}
            extra_key = None
        for day, (count, extra) in sorted(totals.items()):
            if not year or int(day[:4]) == year:
                row = {"source": src, "date": day, "count": count}
                if extra is not None:
                    row[extra_key] = extra
                activities.append(row)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="", dir=dest.parent,
                                     delete=False) as fh:
        tmp = Path(fh.name)
        try:
            if fmt == "csv":
                fields = ["source", "date", "count"]
                for key in ("task_count", "study_minutes"):
                    if any(key in row for row in activities):
                        fields.append(key)
                writer = csv.DictWriter(fh, fieldnames=fields)
                writer.writeheader()
                writer.writerows(activities)
            else:
                fh.write('{"schema_version":1,"activities":')
                json.dump(activities, fh, ensure_ascii=False)
                fh.write(',"events":[')
                first = True
                for r in db.execute("SELECT * FROM activity_events ORDER BY stream,local_date,id"):
                    stream = r["stream"]
                    src = stream.split(":")[1 if stream.startswith("import:") else 0]
                    if src not in selected or year and int(r["local_date"][:4]) != year:
                        continue
                    obj = dict(r)
                    obj["metadata"] = json.loads(obj.pop("metadata_json"))
                    if not first:
                        fh.write(",")
                    json.dump(obj, fh, ensure_ascii=False)
                    first = False
                fh.write("]}\n")
            fh.flush()
            os.fsync(fh.fileno())
            os.link(tmp, dest)  # Publish exclusively; never truncate an existing export.
        finally:
            tmp.unlink(missing_ok=True)
    return {"path": str(dest), "days": len(activities)}
