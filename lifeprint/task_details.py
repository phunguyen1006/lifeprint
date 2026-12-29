"""Transient Super Productivity details. Do not persist notes or URLs."""
import re
from urllib.parse import quote, urlsplit

from .adapters.common import SyncError
from .adapters.super_productivity import valid_task_id
from .sp_scope import provider_scope

_URL = re.compile(r"""https?://[^\s<>"'`\\]+""", re.I)
_SOURCES = {
    "youtube": ("youtube.com", "youtu.be", "youtube-nocookie.com"),
    "github": ("github.com",),
    "drive": ("drive.google.com", "docs.google.com", "forms.gle"),
    "notion": ("notion.so", "notion.site", "notion.com"),
}


def link_source(host):
    host = host.removesuffix(".")
    for source, domains in _SOURCES.items():
        if any(host == domain or host.endswith("." + domain) for domain in domains):
            return source
    return "web"


def _links(text):
    for match in _URL.finditer(text):
        url = match.group().rstrip(".,!?;:]}…")
        extra = min(len(url) - len(url.rstrip(")")), url.count(")") - url.count("("))
        if extra > 0:
            url = url[:-extra]
        if len(url) > 4096 or not url.isprintable():
            continue
        try:
            parts = urlsplit(url)
            host = parts.hostname
            if not host or parts.username is not None or parts.port == 0 or "%" in parts.netloc:
                continue
            host = host.encode("idna").decode("ascii")
        except ValueError:
            continue
        yield url, host


def details(task):
    title = str(task.get("title") or "")
    notes = str(task.get("notes") or "").strip()
    texts = [notes, title]
    attachments = task.get("attachments")
    for attachment in attachments if isinstance(attachments, list) else ():
        if isinstance(attachment, dict):
            texts.extend(str(attachment.get(k) or "") for k in ("url", "path", "link"))
    links = {url: host for text in texts for url, host in _links(text)}
    return {"title": title, "notes": notes, "direct": len(links) == 1,
            "links": [{"url": url, "host": host, "source": link_source(host)} for url, host in links.items()]}


def link_shortcuts(records):
    """Keep only a source label or a chooser hint, never the destination."""
    shortcuts = {}
    for task in records:
        if task.get("isDone"):
            continue
        links = details(task)["links"]
        if links:
            shortcuts[task["id"]] = links[0]["source"] if len(links) == 1 else "multiple"
    return shortcuts


def read_details(paths, cfg, source, task_id):
    from .adapters.super_productivity_tasks import SpRestClient, lookup

    if (not cfg["enabled"] or provider_scope(cfg) != source or not valid_task_id(task_id)
            or task_id in (".", "..")):
        raise ValueError("Refresh tasks first.")
    try:
        client = SpRestClient(cfg["sp-api-url"], lookup(paths))
        task = client.request("GET", "/tasks/" + quote(task_id, safe=""))
    except SyncError:
        raise ValueError("Open Super Productivity to read task details.") from None
    if not isinstance(task, dict) or task.get("id") != task_id:
        raise ValueError("Task unavailable.")
    return details(task)
