"""Google Calendar schedule adapter using Evolution Data Server / GNOME Online Accounts or gcalendar CLI."""

import base64
import html
from html.parser import HTMLParser
import json
import re
import shutil
import subprocess
from datetime import date, datetime, time as dt_time, timedelta, timezone
from urllib.parse import unquote, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .common import SyncError
from ..config import get_zone, now
from ..database import local_schedule_bounds, transaction

SYNC_PAST_DAYS = 90
SYNC_FUTURE_DAYS = 120
DEFAULT_COLOR = "#7BA7E1"
ALLOWED_BACKENDS = ("caldav", "local", "contacts")
CONF_URL_RE = re.compile(
    r"https://(?:meet\.google\.com|calendar\.google\.com|[\w.-]+\.zoom\.us|zoom\.us|teams\.microsoft\.com)/[^\s<>\"'()]+",
    re.IGNORECASE,
)
HTTPS_URL_RE = re.compile(r"https://[^\s<>\"']+", re.IGNORECASE)
HTML_HINT_RE = re.compile(r"</?[a-zA-Z!][a-zA-Z0-9:-]*(?:\s|>|/>)|&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);")
ANGLE_URL_RE = re.compile(r"<(https?://[^>\s]+)>", re.IGNORECASE)
MAX_DESC_CHARS = 4000
MAX_EVENT_LINKS = 12
MAX_ATTENDEES = 20
_RRULE_DAYS = {
    "MO": "Monday", "TU": "Tuesday", "WE": "Wednesday", "TH": "Thursday",
    "FR": "Friday", "SA": "Saturday", "SU": "Sunday",
}
_RRULE_UNITS = {"DAILY": "day", "WEEKLY": "week", "MONTHLY": "month", "YEARLY": "year"}
_RRULE_WORDS = {"DAILY": "Daily", "WEEKLY": "Weekly", "MONTHLY": "Monthly", "YEARLY": "Annually"}


def normalize_color(raw, fallback=DEFAULT_COLOR):
    """Normalize CSS/GTK hex color strings (#rgb, #rrggbb, #rrggbbaa, #rrrrggggbbbb) to #RRGGBB."""
    if not isinstance(raw, str):
        return fallback
    s = raw.strip()
    if not s.startswith("#"):
        return fallback
    body = s[1:]
    if not body or not all(c in "0123456789abcdefABCDEF" for c in body):
        return fallback
    if len(body) == 3:
        r, g, b = (int(c * 2, 16) for c in body)
        return f"#{r:02X}{g:02X}{b:02X}"
    if len(body) in (6, 8):
        return f"#{body[:6].upper()}"
    if len(body) == 12:
        r, g, b = (int(body[i : i + 2], 16) for i in (0, 4, 8))
        return f"#{r:02X}{g:02X}{b:02X}"
    return fallback


def safe_event_url(value):
    """Accept clean https:// event or conference links without whitespace or control characters."""
    if not isinstance(value, str):
        return ""
    candidate = value.strip()
    if not candidate or len(candidate) > 512 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in candidate):
        return ""
    parsed = urlsplit(candidate)
    if parsed.scheme.lower() == "https" and parsed.netloc:
        return candidate
    return ""


def _clean_url_token(raw):
    token = str(raw or "").strip().rstrip(".,;:!?")
    while token.endswith(")") and token.count("(") < token.count(")"):
        token = token[:-1].rstrip(".,;:!?")
    while token.endswith("]") and token.count("[") < token.count("]"):
        token = token[:-1].rstrip(".,;:!?")
    return safe_event_url(token)


def label_for_url(url, explicit_label="", kind="link"):
    """Return a friendly Google Calendar-style label for a URL."""
    label = re.sub(r"\s+", " ", str(explicit_label or "")).strip()
    if label and label != url and not label.lower().startswith("https://"):
        return label[:120]
    parsed = urlsplit(url)
    host = parsed.netloc.lower().removeprefix("www.")
    path = parsed.path.lower()
    if host == "meet.google.com":
        return "Join with Google Meet"
    if host == "zoom.us" or host.endswith(".zoom.us"):
        return "Join Zoom meeting"
    if host == "teams.microsoft.com":
        return "Join Microsoft Teams"
    if host == "webex.com" or host.endswith(".webex.com"):
        return "Join Webex meeting"
    if host in ("app.todoist.com", "todoist.com"):
        return "Open in Todoist"
    if host == "calendar.google.com":
        return "Open in Google Calendar"
    if host == "docs.google.com":
        if "/spreadsheets" in path:
            return "Open Google Sheet"
        if "/presentation" in path:
            return "Open Google Slides"
        if "/forms" in path:
            return "Open Google Form"
        return "Open Google Doc"
    if host == "drive.google.com":
        return "Open in Google Drive"
    if host == "classroom.google.com":
        return "Open in Google Classroom"
    if host == "github.com":
        return "Open on GitHub"
    if host in ("youtube.com", "youtu.be"):
        return "Watch on YouTube"
    if host in ("notion.so", "notion.site"):
        return "Open in Notion"
    if kind == "conference":
        return f"Join meeting ({host})"
    if kind == "attachment":
        return f"Attachment ({host})"
    return host or "Open link"


