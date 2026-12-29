"""Read Journal Insights' Daily folder and keep only writing activity counts."""

import errno
import os
import re
import stat
from contextlib import contextmanager
from datetime import date
from pathlib import Path

from ..config import get_zone, now
from ..database import Event, cursor_for
from ..inputs import decode_json, open_input, read_stream
from .common import SyncError, signature


# Journal Insights 0.8 computes the visible text first, then counts Unicode
# letters/numbers joined by apostrophes or hyphens as a single word.
FRONTMATTER = re.compile(r"^\ufeff?---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)")
WORD = re.compile(r"[^\W_]+(?:['’\-][^\W_]+)*")
ISO_PREFIX = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:\b|[-_])", re.ASCII)
MONTHS = ("January", "February", "March", "April", "May", "June", "July", "August", "September",
          "October", "November", "December")
MONTH_NUMBERS = {name.casefold(): n for n, name in enumerate(MONTHS, 1)}
HUMAN_DATE = re.compile(r"\b(" + "|".join(MONTHS) + r")\s+(\d{1,2}),?\s+(\d{4})\b", re.I)
DRAFT = re.compile(r"(?:B\?n nh\?p tr\?ng|Bản nháp trống)", re.I)
CLEANUP = tuple(re.compile(pattern, flags) for pattern, flags in (
    (r"^[ \t]*(?:>[ \t]*)?(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*(?:>[ \t]*)?\1[ \t]*$", re.M),
    (r"<%[\s\S]*?%>|<p\s+hidden[^>]*>[\s\S]*?</p>", re.I),
    (r"!\[\[[^\]]+\]\]|!\[[^\]]*\]\([^)]*\)", 0),
    (r"^\s*>\s*\[!\s*journal\][^\n]*$", re.I | re.M),
    (r"^\s*\[\[A secret garden within the garden\.\]\]\s*$", re.I | re.M),
    (r"^\s*\x60?BUTTON\[[^\]]*\]\x60?\s*$", re.I | re.M),
    (r"^\s*\[\[[^\]]*\|\s*\]\]\s*$", re.M),
    (r"^\s*#{1,6}\s*[^\n]*\b(?:Pictures|Quick Notes|Q&A|PicturesEnd)\b[^\n]*$", re.I | re.M),
    (r"^\s*#{1,6}\s*(?:Nhật ký|Điểm nhấn|Điều cần điều chỉnh)\s*$", re.I | re.M),
    (r"^\s*#\s*[^\n]*(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s*(?:"
     + "|".join(MONTHS) + r")\s+\d{1,2},?\s+\d{4}[^\n]*$", re.I | re.M),
    (r"^\s*(?:[-*_]\s*){3,}$", re.M),
))
PERIOD_FOLDERS = {"weeklyFolder": "02 Weekly", "monthlyFolder": "03 Monthly",
                  "quarterlyFolder": "04 Quarterly", "yearlyFolder": "05 Yearly"}
MAX_NOTE_BYTES = 16 * 1024 * 1024


def count_words(raw):
    if len(raw) < 500 and DRAFT.search(raw) and re.search("icloud", raw, re.I):
        return 0
    # JavaScript recognizes CRLF as a line ending for multiline matches.
    text = FRONTMATTER.sub("", raw.replace("\r\n", "\n").replace("\r", "\n"))
    for rule in CLEANUP:
        text = rule.sub(" ", text)
    text = re.sub(r"\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]",
                  lambda match: " " if match[2] == "" else match[2] or match[1], text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"^\s*(?:#{1,6}\s*|>\s?|[-*+]\s+)", "", text, flags=re.M)
    text = re.sub(r"\x60([^\x60]+)\x60", r"\1", text)
    return sum(1 for _ in WORD.finditer(re.sub(r"[*_~]", "", text)))


def try_day(value):
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError:
        return None


def note_day(stem, raw):
    named = ISO_PREFIX.match(stem)
    if named:
        return try_day(named[1])
    front = FRONTMATTER.match(raw)
    if front:
        for key in ("journal-date", "date"):
            prop = re.search(rf'^[ \t]*{key}\s*:\s*["\']?(\d{{4}}-\d{{2}}-\d{{2}})',
                             front[1], re.M)
            if prop and (day := try_day(prop[1])):
                return day
    human = HUMAN_DATE.search(stem)
    if human:
        month = MONTH_NUMBERS[human[1].casefold()]
        return try_day(f"{human[3]}-{month:02d}-{int(human[2]):02d}")
    return None


def stream_for(value):
    return "journal:" + signature(value)


