"""Files needed to load the bundled extension and reach its native host."""
import json
from pathlib import PurePosixPath


def required_files(manifest_bytes):
    manifest = json.loads(manifest_bytes)
    assets = {"manifest.json", "popup.js", "popup.css", "capture.js", "adapters.js",
              manifest["background"]["service_worker"], manifest["action"]["default_popup"],
              *manifest["icons"].values()}
    for section in manifest["content_scripts"]:
        assets.update(section.get("js", ()))
        assets.update(section.get("css", ()))
    if any(PurePosixPath(name).name != name or name in ("", ".", "..") for name in assets):
        raise ValueError("Invalid Bridge asset name.")
    return {"lifeprint/bridge_host.py", "lifeprint/languages.py",
            *("lifeprint/bridge/" + name for name in assets)}


def verify_bridge(root):
    manifest = root / "lifeprint/bridge/manifest.json"
    if not manifest.is_file() or manifest.is_symlink():
        raise ValueError("Missing Lifeprint Bridge manifest.")
    for name in sorted(required_files(manifest.read_bytes())):
        path = root / name
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing Lifeprint Bridge asset: {name}")
