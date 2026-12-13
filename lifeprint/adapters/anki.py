import json
import shutil

from ..config import now
from ..database import Event, integer, stamp, valid_day
from .common import SyncError, name, sequence, signature
from .anki_auth import AnkiCredentials

ACTIONS = ("version", "deckNames", "getNumCardsReviewedToday", "getNumCardsReviewedByDay",
           "cardReviews", "getLatestReviewID", "getActiveProfile")


class Unsupported(Exception):
    pass


def rpc_reviews(request, url, deck, after, all_types, add):
    # Recent AnkiConnect exposes a paginated, read-only protocol. An absent
    # selector reads all reviews, including history outside currently named decks.
    endpoint = url + "/api/v1"
    params = {"limit": 1000, "includeManual": all_types}
    if deck:
        params.update(deck={"name": deck}, membership="home")
    if after:
        params["afterId"] = str(after)
    seen = set()
    while True:
        payload = {"jsonrpc": "2.0", "method": "reviews.list", "id": 1, "params": params}
        try:
            reply = request(endpoint, payload, 45)
        except SyncError as exc:
            if exc.http_status in (400, 404, 405, 415) and not seen:
                raise Unsupported("JSON-RPC") from None
            raise
        except json.JSONDecodeError:
            if not seen:
                raise Unsupported("JSON-RPC") from None
            raise
        if not isinstance(reply, dict) or reply.get("jsonrpc") != "2.0":
            if not seen:
                raise Unsupported("JSON-RPC")
            raise ValueError("Invalid JSON-RPC response.")
        if "error" in reply:
            if not seen and reply["error"].get("code") == -32601:
                raise Unsupported("reviews.list")
            raise SyncError("error", "AnkiConnect could not finish loading a page of review history.")
        result = reply["result"]
        for row in sequence(result["items"]):
            rid, card = integer(int(row["id"]), 1), integer(int(row["cardId"]), 1)
            after = max(after, rid)
            if all_types or row["rating"] in ("again", "hard", "good", "easy") and row["kind"] not in ("manual", "rescheduled"):
                title = deck or ("Review · " + str(row["rating"] or row["kind"]))
                add(Event(str(rid), at=stamp(rid, True), title=title,
                          meta={"deck": deck, "card_id": card, "review_type": row["kind"],
                                "rating": row["rating"], "elapsed_ms": integer(row["elapsedMs"])}))
        cursor = result["nextCursor"]
        if cursor is None:
            return after
        cursor = name(cursor)
        if cursor in seen:
            raise ValueError("AnkiConnect returned a repeated page cursor.")
        seen.add(cursor)
        params["cursor"] = cursor


