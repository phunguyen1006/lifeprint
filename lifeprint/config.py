import contextlib
import fcntl
import json
import logging
import os
import re
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .inputs import decode_json, read_input

CORE = ("chess", "anki", "github", "journal", "readest", "super_productivity")
SOURCES = (*CORE, "activitywatch", "local_git")
ALL_SOURCES = ("sp_tasks", *SOURCES, "gcal")
VALID_THEMES = (
    "dark",
    "light",
    "seamless_dark",
    "seamless_light",
    "mono",
    "bw_minimal",
    "bw_noir",
    "cartoon",
    "sketch",
    "angular",
    "brutalist",
    "retro_arcade",
    "riso",
    "clay",
)
LIGHT_THEMES = frozenset({
    "light",
    "seamless_light",
    "bw_minimal",
    "cartoon",
    "sketch",
    "brutalist",
    "riso",
    "clay",
})
THEME_CUSTOM_PALETTES = {
    "seamless_dark": ((0.0, 0.0, 0.0), (0.055, 0.055, 0.059), (0.149, 0.153, 0.165), (0.929, 0.937, 0.949), (0.482, 0.655, 0.882)),
    "seamless_light": ((1.0, 1.0, 1.0), (0.953, 0.957, 0.965), (0.867, 0.875, 0.894), (0.078, 0.086, 0.102), (0.145, 0.388, 0.922)),
    "bw_minimal": ((1.0, 1.0, 1.0), (1.0, 1.0, 1.0), (0.039, 0.039, 0.039), (0.039, 0.039, 0.039), (0.039, 0.039, 0.039)),
    "bw_noir": ((0.039, 0.039, 0.039), (0.039, 0.039, 0.039), (0.980, 0.980, 0.980), (0.980, 0.980, 0.980), (0.980, 0.980, 0.980)),
    "cartoon": ((1.0, 0.988, 0.941), (1.0, 0.965, 0.839), (0.102, 0.086, 0.208), (0.102, 0.086, 0.208), (1.0, 0.353, 0.373)),
    "sketch": ((0.969, 0.945, 0.890), (0.937, 0.902, 0.824), (0.169, 0.149, 0.137), (0.137, 0.125, 0.118), (0.784, 0.353, 0.196)),
    "angular": ((0.039, 0.055, 0.082), (0.067, 0.094, 0.141), (0.149, 0.263, 0.369), (0.886, 0.945, 1.0), (0.133, 0.827, 0.933)),
    "brutalist": ((0.957, 0.945, 0.918), (1.0, 1.0, 1.0), (0.067, 0.067, 0.067), (0.067, 0.067, 0.067), (0.145, 0.388, 0.922)),
    "retro_arcade": ((0.031, 0.039, 0.086), (0.067, 0.082, 0.180), (0.224, 0.267, 0.502), (0.949, 0.961, 1.0), (0.290, 0.871, 0.502)),
    "riso": ((0.980, 0.961, 0.910), (0.953, 0.922, 0.855), (0.114, 0.208, 0.569), (0.114, 0.208, 0.569), (0.910, 0.247, 0.498)),
    "clay": ((0.933, 0.949, 0.976), (0.973, 0.980, 0.992), (0.816, 0.855, 0.925), (0.145, 0.192, 0.298), (0.424, 0.478, 0.949)),
}


def is_light_theme(theme_name="dark"):
    return str(theme_name or "dark") in LIGHT_THEMES


def theme_bg_rgb(theme_name="dark"):
    name = str(theme_name or "dark")
    if name in THEME_CUSTOM_PALETTES:
        return THEME_CUSTOM_PALETTES[name][0]
    return (1.0, 1.0, 1.0) if is_light_theme(name) else (0.039, 0.039, 0.039)
DEFAULTS = {
    "enabled": True, "auto-sync": True, "timezone": "", "chess-provider": "chess.com", "chess-filter": "all",
    "chesscom-user": "", "lichess-user": "", "anki-decks": "", "anki-rollover": 4,
    "anki-all-types": True, "anki-port": 8765, "github-user": "",
    "journal-vault": "", "interval-journal": 60,
    "readest-path": "", "interval-readest": 60,
    "super-productivity-path": "", "interval-super_productivity": 60,
    "sp-api-url": "http://127.0.0.1:3876", "sp-api-token": "",
    "activitywatch-path": "", "interval-activitywatch": 60,
    "local-git-enabled": True, "local-repos": "", "local-email": "", "interval-chess": 900, "interval-anki": 60,
    "interval-github": 1800, "interval-local_git": 300, "interval-gcal": 300, "gcal-enabled": True, "retry-max": 21600,
}
for src in SOURCES:
    DEFAULTS["thresholds-" + src] = ""


