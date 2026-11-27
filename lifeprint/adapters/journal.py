"""Read Journal Insights' Daily folder and keep only writing activity counts."""

import json
import os
import re
import stat
from datetime import date
from pathlib import Path

from ..config import get_zone, now
from ..database import Event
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


def daily_scope(vault):
    preferences = vault / ".obsidian/plugins/journal-insights/data.json"
    if preferences.is_symlink() or not preferences.parent.resolve().is_relative_to(vault):
        raise SyncError("needs_configuration", "Journal Insights settings must be inside the vault.")
    try:
        settings = json.loads(preferences.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        if not preferences.with_name("manifest.json").is_file():
            raise SyncError("needs_configuration", "Select an Obsidian vault with Journal Insights installed.") from None
        settings = {}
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


def sync(cfg, history, add, checkpoint):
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

    def directory_error(error):
        raise error

    for parent, folders, names in os.walk(daily, onerror=directory_error):
        root = Path(parent)
        folders[:] = [d for d in folders if not d.startswith(".")
                      and (root / d) not in excluded and not (root / d).is_symlink()]
        for leaf in names:
            checkpoint()
            note = root / leaf
            if note.suffix.lower() != ".md" or leaf.startswith(".") or note.is_symlink():
                continue
            status = note.stat()
            if not stat.S_ISREG(status.st_mode):
                continue
            stamp = [status.st_mtime_ns, status.st_ctime_ns, status.st_size]
            key = signature(note.relative_to(vault).as_posix())
            saved = cached.get(key)
            if saved and saved[0] == stamp:
                _, day, words = saved
            else:
                raw = note.read_bytes().decode("utf-8")
                day, words = note_day(note.stem, raw), count_words(raw)
            files[key] = [stamp, day, words]
            if day and day <= today:
                days[day] = max(days.get(day, 0), words)
    if not daily.is_dir():
        raise SyncError("disconnected", "The Daily folder changed during sync. Lifeprint will retry.")
    for day, words in days.items():
        add(Event("day:" + day, day=day, count=words, kind="summary", title="Journal Insights"))
    return stream, {"word_rules": 1, "files": files}, "Obsidian Journal Insights · daily word counts"
