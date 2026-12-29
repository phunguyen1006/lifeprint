#!/usr/bin/env python3
"""Install the shipped tarball in isolation and exercise its real Bridge."""
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile


def verify(archive):
    with tempfile.TemporaryDirectory(prefix="lifeprint-package-") as tmp:
        root = Path(tmp)
        with tarfile.open(archive) as tar:
            tar.extractall(root / "sources", filter="data")
        [checkout] = (root / "sources").iterdir()
        env = {**os.environ, "HOME": tmp, "XDG_CONFIG_HOME": tmp+"/config", "XDG_DATA_HOME": tmp+"/data",
               "XDG_CACHE_HOME": tmp+"/cache", "DBUS_SESSION_BUS_ADDRESS": "unix:path="+tmp+"/no-bus"}
        for action in ("install", "check"):
            subprocess.run([sys.executable, "scripts/deploy.py", action, "--stage", root / "profile"],
                           cwd=checkout, env=env, check=True, timeout=90)
        subprocess.run(["node", "tests/bridge_smoke.js"], cwd=checkout, env=env, check=True, timeout=120)


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve())
