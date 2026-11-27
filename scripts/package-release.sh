#!/usr/bin/env python3
"""Package Lifeprint release archives and SHA256SUMS.txt into releases/."""

import hashlib
import json
import os
import shutil
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
META = json.loads((ROOT / "desklet" / "lifeprint@phu" / "metadata.json").read_text(encoding="utf-8"))
VERSION = os.environ.get("LIFEPRINT_VERSION") or META["version"]
OUT = ROOT / "releases"

SKIP_DIRS = {".git", "__pycache__", "releases"}
SKIP_SUFFIXES = (".pyc", ".pyo", ".sqlite3", ".sqlite3-wal", ".sqlite3-shm", ".tar.gz")


def iter_repo_files():
    for path in sorted(ROOT.rglob("*")):
        rel = path.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if path.is_file() and not path.name.endswith(SKIP_SUFFIXES):
            yield path, rel


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True, exist_ok=True)

    full_archive = OUT / f"lifeprint-v{VERSION}.tar.gz"
    prefix = f"lifeprint-{VERSION}"
    with tarfile.open(full_archive, "w:gz", format=tarfile.PAX_FORMAT) as tar:
        for src, rel in iter_repo_files():
            tar.add(src, arcname=f"{prefix}/{rel.as_posix()}")

    desklet_zip = OUT / f"lifeprint@phu-desklet-v{VERSION}.zip"
    desklet_root = ROOT / "desklet" / "lifeprint@phu"
    with zipfile.ZipFile(desklet_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for src in sorted(desklet_root.rglob("*")):
            if src.is_file() and "__pycache__" not in src.parts:
                rel = src.relative_to(ROOT / "desklet")
                zf.write(src, arcname=rel.as_posix())
        for doc in ("LICENSE", "README.md"):
            doc_path = ROOT / doc
            if doc_path.exists():
                zf.write(doc_path, arcname=f"lifeprint@phu/{doc}")

    sums_file = OUT / "SHA256SUMS.txt"
    artifacts = [full_archive, desklet_zip]
    sums_lines = [f"{sha256(item)}  {item.name}\n" for item in artifacts]
    sums_file.write_text("".join(sums_lines), encoding="utf-8")

    for item in (*artifacts, sums_file):
        print(f"Packaged {item.relative_to(ROOT)} ({item.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