def anki(cfg, net, history, add, *, deck_filters=()):
    url = f"http://127.0.0.1:{cfg['anki-port']}"
    key = None

    def require_key():
        nonlocal key
        if key is not None or not shutil.which("secret-tool"):
            raise SyncError("authentication_required", "Check the AnkiConnect key stored in Secret Service.")
        key = AnkiCredentials()

    def request(endpoint, payload, timeout):
        try:
            return net.json(endpoint, data=payload, timeout=timeout, local_key=key)
        except SyncError as exc:
            if exc.status != "authentication_required" or key is not None:
                raise
        require_key()
        return net.json(endpoint, data=payload, timeout=timeout, local_key=key)

    def action(method, **params):
        req = {"action": method, "version": 6, "params": params}
        for _ in range(2):
            response = request(url, req, 45 if method == "cardReviews" else 10)
            if "error" not in response or "result" not in response:
                raise ValueError("The AnkiConnect response is missing a field.")
            err = response["error"]
            if err is None:
                return response["result"]
            msg = str(err).lower()
            if "unsupported" in msg or "unknown action" in msg:
                raise Unsupported(method)
            if any(word in msg for word in ("key", "permission", "unauthorized", "authentication")):
                require_key()
                continue
            raise SyncError("error", "AnkiConnect could not run " + method + ".")
        raise SyncError("authentication_required", "Check the AnkiConnect key.")

    if integer(action("version")) < 6:
        raise SyncError("needs_configuration", "Lifeprint requires AnkiConnect with API v6 support.")
    supported = None
    try:
        info = action("apiReflect", scopes=["actions"], actions=list(ACTIONS))
        supported = set(sequence(info["actions"]))
    except Unsupported:
        pass
    profile = "default"
    verify_profile = False
    if supported is None or "getActiveProfile" in supported:
        try:
            profile = name(action("getActiveProfile"))
            verify_profile = True
        except Unsupported:
            pass
    decks = sorted({name(d) for d in sequence(action("deckNames"))})
    wanted = sorted({d.strip() for d in cfg["anki-decks"].splitlines() if d.strip()})
    if set(wanted) - set(decks):
        raise SyncError("needs_configuration", "A selected deck is missing in Anki.")
    chosen = [d for d in decks if not wanted or any(d == w or d.startswith(w + "::") for w in wanted)]
    stream = "anki:" + signature(profile, wanted, cfg["anki-all-types"])
    old = history(stream)
    full_at = int(now().timestamp())
    if old.get("rules") == 3 and 0 <= full_at - old.get("full_at", 0) < 7 * 86400:
        full_at = old["full_at"]
    else:
        # A review from another device may arrive with an ID below the cursor.
        old = {k: v for k, v in old.items() if k not in ("rpc-cursors", "decks")}

    def finish(cursor, note):
        if verify_profile and action("getActiveProfile") != profile:
            raise SyncError("disconnected", "The Anki profile changed during sync. Lifeprint will retry.")
        return stream, {**cursor, "rules": 3, "full_at": full_at}, note

    if old.get("mode") not in ("legacy", "summary"):
        cursors = dict(old.get("rpc-cursors", {}))
        complete = verify_profile and not wanted and not cursors
        try:
            # Keep the complete all-deck stream and enrich only selected reviews.
            # Stage upserts by review ID, so a subdeck can never inflate the total.
            selected = [d for d in chosen if any(d.casefold() == q or d.casefold().startswith(q+"::")
                                                for q in deck_filters)]
            requested = chosen if wanted else ["", *selected]
            cursors = {d:c for d,c in cursors.items() if d in requested}
            for deck in requested:
                cursors[deck] = rpc_reviews(request, url, deck, cursors.get(deck, 0), cfg["anki-all-types"], add)
            return finish({"mode": "rpc", "rpc-cursors": cursors, "complete": complete}, f"Review log · {len(chosen)} decks")
        except Unsupported:
            pass  # Older endpoints advertise only the legacy read actions.
    cursors = dict(old.get("decks", {}))
    use_latest = supported is None or "getLatestReviewID" in supported
    try:
        if supported is not None and "cardReviews" not in supported:
            raise Unsupported("cardReviews")
        for deck in chosen:
            start = cursors.get(deck, 0)
            if use_latest:
                try:
                    latest = action("getLatestReviewID", deck=deck)
                    if latest is None or integer(latest) == start:
                        continue
                except Unsupported:
                    use_latest = False
            rows = sequence(action("cardReviews", deck=deck, startID=start))
            for row in rows:
                if not isinstance(row, list) or len(row) != 9:
                    raise ValueError("Invalid Anki review record.")
                rid, card = integer(row[0], 1), integer(row[1], 1)
                button, elapsed_ms, kind = integer(row[3]), integer(row[7]), integer(row[8])
                start = max(start, rid)
                if cfg["anki-all-types"] or (button in (1, 2, 3, 4) and kind in (0, 1, 2, 3)):
                    add(Event(str(rid), at=stamp(rid, True), title=deck,
                              meta={"deck": deck, "card_id": card, "review_type": kind,
                                    "ease": button, "elapsed_ms": elapsed_ms}))
            cursors[deck] = start
    except Unsupported:
        if wanted or not cfg["anki-all-types"] or supported is not None and "getNumCardsReviewedByDay" not in supported:
            raise SyncError("needs_configuration", "This filter requires the AnkiConnect cardReviews action.") from None
        try:
            days = sequence(action("getNumCardsReviewedByDay"))
        except Unsupported:
            raise SyncError("needs_configuration", "This version of AnkiConnect has no supported review history action.") from None
        dates = []
        for day, count in days:
            dates.append(valid_day(day))
            add(Event("day:" + day, day=day, count=integer(count), kind="summary", title="Anki daily total"))
        span = f"{min(dates)} → {max(dates)}" if dates else "no days yet"
        return finish({"mode": "summary"}, f"Daily totals from Anki ({span}), using Anki's dates.")
    return finish({"mode": "legacy", "decks": cursors}, f"Review history · {len(chosen)} decks")
