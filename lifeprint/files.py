import csv
import hashlib
import json
import os
import tempfile
from pathlib import Path

from .adapters.common import name, sequence, web_link
from .config import SOURCES, get_zone, now
from .database import COLUMNS, Event, anki_days, effective, effective_event_rows, integer, productivity_days, stamp, transaction, valid_day
from .inputs import check_size, decode_json, open_input, read_input

MAX_IMPORT_BYTES = 64 * 1024 * 1024
MAX_CSV_LINE_BYTES = 1024 * 1024
MAX_IMPORT_ROWS = 250_000


def source_name(value):
    if value not in SOURCES:
        raise ValueError("Select one of " + ", ".join(SOURCES) + ".")
    return value


def import_count(value):
    if isinstance(value, str) and value.isascii() and value.isdigit():
        value = int(value)
    return integer(value)


def csv_lines(stream, digest):
    size = 0
    while True:
        raw = stream.readline(min(MAX_CSV_LINE_BYTES, MAX_IMPORT_BYTES - size) + 1)
        if not raw:
            return
        if len(raw) > MAX_CSV_LINE_BYTES:
            raise ValueError("A CSV line exceeds the 1 MiB limit.")
        encoding = "utf-8-sig" if size == 0 else "utf-8"
        size += len(raw)
        check_size(size, MAX_IMPORT_BYTES)
        digest.update(raw)
        yield raw.decode(encoding)


def bounded_rows(rows):
    for index, row in enumerate(rows, 1):
        if index > MAX_IMPORT_ROWS:
            raise ValueError(f"An import may contain up to {MAX_IMPORT_ROWS:,} records.")
        yield row


def parse_file(path, selected):
    path = path.expanduser().resolve(strict=True)
    if path.suffix.lower() == ".csv":
        digest = hashlib.sha256()
        with open_input(path) as stream:
            before = os.fstat(stream.fileno())
            check_size(before.st_size, MAX_IMPORT_BYTES)
            try:
                events = daily_records(csv.DictReader(csv_lines(stream, digest)), selected)
            except csv.Error as exc:
                raise ValueError("Invalid CSV input: " + str(exc)) from None
            if os.fstat(stream.fileno()).st_ctime_ns != before.st_ctime_ns:
                raise ValueError("The CSV file changed during import. Try again.")
        return digest.hexdigest(), events
    if path.suffix.lower() == ".json":
        raw = read_input(path, MAX_IMPORT_BYTES)
        obj = decode_json(raw)
        if isinstance(obj, dict) and "games" in obj:
            if selected not in (None, "chess"):
                raise ValueError("Import the chess snapshot into the Chess source.")
            events = {}
            for game in bounded_rows(sequence(obj["games"])):
                if not isinstance(game, dict):
                    raise ValueError("Each game must describe one chess match.")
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
        return hashlib.sha256(raw).hexdigest(), daily_records(rows, selected)
    raise ValueError("Choose a regular CSV or JSON file.")


def daily_records(rows, selected):
    events = {}
    for row in bounded_rows(rows):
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
    return events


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


def export_file(db, dest, fmt, source=None, year=None, *, all_history=False):
    if all_history and fmt != "json":
        raise ValueError("Full event history is available with JSON export.")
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
                start = f"{year:04d}-01-01" if year else "0001-01-01"
                end = f"{year:04d}-12-31" if year else "9999-12-31"
                for r in export_events(db, selected, start, end, all_history):
                    obj = dict(r)
                    obj["metadata"] = json.loads(obj.pop("metadata_json"))
                    if not first:
                        fh.write(",")
                    json.dump(obj, fh, ensure_ascii=False)
                    first = False
                fh.write("]}\n")
            fh.flush()
            os.fsync(fh.fileno())
            os.fchmod(fh.fileno(), 0o600)
            os.link(tmp, dest)  # Publish exclusively; never truncate an existing export.
        finally:
            tmp.unlink(missing_ok=True)
    return {"path": str(dest), "days": len(activities)}


def export_events(db, selected, start, end, all_history):
    for src in selected:
        if all_history:
            yield from db.execute(
                """SELECT * FROM activity_events WHERE (stream=? OR stream GLOB ?)
                   AND local_date BETWEEN ? AND ? ORDER BY stream,local_date,id""",
                ("import:" + src, src + ":*", start, end),
            )
        else:
            yield from effective_event_rows(db, src, start, end)