def _classify_url_kind(url, fallback="link"):
    host = urlsplit(url).netloc.lower().removeprefix("www.")
    if host in ("meet.google.com", "zoom.us", "teams.microsoft.com") or host.endswith((".zoom.us", ".webex.com")):
        return "conference"
    if host == "calendar.google.com":
        return "calendar"
    return fallback


class _DescriptionHTMLParser(HTMLParser):
    """Extract readable plain text and anchor links from Google Calendar HTML descriptions."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.links = []
        self._skip_depth = 0
        self._anchor_href = ""
        self._anchor_buf = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in ("script", "style"):
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if t == "br":
            self.parts.append("\n")
        elif t in ("p", "div", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"):
            if self.parts and not self.parts[-1].endswith("\n"):
                self.parts.append("\n")
        elif t == "li":
            if self.parts and not self.parts[-1].endswith("\n"):
                self.parts.append("\n")
            self.parts.append("• ")
        elif t == "a":
            href = ""
            for k, v in attrs:
                if k and k.lower() == "href":
                    href = v or ""
                    break
            self._anchor_href = _clean_url_token(href)
            self._anchor_buf = []

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("script", "style") and self._skip_depth:
            self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if t == "a":
            text = re.sub(r"\s+", " ", "".join(self._anchor_buf)).strip()
            if self._anchor_href:
                self.links.append((self._anchor_href, text))
            self._anchor_href = ""
            self._anchor_buf = []
        elif (t in ("p", "div", "li", "tr", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote")
              and self.parts and not self.parts[-1].endswith("\n")):
            self.parts.append("\n")

    def handle_data(self, data):
        if self._skip_depth:
            return
        self.parts.append(data)
        if self._anchor_href:
            self._anchor_buf.append(data)


def parse_event_description(raw_desc):
    """Normalize HTML or plain-text event descriptions and collect unique safe https:// links."""
    if not isinstance(raw_desc, str) or not raw_desc.strip():
        return "", []
    text = ANGLE_URL_RE.sub(r"\1", raw_desc.replace("\r\n", "\n").replace("\r", "\n"))
    anchor_links = []
    if HTML_HINT_RE.search(text):
        parser = _DescriptionHTMLParser()
        parser.feed(text)
        parser.close()
        text = "".join(parser.parts)
        anchor_links = parser.links
    else:
        text = html.unescape(text)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()[:MAX_DESC_CHARS]

    links = []
    seen = {}
    def add_link(url, label="", kind=None):
        clean_u = safe_event_url(url)
        if not clean_u:
            return
        k = kind or _classify_url_kind(clean_u)
        lbl = label_for_url(clean_u, label, k)
        if clean_u in seen:
            idx = seen[clean_u]
            if label and not links[idx].get("_has_explicit"):
                links[idx]["label"] = lbl
                links[idx]["_has_explicit"] = True
            return
        if len(links) >= MAX_EVENT_LINKS:
            return
        seen[clean_u] = len(links)
        links.append({"url": clean_u, "label": lbl, "kind": k, "_has_explicit": bool(label and label != clean_u)})

    for href, lbl in anchor_links:
        add_link(href, lbl)
    for blob in (cleaned, raw_desc):
        for match in HTTPS_URL_RE.finditer(blob):
            add_link(_clean_url_token(match.group(0)))

    for item in links:
        item.pop("_has_explicit", None)
    return cleaned, links


