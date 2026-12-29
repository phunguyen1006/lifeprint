import contextlib
import hashlib
import http.client
import json
import os
import socket
import stat
import urllib.error
import urllib.request
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

from ..config import now
from ..inputs import check_size, decode_json, open_input

USER_AGENT = "Lifeprint/1.0 (personal Cinnamon activity desklet)"
MAX_RESPONSE_BYTES = 64 * 1024 * 1024
MAX_RECORD_BYTES = 4 * 1024 * 1024


def response_json(response):
    raw = response.read(MAX_RESPONSE_BYTES + 1)
    check_size(len(raw), MAX_RESPONSE_BYTES)
    return decode_json(raw)


class SyncError(Exception):
    def __init__(self, status, message, wait=0, http_status=None):
        super().__init__(message)
        self.status = status
        self.wait = wait
        self.http_status = http_status


def signature(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:24]


def sequence(value):
    if not isinstance(value, list):
        raise ValueError("The response is missing a list.")
    return value


def name(value):
    if not isinstance(value, str) or not value or len(value) > 600:
        raise ValueError("Invalid record ID.")
    return value


def web_link(value, domains, *, require_path=False):
    if (not isinstance(value, str) or len(value) > 2048
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value)):
        return ""
    url = urlsplit(value)
    if (url.scheme.lower() == "https" and url.netloc.lower() in domains
            and (not require_path or url.path.startswith("/"))):
        return value
    return ""


def file_stamp(info):
    """Return a strict identity, timestamp, and byte-size signature for an opened or stat'd regular file."""
    return [info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size]


def sqlite_part_stamp(path, label):
    """Verify a SQLite database, WAL, or rollback journal path is a regular file (not a link or FIFO)."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise SyncError("disconnected", f"{label} requires regular database and journal files.")
    return file_stamp(info)


def sqlite_source_stamp(path, label):
    """Snapshot file metadata for a SQLite DB + WAL and fail if an active rollback journal exists."""
    journal = Path(str(path) + "-journal")
    journal_stamp = sqlite_part_stamp(journal, label)
    if journal_stamp:
        try:
            with open_input(journal, nofollow=True) as handle:
                if any(handle.read(8)):
                    raise SyncError("disconnected", f"{label} has an active rollback journal. Lifeprint will retry.")
        except (OSError, ValueError) as exc:
            if isinstance(exc, SyncError):
                raise
            raise SyncError("disconnected", f"{label} requires regular database and journal files.") from exc
    return [sqlite_part_stamp(path, label), sqlite_part_stamp(Path(str(path) + "-wal"), label), journal_stamp]


def copy_sqlite_part(source, dest, expected, checkpoint=None):
    """Copy a SQLite component without following symlinks and verify its exact byte length and metadata."""
    if expected is None:
        return False
    with open_input(source, nofollow=True) as src, dest.open("xb") as out:
        if file_stamp(os.fstat(src.fileno())) != expected:
            return False
        remaining = expected[-1]
        while remaining:
            if checkpoint:
                checkpoint()
            chunk = src.read(min(remaining, 1024 * 1024))
            if not chunk:
                return False
            out.write(chunk)
            remaining -= len(chunk)
        return file_stamp(os.fstat(src.fileno())) == expected


def retry_seconds(value):
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        try:
            return max(0, int((parsedate_to_datetime(value) - now()).total_seconds()))
        except (TypeError, ValueError, OverflowError):
            return 0


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # In particular, a local AnkiConnect request can never be redirected off-device.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Transport:
    def __init__(self, checkpoint=None, *, lichess_token=""):
        self._lichess_token = lichess_token
        self.checkpoint = checkpoint

    @contextlib.contextmanager
    def open(self, url, *, data=None, accept="application/json", timeout=35, local_key=None, validators=None):
        if self.checkpoint:
            self.checkpoint()
        host = urlsplit(url).hostname
        local = host == "127.0.0.1"
        handlers = [NoRedirect()]
        if local:
            handlers.append(urllib.request.ProxyHandler({}))
        req = urllib.request.Request(url, data=json.dumps(data).encode() if data is not None else None,
                                     headers={"User-Agent": USER_AGENT, "Accept": accept,
                                              "Content-Type": "application/json"})
        if self._lichess_token and url.startswith("https://lichess.org/"):
            req.add_unredirected_header("Authorization", "Bearer " + self._lichess_token)
        for header, field in (("If-None-Match", "etag"), ("If-Modified-Since", "modified")):
            value = (validators or {}).get(field)
            if isinstance(value, str) and value and len(value) <= 512 and "\r" not in value and "\n" not in value:
                req.add_header(header, value)
        try:
            if local_key is not None:
                with local_key.open(url, data, timeout) as response:
                    yield response
                return
            with urllib.request.build_opener(*handlers).open(req, timeout=timeout) as response:
                yield response
        except urllib.error.HTTPError as exc:
            with exc:
                if exc.code == 304 and validators:
                    yield exc
                    return
                if exc.code == 429 or exc.code == 403 and exc.headers.get("Retry-After"):
                    raise SyncError("rate_limited", "The server requested a delay before retrying.",
                                    max(60, retry_seconds(exc.headers.get("Retry-After")))) from None
                if exc.code in (401, 403):
                    raise SyncError("authentication_required", "The API denied access.") from None
                if exc.code == 404:
                    raise SyncError("needs_configuration", "Account or resource not found.", http_status=404) from None
                raise SyncError("disconnected", f"The API returned HTTP {exc.code}.", http_status=exc.code) from None
        except (urllib.error.URLError, socket.timeout, OSError, http.client.HTTPException):
            raise SyncError("disconnected", "Unable to connect to " + str(host) + ".") from None

    def json(self, url, **kw):
        with self.open(url, **kw) as response:
            return response_json(response)

    def conditional_json(self, url, validators):
        with self.open(url, validators=validators) as response:
            if response.getcode() == 304:
                return None, validators
            headers = {field: response.headers[header] for header, field in
                       (("ETag", "etag"), ("Last-Modified", "modified")) if response.headers.get(header)}
            result = response_json(response)
            if not isinstance(result, dict):
                raise ValueError("The API response is missing a JSON object.")
            return result, headers

    def ndjson(self, url):
        with self.open(url, accept="application/x-ndjson", timeout=90) as response:
            while line := response.readline(MAX_RECORD_BYTES + 1):
                check_size(len(line), MAX_RECORD_BYTES)
                if self.checkpoint:
                    self.checkpoint()
                if line.strip():
                    yield decode_json(line)
