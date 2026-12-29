"""Language practice from the local Chrome bridge. Keep unlike units in separate streams."""
import json
import re

from .database import COLUMNS, UPSERT, Event, transaction, valid_day

STREAMS = ("bridge:study4", "bridge:metroielts")
SKILLS = ("Listening", "Reading", "Writing", "Speaking")
STREAM_FILTER = "stream IN (" + ",".join("?" for _ in STREAMS) + ")"


def check(condition):
    if not condition:
        raise ValueError("Invalid language record.")


def number(n, maximum, minimum=0):
    check(type(n) is int and minimum <= n <= maximum)


def label(value, limit=120):
    check(isinstance(value, str) and 0 < len(value) <= limit and value.isprintable())
    return value


def band(value):
    check(type(value) in (int, float) and 0 <= value <= 9 and value * 2 == int(value * 2))


def score(data):
    number(data["total"], 1000, 1)
    number(data["correct"], data["total"])


def test_details(data):
    number(data["wrong"], data["total"])
    number(data["skipped"], data["total"])
    check(data["correct"] + data["wrong"] + data["skipped"] == data["total"])
    sections = data.get("sections", [])
    check(isinstance(sections, list) and len(sections) <= 48)
    for part in sections:
        check(isinstance(part, dict) and set(part) == {"name", "correct", "wrong", "skipped"})
        label(part["name"])
        for key in ("correct", "wrong", "skipped"):
            number(part[key], data["total"])


def validate(item, latest):
    check(isinstance(item, dict))
    source, key, day, kind = (item[k] for k in ("source", "id", "day", "kind"))
    label(key, 80)
    check("2000-01-01" <= valid_day(day) <= latest)
    data = {k: v for k, v in item.items() if k not in ("source", "id", "day", "kind")}
    if kind == "day":
        check(key == "day:" + day)
        if "streak" in data:
            number(data["streak"], 100000)
    if source == "study4":
        check(kind == "test" and re.fullmatch(r"[1-9][0-9]{0,19}", key))
        check(data.keys() <= {"test", "skill", "duration", "correct", "total", "wrong",
                              "skipped", "sections", "observed"})
        check(re.match(r"HSK\s*[1-9]\b", label(data["test"]), re.I))
        check(data["skill"] in (*SKILLS, "Full test", "Practice"))
        score(data)
        number(data["duration"], 86400)
        if "observed" in data:
            check(data["observed"] is True)
        if data.keys() & {"wrong", "skipped", "sections"}:
            test_details(data)
    elif source == "metroielts":
        if kind == "day":
            check(data.keys() <= {"minutes", "goal", "streak", "target"})
            number(data["minutes"], 1440)
            number(data["goal"], 1440)
            if "target" in data:
                band(data["target"])
        else:
            check(kind == "test" and re.fullmatch(r"test:[a-f0-9]{64}", key))
            check(data["skill"] in SKILLS)
            if "estimatedYear" in data:
                check(data["estimatedYear"] is True)
            if "band" in data:
                check(data.keys() <= {"skill", "band", "estimatedYear"})
                band(data["band"])
            else:
                check(data.keys() <= {"skill", "correct", "total", "estimatedYear"})
                score(data)
    else:
        raise ValueError("Unknown learning source.")
    return "bridge:" + source, key, day, {"kind": kind, **data}


def _merge(stream, old_day, previous, day, data):
    """Apply one validated capture in observation order, online or on replay."""
    if data["kind"] == "day":
        # Metro minutes are cumulative. A stale tab can still show a lower count.
        return day, {**previous, **data, "minutes": max(previous.get("minutes", 0), data["minutes"])}

    if stream == "bridge:metroielts":
        # A complete score is either a band or a fraction, never both.
        merged = data.copy()
        if not previous.get("estimatedYear"):
            merged.pop("estimatedYear", None)
        return day, merged

    if data.get("observed"):
        day = old_day
    # Keep details across matching summaries only. A corrected score or split
    # invalidates the previous wrong/skipped counts and section breakdown.
    if any(k in data and data[k] != previous.get(k) for k in ("correct", "total", "wrong", "skipped")):
        merged = data.copy()
    else:
        merged = {**previous, **data}
    if not (previous.get("observed") and data.get("observed")):
        merged.pop("observed", None)
    return day, merged


def save(db, rows):
    """Fold captures per ID before writing so replaying a batch is a no-op."""
    changed = 0
    results = {}
    with transaction(db):
        for stream, key, day, data in rows:
            identity = stream, key
            previous = results.get(identity)
            if previous is None:
                old = db.execute("""SELECT local_date,metadata_json FROM activity_events
                                    WHERE stream=? AND external_id=?""", identity).fetchone()
                if old:
                    previous = old["local_date"], json.loads(old["metadata_json"])
            results[identity] = _merge(stream, *previous, day, data) if previous else (day, data)

        for (stream, key), (day, data) in results.items():
            daily = data["kind"] == "day"
            event = Event(key, day=day, count=0 if daily else 1, kind="summary" if daily else "event",
                          title=data.get("test") or data.get("skill") or data["kind"], meta=data)
            changed += db.execute(f"INSERT INTO activity_events(stream,{COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?)"
                                  + UPSERT, (stream, *event.row(None, 0))).rowcount
    return changed


def daily_practice(db, today):
    """Only completed attempts. Daily minutes and streaks are overlapping summaries."""
    result = {}
    for stream in STREAMS:
        name = stream.split(":")[1]
        result[name] = dict(db.execute(
            """SELECT date,count FROM daily_counts
               WHERE stream=? AND kind='event' AND date<=? AND count>0 ORDER BY date""",
            (stream, today)))
    return result


def report(db, window, demo):
    if demo:
        return [
            {"source": "study4", "id": "101", "day": window.end.isoformat(), "kind": "test",
             "test": "HSK 3 Practice test 2", "skill": "Reading", "correct": 24, "total": 30,
             "wrong": 5, "skipped": 1, "duration": 1411,
             "sections": [{"name": "Match sentences", "correct": 8, "wrong": 2, "skipped": 0}]},
            {"source": "metroielts", "id": "test:demo", "day": window.end.isoformat(),
             "kind": "test", "skill": "Speaking", "band": 7.0},
            {"source": "metroielts", "id": "day:demo", "day": window.end.isoformat(),
             "kind": "day", "minutes": 23, "goal": 45},
        ]
    rows = db.execute("SELECT stream,external_id,local_date,metadata_json FROM activity_events WHERE " + STREAM_FILTER +
                      " AND local_date BETWEEN ? AND ? ORDER BY local_date DESC, id DESC",
                      (*STREAMS, window.start.isoformat(), window.end.isoformat()))
    return [{"source": r[0].split(":")[1], "id": r[1], "day": r[2], **json.loads(r[3])} for r in rows]