def format_rrule(raw_rrule):
    """Format an iCalendar RRULE string into a concise Google Calendar-style recurrence label."""
    if not isinstance(raw_rrule, str) or not raw_rrule.strip():
        return ""
    parts = {}
    for seg in raw_rrule.strip().split(";"):
        if "=" in seg:
            k, v = seg.split("=", 1)
            parts[k.strip().upper()] = v.strip().upper()
    freq = parts.get("FREQ", "")
    if freq not in _RRULE_UNITS:
        return "Recurring event" if parts else ""
    try:
        interval = max(1, int(parts.get("INTERVAL", "1")))
    except ValueError:
        interval = 1
    head = _RRULE_WORDS[freq] if interval == 1 else f"Every {interval} {_RRULE_UNITS[freq]}s"
    byday = [d for d in parts.get("BYDAY", "").split(",") if d]
    if byday:
        names = [_RRULE_DAYS.get(d[-2:], d) for d in byday if d[-2:] in _RRULE_DAYS]
        if names:
            if len(names) == 5 and set(names) == {"Monday", "Tuesday", "Wednesday", "Thursday", "Friday"} and freq == "WEEKLY" and interval == 1:
                head = "Every weekday"
            else:
                head = f"{head} on {', '.join(names)}"
    return head


def _parse_cal_address(prop):
    raw = (prop.get_value_as_string() or "").strip()
    email = raw[7:].strip() if raw.lower().startswith("mailto:") else raw
    cn = ""
    if hasattr(prop, "get_parameter_as_string"):
        cn = (prop.get_parameter_as_string("CN") or "").strip()
    if not cn and not email:
        return None
    entry = {"name": cn[:120] or email[:120], "email": email[:180] if "@" in email else ""}
    if hasattr(prop, "get_parameter_as_string"):
        stat = (prop.get_parameter_as_string("PARTSTAT") or "").strip().upper()
        if stat:
            entry["status"] = stat.lower()
    return entry


def _merge_event_links(*link_groups):
    merged = []
    seen = set()
    for group in link_groups:
        for item in group:
            if not isinstance(item, dict):
                continue
            u = safe_event_url(item.get("url", ""))
            if not u or u in seen:
                continue
            seen.add(u)
            kind = item.get("kind") or _classify_url_kind(u)
            merged.append({
                "url": u,
                "label": label_for_url(u, item.get("label", ""), kind),
                "kind": kind,
            })
            if len(merged) >= MAX_EVENT_LINKS:
                return merged
    return merged


def _resolve_tz(tzid, is_utc, default_zone):
    if is_utc:
        return timezone.utc
    if tzid:
        clean = str(tzid).strip().removeprefix("/")
        try:
            return ZoneInfo(clean)
        except (ValueError, ZoneInfoNotFoundError):
            pass
    return default_zone


def build_event_record(
    calendar_id,
    uid,
    summary,
    *,
    all_day,
    start_dt,
    end_dt,
    zone,
    location="",
    url="",
    description="",
    meta=None,
):
    """Construct a normalized calendar_events tuple with UTC bounds and local display coordinates."""
    clean_loc = str(location or "").strip()[:300]
    clean_url = safe_event_url(url)
    clean_desc = str(description or "").strip()[:MAX_DESC_CHARS]
    clean_meta = json.dumps(meta if isinstance(meta, dict) else {}, ensure_ascii=False, allow_nan=False)
    if all_day:
        start_d = start_dt if isinstance(start_dt, date) and not isinstance(start_dt, datetime) else start_dt.date()
        raw_end_d = end_dt if isinstance(end_dt, date) and not isinstance(end_dt, datetime) else end_dt.date()
        if raw_end_d < start_d:
            raise ValueError("Calendar event ends before it starts.")
        # iCalendar DTEND for DATE values is exclusive; convert to inclusive local date.
        end_d = raw_end_d - timedelta(days=1) if raw_end_d > start_d else start_d
        sd, ed = start_d.isoformat(), end_d.isoformat()
        return (
            str(uid)[:300],
            str(calendar_id)[:200],
            (str(summary).strip() or "Untitled event")[:300],
            f"{sd}T00:00:00+00:00",
            f"{ed}T23:59:59+00:00",
            sd,
            ed,
            "",
            "",
            1,
            clean_loc,
            clean_url,
            clean_desc,
            clean_meta,
        )
    start = start_dt.astimezone(timezone.utc)
    end = end_dt.astimezone(timezone.utc)
    if end < start:
        raise ValueError("Calendar event ends before it starts.")
    start_utc, end_utc = start.isoformat(), end.isoformat()
    sd, ed, st, et = local_schedule_bounds(start_utc, end_utc, zone)
    return (
        str(uid)[:300],
        str(calendar_id)[:200],
        (str(summary).strip() or "Untitled event")[:300],
        start_utc,
        end_utc,
        sd,
        ed,
        st,
        et,
        0,
        clean_loc,
        clean_url,
        clean_desc,
        clean_meta,
    )


