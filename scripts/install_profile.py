"""Rehearse init against a private profile. Commit the database last, under SQLite's writer lock."""
import contextlib
import fcntl
import json
import os
import shutil
import sqlite3
import tempfile
from pathlib import Path


@contextlib.contextmanager
def exclusive_file(path):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600), 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RuntimeError(f"Lifeprint is busy. Try installing again after {path.name} is released.") from exc
        yield


def verify(db):
    if db.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
        raise RuntimeError("The staged Lifeprint database failed its consistency check.")
    if db.execute("PRAGMA foreign_key_check").fetchone():
        raise RuntimeError("The staged Lifeprint database contains broken references.")


@contextlib.contextmanager
def prepare_profile(installer, cli, init_args, run):
    """Keep existing readers and writers off the database while validating a consistent WAL copy.

    Even old versions use the migration, config and snapshot locks. Holding the SQLite
    lock through the final backup covers writers which had already opened a connection.
    No live rows are replaced until the new CLI, snapshot and file swaps have succeeded.
    """
    data = installer.data
    config = installer.conf / "lifeprint"
    cache = installer.cache / "lifeprint"
    path = data / "lifeprint.sqlite3"
    with contextlib.ExitStack() as stack:
        for lock in (path.with_suffix(".migration.lock"), config / "config.lock", cache / "snapshot.lock"):
            stack.enter_context(exclusive_file(lock))
        root = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=data)))
        env = {**installer.env, "XDG_DATA_HOME": str(root / "share"), "XDG_CONFIG_HOME": str(root / "config"),
               "XDG_CACHE_HOME": str(root / "cache")}
        proposal = root / "share/lifeprint"
        proposal.mkdir(parents=True)
        candidate = proposal / path.name
        # sqlite3 otherwise creates a new installation with the caller's umask.
        if not path.exists():
            os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        live = stack.enter_context(contextlib.closing(sqlite3.connect(path, timeout=5, isolation_level=None)))
        live.execute("PRAGMA locking_mode=EXCLUSIVE")
        live.execute("BEGIN EXCLUSIVE")
        live.commit()
        with contextlib.closing(sqlite3.connect(candidate)) as db:
            live.backup(db)

        destinations = []
        for name in ("config.json", "last-valid.json", "cinnamon/spices/lifeprint@phu/lifeprint@phu.json"):
            source = (installer.conf if "/" in name else config) / name
            if not source.exists() or source.is_symlink():
                continue
            target = root / "config" / source.relative_to(installer.conf)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        run([cli, *init_args, "--prepare"], env=env)
        for flag, source in (("--journal-vault", "journal"), ("--readest-path", "readest")):
            if flag in init_args:
                result = json.loads(run([cli, "sync", source], env=env))
                if not result.get(source):
                    raise RuntimeError(f"Could not verify {source} during installation.")
        run([cli, "status"], env=env)
        for group, names, folder in (
            ("config", ("config.json", "last-valid.json"), config),
            ("cache", ("snapshot.json", "analytics-revision.json", "diagnostics.json"), cache),
        ):
            for name in names:
                fresh = root / group / "lifeprint" / name
                dest = folder / name
                if not fresh.is_file() and name == "last-valid.json":
                    continue
                if dest.is_symlink() or (dest.exists() and not dest.is_file()):
                    raise RuntimeError(f"Invalid installation destination: {dest}")
                json.loads(fresh.read_bytes())
                if dest.exists() and fresh.read_bytes() == dest.read_bytes():
                    continue
                # Keep each rename on its own filesystem, including a separate XDG cache.
                work = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=folder)))
                shutil.copyfile(fresh, work / name)
                (work / name).chmod(0o600)
                destinations.append((dest, work / name, work / "previous"))
        for backup in proposal.glob("pre-v*-*.sqlite3"):
            with backup.open("rb") as original, (data / backup.name).open("xb") as saved:
                os.fchmod(saved.fileno(), 0o600)
                shutil.copyfileobj(original, saved)
                saved.flush()
                os.fsync(saved.fileno())
        with contextlib.closing(sqlite3.connect(candidate)) as db:
            verify(db)
            # sqlite3_backup uses a single transaction on its destination. Failures
            # roll back that transaction without copying/replacing live WAL files.
            yield destinations, lambda: db.backup(live)