@contextmanager
def vault_directory(vault, directory):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    relative = directory.relative_to(vault)
    fd = os.open(vault, flags)
    try:
        for part in relative.parts:
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def daily_scope(vault):
    preferences = vault / ".obsidian/plugins/journal-insights/data.json"
    parent = preferences.parent.resolve()
    if not parent.is_relative_to(vault):
        raise SyncError("needs_configuration", "Journal Insights settings must be inside the vault.")
    try:
        with vault_directory(vault, parent) as fd:
            try:
                with open_input(preferences.name, nofollow=True, dir_fd=fd) as source:
                    settings = decode_json(read_stream(source, 1024 * 1024))
            except FileNotFoundError:
                if not stat.S_ISREG(os.stat("manifest.json", dir_fd=fd, follow_symlinks=False).st_mode):
                    raise FileNotFoundError from None
                settings = {}
    except FileNotFoundError:
        raise SyncError("needs_configuration", "Select an Obsidian vault with Journal Insights installed.") from None
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise SyncError("needs_configuration", "Journal Insights settings must be inside the vault without symbolic links.") from None
        raise
    if not isinstance(settings, dict):
        raise SyncError("needs_configuration", "Journal Insights settings must be a local JSON file.")
    setting = settings.get("dailyFolder", "01 Daily")
    if not isinstance(setting, str) or not setting.strip(" /"):
        raise SyncError("needs_configuration", "Choose a Daily folder in Journal Insights.")
    daily = (vault / setting.strip(" /")).resolve()
    if daily == vault or not daily.is_relative_to(vault) or not daily.is_dir():
        raise SyncError("needs_configuration", "The Daily folder from Journal Insights is unavailable.")
    excluded = set()
    for key, default in PERIOD_FOLDERS.items():
        name = settings.get(key, default)
        if isinstance(name, str) and name.strip(" /"):
            other = (vault / name.strip(" /")).resolve()
            if other != daily and other.is_relative_to(daily):
                excluded.add(other)
    return daily, excluded


def daily_notes(vault, daily, excluded, checkpoint=None):
    def directory_error(error):
        raise error

    with vault_directory(vault, daily) as daily_fd:
        for parent, folders, names, fd in os.fwalk(".", dir_fd=daily_fd, onerror=directory_error):
            root = daily / parent
            prefix = root.relative_to(vault).as_posix() + "/"
            folders[:] = [d for d in folders if not d.startswith(".") and root / d not in excluded]
            for leaf in names:
                if checkpoint:
                    checkpoint()
                if leaf.startswith(".") or not leaf.lower().endswith(".md"):
                    continue
                info = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
                if stat.S_ISREG(info.st_mode):
                    yield root, leaf, fd, info, signature(prefix + leaf)


def note_stamp(info):
    return [info.st_mtime_ns, info.st_ctime_ns, info.st_size]


def read_note(note, fd, expected):
    with open_input(note.name, nofollow=True, dir_fd=fd) as source:
        opened = os.fstat(source.fileno())
        if not os.path.samestat(expected, opened) or note_stamp(expected) != note_stamp(opened):
            raise ValueError("The daily note changed during sync.")
        return read_stream(source, MAX_NOTE_BYTES).decode("utf-8")


def daily_note_path(db, configured, day):
    """Resolve a synced note on demand without storing its name or contents."""
    if not configured:
        return None
    cached = cursor_for(db, stream_for(configured)).get("files", {})
    candidates = {key: value for key, value in cached.items() if value[1] == day}
    if not candidates:
        return None
    try:
        vault = Path(configured).resolve()
        daily, excluded = daily_scope(vault)
        matches = []
        for root, leaf, fd, info, key in daily_notes(vault, daily, excluded):
            saved = candidates.get(key)
            if not saved:
                continue
            note = root / leaf
            if note.resolve() != note:
                continue
            words = saved[2]
            if note_stamp(info) != saved[0]:
                raw = read_note(note, fd, info)
                if note_day(note.stem, raw) != day:
                    continue
                words = count_words(raw)
            matches.append((-words, str(note)))
        return min(matches)[1] if matches else None
    except (OSError, ValueError, SyncError, RuntimeError):
        return None


def sync(cfg, history, add, checkpoint, *, stage=None):
    configured = cfg["journal-vault"]
    if not configured:
        raise SyncError("needs_configuration", "Select your Obsidian vault in Settings.")
    vault = Path(configured).resolve()
    if not vault.is_dir():
        raise SyncError("disconnected", "The Obsidian vault is unavailable.")
    daily, excluded = daily_scope(vault)
    stream = stream_for(configured)
    previous = history(stream)
    cached = previous.get("files", {}) if previous.get("word_rules") == 1 else {}
    files, days = {}, {}
    today = now().astimezone(get_zone(cfg["timezone"])).date().isoformat()
    for root, leaf, fd, info, key in daily_notes(vault, daily, excluded, checkpoint):
        stamp = note_stamp(info)
        saved = cached.get(key)
        if saved and saved[0] == stamp:
            _, day, words = saved
        else:
            note = root / leaf
            raw = read_note(note, fd, info)
            day, words = note_day(note.stem, raw), count_words(raw)
        files[key] = [stamp, day, words]
        if day and day <= today:
            days[day] = max(days.get(day, 0), words)
    if not daily.is_dir():
        raise SyncError("disconnected", "The Daily folder changed during sync. Lifeprint will retry.")
    # Compare against actual rows, not just a file stamp. This also repairs
    # missing days and picks up future notes as they become current.
    if stage is not None and files == cached:
        stored = stage.db.execute("""SELECT local_date,activity_count FROM activity_events
            WHERE stream=? AND kind='summary' AND external_id='day:'||local_date
              AND title='Journal Insights' AND occurred_at_utc IS NULL AND url='' AND metadata_json='{}'""", (stream,))
        stage.unchanged = dict(stored) == days and stage.count_existing(stream) == len(days)
    if stage is None or not stage.unchanged:
        for day, words in days.items():
            add(Event("day:" + day, day=day, count=words, kind="summary", title="Journal Insights"))
    return stream, {"word_rules": 1, "files": files}, "Obsidian Journal Insights · daily word counts"