def _extract_ical_details(comp, ICalGLib, loc="", raw_desc=""):
    prop_links = []
    attach_links = []
    html_link = ""
    conf_url = ""
    recurrence = ""
    status = ""
    organizer = None
    attendees = []
    alt_desc = ""

    if ICalGLib:
        for kind_name in ("URL_PROPERTY", "X_PROPERTY"):
            kind = getattr(ICalGLib.PropertyKind, kind_name, None)
            if kind is None:
                continue
            prop = comp.get_first_property(kind)
            while prop is not None:
                pname = (prop.get_property_name() or "").upper()
                if pname == "X-GOOGLE-CONFERENCE":
                    val = safe_event_url(prop.get_value_as_string() or "")
                    if val:
                        conf_url = conf_url or val
                        prop_links.append({"url": val, "kind": "conference"})
                elif pname == "URL":
                    val = safe_event_url(prop.get_value_as_string() or "")
                    if val:
                        kind_u = _classify_url_kind(val)
                        if kind_u == "calendar" and not html_link:
                            html_link = val
                        elif kind_u == "conference" and not conf_url:
                            conf_url = val
                        prop_links.append({"url": val, "kind": kind_u})
                elif pname == "X-GOOGLE-HTML-LINK":
                    val = safe_event_url(prop.get_value_as_string() or "")
                    if val:
                        html_link = html_link or val
                        prop_links.append({"url": val, "kind": "calendar"})
                elif pname == "X-ALT-DESC" and not raw_desc and not alt_desc:
                    alt_desc = prop.get_value_as_string() or ""
                prop = comp.get_next_property(kind)

        attach_kind = getattr(ICalGLib.PropertyKind, "ATTACH_PROPERTY", None)
        if attach_kind is not None:
            prop = comp.get_first_property(attach_kind)
            while prop is not None:
                val = safe_event_url(prop.get_value_as_string() or "")
                if val:
                    fname = (prop.get_parameter_as_string("FILENAME") or "").strip()
                    attach_links.append({"url": val, "label": fname, "kind": "attachment"})
                prop = comp.get_next_property(attach_kind)

        rrule_kind = getattr(ICalGLib.PropertyKind, "RRULE_PROPERTY", None)
        if rrule_kind is not None:
            prop = comp.get_first_property(rrule_kind)
            if prop is not None:
                recurrence = format_rrule(prop.get_value_as_string() or "")

        status_kind = getattr(ICalGLib.PropertyKind, "STATUS_PROPERTY", None)
        if status_kind is not None:
            prop = comp.get_first_property(status_kind)
            if prop is not None:
                raw_stat = (prop.get_value_as_string() or "").strip().lower()
                if raw_stat in ("tentative", "cancelled"):
                    status = raw_stat

        org_kind = getattr(ICalGLib.PropertyKind, "ORGANIZER_PROPERTY", None)
        if org_kind is not None:
            prop = comp.get_first_property(org_kind)
            if prop is not None:
                org = _parse_cal_address(prop)
                if org:
                    organizer = {"name": org["name"], "email": org["email"]}

        att_kind = getattr(ICalGLib.PropertyKind, "ATTENDEE_PROPERTY", None)
        if att_kind is not None:
            prop = comp.get_first_property(att_kind)
            while prop is not None and len(attendees) < MAX_ATTENDEES:
                att = _parse_cal_address(prop)
                if att:
                    attendees.append(att)
                prop = comp.get_next_property(att_kind)

    desc_clean, desc_links = parse_event_description(raw_desc or alt_desc)
    loc_links = []
    for match in HTTPS_URL_RE.finditer(loc or ""):
        u = _clean_url_token(match.group(0))
        if u:
            loc_links.append({"url": u, "kind": _classify_url_kind(u)})

    if not conf_url:
        for blob in (loc or "", desc_clean):
            m = CONF_URL_RE.search(blob)
            if m:
                val = _clean_url_token(m.group(0))
                if val:
                    conf_url = val
                    break

    all_links = _merge_event_links(prop_links, loc_links, attach_links, desc_links)
    primary_url = conf_url or (all_links[0]["url"] if all_links else "")
    meta = {}
    if all_links:
        meta["links"] = all_links
    if recurrence:
        meta["recurrence"] = recurrence
    if status:
        meta["status"] = status
    if organizer:
        meta["organizer"] = organizer
    if attendees:
        meta["attendees"] = attendees
    if html_link:
        meta["htmlLink"] = html_link
    return primary_url, desc_clean, meta


