"""Super Productivity credentials kept in the user's Secret Service."""

from hashlib import sha256
from pathlib import Path
import shutil
import subprocess
import sys

from .config import file_lock, write_json
from .inputs import decode_json, read_input

ATTRS = ["service", "lifeprint", "account", "super-productivity"]


def _attributes(paths, account=ATTRS[3]):
    # Preserve the installed default keyring entry. Staging and other XDG
    # profiles must never inherit the default profile's remote write access.
    config = paths.config.resolve()
    if config == (Path.home() / ".config/lifeprint").resolve():
        return [*ATTRS[:3], account]
    profile = sha256(str(config).encode()).hexdigest()
    return [*ATTRS[:3], account + "-" + profile]


def _secret_tool(action, attrs, **kwargs):
    label_name = "Lichess" if attrs[3].startswith("lichess") else "Super Productivity"
    tool = shutil.which("secret-tool")
    if tool:
        label = ["--label=Lifeprint " + label_name] if action == "store" else []
        command = [tool, action, *label, *attrs]
    elif action == "lookup":
        # The daemon polls frequently. Use the same Secret Service on each
        # lookup without launching another Python interpreter or caching tokens.
        try:
            import gi
            gi.require_version("Secret", "1")
            from gi.repository import Gio, GLib, Secret
        except (ImportError, ValueError, RuntimeError):
            return subprocess.CompletedProcess([action], 1, stdout="")
        from threading import Timer
        cancel = Gio.Cancellable()
        timeout = Timer(5, cancel.cancel)
        timeout.daemon = True
        timeout.start()
        try:
            value = Secret.password_lookup_sync(None, dict(zip(attrs[::2], attrs[1::2])), cancel)
        except (GLib.Error, RuntimeError):
            value = None
        finally:
            timeout.cancel()
        return subprocess.CompletedProcess([action], 0 if value else 1, stdout=value or "")
    else:
        command = [sys.executable, "-m", "lifeprint.sp_credentials", action, *attrs]
    return subprocess.run(command, capture_output=True, text=True,
                          timeout=25 if action == "store" else 5, **kwargs)


def lookup(paths, account=ATTRS[3]):
    try:
        result = _secret_tool("lookup", _attributes(paths, account))
        value = result.stdout.strip()
        if result.returncode == 0 and value.isascii() and value.isprintable():
            return value
    except (OSError, subprocess.SubprocessError):
        pass
    return ""


def store(paths, token, account=ATTRS[3]):
    token = token.strip()
    if not token or not token.isascii() or not token.isprintable() or len(token) > 8192:
        raise ValueError("Enter a valid access token.")
    try:
        result = _secret_tool("store", _attributes(paths, account), input=token)
        if result.returncode == 0 and lookup(paths, account) == token:
            return
    except (OSError, subprocess.SubprocessError):
        pass
    raise ValueError("Could not save the token. Unlock your keyring and try again.")


def clear_lichess(paths):
    try:
        if _secret_tool("clear", _attributes(paths, "lichess")).returncode == 0:
            return
    except (OSError, subprocess.SubprocessError):
        pass
    raise ValueError("No Lichess token was removed. Check your keyring.")


def migrate(paths, *, authoritative=False):
    """Remove legacy values only after the replacement has been verified."""
    name = "lifeprint@phu.json"
    spices = paths.config.parent / "cinnamon/spices/lifeprint@phu"
    files = [paths.settings, paths.config / "last-valid.json",
             *sorted(spices.glob("*.json")), paths.config / "desklet-settings-backup" / name]
    with file_lock(paths.config / "config.lock"):
        legacy = []
        for path in dict.fromkeys(files):
            try:
                obj = decode_json(read_input(path, 2 * 1024 * 1024))
            except (OSError, ValueError):
                continue
            if not isinstance(obj, dict) or "sp-api-token" not in obj:
                continue
            raw = obj.pop("sp-api-token")
            value = raw.get("value") if isinstance(raw, dict) else raw
            legacy.append((path, obj, value.strip() if isinstance(value, str) else ""))
        token = next((value for _, _, value in legacy if value), "")
        if token and not authoritative and lookup(paths) != token:
            store(paths, token)
        for path, obj, _ in legacy:
            write_json(path, obj)


if __name__ == "__main__":
    try:
        import gi
        gi.require_version("Secret", "1")
        from gi.repository import Secret
        if len(sys.argv) != 6:
            sys.exit(1)
        attrs = sys.argv[2:]
        if attrs[:3] != ATTRS[:3] or not any(
                attrs[3] == key or attrs[3].startswith(key + "-") for key in (ATTRS[3], "lichess")):
            sys.exit(1)
        label = "Lifeprint Lichess" if attrs[3].startswith("lichess") else "Lifeprint Super Productivity"
        attributes = dict(zip(attrs[::2], attrs[1::2]))
        if sys.argv[1] == "lookup":
            result = Secret.password_lookup_sync(None, attributes, None)
            if not result:
                sys.exit(1)
            print(result)
        elif sys.argv[1] == "clear" and attrs[3].startswith("lichess"):
            sys.exit(0 if Secret.password_clear_sync(None, attributes, None) else 1)
        elif sys.argv[1] == "store":
            token = sys.stdin.read(8193)
            if not token or not token.isascii() or not token.isprintable() or len(token) > 8192:
                sys.exit(1)
            sys.exit(0 if Secret.password_store_sync(
                None, attributes, Secret.COLLECTION_DEFAULT, label, token, None
            ) else 1)
        else:
            sys.exit(1)
    except (ImportError, ValueError, RuntimeError):
        sys.exit(1)
