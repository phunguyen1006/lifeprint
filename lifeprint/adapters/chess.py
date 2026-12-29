import re
from datetime import timedelta
from urllib.parse import urlencode

from ..config import now
from ..database import Event, stamp
from .common import SyncError, name, sequence, web_link

LICHESS = "https://lichess.org"
PUBLIC = "https://api.chess.com/pub/player/"
FINISHED = {"mate", "resign", "stalemate", "timeout", "draw", "outoftime", "cheat",
            "variantEnd", "unknownFinish"}


DRAW = {"agreed", "repetition", "stalemate", "insufficient", "50move", "timevsinsufficient",
        "draw", "threecheckdraw"}
LOSS = {"checkmated", "timeout", "resigned", "lose", "abandoned", "kingofthehill", "threecheck",
        "bughousepartnerlose", "raceLost"}


def scope(cfg):
    provider = cfg["chess-provider"]
    if provider == "both":
        provider = cfg["chess-filter"]
    if provider == "all":
        return f"chess:both:{cfg['chesscom-user']}:{cfg['lichess-user']}"
    user = cfg["chesscom-user" if provider == "chess.com" else "lichess-user"]
    return f"chess:{provider}:{user}" if user else ""


def metadata(provider, speed, rating, result, rated):
    data = {"provider": provider, "speed": speed or ""}
    if type(rating) is int and rating > 0 and rated is not False:
        data["rating"] = rating
    if result:
        data["result"] = result
    return data


def chesscom(cfg, net, history, add):
    user = cfg["chesscom-user"]
    if not user:
        raise SyncError("needs_configuration", "Enter your Chess.com username in Settings.")
    stream = "chess:chess.com:" + user
    old = history(stream)
    if not old.get("player_stats"):
        old = {}
    base = PUBLIC + user + "/games/"
    listing, index_tag = net.conditional_json(base + "archives", old.get("index_tag", {}))
    index = ([base + m for m in old["months"]] if listing is None else sequence(listing["archives"]))
    months = set()
    for url in index:
        if not isinstance(url, str) or not re.fullmatch(re.escape(base) + r"\d{4}/(0[1-9]|1[0-2])", url):
            raise ValueError("Invalid Chess.com archive index.")
        months.add(url[-7:])
    # The preceding UTC month can still be updated while the provider's cache expires.
    mutable_from = (now().replace(day=1) - timedelta(days=1)).strftime("%Y/%m")
    done = set(old.get("closed", []))
    cached = old.get("recent", {})
    recent = {}
    for month in sorted(months):
        if month in done and month < mutable_from:
            continue
        previous = cached.get(month, {})
        result, tag = net.conditional_json(base + month, previous.get("tag", {}))
        games = [] if result is None else sequence(result["games"])
        has_games = previous.get("nonempty", False) if result is None else bool(games)
        for game in games:
            url = web_link(game.get("url"), {"www.chess.com", "chess.com"})
            uid = name(game.get("uuid") or url)
            white = name(game["white"]["username"])
            black = name(game["black"]["username"])
            if user not in {white.lower(), black.lower()}:
                raise ValueError("The game does not belong to this player.")
            player = game["white" if white.lower() == user else "black"]
            raw = player.get("result")
            outcome = ("win" if raw == "win" else "loss" if raw in LOSS else "draw" if raw in DRAW else None)
            add(Event(uid, at=stamp(game["end_time"]), title=f"{white} – {black}", url=url,
                      meta=metadata("Chess.com", game.get("time_class"), player.get("rating"),
                                    outcome, game.get("rated"))))
        if has_games and month < mutable_from:
            done.add(month)
        else:
            recent[month] = {"tag": tag, "nonempty": has_games}
    return stream, {"player_stats": True, "closed": sorted(done), "recent": recent, "months": sorted(months), "index_tag": index_tag}, (
        f"Chess.com · {len(months)} monthly archives")


def _lichess_game(game, add, pending, user):
    uid = name(game["id"])
    if not re.fullmatch(r"[A-Za-z0-9]{8,12}", uid):
        raise ValueError("Invalid Lichess game ID.")
    status = game["status"]
    if status in ("started", "created"):
        pending.add(uid)
        return
    pending.discard(uid)
    if status in ("aborted", "noStart"):
        return
    if status not in FINISHED:
        raise ValueError("Unrecognized Lichess game status.")
    players = game["players"]
    names = []
    for color in ("white", "black"):
        player = players[color]
        names.append((player.get("user") or {}).get("name") or
                     ("Lichess AI" if player.get("aiLevel") else "Anonymous"))
    rating = outcome = None
    for side in ("white", "black"):
        player = players[side]
        account = player.get("user") or {}
        if user not in (str(account.get("id", "")).lower(), str(account.get("name", "")).lower()):
            continue
        rating = player.get("rating")
        winner = game.get("winner")
        if winner in ("white", "black"):
            outcome = "win" if winner == side else "loss"
        elif status in ("stalemate", "draw"):
            outcome = "draw"
    add(Event(uid, at=stamp(game["lastMoveAt"], True), title=" – ".join(names),
              url=LICHESS + "/" + uid, meta=metadata("Lichess", game.get("speed"), rating, outcome, game.get("rated"))))


def lichess(cfg, net, history, add):
    user = cfg["lichess-user"]
    if not user:
        raise SyncError("needs_configuration", "Enter your Lichess username in Settings.")
    stream = "chess:lichess:" + user
    old = history(stream)
    if not old.get("player_stats"):
        old = {**old, "until": 0}
    until = int(now().timestamp() * 1000)
    since = max(0, old.get("until", 0) - 2 * 86400000)
    query = urlencode({"since": since, "until": until, "sort": "dateAsc", "ongoing": "true",
                       "moves": "false", "clocks": "false", "evals": "false", "opening": "false"})
    pending = set(old.get("pending", []))
    for uid in sorted(pending):
        if not re.fullmatch(r"[A-Za-z0-9]{8,12}", uid):
            raise ValueError("Invalid ID for a pending Lichess game.")
        _lichess_game(net.json(LICHESS + "/game/export/" + uid + "?moves=false"), add, pending, user)
    for game in net.ndjson(LICHESS + "/api/games/user/" + user + "?" + query):
        _lichess_game(game, add, pending, user)
    return stream, {"player_stats": True, "until": until, "pending": sorted(pending)}, f"Lichess · {len(pending)} games in progress"