def _load_eds_modules():
    import gi

    gi.require_version("EDataServer", "1.2")
    gi.require_version("ECal", "2.0")
    gi.require_version("ICalGLib", "3.0")
    from gi.repository import ECal, EDataServer, ICalGLib

    return EDataServer, ECal, ICalGLib


def google_event_link(calendar, uid, occurrence=None):
    """Encode the Google event and calendar IDs, never the local EDS source ID."""
    if not calendar or not re.fullmatch(r"[a-v0-9]+@google\.com", uid):
        return ""
    event = uid.split("@")[0]
    if occurrence:
        if isinstance(occurrence, datetime):
            occurrence = occurrence.astimezone(timezone.utc)
            event += occurrence.strftime("_%Y%m%dT%H%M%SZ")
        else:
            event += occurrence.strftime("_%Y%m%d")
    eid = base64.urlsafe_b64encode(f"{event} {calendar}".encode()).decode().rstrip("=")
    return "https://calendar.google.com/calendar/event?eid=" + eid


def google_calendar_id(src, eds):
    try:
        ext = eds.SOURCE_EXTENSION_WEBDAV_BACKEND
        if src.has_extension(ext):
            dav = src.get_extension(ext)
            if dav.dup_uri().get_host() in ("apidata.googleusercontent.com", "www.google.com", "calendar.google.com"):
                match = re.fullmatch(r"/caldav/v2/([^/]+)/events/?", dav.get_resource_path() or "")
                if match:
                    return unquote(match[1])
    except (AttributeError, TypeError):
        pass
    return ""


def fetch_eds_schedule(zone, start_epoch, end_epoch, checkpoint=None):
    """Read local Evolution Data Server calendars and expanded recurrence instances."""
    EDataServer, ECal, ICalGLib = _load_eds_modules()
    reg = EDataServer.SourceRegistry.new_sync(None)
    goa_names = {
        s.get_uid(): (s.get_display_name() or "")
        for s in reg.list_sources(EDataServer.SOURCE_EXTENSION_GOA)
        if s.get_enabled()
    }
    sources = []
    failed = {}
    events = {}
    stamp_iso = now().isoformat()

    for src in reg.list_sources(EDataServer.SOURCE_EXTENSION_CALENDAR):
        if checkpoint:
            checkpoint()
        if not src.get_enabled():
            continue
        cal_ext = src.get_extension(EDataServer.SOURCE_EXTENSION_CALENDAR)
        backend = (cal_ext.get_backend_name() or "").strip().lower()
        if backend not in ALLOWED_BACKENDS:
            continue
        cal_id = src.get_uid()
        cal_name = (src.get_display_name() or "Calendar").strip() or "Calendar"
        cal_color = normalize_color(cal_ext.get_color())
        parent_uid = src.get_parent() if hasattr(src, "get_parent") else ""
        account = goa_names.get(parent_uid, "")
        source = (cal_id, cal_name, cal_color, backend, account, 1, stamp_iso)
        try:
            client = ECal.Client.connect_sync(src, ECal.ClientSourceType.EVENTS, 5, None)
        except Exception:
            failed[cal_id] = source
            continue
        google_id = google_calendar_id(src, EDataServer)
        callback_errors = []

        def read_instance(comp, istart, iend, *_, cal_id=cal_id, cal_name=cal_name):
            if checkpoint:
                checkpoint()
            uid = comp.get_uid() or f"{cal_name}:{istart.as_ical_string()}"
            summary = comp.get_summary() or "Untitled event"
            loc = comp.get_location() or ""
            raw_desc = comp.get_description() or ""
            url, desc_clean, meta = _extract_ical_details(comp, ICalGLib, loc, raw_desc)
            all_day = bool(istart.is_date())
            if all_day:
                s_val = date(istart.get_year(), istart.get_month(), istart.get_day())
                e_val = date(iend.get_year(), iend.get_month(), iend.get_day())
            else:
                s_tz = _resolve_tz(istart.get_tzid(), istart.is_utc(), zone)
                e_tz = _resolve_tz(iend.get_tzid(), iend.is_utc(), zone)
                s_val = datetime(
                    istart.get_year(), istart.get_month(), istart.get_day(),
                    istart.get_hour(), istart.get_minute(), istart.get_second(),
                    tzinfo=s_tz,
                )
                e_val = datetime(
                    iend.get_year(), iend.get_month(), iend.get_day(),
                    iend.get_hour(), iend.get_minute(), iend.get_second(),
                    tzinfo=e_tz,
                )
            if google_id and not meta.get("htmlLink"):
                occurrence = s_val if meta.get("recurrence") else None
                rid = comp.get_recurrenceid() if hasattr(comp, "get_recurrenceid") else None
                if rid and not rid.is_null_time():
                    occurrence = date(rid.get_year(), rid.get_month(), rid.get_day())
                    if not rid.is_date():
                        tz = _resolve_tz(rid.get_tzid(), rid.is_utc(), zone)
                        occurrence = datetime.combine(occurrence, dt_time(rid.get_hour(), rid.get_minute(),
                                                                          rid.get_second()), tz)
                link = google_event_link(google_id, uid, occurrence)
                if link:
                    meta["htmlLink"] = link
            rec = build_event_record(
                cal_id, uid, summary,
                all_day=all_day, start_dt=s_val, end_dt=e_val, zone=zone,
                location=loc, url=url, description=desc_clean, meta=meta,
            )
            events[(rec[1], rec[0], rec[3], rec[5])] = rec
            return True

        def on_instance(*args, read_instance=read_instance, callback_errors=callback_errors):
            try:
                return read_instance(*args)
            except Exception as exc:
                callback_errors.append(exc)
                return False

        try:
            client.generate_instances_sync(start_epoch, end_epoch, None, on_instance)
        except Exception:
            failed[cal_id] = source
            continue
        if checkpoint:
            checkpoint()
        if callback_errors:
            failed[cal_id] = source
            continue
        sources.append(source)

    return sources, list(events.values()), "Evolution Data Server", failed