@dataclass(frozen=True)
class Paths:
    data: Path
    config: Path
    cache: Path

    @classmethod
    def current(cls):
        home = Path.home()
        def xdg(key, fallback):
            value = Path(os.environ.get(key) or home / fallback)
            return (value if value.is_absolute() else home / fallback) / "lifeprint"
        return cls(xdg("XDG_DATA_HOME", ".local/share"), xdg("XDG_CONFIG_HOME", ".config"),
                   xdg("XDG_CACHE_HOME", ".cache"))

    @property
    def settings(self):
        return self.config / "config.json"

    @property
    def db(self):
        return self.data / "lifeprint.sqlite3"

    @property
    def requests(self):
        return self.cache / "requests"

    def init(self):
        for path in (self.data, self.config, self.cache, self.requests):
            path.mkdir(mode=0o700, parents=True, exist_ok=True)


def now():
    return datetime.now(timezone.utc)


def _zone_candidates(localtime):
    yield os.getenv("TZ", "").removeprefix(":")
    if localtime.exists():
        yield str(localtime.resolve()).partition("/zoneinfo/")[2]
    with contextlib.suppress(OSError):
        yield Path("/etc/timezone").read_text().strip()


def get_zone(name=""):
    if name:
        return ZoneInfo(name)
    localtime = Path("/etc/localtime")
    for key in filter(None, _zone_candidates(localtime)):
        try:
            return ZoneInfo(key)
        except (ValueError, ZoneInfoNotFoundError):
            continue
    with localtime.open("rb") as fh:
        return ZoneInfo.from_file(fh, key="localtime")


def thresholds(value):
    if not value.strip():
        return None
    try:
        seq = [int(i.strip()) for i in value.split(",")]
        if len(seq) == 3 and seq == sorted(set(seq)) and seq[0] > 0:
            return seq
    except ValueError:
        pass
    raise ValueError("Enter three increasing positive integers, for example 2,5,10.")


def validate(cfg):
    if not isinstance(cfg, dict) or cfg.keys() - DEFAULTS.keys():
        raise ValueError("The configuration contains an invalid key.")
    cfg = {**DEFAULTS, **cfg}
    for k, default in DEFAULTS.items():
        if type(cfg[k]) is not type(default) or isinstance(default, str) and len(cfg[k]) > 8192:
            raise ValueError("Invalid value for " + k)
    if cfg["chess-provider"] not in ("chess.com", "lichess", "both"):
        raise ValueError("Choose a chess provider.")
    if cfg["chess-filter"] not in ("all", "chess.com", "lichess"):
        raise ValueError("Choose All, Chess.com or Lichess.")
    for path_key, label in (("journal-vault", "Obsidian vault"), ("readest-path", "Readest statistics path"),
                            ("super-productivity-path", "Super Productivity backup path"),
                            ("activitywatch-path", "ActivityWatch database")):
        raw_path = cfg[path_key].strip()
        if raw_path.startswith("file:"):
            uri = urlsplit(raw_path)
            if uri.netloc not in ("", "localhost"):
                raise ValueError(f"Select a {label} on this computer.")
            raw_path = unquote(uri.path)
        if raw_path:
            expanded = Path(raw_path).expanduser()
            if not expanded.is_absolute() or "\0" in raw_path:
                raise ValueError(f"Use the full path to the {label}.")
            cfg[path_key] = str(expanded)
        else:
            cfg[path_key] = ""
    for repo_line in cfg["local-repos"].splitlines():
        raw_repo = repo_line.strip()
        if raw_repo and ("\0" in raw_repo or not Path(raw_repo).expanduser().is_absolute()):
            raise ValueError("Use the full path to each local Git repository.")
    for key in ("chesscom-user", "lichess-user", "github-user"):
        cfg[key] = cfg[key].strip().lower()
        if cfg[key] and not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", cfg[key]):
            raise ValueError("Invalid username for " + key)
    try:
        get_zone(cfg["timezone"])
    except (ValueError, FileNotFoundError, ZoneInfoNotFoundError) as err:
        raise ValueError("Invalid IANA time zone.") from err
    for k, low, high in (("anki-rollover", 0, 23), ("anki-port", 1, 65535),
                         ("retry-max", 60, 86400), ("interval-gcal", 30, 86400),
                         *(("interval-" + s, 30, 86400) for s in SOURCES)):
        if not low <= cfg[k] <= high:
            raise ValueError(f"{k} must be between {low} and {high}.")
    for s in SOURCES:
        thresholds(cfg["thresholds-" + s])
    raw_sp_url = cfg["sp-api-url"].strip()
    if raw_sp_url:
        sp_u = urlsplit(raw_sp_url)
        if (sp_u.scheme.lower() != "http" or (sp_u.hostname or "").lower() not in ("127.0.0.1", "localhost")
                or sp_u.username is not None or not sp_u.port or sp_u.path not in ("", "/") or sp_u.query or sp_u.fragment
                or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in raw_sp_url)):
            raise ValueError("Use a local http://127.0.0.1:<port> URL for Super Productivity.")
        cfg["sp-api-url"] = f"http://{sp_u.hostname}:{sp_u.port}"
    else:
        cfg["sp-api-url"] = "http://127.0.0.1:3876"
    raw_token = cfg["sp-api-token"].strip()
    if any(ord(c) < 32 or ord(c) == 127 for c in raw_token):
        raise ValueError("Invalid characters in Super Productivity Access Token.")
    cfg["sp-api-token"] = raw_token
    return cfg


