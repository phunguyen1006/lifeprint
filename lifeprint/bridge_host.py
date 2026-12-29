"""One bounded Chrome Native Messaging request per process. No listening port."""
import contextlib
import json
import os
import sqlite3
import struct
import sys
import uuid
from datetime import timedelta, timezone

from .config import Paths, get_zone, now, read_config
from .database import connect
from .inputs import decode_json
from .languages import save, validate

ORIGIN = "chrome-extension://fepogmdejphajjmikppglabjgioiolki/"
MAX_BYTES = 256 * 1024
LENGTH = struct.Struct("=I")
EASTERNMOST_ZONE = timezone(timedelta(hours=14))


def receive(stream):
    prefix = stream.read(LENGTH.size)
    if len(prefix) != LENGTH.size:
        raise ValueError
    size, = LENGTH.unpack(prefix)
    if not 0 < size <= MAX_BYTES:
        raise ValueError
    data = stream.read(size)
    if len(data) != size:
        raise ValueError
    return decode_json(data)


def process(paths, request):
    if not isinstance(request, dict) or request.keys() != {"v", "session_id", "records"}:
        raise ValueError
    session, records = request["session_id"], request["records"]
    if (request["v"] != 1 or not isinstance(session, str) or uuid.UUID(session).version != 4
            or not isinstance(records, list) or len(records) > 32):
        raise ValueError
    if not paths.db.is_file() or not paths.settings.is_file():
        return {"error": "unavailable"}
    cfg = read_config(paths)
    if not cfg["enabled"]:
        return {"error": "paused"}
    moment = now()
    today = moment.astimezone(get_zone(cfg["timezone"])).date().isoformat()
    # A browser can already be on another calendar day. Keep its study date
    # intact, but never write it before Lifeprint reaches that day.
    latest = moment.astimezone(EASTERNMOST_ZONE).date().isoformat()
    accepted, rejected, retry = [], [], []
    waiting = set()
    for i, item in enumerate(records):
        try:
            row = validate(item, latest)
        except (KeyError, ValueError, TypeError, OverflowError):
            rejected.append(i)
            continue
        stream, key, day, _ = row
        # A later correction for the same attempt must not overtake it.
        if day > today or (stream, key) in waiting:
            retry.append(i)
            waiting.add((stream, key))
        else:
            accepted.append(row)
    changed = 0
    if accepted:
        with contextlib.closing(connect(paths.db)) as db:
            changed = save(db, accepted)
        if changed:
            from .service import enqueue
            enqueue(paths, "snapshot")
    return {"session_id": session, "accepted": len(accepted), "rejected": rejected,
            "retry": retry, "changed": changed}


def main():
    os.umask(0o077)
    if sys.argv[1:] != [ORIGIN]:
        return 1
    try:
        response = process(Paths.current(), receive(sys.stdin.buffer))
    except (ValueError, TypeError, KeyError, OSError, sqlite3.Error):
        response = {"error": "unavailable"}
    raw = json.dumps(response).encode()
    sys.stdout.buffer.write(LENGTH.pack(len(raw)) + raw)
    return 0


if __name__ == "__main__":
    sys.exit(main())