def _cli_bounds(raw_start, raw_end, zone):
    if not isinstance(raw_start, str) or not raw_start:
        raise ValueError("Calendar event is missing a start date.")
    if len(raw_start) == 10:
        start = date.fromisoformat(raw_start)
        end = date.fromisoformat(raw_end) if raw_end is not None else start
        return True, start, end
    if not isinstance(raw_end, str) or len(raw_end) <= 10:
        raise ValueError("Calendar event is missing an end time.")
    start = datetime.fromisoformat(raw_start.replace("Z", "+00:00"))
    end = datetime.fromisoformat(raw_end.replace("Z", "+00:00"))
    if start.tzinfo is None:
        start = start.replace(tzinfo=zone)
    if end.tzinfo is None:
        end = end.replace(tzinfo=zone)
    return False, start, end


def parse_gcalendar_cli_json(items, zone, *, failed=None):
    """Parse JSON objects emitted by `gcalendar --output json` into calendar_sources & calendar_events."""
    if not isinstance(items, list):
        raise ValueError("Expected a list from gcalendar.")
    if failed is None:
        failed = {}
    calendars = {}
    stamp_iso = now().isoformat()
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("calendar") or "", str):
            raise ValueError("Expected an event from gcalendar.")
        cal_name = (item.get("calendar") or "Google Calendar").strip() or "Google Calendar"
        cal_id = "gcal:" + cal_name.lower()
        _, rows = calendars.setdefault(cal_id, (cal_name, []))
        rows.append(item)

    sources = []
    events = []
    for cal_id, (cal_name, rows) in calendars.items():
        source = (cal_id, cal_name, DEFAULT_COLOR, "gcalendar", "", 1, stamp_iso)
        try:
            events.extend(_cli_events(cal_id, rows, zone))
        except (ValueError, TypeError, AttributeError, OverflowError):
            # Never replace an entire window with a partial calendar.
            failed[cal_id] = source
        else:
            sources.append(source)
    return sources, events


