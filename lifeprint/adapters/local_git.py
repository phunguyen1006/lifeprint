import os
import re
import subprocess
from pathlib import Path

from ..database import Event, iso_time
from .common import SyncError, signature


def git(path, args, *, check=True):
    p = subprocess.run(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-C", str(path), *args],
                       capture_output=True,
                       env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"},
                       timeout=90, text=True, errors="replace")
    if check and p.returncode:
        raise SyncError("needs_configuration", "Check the local Git repository path and read permissions.")
    return p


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
    heads = {}
    for path in paths:
        refs = git(path, ["for-each-ref", "--format=%(objectname)", "refs/heads"]).stdout.splitlines()
        tips = sorted({h for h in refs if re.fullmatch(r"[a-f0-9]{40,64}", h)})
        heads[path] = tips
        prev = old.get("tips", {}).get(path, [])
        if tips == prev or not tips:
            continue
        exclude = [h for h in prev if re.fullmatch(r"[a-f0-9]{40,64}", h)
                   and git(path, ["cat-file", "-e", h + "^{commit}"], check=False).returncode == 0]
        args = ["log", "--no-show-signature", "--format=%H%x00%aI%x00%ae%x00%s", "--end-of-options", *tips]
        if exclude:
            args += ["--not", *exclude]
        for line in git(path, args).stdout.splitlines():
            uid, timestamp, email, title = line.split("\0", 3)
            if email.casefold() == emails[path]:
                add(Event(uid, at=iso_time(timestamp), title=title, meta={"repo": Path(path).name}))
    return stream, {"tips": heads}, f"Local Git · {len(paths)} repositories · filtered by author email"
