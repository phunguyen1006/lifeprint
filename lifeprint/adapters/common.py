import contextlib
import hashlib
import http.client
import json
import socket
import urllib.error
import urllib.request
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from ..config import now

USER_AGENT = "Lifeprint/1.0 (personal Cinnamon activity desklet)"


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


def web_link(value, domains):
    if not isinstance(value, str):
        return ""
    url = urlsplit(value)
    if url.scheme == "https" and url.netloc.lower() in domains:
        return value
    return ""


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
    def __init__(self, checkpoint=None):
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
        for header, field in (("If-None-Match", "etag"), ("If-Modified-Since", "modified")):
            value = (validators or {}).get(field)
            if isinstance(value, str) and value and len(value) <= 512 and "\r" not in value and "\n" not in value:
                req.add_header(header, value)
        if local_key:
            if not local:
                raise ValueError("The AnkiConnect key can only be used on loopback.")
            req.add_header("Authorization", "Bearer " + local_key)
        try:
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
            return json.load(response)

    def conditional_json(self, url, validators):
        with self.open(url, validators=validators) as response:
            if response.getcode() == 304:
                return None, validators
            headers = {field: response.headers[header] for header, field in
                       (("ETag", "etag"), ("Last-Modified", "modified")) if response.headers.get(header)}
            result = json.load(response)
            if not isinstance(result, dict):
                raise ValueError("The API response is missing a JSON object.")
            return result, headers

    def ndjson(self, url):
        with self.open(url, accept="application/x-ndjson", timeout=90) as response:
            for line in response:
                if self.checkpoint:
                    self.checkpoint()
                if line.strip():
                    yield json.loads(line)