def _cli_events(cal_id, items, zone):
    events = {}
    for item in items:
        raw_start = item.get("start")
        all_day, s_val, e_val = _cli_bounds(raw_start, item.get("end"), zone)
        uid = item.get("id") or f"{cal_id}:{raw_start}:{item.get('summary', '')}"
        loc = item.get("location") or ""
        desc_clean, desc_links = parse_event_description(item.get("description") or "")
        extra_links = []
        hangout = safe_event_url(item.get("hangoutLink") or "")
        if hangout:
            extra_links.append({"url": hangout, "kind": "conference"})
        conf_data = item.get("conferenceData")
        if isinstance(conf_data, dict):
            for ep in conf_data.get("entryPoints") or []:
                if isinstance(ep, dict):
                    ep_u = safe_event_url(ep.get("uri") or "")
                    if ep_u:
                        extra_links.append({"url": ep_u, "label": ep.get("label") or "", "kind": "conference"})
        html_link = safe_event_url(item.get("htmlLink") or "")
        if html_link:
            extra_links.append({"url": html_link, "kind": "calendar"})
        for att in item.get("attachments") or []:
            if isinstance(att, dict):
                au = safe_event_url(att.get("fileUrl") or "")
                if au:
                    extra_links.append({"url": au, "label": att.get("title") or "", "kind": "attachment"})
        loc_links = [{"url": _clean_url_token(m.group(0)), "kind": "link"} for m in HTTPS_URL_RE.finditer(loc)]
        all_links = _merge_event_links(extra_links, loc_links, desc_links)
        primary_url = hangout or (extra_links[0]["url"] if extra_links else "") or (all_links[0]["url"] if all_links else "")
        meta = {}
        if all_links:
            meta["links"] = all_links
        if html_link:
            meta["htmlLink"] = html_link
        raw_stat = str(item.get("status") or "").strip().lower()
        if raw_stat in ("tentative", "cancelled"):
            meta["status"] = raw_stat
        rec_list = item.get("recurrence")
        if isinstance(rec_list, list):
            for rr in rec_list:
                if isinstance(rr, str) and rr.upper().startswith("RRULE:"):
                    fmt = format_rrule(rr[6:])
                    if fmt:
                        meta["recurrence"] = fmt
                        break
        org = item.get("organizer")
        if isinstance(org, dict) and (org.get("displayName") or org.get("email")):
            meta["organizer"] = {
                "name": str(org.get("displayName") or org.get("email") or "")[:120],
                "email": str(org.get("email") or "")[:180],
            }
        atts = []
        for att in item.get("attendees") or []:
            if isinstance(att, dict) and (att.get("displayName") or att.get("email")):
                atts.append({
                    "name": str(att.get("displayName") or att.get("email") or "")[:120],
                    "email": str(att.get("email") or "")[:180],
                    "status": str(att.get("responseStatus") or "").lower(),
                })
                if len(atts) >= MAX_ATTENDEES:
                    break
        if atts:
            meta["attendees"] = atts
        rec = build_event_record(
            cal_id, uid, item.get("summary") or "Untitled event",
            all_day=all_day, start_dt=s_val, end_dt=e_val, zone=zone,
            location=loc, url=primary_url, description=desc_clean, meta=meta,
        )
        events[(rec[1], rec[0], rec[3], rec[5])] = rec
    return events.values()


def fetch_cli_schedule(zone, *, failed=None):
    """Fallback reader via `/usr/bin/gcalendar --output json` when EDS is unavailable."""
    exe = shutil.which("gcalendar")
    if not exe:
        raise SyncError("needs_configuration", "Sign in to Google in Online Accounts or install gcalendar.")
    proc = subprocess.run(
        [exe, "--no-of-days", str(SYNC_FUTURE_DAYS), "--output", "json"],
        capture_output=True, text=True, timeout=20, check=False,
    )
    if proc.returncode != 0:
        raise SyncError("authentication_required", "Sign in to Google in Online Accounts or gcalendar.")
    items = json.loads(proc.stdout)
    sources, events = parse_gcalendar_cli_json(items, zone, failed=failed)
    return sources, events, "gcalendar CLI"


