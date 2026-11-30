"""Send Anki credentials only on a connection owned by the installed Anki executable."""

import http.client
import json
import os
import socket
import stat
import struct
import subprocess
import time
import urllib.error
from contextlib import closing, contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from .common import SyncError

PROC = Path("/proc")


def installed_binaries():
    candidates = [Path("/usr/bin/anki"), Path("/usr/local/bin/anki"),
                  Path("/usr/local/share/anki/anki"), Path("/usr/local/share/anki/anki.bin"),
                  Path("/opt/anki/anki"), Path("/opt/anki/anki.bin"),
                  Path.home() / ".local/bin/anki",
                  Path.home() / ".local/share/anki/anki", Path.home() / ".local/share/anki/anki.bin"]
    for root in (Path("/var/lib/flatpak"), Path.home() / ".local/share/flatpak"):
        app = root / "app/net.ankiweb.Anki/current/active/files"
        candidates.extend((app / "bin/anki", app / "share/anki/anki", app / "share/anki/anki.bin"))
    binaries = set()
    for candidate in candidates:
        try:
            path = candidate.resolve(strict=True)
            if path.name in ("anki", "anki.bin") and os.access(path, os.X_OK):
                info = path.stat()
                if (stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid())
                        and not info.st_mode & 0o022):
                    binaries.add((info.st_dev, info.st_ino))
        except (OSError, RuntimeError):
            continue
    return binaries


def tcp_address(endpoint, ipv6):
    host, port = endpoint
    raw = socket.inet_pton(socket.AF_INET6, "::ffff:" + host) if ipv6 else socket.inet_aton(host)
    words = struct.unpack("=4I" if ipv6 else "=I", raw)
    return "".join(f"{word:08X}" for word in words) + f":{port:04X}"


def server_inode(peer, local):
    # Match the accepted server socket to this exact client connection, including its ephemeral port.
    for ipv6, table in ((False, "tcp"), (True, "tcp6")):
        endpoints = [tcp_address(peer, ipv6), tcp_address(local, ipv6)]
        try:
            with (PROC / "net" / table).open() as rows:
                for line in rows:
                    fields = line.split()
                    if len(fields) > 9 and fields[1:3] == endpoints and fields[3] == "01":
                        if int(fields[7]) != os.getuid():
                            raise SyncError("authentication_required", "The Anki connection belongs to a different user.")
                        if fields[9] != "0":
                            return fields[9]
        except (FileNotFoundError, PermissionError):
            continue
    return None


def owns_connection(process, inode, binaries):
    try:
        if process.stat().st_uid != os.getuid():
            return False
        exe = (process / "exe").stat()
        if (exe.st_dev, exe.st_ino) not in binaries:
            return False
        for fd in (process / "fd").iterdir():
            try:
                if os.readlink(fd) == f"socket:[{inode}]":
                    return True
            except FileNotFoundError:
                continue
    except OSError:
        pass
    return False


class AnkiCredentials:
    def __init__(self):
        self.binaries = installed_binaries()
        self.process = None
        self.key = None

    def verify(self, sock):
        peer, local = sock.getpeername(), sock.getsockname()
        deadline = time.monotonic() + 1.5
        while self.binaries and time.monotonic() < deadline:
            inode = server_inode(peer, local)
            if inode:
                if self.process is not None and owns_connection(self.process, inode, self.binaries):
                    return
                for process in PROC.iterdir():
                    if process.name.isdecimal() and owns_connection(process, inode, self.binaries):
                        self.process = process
                        return
                break
            # Qt can take a poll tick to accept the connection and assign its inode.
            time.sleep(0.025)
        raise SyncError("authentication_required", "Could not verify the local Anki process. The API key was withheld.")

    @contextmanager
    def open(self, url, data, timeout):
        target = urlsplit(url)
        if (target.scheme != "http" or target.netloc != f"127.0.0.1:{target.port}" or not target.port
                or target.path not in ("", "/", "/api/v1")
                or target.query or target.fragment):
            raise ValueError("Anki credentials require the local AnkiConnect endpoint.")
        with closing(http.client.HTTPConnection("127.0.0.1", target.port, timeout=timeout)) as conn:
            conn.auto_open = False
            conn.connect()
            self.verify(conn.sock)
            if not self.key:
                lookup = subprocess.run(["secret-tool", "lookup", "service", "lifeprint", "account", "ankiconnect"],
                                        capture_output=True, timeout=5, text=True)
                if lookup.returncode or not lookup.stdout.strip():
                    raise SyncError("authentication_required", "Store the AnkiConnect key in Secret Service.")
                value = lookup.stdout.strip()
                if not value.isprintable() or any(ord(c) > 255 for c in value):
                    raise SyncError("authentication_required", "Check the AnkiConnect key in Secret Service.")
                self.key = value
            headers = {"Content-Type": "application/json", "Accept": "application/json", "Connection": "close"}
            if target.path == "/api/v1":
                headers["Authorization"] = "Bearer " + self.key
            else:
                data = {**data, "key": self.key}
            conn.request("POST", target.path or "/", json.dumps(data).encode(), headers)
            with closing(conn.getresponse()) as response:
                if not 200 <= response.status < 300:
                    raise urllib.error.HTTPError(url, response.status, "AnkiConnect request failed", response.headers, None)
                yield response