def desklet_settings(paths, *, default_demo=False):
    """Return raw Cinnamon settings and a fail-closed demo flag for writes."""
    spices = paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
    try:
        raw = decode_json(read_input(spices, 4 * 1024 * 1024))
    except FileNotFoundError:
        return {}, default_demo
    except (OSError, ValueError):
        return {}, True
    if not isinstance(raw, dict):
        return {}, True
    if "demo" not in raw:
        return raw, default_demo
    entry = raw["demo"]
    return raw, not isinstance(entry, dict) or entry.get("value") is not False


def read_config(paths, recover=False):
    try:
        return validate(decode_json(read_input(paths.settings, 1024 * 1024)))
    except FileNotFoundError:
        return dict(DEFAULTS)
    except (OSError, ValueError):
        if not recover:
            raise
        logging.warning("Invalid JSON configuration. Using the last valid settings.")
        saved = paths.config / "last-valid.json"
        try:
            return validate(decode_json(read_input(saved, 1024 * 1024)))
        except (FileNotFoundError, OSError, ValueError):
            return {**DEFAULTS, "auto-sync": False}


@contextlib.contextmanager
def file_lock(path, nonblock=False):
    with path.open("a", encoding="utf-8") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX | (fcntl.LOCK_NB if nonblock else 0))
        yield


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix="." + path.name + "-",
                                     delete=False) as tmp:
        temp_path = Path(tmp.name)
        try:
            tmp.write(content)
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.close()
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)


def write_json(path, obj):
    atomic(path, (json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
                  + "\n").encode())


def enqueue(paths, src):
    import uuid
    if src not in (*ALL_SOURCES, "all", "snapshot"):
        raise ValueError("Invalid source.")
    write_json(paths.requests / (uuid.uuid4().hex + ".json"), {"source": src})


def restore_cinnamon_chess(paths, cfg):
    keys = ("chess-provider", "chesscom-user", "lichess-user")
    if any(cfg[key] != DEFAULTS[key] for key in keys):
        return cfg
    desktop = paths.config.parent / "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"
    try:
        if paths.settings.is_file() and desktop.stat().st_mtime_ns <= paths.settings.stat().st_mtime_ns:
            return cfg
        saved = decode_json(read_input(desktop, 4 * 1024 * 1024))
        if not isinstance(saved, dict):
            return cfg
        return validate({**cfg, **{key: saved.get(key, {}).get("value", cfg[key]) for key in keys}})
    except (OSError, ValueError, AttributeError):
        return cfg


def configure(paths, updates, *, restore_chess=False):
    if "sp-api-token" in updates:
        raise ValueError("Store the Super Productivity token in Secret Service.")
    with file_lock(paths.config / "config.lock"):
        cfg = validate({**read_config(paths, recover=True), **updates})
        if restore_chess:
            cfg = restore_cinnamon_chess(paths, cfg)
        saved = {key: value for key, value in cfg.items() if key != "sp-api-token" or value}
        write_json(paths.settings, saved)
        write_json(paths.config / "last-valid.json", saved)
        return cfg