def sync(db, cfg, checkpoint=None, *, fetcher=None, before_commit=None):
    """Synchronize calendar sources & events into SQLite and return a human-readable status note."""
    if not cfg.get("gcal-enabled", True):
        return "Google Calendar sync is paused."
    zone = get_zone(cfg.get("timezone", ""))
    today = now().astimezone(zone).date()
    first = today - timedelta(days=SYNC_PAST_DAYS)
    last = today + timedelta(days=SYNC_FUTURE_DAYS)
    start_epoch = int(datetime.combine(first, dt_time.min, zone).timestamp())
    # EDS may include an occurrence exactly at the end boundary.
    end_epoch = int(datetime.combine(last + timedelta(days=1), dt_time.min, zone).timestamp()) - 1
    failed = {}
    if fetcher is not None:
        sources, events, backend_label = fetcher(zone, start_epoch, end_epoch)
    else:
        try:
            from gi.repository import GLib
            try:
                sources, events, backend_label, failed = fetch_eds_schedule(zone, start_epoch, end_epoch, checkpoint)
            except GLib.Error as exc:
                raise SyncError("disconnected", "Calendar service is unavailable. Showing cached events.") from exc
        except (ImportError, ValueError):
            sources, events = [], []
        if not sources and not failed:
            sources, events, backend_label = fetch_cli_schedule(zone, failed=failed)
            first = today
            last = today + timedelta(days=SYNC_FUTURE_DAYS - 1)
    if not sources and not failed:
        raise SyncError("needs_configuration", "Connect a Google account in Online Accounts to load calendars.")

    first_day, last_day = first.isoformat(), last.isoformat()
    good_ids = {item[0] for item in sources}
    normalized_events = [ev if len(ev) >= 14 else (*ev, "", "{}") for ev in events if ev[1] in good_ids and ev[6] >= first_day and ev[5] <= last_day]
    with transaction(db):
        if checkpoint:
            checkpoint()
        if before_commit:
            before_commit()
        stale_ids = [r[0] for r in db.execute(
            "SELECT id FROM calendar_sources WHERE enabled=1 AND sync_error=''"
        ) if r[0] not in good_ids]
        db.executemany("UPDATE calendar_sources SET sync_error='Calendar unavailable. Showing cached events.' WHERE id=?",
                       [(cid,) for cid in stale_ids])
        for source in failed.values():
            db.execute("""INSERT OR IGNORE INTO calendar_sources
                          (id,name,color,backend,account,enabled,updated_at,sync_error)
                          VALUES (?,?,?,?,?,?,'','Calendar unavailable.')""", source[:6])
        wanted_by_calendar = {cid: set() for cid in good_ids}
        for event in normalized_events:
            wanted_by_calendar[event[1]].add(tuple(event))
        changed_ids = set()
        for cal_id, wanted in wanted_by_calendar.items():
            existing = {tuple(row) for row in db.execute(
                """SELECT id,calendar_id,summary,start_utc,end_utc,start_date,end_date,start_time,
                          end_time,all_day,location,url,description,meta_json
                   FROM calendar_events WHERE calendar_id=? AND end_date>=? AND start_date<=?""",
                (cal_id, first_day, last_day),
            )}
            if existing != wanted:
                db.execute("DELETE FROM calendar_events WHERE calendar_id=? AND end_date>=? AND start_date<=?",
                           (cal_id, first_day, last_day))
                changed_ids.add(cal_id)
        db.executemany(
            """INSERT INTO calendar_sources(id,name,color,backend,account,enabled,updated_at,covered_from,covered_through)
               VALUES (?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,backend=excluded.backend,
                 account=excluded.account,enabled=excluded.enabled,updated_at=excluded.updated_at,sync_error='',
                 covered_from=CASE WHEN covered_through >= excluded.covered_from
                     AND covered_from <= excluded.covered_through
                     THEN min(covered_from, excluded.covered_from) ELSE excluded.covered_from END,
                 covered_through=CASE WHEN covered_through >= excluded.covered_from
                     AND covered_from <= excluded.covered_through
                     THEN max(covered_through, excluded.covered_through) ELSE excluded.covered_through END""",
            [(*source, first_day, last_day) for source in sources],
        )
        db.executemany(
            """INSERT OR REPLACE INTO calendar_events
               (id,calendar_id,summary,start_utc,end_utc,start_date,end_date,start_time,end_time,
                all_day,location,url,description,meta_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            [event for event in normalized_events if event[1] in changed_ids],
        )
        stale = db.execute("SELECT count(*) FROM calendar_sources WHERE sync_error!='' AND enabled=1").fetchone()[0]
    if not sources:
        raise SyncError("disconnected", "Calendars are unavailable. Showing cached events.")
    note = f"{backend_label} · {len(sources)} calendars · {len(normalized_events)} events"
    return note + (f" · {stale} cached calendars" if stale else "")
