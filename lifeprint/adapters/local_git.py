import os
import re
import subprocess
from pathlib import Path

from ..database import Event, iso_time
from .common import SyncError, signature

OBJECT_ID = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})")


def git(path, args, *, check=True):
    p = subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(path), *args],
                       capture_output=True,
                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C",
                            "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": "",
                            "GIT_CEILING_DIRECTORIES": str(Path(path).parent)},
                       timeout=90, text=True, errors="replace")
    if check and p.returncode:
        raise SyncError("needs_configuration", "Check the local Git repository path and read permissions.")
    return p


def _branch_tips(path):
    refs = git(path, ["for-each-ref", "--format=%(objectname)", "refs/heads"])
    tips = refs.stdout.splitlines()
    # Git can skip a broken ref with a warning and still exit successfully.
    if refs.stderr or not all(OBJECT_ID.fullmatch(tip) for tip in tips):
        raise SyncError("error", "Could not verify all local Git branches. Showing cached commits.")
    return sorted(set(tips))


def _repository_state(paths):
    heads = {path: _branch_tips(path) for path in paths}
    shallow = [path for path in paths if git(path, ["rev-parse", "--is-shallow-repository"]).stdout.strip() != "false"]
    return heads, shallow


def _still_reachable(path, previous, tips):
    """Are all previous branch tips ancestors of the current set of branches?"""
    if not all(isinstance(tip, str) and OBJECT_ID.fullmatch(tip) for tip in previous):
        return False
    moved = sorted(set(previous) - set(tips))
    if not moved:
        return True
    if not tips:
        return False
    result = git(path, ["rev-list", "--max-count=1", "--end-of-options",
                        *moved, *("^" + tip for tip in tips), "--"], check=False)
    # A previous tip may have already been garbage-collected after a rewrite.
    return not (result.returncode or result.stdout or result.stderr)


def local_git(cfg, history, add):
    paths = sorted({str(Path(p.strip()).expanduser().resolve()) for p in cfg["local-repos"].splitlines() if p.strip()})
    if not paths:
        raise SyncError("needs_configuration", "Select a local Git repository in Settings.")
    emails = {}
    for path in paths:
        if not Path(path).is_dir():
            raise SyncError("needs_configuration", "The local Git repository path does not exist.")
        email = cfg["local-email"].strip() or git(path, ["config", "--get", "user.email"], check=False).stdout.strip()
        if not email:
            raise SyncError("needs_configuration", "Enter the local Git author email in Settings.")
        emails[path] = email.casefold()
    stream = "local_git:" + signature(emails)
    old = history(stream)
    heads, shallow = _repository_state(paths)
    previous = old.get("tips", {})
    # Commit IDs are shared across repositories. After a rewrite, validate the
    # entire union, including unchanged repositories and any legacy cursor.
    full = old.get("shallow") != shallow or previous.keys() != heads.keys() or any(
        not _still_reachable(path, previous[path], heads[path]) for path in paths
    )
    for path in paths:
        tips = heads[path]
        prev = [] if full or path in shallow else previous[path]
        if tips == prev or not tips:
            continue
        args = ["log", "--no-show-signature", "--format=%H%x00%aI%x00%ae%x00%s",
                "--end-of-options", *tips, *("^" + tip for tip in prev), "--"]
        result = git(path, args)
        unseen = set(tips) if full else set()
        for line in result.stdout.splitlines():
            uid, timestamp, email, title = line.split("\0", 3)
            unseen.discard(uid)
            if email.casefold() == emails[path]:
                add(Event(uid, at=iso_time(timestamp), title=title, meta={"repo": Path(path).name}))
        if result.stderr or unseen:
            raise SyncError("error", "Could not read the complete local Git history. Showing cached commits.")
    if full and (heads, shallow) != _repository_state(paths):
        raise SyncError("error", "Local Git branches changed during sync. Lifeprint will retry.")
    cursor = {"tips": heads, "shallow": shallow, "complete": full and not shallow}
    return stream, cursor, f"Local Git · {len(paths)} repositories · filtered by author email"
