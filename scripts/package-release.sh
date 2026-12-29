#!/usr/bin/env python3
"""Build both release archives from one committed Lifeprint tree."""

import argparse
import fcntl
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
DESK = "desklet/lifeprint@phu"
META = f"{DESK}/metadata.json"
DOCS = {"LICENSE", "README.md"}
TOP_FILES = DOCS | {"DESIGN.md", "AGENTS.md", "CONTRIBUTING.md", ".gitignore", "scripts/lifeprintctl", "systemd/lifeprint.service"}
SHIPPED_TYPES = {
    "lifeprint": {".py"}, "lifeprint/adapters": {".py"}, "lifeprint/analytics_engine": {".py"},
    "lifeprint/bridge": {".js", ".html", ".css", ".png", ".json"},
    "lifeprint/ui": {".html"}, "lifeprint/ui/js": {".js"}, "lifeprint/ui/styles": {".css"},
    "lifeprint/ui/fonts": {".txt", ".woff2"}, "lifeprint/ui/vendor": {".js", ".txt"},
    "applet/lifeprint-pulse@phu": {".js", ".json", ".css"},
    DESK: {".js", ".json", ".css", ".svg", ".png", ".py"}, f"{DESK}/previews": {".png"},
    "docs": {".md"}, "docs/design": {".md"}, "docs/images": {".png"}, "scripts": {".py", ".sh"}, "tests": {".py", ".js"},
    ".github/workflows": {".yml", ".yaml"}, ".github/ISSUE_TEMPLATE": {".md"},
}
VERSION_RE = r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?"


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", "-C", ROOT, *args])


def release_files(commit):
    files = {}
    for entry in git("ls-tree", "-rz", "--full-tree", commit).split(b"\0"):
        if not entry:
            continue
        header, raw_name = entry.split(b"\t", 1)
        name = os.fsdecode(raw_name)
        path = PurePosixPath(name)
        if name not in TOP_FILES and (path.name.startswith(".") or
                path.suffix not in SHIPPED_TYPES.get(str(path.parent), ())):
            continue
        mode, kind, oid = header.decode("ascii").split()
        if kind != "blob" or mode not in ("100644", "100755") or any(ord(c) < 32 for c in name):
            raise ValueError(f"Invalid release entry {name!r}.")
        files[name] = (int(mode, 8) & 0o777, oid)
    required = DOCS | {META, f"{DESK}/desklet.js", f"{DESK}/settings-schema.json",
                       "scripts/install.sh", "scripts/lifeprintctl", "lifeprint/__main__.py"}
    # Inspect the requested revision, even when packaging a tag from an older checkout.
    manifest = "lifeprint/bridge/manifest.json"
    def content(path):
        return git("cat-file", "blob", files[path][1]) if path in files else b""
    if (manifest in files or "lifeprint/bridge_host.py" in files or
            b"lifeprint.bridge_host" in content("scripts/lifeprintctl") or
            b"from .languages import" in content("lifeprint/statistics.py")):
        from bridge_files import required_files
        if manifest not in files:
            raise ValueError("Missing Lifeprint Bridge manifest in the selected revision.")
        required.update(required_files(content(manifest)))
    if b"from install_profile import" in content("scripts/deploy.py"):
        required.update({"scripts/install_profile.py", "scripts/bridge_files.py"})
    if b"from .sp_scope import" in content("lifeprint/service.py"):
        required.update({"lifeprint/sp_activity.py", "lifeprint/sp_scope.py"})
    missing = required - files.keys()
    if missing:
        raise ValueError("Missing release files: " + ", ".join(sorted(missing)))
    return files


def package(tag, out):
    if tag and not re.fullmatch("v" + VERSION_RE, tag):
        raise ValueError("Use a version tag such as v1.3.0.")
    ref = f"refs/tags/{tag}" if tag else "HEAD"
    commit = git("rev-parse", "--verify", ref + "^{commit}").decode().strip()
    files = release_files(commit)
    version = json.loads(git("cat-file", "blob", files[META][1]))["version"]
    if not isinstance(version, str) or not re.fullmatch(VERSION_RE, version) or (tag and tag != "v" + version):
        raise ValueError("The release tag and desklet metadata must name the same version.")
    timestamp = int(git("show", "-s", "--format=%ct", commit))
    zip_time = datetime.fromtimestamp(timestamp, timezone.utc).timetuple()[:6]
    prefix = f"lifeprint-{version}/"
    zip_names = {p: p.removeprefix("desklet/") for p in files if p.startswith(DESK + "/")}
    zip_names.update({p: "lifeprint@phu/" + p for p in DOCS})
    out.mkdir(mode=0o755, parents=True, exist_ok=True)
    if out == ROOT / "releases":
        fd = os.open(out, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(fd)
            if info.st_uid != os.getuid():
                raise ValueError("The release output directory must belong to the current user.")
            if info.st_mode & 0o022:
                os.fchmod(fd, info.st_mode & 0o755)
        finally:
            os.close(fd)
    with tempfile.TemporaryDirectory(dir=out) as scratch:
        tar_path = Path(scratch) / f"lifeprint-v{version}.tar.gz"
        zip_path = Path(scratch) / f"lifeprint@phu-desklet-v{version}.zip"
        with tar_path.open("wb") as raw, gzip.GzipFile(fileobj=raw, filename="", mode="wb", mtime=timestamp) as gz, \
                tarfile.open(fileobj=gz, mode="w|") as tar, zipfile.ZipFile(zip_path, "w") as zf:
            for name, (mode, oid) in files.items():
                content = git("cat-file", "blob", oid)
                member = tarfile.TarInfo(prefix + name)
                member.mode, member.mtime, member.size = mode, timestamp, len(content)
                tar.addfile(member, io.BytesIO(content))
                if name in zip_names:
                    item = zipfile.ZipInfo(zip_names[name], zip_time)
                    item.external_attr = (0o100000 | mode) << 16
                    zf.writestr(item, content, compress_type=zipfile.ZIP_DEFLATED)
        with tarfile.open(tar_path) as tar, zipfile.ZipFile(zip_path) as zf:
            if (sorted(tar.getnames()) != sorted(prefix + p for p in files)
                    or sorted(zf.namelist()) != sorted(zip_names.values()) or zf.testzip() is not None):
                raise ValueError("Release archive verification failed.")
        sums = Path(scratch) / "SHA256SUMS.txt"
        sums.write_text("".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n"
                                for p in (tar_path, zip_path)), encoding="ascii")
        fd = os.open(out, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX)
            for artifact in (tar_path, zip_path, sums):
                artifact.chmod(0o644)
                artifact.replace(out / artifact.name)
        finally:
            os.close(fd)
    print(f"Packaged {len(files)} source files and {len(zip_names)} desklet files from {commit} in {out}.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", help="Build the named version tag (default: committed HEAD)")
    parser.add_argument("--output", type=Path, default=ROOT / "releases")
    args = parser.parse_args()
    try:
        requested = os.environ.get("LIFEPRINT_VERSION")
        if requested and args.tag and args.tag != "v" + requested:
            raise ValueError("LIFEPRINT_VERSION and --tag disagree.")
        package(args.tag or ("v" + requested if requested else None), args.output)
    except (OSError, ValueError, KeyError, TypeError, ImportError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Lifeprint: {error}\n")
