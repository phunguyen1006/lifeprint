'use strict';

const UI=require('./workspace');

const {Clutter, Gio, GLib, Gtk, Pango, PangoCairo, St} = imports.gi;
const Cairo = imports.cairo;
const Cal = require('./calendar');

const DAY = 86400000;
const SCHEDULE_MODES = {month: 'Month', week: 'Week', plan:'Plan'};
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const asDate = day => new Date(day + 'T00:00:00Z');
const asDay = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (day, delta) => asDay(asDate(day).getTime() + delta * DAY);
const weekdayMon0 = d => (d.getUTCDay() + 6) % 7;

const SHORT_DATE_FMT = new Intl.DateTimeFormat('en-US', {weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'});
const FULL_DATE_FMT = new Intl.DateTimeFormat('en-US', {weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
const HTTPS_URL_RE = /https:\/\/[^\s<>"']+/gi;

function eventKey(ev) {
    if (!ev) return '';
    if (ev.startUTC) return [ev.cal || '',ev.id || '',ev.startUTC].join('|');
    return [ev.cal || '', ev.id || '', ev.origStartDate || ev.startDate || '', ev.origStartTime || ev.startTime || ''].join('|');
}

function cleanEventUrl(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.trim().replace(/[.,;:!?]+$/, '');
    while (s.endsWith(')') && (s.match(/\(/g) || []).length < (s.match(/\)/g) || []).length) {
        s = s.slice(0, -1).replace(/[.,;:!?]+$/, '');
    }
    if (!/^https:\/\/[^\s<>"']+$/i.test(s) || s.length > 512) return '';
    return s;
}

function labelForLink(url, explicitLabel = '', kind = 'link') {
    const lbl = String(explicitLabel || '').replace(/\s+/g, ' ').trim();
    if (lbl && lbl !== url && !/^https:\/\//i.test(lbl)) return lbl.slice(0, 120);
    const m = /^https:\/\/([^/?#]+)([^?#]*)/i.exec(url || '');
    const host = (m ? m[1] : '').toLowerCase().replace(/^www\./, '');
    const path = (m ? m[2] : '').toLowerCase();
    if (host === 'meet.google.com') return 'Join with Google Meet';
    if (host === 'zoom.us' || host.endsWith('.zoom.us')) return 'Join Zoom meeting';
    if (host === 'teams.microsoft.com') return 'Join Microsoft Teams';
    if (host === 'webex.com' || host.endsWith('.webex.com')) return 'Join Webex meeting';
    if (host === 'app.todoist.com' || host === 'todoist.com') return 'Open in Todoist';
    if (host === 'calendar.google.com') return 'Open in Google Calendar';
    if (host === 'docs.google.com') {
        if (path.includes('/spreadsheets')) return 'Open Google Sheet';
        if (path.includes('/presentation')) return 'Open Google Slides';
        if (path.includes('/forms')) return 'Open Google Form';
        return 'Open Google Doc';
    }
    if (host === 'drive.google.com') return 'Open in Google Drive';
    if (host === 'classroom.google.com') return 'Open in Google Classroom';
    if (host === 'github.com') return 'Open on GitHub';
    if (host === 'youtube.com' || host === 'youtu.be') return 'Watch on YouTube';
    if (host === 'notion.so' || host === 'notion.site') return 'Open in Notion';
    if (kind === 'conference') return host ? `Join meeting (${host})` : 'Join meeting';
    if (kind === 'attachment') return host ? `Attachment (${host})` : 'Attachment';
    return host || 'Open link';
}

function classifyLinkKind(url, fallback = 'link') {
    const m = /^https:\/\/([^/?#]+)/i.exec(url || '');
    const host = (m ? m[1] : '').toLowerCase().replace(/^www\./, '');
    if (host === 'meet.google.com' || host === 'zoom.us' || host === 'teams.microsoft.com' ||
        host.endsWith('.zoom.us') || host.endsWith('.webex.com')) return 'conference';
    if (host === 'calendar.google.com') return 'calendar';
    return fallback;
}

function eventLinks(ev) {
    if (!ev) return [];
    const merged = [];
    const seen = new Set();
    const pushLink = (rawUrl, rawLabel = '', rawKind = '') => {
        const u = cleanEventUrl(rawUrl);
        if (!u || seen.has(u)) return;
        seen.add(u);
        const kind = rawKind || classifyLinkKind(u);
        merged.push({url: u, label: labelForLink(u, rawLabel, kind), kind});
    };
    if (Array.isArray(ev.links)) {
        for (const item of ev.links) {
            if (item && typeof item === 'object') pushLink(item.url, item.label, item.kind);
        }
    }
    if (ev.url) pushLink(ev.url);
    if (ev.htmlLink) pushLink(ev.htmlLink, '', 'calendar');
    for (const blob of [ev.loc, ev.desc]) {
        if (typeof blob !== 'string' || !blob) continue;
        for (const m of blob.matchAll(HTTPS_URL_RE)) pushLink(m[0]);
    }
    return merged;
}

function formatDurationMinutes(mins) {
    const m = Math.max(0, Math.round(Number(mins) || 0));
    if (m <= 0) return '';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem ? `${h}h ${rem}m` : `${h}h`;
}

function formatEventWhen(ev) {
    if (!ev) return '';
    const sDate = ev.origStartDate || ev.startDate;
    const eDate = ev.origEndDate || ev.endDate || sDate;
    const sTime = ev.origStartTime !== undefined ? ev.origStartTime : (ev.startTime || '');
    const eTime = ev.origEndTime !== undefined ? ev.origEndTime : (ev.endTime || '');
    const isAllDay = ev.origAllDay !== undefined ? Boolean(ev.origAllDay) : Boolean(ev.allDay);
    if (!sDate) return isAllDay ? 'All day' : `${sTime}${eTime ? ' – ' + eTime : ''}`;

    if (isAllDay) {
        if (sDate === eDate) return `${FULL_DATE_FMT.format(asDate(sDate))}  ·  All day`;
        const sameYear = sDate.slice(0, 4) === eDate.slice(0, 4);
        const span = sameYear
            ? `${SHORT_DATE_FMT.format(asDate(sDate))} – ${SHORT_DATE_FMT.format(asDate(eDate))}, ${eDate.slice(0, 4)}`
            : `${SHORT_DATE_FMT.format(asDate(sDate))}, ${sDate.slice(0, 4)} – ${SHORT_DATE_FMT.format(asDate(eDate))}, ${eDate.slice(0, 4)}`;
        return `${span}  ·  All day`;
    }
    if (sDate === eDate) {
        const startM = parseMinutes(sTime);
        const endM = parseMinutes(eTime);
        const dur = (sTime && eTime && endM > startM) ? formatDurationMinutes(endM - startM) : '';
        const timePart = sTime ? `${sTime}${eTime ? ' – ' + eTime : ''}` : '';
        return `${FULL_DATE_FMT.format(asDate(sDate))}${timePart ? '  ·  ' + timePart : ''}${dur ? ` (${dur})` : ''}`;
    }
    return `${SHORT_DATE_FMT.format(asDate(sDate))}${sTime ? ', ' + sTime : ''} – ${SHORT_DATE_FMT.format(asDate(eDate))}${eTime ? ', ' + eTime : ''}`;
}

function sortScheduleCalendars(calendars) {
    const hasActiveSameName = new Set(
        (calendars || []).filter(c => c.count > 0).map(c => String(c.name || '').trim().toLowerCase())
    );
    const sorted = [...(calendars || [])].filter(c =>
        c.count > 0 || (c.backend === 'caldav' && !hasActiveSameName.has(String(c.name || '').trim().toLowerCase()))
    );
    sorted.sort((a, b) => (b.count > 0) - (a.count > 0) || b.count - a.count || a.name.localeCompare(b.name));
    return sorted;
}

function googleLink(ev) {
    const link=cleanEventUrl(ev?.htmlLink);
    return /^https:\/\/(?:calendar|www)\.google\.com\/calendar\/(?:u\/\d+\/)?(?:event\?|r\/eventedit\/|eventedit\/)/i.test(link)?link:'';
}

function openSafeUrl(url) {
    if (!/^https:\/\//i.test(url || '')) return false;
    try {
        Gio.AppInfo.launch_default_for_uri(url, null);
        return true;
    } catch (e) {
        return false;
    }
}

function parseHexRgb(hex, fallback = [0.48, 0.65, 0.88]) {
    if (typeof hex !== 'string') return fallback;
    const raw = hex.trim().replace(/^#/, '');
    if (raw.length === 3 && /^[0-9a-f]+$/i.test(raw)) {
        return [0, 1, 2].map(i => parseInt(raw[i] + raw[i], 16) / 255);
    }
    if (raw.length >= 6 && /^[0-9a-f]+$/i.test(raw)) {
        return [0, 2, 4].map(i => parseInt(raw.slice(i, i + 2), 16) / 255);
    }
    return fallback;
}

function parseMinutes(hhmm) {
    if (!hhmm || hhmm.length < 4) return 0;
    const parts = hhmm.split(':');
    return Math.max(0, Math.min(24 * 60, (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0)));
}

function periodRange(mode, anchorDay) {
    const anchor = anchorDay || '2026-01-01';
    if (mode==='plan') return {mode, start:anchor, end:anchor, dates:[anchor],
        title:MONTH_SHORT[Number(anchor.slice(5,7))-1]+' '+Number(anchor.slice(8))+', '+anchor.slice(0,4), year:Number(anchor.slice(0,4))};
    const d = asDate(anchor);
    if (mode === 'week') {
        const start = addDays(anchor, -weekdayMon0(d));
        const end = addDays(start, 6);
        const dates = Array.from({length: 7}, (_, i) => addDays(start, i));
        const ds = asDate(start), de = asDate(end);
        const title = ds.getUTCFullYear() === de.getUTCFullYear()
            ? (ds.getUTCMonth() === de.getUTCMonth()
                ? `${MONTH_SHORT[ds.getUTCMonth()]} ${ds.getUTCDate()}–${de.getUTCDate()}, ${ds.getUTCFullYear()}`
                : `${MONTH_SHORT[ds.getUTCMonth()]} ${ds.getUTCDate()} – ${MONTH_SHORT[de.getUTCMonth()]} ${de.getUTCDate()}, ${de.getUTCFullYear()}`)
            : `${MONTH_SHORT[ds.getUTCMonth()]} ${ds.getUTCDate()}, ${ds.getUTCFullYear()} – ${MONTH_SHORT[de.getUTCMonth()]} ${de.getUTCDate()}, ${de.getUTCFullYear()}`;
        return {mode: 'week', start, end, dates, title, year: ds.getUTCFullYear()};
    }
    const y = d.getUTCFullYear(), m = d.getUTCMonth();
    const first = new Date(Date.UTC(y, m, 1));
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const start = asDay(first.getTime());
    const end = asDay(Date.UTC(y, m, lastDay));
    const offset = weekdayMon0(first);
    const weeks = Math.ceil((offset + lastDay) / 7);
    const gridStart = addDays(start, -offset);
    const gridDates = Array.from({length: weeks * 7}, (_, i) => addDays(gridStart, i));
    return {
        mode: 'month',
        start,
        end,
        year: y,
        month: m,
        weeks,
        gridStart,
        gridEnd: gridDates[gridDates.length - 1],
        gridDates,
        title: `${MONTH_NAMES[m]} ${y}`
    };
}

function movePeriod(mode, anchorDay, delta) {
    if (mode==='plan') return addDays(anchorDay,delta);
    if (mode === 'week') return addDays(anchorDay, delta * 7);
    const d = asDate(anchorDay);
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + delta, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(d.getUTCDate(), last));
    return asDay(target.getTime());
}

function parseHiddenCalendars(raw) {
    const out = new Set();
    if (!raw || typeof raw !== 'string') return out;
    for (const part of raw.split(',')) {
        const token = part.trim().toLowerCase();
        if (token) out.add(token);
    }
    return out;
}

function isCalendarHidden(cal, hiddenSet) {
    if (!hiddenSet || !hiddenSet.size || !cal) return false;
    return hiddenSet.has(String(cal.id || '').toLowerCase()) ||
        hiddenSet.has(String(cal.name || '').trim().toLowerCase());
}

function sortDayEvents(a, b) {
    if (Boolean(a.allDay) !== Boolean(b.allDay)) return a.allDay ? -1 : 1;
    const st = (a.startTime || '').localeCompare(b.startTime || '');
    if (st !== 0) return st;
    return (a.title || '').localeCompare(b.title || '');
}

function groupEventsByDay(events, startDate, endDate, calendarMap, hiddenSet) {
    const map = Object.create(null);
    for (const ev of (events || [])) {
        if (ev.endDate < startDate || ev.startDate > endDate) continue;
        const cal = calendarMap?.[ev.cal];
        if (cal && (cal.enabled===false || isCalendarHidden(cal, hiddenSet))) continue;
        if (hiddenSet && hiddenSet.has(String(ev.cal || '').toLowerCase())) continue;
        const allDay = Boolean(ev.allDay);
        const startTime = ev.startTime || '';
        const endTime = ev.endTime || '';
        const from = ev.startDate < startDate ? startDate : ev.startDate;
        const to = ev.endDate > endDate ? endDate : ev.endDate;
        let cur = from;
        let guard = 0;
        while (cur <= to && guard++ < 120) {
            // Clip to the civil day without changing the provider's all-day flag.
            // Midnight can be 24:00 on this day or 00:00 on the following day.
            const continued = !allDay && cur > ev.startDate;
            if (continued && cur === ev.endDate && endTime === '00:00') break;
            if (!map[cur]) map[cur] = [];
            map[cur].push({
                ...ev,
                title: ev.completed?'✓ '+ev.title:ev.title,
                allDay,
                startTime: continued ? '00:00' : startTime,
                endTime: !allDay && cur < ev.endDate ? '24:00' : endTime,
                origStartDate: ev.startDate,
                origEndDate: ev.endDate,
                origStartTime: startTime,
                origEndTime: endTime,
                origAllDay: allDay,
                calName: cal?.name || 'Calendar',
                calColor: ev.habitColor || cal?.color || '#7BA7E1',
                calAccount: cal?.account || ''
            });
            cur = addDays(cur, 1);
        }
    }
    for (const k of Object.keys(map)) map[k].sort(sortDayEvents);
    return map;
}

function layoutDayTimedEvents(dayEvents) {
    const timed = (dayEvents || []).filter(ev => !ev.allDay).map(ev => {
        const startMin = parseMinutes(ev.startTime);
        const rawEnd = parseMinutes(ev.endTime);
        const endMin = Math.max(startMin + 22, rawEnd > startMin ? rawEnd : startMin + 45);
        return {ev, startMin, endMin, col: 0, cols: 1};
    }).sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

    let cluster = [];
    let clusterEnd = -1;
    const flush = () => {
        if (!cluster.length) return;
        const activeCols = [];
        for (const item of cluster) {
            let placed = -1;
            for (let i = 0; i < activeCols.length; i++) {
                if (activeCols[i] <= item.startMin) {
                    placed = i;
                    activeCols[i] = item.endMin;
                    break;
                }
            }
            if (placed < 0) {
                placed = activeCols.length;
                activeCols.push(item.endMin);
            }
            item.col = placed;
        }
        const total = Math.max(1, activeCols.length);
        for (const item of cluster) item.cols = total;
        cluster = [];
    };

    for (const item of timed) {
        if (cluster.length && item.startMin >= clusterEnd) flush();
        cluster.push(item);
        clusterEnd = Math.max(clusterEnd, item.endMin);
    }
    flush();
    return timed;
}

function weekHourBounds(dayMap, dates, nowMin = null, includeNow = false) {
    let minH = 7;
    let maxH = 22;
    for (const day of dates) {
        for (const ev of (dayMap[day] || [])) {
            if (ev.allDay) continue;
            const sh = Math.floor(parseMinutes(ev.startTime) / 60);
            const em = parseMinutes(ev.endTime);
            const eh = Math.ceil(em / 60);
            if (sh < minH) minH = Math.max(0, sh);
            if (eh > maxH) maxH = Math.min(24, Math.max(eh, minH + 4));
        }
    }
    if (includeNow && nowMin !== null && nowMin !== undefined && nowMin >= 0) {
        const nh = Math.floor(Math.min(1439, nowMin) / 60);
        if (nh < minH) minH = Math.max(0, nh);
        if (nh + 1 > maxH) maxH = Math.min(24, nh + 1);
    }
    return [minH, Math.max(minH + 6, maxH)];
}

function minimalPalette(theme) {
    const light = Boolean(theme?.light);
    const tc = Cal.themeColors(theme, light);
    const binary = Boolean(theme?.binaryOnly);
    const sharp = theme?.maxRadius === 0;
    const hairlineAlpha = binary ? 0.55 : (theme?.seamless ? 0.62 : 0.52);
    return {
        light,
        binary,
        sharp,
        font: theme?.cairoFont || 'Sans',
        chipRadius: sharp ? 0 : Math.min(3, theme?.defaultRadius ?? 2),
        panelBg: binary ? [0, 0, 0, 0] : [...tc.ink, light ? 0.035 : 0.055],
        weekendBg: binary ? [0, 0, 0, 0] : [...tc.ink, light ? 0.018 : 0.024],
        selectedFill: [...tc.ink, light ? 0.065 : 0.08],
        hoverFill: [...tc.ink, light ? 0.035 : 0.045],
        hairline: [...tc.outline, hairlineAlpha],
        hairlineStrong: [...tc.outline, binary ? 0.90 : 0.72],
        ink: [...tc.ink, 1],
        muted: [...tc.muted, 1],
        dim: [...tc.muted, binary ? 0.65 : 0.58],
        todayFill: [...tc.ink, 1],
        todayInk: [...tc.ground, 1],
        selectStroke: [...tc.ink, 0.92],
        nowLine: binary ? [...tc.ink, 1] : (light ? [0.88, 0.24, 0.22, 1] : [0.97, 0.38, 0.34, 1]),
        nowGuide: binary ? [...tc.ink, 0.38] : (light ? [0.88, 0.24, 0.22, 0.26] : [0.97, 0.38, 0.34, 0.28]),
        nowBadgeInk: binary ? [...tc.ground, 1] : [1, 1, 1, 1],
        chipSurface: [...tc.ground, theme?.seamless ? 0.55 : 0.76]
    };
}

function paintMarkerDot(cr, cx, cy, size, sharp, rgba) {
    cr.setSourceRGBA(rgba[0], rgba[1], rgba[2], rgba[3] ?? 1);
    if (sharp) {
        cr.rectangle(cx - size / 2, cy - size / 2, size, size);
    } else {
        cr.arc(cx, cy, size / 2, 0, 2 * Math.PI);
    }
    cr.fill();
}

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(w / 2, h / 2, Math.max(0, r));
    if (rad < 0.5) {
        cr.rectangle(x, y, w, h);
        return;
    }
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function drawPango(cr, text, x, y, maxW, fontDescStr, rgba, opts = {}) {
    if (!text) return;
    const layout = PangoCairo.create_layout(cr);
    layout.set_font_description(Pango.FontDescription.from_string(fontDescStr));
    layout.set_text(text, -1);
    if (maxW > 0) {
        layout.set_width(Math.round(maxW * Pango.SCALE));
        layout.set_ellipsize(Pango.EllipsizeMode.END);
    }
    if (opts.align === 'right') layout.set_alignment(Pango.Alignment.RIGHT);
    else if (opts.align === 'center') layout.set_alignment(Pango.Alignment.CENTER);
    cr.setSourceRGBA(rgba[0], rgba[1], rgba[2], rgba[3] ?? 1);
    cr.moveTo(Math.round(x), Math.round(y));
    PangoCairo.show_layout(cr, layout);
}

function paintMonthCanvas(cr, width, height, state) {
    cr.save();
    cr.setOperator(Cairo.Operator.CLEAR);
    cr.paint();
    cr.setOperator(Cairo.Operator.OVER);

    const pal = minimalPalette(state.theme);
    const scale = state.scale || 1;
    const range = state.range;
    const showWeekends = state.showWeekends !== false;
    const visibleCols = showWeekends ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
    const colCount = visibleCols.length;
    const rows = range.weeks || 6;
    const headerH = Math.round(24 * scale);
    const gridW = Math.max(120, width);
    const gridH = Math.max(120, height - headerH);
    const cellW = gridW / colCount;
    const cellH = gridH / rows;
    const fontPx = Math.max(9, Math.round((state.fontSize || 11) * scale));
    const hitCells = [];
    const hitEvents = [];

    // Weekday header labels
    visibleCols.forEach((wdIdx, c) => {
        const cx = c * cellW;
        drawPango(cr, WEEKDAYS[wdIdx].toUpperCase(), cx + 6 * scale, Math.round((headerH - fontPx * 1.15) / 2),
            cellW - 8 * scale, `${pal.font} Semi-Bold ${Math.max(8, fontPx - 2)}px`, pal.muted);
    });

    // Subtle crisp hairlines
    cr.setLineWidth(Math.max(1, 0.8 * scale));
    cr.setSourceRGBA(...pal.hairline);
    cr.moveTo(0, headerH);
    cr.lineTo(gridW, headerH);
    cr.stroke();

    for (let r = 0; r < rows; r++) {
        for (let ci = 0; ci < colCount; ci++) {
            const wdIdx = visibleCols[ci];
            const date = range.gridDates[r * 7 + wdIdx];
            const x = ci * cellW;
            const y = headerH + r * cellH;
            hitCells.push({date, x, y, w: cellW, h: cellH});

            const inMonth = Number(date.slice(5, 7)) - 1 === range.month;
            const isToday = date === state.today;
            const isSelected = date === state.selectedDate;
            const isHover = date === state.hoverDate;
            const isWeekend = wdIdx >= 5;

            if (isSelected) {
                cr.setSourceRGBA(...pal.selectedFill);
                cr.rectangle(x, y, cellW, cellH);
                cr.fill();
            } else if (isHover) {
                cr.setSourceRGBA(...pal.hoverFill);
                cr.rectangle(x, y, cellW, cellH);
                cr.fill();
            } else if (isWeekend) {
                cr.setSourceRGBA(...pal.weekendBg);
                cr.rectangle(x, y, cellW, cellH);
                cr.fill();
            }

            // Day number header inside cell
            const dayNum = String(Number(date.slice(8, 10)));
            const padX = Math.round(6 * scale);
            const padY = Math.round(4 * scale);
            const badgeSize = Math.round(Math.max(17 * scale, fontPx * 1.45));
            if (isToday) {
                const rad = pal.sharp ? 0 : Math.round(badgeSize / 2);
                roundedRect(cr, x + padX - 1, y + padY, badgeSize + 2 * scale, badgeSize, rad);
                cr.setSourceRGBA(...pal.todayFill);
                cr.fill();
                drawPango(cr, dayNum, x + padX - 1, y + padY + Math.max(0, (badgeSize - fontPx * 1.2) / 2),
                    badgeSize + 2 * scale, `${pal.font} Bold ${Math.max(9, fontPx - 1)}px`, pal.todayInk, {align: 'center'});
            } else {
                const textColor = inMonth ? pal.ink : pal.dim;
                const weight = isSelected ? 'Bold' : 'Normal';
                drawPango(cr, dayNum, x + padX, y + padY, cellW - padX * 2,
                    `${pal.font} ${weight} ${Math.max(9, fontPx - 1)}px`, textColor);
            }

            // Events inside cell
            const evs = state.dayMap[date] || [];
            const chipTop = y + padY + badgeSize + Math.round(3 * scale);
            const availH = Math.max(0, y + cellH - chipTop - Math.round(3 * scale));
            const chipH = Math.round(Math.max(13 * scale, fontPx * 1.25));
            const chipGap = Math.round(2 * scale);

            if (cellW < 64 * scale || availH < chipH) {
                // Ultra-compact dot row fallback on very small desklets
                const dotSize = Math.max(4, Math.round(5 * scale));
                const maxDots = Math.min(evs.length, Math.max(1, Math.floor((cellW - padX * 2) / (dotSize + 3))));
                for (let di = 0; di < maxDots; di++) {
                    const rgb = parseHexRgb(evs[di].calColor);
                    cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], inMonth ? 0.95 : 0.45);
                    cr.arc(x + padX + dotSize / 2 + di * (dotSize + 3), y + cellH - padY - dotSize / 2, dotSize / 2, 0, 2 * Math.PI);
                    cr.fill();
                }
            } else {
                const maxSlots = Math.floor((availH + chipGap) / (chipH + chipGap));
                const showMore = evs.length > maxSlots && maxSlots > 1;
                const visibleCount = showMore ? maxSlots - 1 : Math.min(evs.length, maxSlots);
                for (let ei = 0; ei < visibleCount; ei++) {
                    const ev = evs[ei];
                    const ey = chipTop + ei * (chipH + chipGap);
                    const ex = x + Math.round(4 * scale);
                    const ew = Math.max(16, cellW - Math.round(8 * scale));
                    const rgb = parseHexRgb(ev.calColor);
                    const alphaScale = inMonth ? 1 : 0.45;

                    roundedRect(cr, ex, ey, ew, chipH, Math.round(pal.chipRadius * scale));
                    if (ev.allDay) {
                        cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], (pal.light ? 0.14 : 0.20) * alphaScale);
                        cr.fill();
                    } else {
                        cr.setSourceRGBA(pal.chipSurface[0], pal.chipSurface[1], pal.chipSurface[2], pal.chipSurface[3] * alphaScale);
                        cr.fill();
                        roundedRect(cr, ex, ey, ew, chipH, Math.round(pal.chipRadius * scale));
                        cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], 0.08 * alphaScale);
                        cr.fill();
                    }

                    // Calendar color leading dot (matching .lp-source-dot synergy)
                    const dotSz = Math.max(4, Math.round(5 * scale));
                    paintMarkerDot(cr, ex + Math.round(5 * scale), ey + chipH / 2, dotSz, pal.sharp,
                        [rgb[0], rgb[1], rgb[2], 0.95 * alphaScale]);

                    const labelText = (!ev.allDay && ev.startTime && ew > 90 * scale)
                        ? `${ev.startTime} ${ev.title}` : ev.title;
                    const textRgba = inMonth ? pal.ink : pal.dim;
                    drawPango(cr, labelText, ex + dotSz + Math.round(7 * scale),
                        ey + Math.max(0, (chipH - (fontPx - 2) * 1.25) / 2),
                        ew - dotSz - Math.round(9 * scale),
                        `${pal.font} ${Math.max(8, fontPx - 2)}px`, textRgba);
                    if (state.selectedEventKey && eventKey(ev) === state.selectedEventKey) {
                        roundedRect(cr, ex, ey, ew, chipH, Math.round(pal.chipRadius * scale));
                        cr.setLineWidth(Math.max(1, 1.1 * scale));
                        cr.setSourceRGBA(...pal.selectStroke);
                        cr.stroke();
                    }
                    hitEvents.push({ev, date, x: ex, y: ey, w: ew, h: chipH});
                }
                if (showMore) {
                    const my = chipTop + visibleCount * (chipH + chipGap);
                    drawPango(cr, `+${evs.length - visibleCount} more`, x + padX, my,
                        cellW - padX * 2, `${pal.font} ${Math.max(8, fontPx - 3)}px`, pal.muted);
                }
            }

            // Crisp cell border / selection border
            cr.setLineWidth(Math.max(1, 0.8 * scale));
            cr.setSourceRGBA(...pal.hairline);
            cr.moveTo(x + cellW, y);
            cr.lineTo(x + cellW, y + cellH);
            cr.moveTo(x, y + cellH);
            cr.lineTo(x + cellW, y + cellH);
            cr.stroke();
        }
    }

    // crisp selected day outline on top
    const selCell = hitCells.find(c => c.date === state.selectedDate);
    if (selCell) {
        cr.setLineWidth(Math.max(1.4, 1.5 * scale));
        cr.setSourceRGBA(...pal.selectStroke);
        cr.rectangle(selCell.x + 0.5, selCell.y + 0.5, selCell.w - 1, selCell.h - 1);
        cr.stroke();
    }

    cr.restore();
    return {hitCells, hitEvents};
}

function paintWeekCanvas(cr, width, height, state) {
    cr.save();
    cr.setOperator(Cairo.Operator.CLEAR);
    cr.paint();
    cr.setOperator(Cairo.Operator.OVER);

    const pal = minimalPalette(state.theme);
    const scale = state.scale || 1;
    const range = state.range;
    const showWeekends = state.showWeekends !== false;
    const dayIndices = showWeekends ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
    const colCount = dayIndices.length;
    const dates = dayIndices.map(i => range.dates[i]);

    const fontPx = Math.max(9, Math.round((state.fontSize || 11) * scale));
    const gutterW = Math.round(48 * scale);
    const headerH = Math.round(30 * scale);
    const maxAllDay = Math.min(3, Math.max(0, ...dates.map(d => (state.dayMap[d] || []).filter(e => e.allDay).length)));
    const allDayItemH = Math.round(16 * scale);
    const allDayH = maxAllDay > 0 ? maxAllDay * (allDayItemH + Math.round(2 * scale)) + Math.round(6 * scale) : 0;

    const todayCol = dates.indexOf(state.today);
    const nowMin = (todayCol >= 0 && state.nowMinutes !== undefined && state.nowMinutes !== null)
        ? Math.max(0, Math.min(1440, Number(state.nowMinutes) || 0))
        : null;
    const [minH, maxH] = weekHourBounds(state.dayMap, dates, nowMin, todayCol >= 0);
    const totalHours = Math.max(1, maxH - minH);
    const gridLeft = gutterW;
    const gridW = Math.max(100, width - gridLeft);
    const colW = gridW / colCount;
    const bodyTop = headerH + allDayH;
    const bodyH = Math.max(120, height - bodyTop);
    const hourH = bodyH / totalHours;
    const nowY = (nowMin !== null && nowMin >= minH * 60 && nowMin <= maxH * 60)
        ? bodyTop + ((nowMin - minH * 60) / 60) * hourH
        : null;

    const hitCells = [];
    const hitEvents = [];

    // Header + All-day strip
    dates.forEach((day, ci) => {
        const cx = gridLeft + ci * colW;
        const dObj = asDate(day);
        const isToday = day === state.today;
        const isWeekend = dayIndices[ci] >= 5;
        hitCells.push({date: day, x: cx, y: 0, w: colW, h: headerH + allDayH + bodyH});

        if (isWeekend) {
            cr.setSourceRGBA(...pal.weekendBg);
            cr.rectangle(cx, headerH, colW, allDayH + bodyH);
            cr.fill();
        }
        if (day===state.selectedDate && !isToday) {
            cr.setSourceRGBA(...pal.ink.slice(0,3),0.075);
            cr.rectangle(cx,headerH,colW,allDayH+bodyH);
            cr.fill();
            roundedRect(cr,cx+3*scale,3*scale,colW-6*scale,headerH-6*scale,pal.sharp?0:5*scale);
            cr.setSourceRGBA(...pal.ink.slice(0,3),0.8);
            cr.setLineWidth(scale);
            cr.stroke();
        }
        const labelStr = `${WEEKDAYS[dayIndices[ci]].toUpperCase()} ${dObj.getUTCDate()}`;
        if (isToday) {
            const pw = Math.min(colW - 6 * scale, Math.round(62 * scale));
            const ph = Math.round(20 * scale);
            roundedRect(cr, cx + (colW - pw) / 2, Math.round((headerH - ph) / 2), pw, ph, pal.sharp ? 0 : Math.round(ph / 2));
            cr.setSourceRGBA(...pal.todayFill);
            cr.fill();
            drawPango(cr, labelStr, cx + 2, Math.round((headerH - fontPx * 1.2) / 2), colW - 4,
                `${pal.font} Bold ${Math.max(8, fontPx - 2)}px`, pal.todayInk, {align: 'center'});
        } else {
            drawPango(cr, labelStr, cx + 2, Math.round((headerH - fontPx * 1.2) / 2), colW - 4,
                `${pal.font} Semi-Bold ${Math.max(8, fontPx - 2)}px`, pal.muted, {align: 'center'});
        }

        // All-day chips
        const allDays = (state.dayMap[day] || []).filter(e => e.allDay);
        const visibleAll = allDays.slice(0, maxAllDay);
        visibleAll.forEach((ev, ai) => {
            const ey = headerH + Math.round(2 * scale) + ai * (allDayItemH + Math.round(2 * scale));
            const ex = cx + Math.round(3 * scale);
            const ew = Math.max(12, colW - Math.round(6 * scale));
            const rgb = parseHexRgb(ev.calColor);
            const selected = Boolean(state.selectedEventKey && eventKey(ev) === state.selectedEventKey);
            roundedRect(cr, ex, ey, ew, allDayItemH, Math.round(pal.chipRadius * scale));
            cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], (selected || state.hoverEvent === ev) ? 0.28 : (pal.light ? 0.14 : 0.20));
            cr.fill();
            if (selected || state.hoverEvent === ev) {
                roundedRect(cr, ex, ey, ew, allDayItemH, Math.round(pal.chipRadius * scale));
                cr.setLineWidth(Math.max(1, 1.1 * scale));
                cr.setSourceRGBA(...pal.selectStroke);
                cr.stroke();
            }
            const dotSz = Math.max(4, Math.round(5 * scale));
            paintMarkerDot(cr, ex + Math.round(5 * scale), ey + allDayItemH / 2, dotSz, pal.sharp, [rgb[0], rgb[1], rgb[2], 0.95]);
            drawPango(cr, ev.title, ex + dotSz + Math.round(7 * scale), ey + Math.max(0, (allDayItemH - (fontPx - 2) * 1.2) / 2),
                ew - dotSz - Math.round(9 * scale), `${pal.font} ${Math.max(8, fontPx - 2)}px`, pal.ink);
            hitEvents.push({ev, date: day, x: ex, y: ey, w: ew, h: allDayItemH});
        });
    });

    // Hour horizontal lines & labels
    cr.setLineWidth(Math.max(1, 0.75 * scale));
    for (let h = minH; h <= maxH; h++) {
        const y = bodyTop + (h - minH) * hourH;
        cr.setSourceRGBA(...pal.hairline);
        cr.moveTo(gridLeft, y);
        cr.lineTo(gridLeft + gridW, y);
        cr.stroke();
        if (h < maxH && (nowY === null || Math.abs(y - nowY) > Math.round(fontPx * 0.95))) {
            const lbl = `${String(h).padStart(2, '0')}:00`;
            drawPango(cr, lbl, 0, y - Math.round(fontPx * 0.4), gutterW - Math.round(8 * scale),
                `${pal.font} ${Math.max(8, fontPx - 2)}px`, pal.muted, {align: 'right'});
        }
    }
    if (allDayH > 0) {
        cr.setSourceRGBA(...pal.hairlineStrong);
        cr.moveTo(gridLeft, headerH);
        cr.lineTo(gridLeft + gridW, headerH);
        cr.stroke();
    }

    // Column vertical lines
    for (let ci = 0; ci <= colCount; ci++) {
        const x = gridLeft + ci * colW;
        cr.setSourceRGBA(...pal.hairline);
        cr.moveTo(x, headerH);
        cr.lineTo(x, bodyTop + bodyH);
        cr.stroke();
    }

    // Timed event blocks per day column
    dates.forEach((day, ci) => {
        const cx = gridLeft + ci * colW;
        const laidOut = layoutDayTimedEvents(state.dayMap[day] || []);
        for (const item of laidOut) {
            const ev = item.ev;
            const sFrac = Math.max(0, item.startMin - minH * 60) / 60;
            const eFrac = Math.min(totalHours, Math.max(sFrac + 0.35, (item.endMin - minH * 60) / 60));
            const laneW = (colW - Math.round(4 * scale)) / item.cols;
            const ex = cx + Math.round(2 * scale) + item.col * laneW + (item.col > 0 ? 1 : 0);
            const ew = Math.max(12, laneW - Math.round(2 * scale));
            const ey = bodyTop + sFrac * hourH + 1;
            const eh = Math.max(Math.round(14 * scale), (eFrac - sFrac) * hourH - 2);
            const rgb = parseHexRgb(ev.calColor);
            const hovered = state.hoverEvent === ev;
            const selected = Boolean(state.selectedEventKey && eventKey(ev) === state.selectedEventKey);

            roundedRect(cr, ex, ey, ew, eh, Math.round(pal.chipRadius * scale));
            cr.setSourceRGBA(...pal.chipSurface);
            cr.fill();
            roundedRect(cr, ex, ey, ew, eh, Math.round(pal.chipRadius * scale));
            cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], (hovered || selected) ? 0.32 : (pal.light ? 0.15 : 0.22));
            cr.fill();

            if (hovered || selected) {
                roundedRect(cr, ex, ey, ew, eh, Math.round(pal.chipRadius * scale));
                cr.setLineWidth((selected ? 1.5 : 1.2) * scale);
                cr.setSourceRGBA(...pal.selectStroke);
                cr.stroke();
            } else {
                roundedRect(cr, ex, ey, ew, eh, Math.round(pal.chipRadius * scale));
                cr.setLineWidth(Math.max(0.8, 0.8 * scale));
                cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], 0.56);
                cr.stroke();
            }

            const marker = Math.max(2, Math.round(2.5 * scale));
            cr.rectangle(ex + Math.round(4 * scale), ey + Math.round(4 * scale), marker, Math.max(1, eh - Math.round(8 * scale)));
            cr.setSourceRGBA(rgb[0],rgb[1],rgb[2],1);
            cr.fill();
            const textX = ex + Math.round(9 * scale) + marker;
            const textW = Math.max(4, ex + ew - textX - Math.round(4 * scale));
            const timeLine = `${ev.startTime || ''}–${ev.endTime || ''}`;
            if (eh >= 28 * scale) {
                drawPango(cr, ev.title, textX, ey + Math.round(3 * scale), textW,
                    `${pal.font} Semi-Bold ${Math.max(8, fontPx - 2)}px`, pal.ink);
                drawPango(cr, timeLine, textX, ey + Math.round(15 * scale), textW,
                    `${pal.font} ${Math.max(7, fontPx - 3)}px`, pal.muted);
            } else {
                drawPango(cr, `${ev.startTime || ''} ${ev.title}`, textX, ey + Math.round(2 * scale), textW,
                    `${pal.font} Semi-Bold ${Math.max(8, fontPx - 2)}px`, pal.ink);
            }
            hitEvents.push({ev, date: day, x: ex, y: ey, w: ew, h: eh});
        }
    });

    // Live current-time bar, Today dot, and HH:MM clock badge on the left time axis
    if (todayCol >= 0 && nowY !== null) {
        const ny = nowY;
        const nx = gridLeft + todayCol * colW;
        const nh = Math.floor(Math.min(1439, nowMin) / 60);
        const nm = Math.floor(nowMin) % 60;
        const nowText = `${String(nh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`;

        // Faint full-week horizontal guide
        cr.setLineWidth(Math.max(1, 0.9 * scale));
        cr.setSourceRGBA(...pal.nowGuide);
        cr.moveTo(gridLeft, ny);
        cr.lineTo(gridLeft + gridW, ny);
        cr.stroke();

        // Bold Today timeline + dot marker
        cr.setSourceRGBA(...pal.nowLine);
        paintMarkerDot(cr, nx + Math.max(3, 3.5 * scale), ny, Math.max(6, 7.5 * scale), pal.sharp, pal.nowLine);
        cr.setLineWidth(Math.max(1.8, 2 * scale));
        cr.setSourceRGBA(...pal.nowLine);
        cr.moveTo(nx, ny);
        cr.lineTo(nx + colW, ny);
        cr.stroke();

        // Live HH:MM badge in left gutter
        const badgeFs = Math.max(8, fontPx - 2);
        const badgeH = Math.round(Math.max(14 * scale, badgeFs * 1.35));
        const badgeW = Math.max(24, gutterW - Math.round(6 * scale));
        const badgeX = Math.round(2 * scale);
        const badgeY = Math.round(Math.max(headerH + 1, Math.min(bodyTop + bodyH - badgeH - 1, ny - badgeH / 2)));
        roundedRect(cr, badgeX, badgeY, badgeW, badgeH, pal.sharp ? 0 : Math.round(3 * scale));
        cr.setSourceRGBA(...pal.nowLine);
        cr.fill();
        drawPango(cr, nowText, badgeX, badgeY + Math.max(0, (badgeH - badgeFs * 1.25) / 2), badgeW,
            `${pal.font} Bold ${badgeFs}px`, pal.nowBadgeInk, {align: 'center'});
    }

    cr.restore();
    return {hitCells, hitEvents};
}

function _wrapLabel(lbl) {
    lbl.clutter_text.line_wrap = true;
    lbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    lbl.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
}

function addBoxChild(parent, child, props) {
    if (typeof parent.add === 'function') parent.add(child, props);
    else parent.add_actor(child);
}

function buildCalendarsPopoverContent(container, opts) {
    const {calendars, hiddenSet, syncNote, syncStatus, isDemo, maxListHeightCss, onToggleCalendar, onShowAll, onSync, onClose} = opts;
    container.destroy_all_children();

    const head = new St.BoxLayout({style_class: 'lp-section-head lp-cal-pop-head'});
    addBoxChild(head, new St.Label({text: 'Calendars', style_class: 'lp-heading', x_expand: true, y_align: Clutter.ActorAlign.CENTER}),
        {expand: true, x_fill: true});
    const list = sortScheduleCalendars(calendars);
    const anyHidden = list.some(c => isCalendarHidden(c, hiddenSet));
    if (anyHidden && onShowAll) {
        const showBtn = new St.Button({style_class: 'lp-link lp-cal-pop-showall', can_focus: true, accessible_name: 'Show all calendars'});
        showBtn.set_child(new St.Label({text: 'Show all'}));
        showBtn.connect('clicked', () => onShowAll());
        head.add_actor(showBtn);
    }
    const closeBtn = new St.Button({style_class: 'lp-button lp-action', can_focus: true, accessible_name: 'Close calendars'});
    closeBtn.set_child(new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14, icon_type: St.IconType.SYMBOLIC}));
    closeBtn.connect('clicked', () => onClose?.());
    head.add_actor(closeBtn);
    container.add_actor(head);

    const scroll = new St.ScrollView({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        overlay_scrollbars: true
    });
    scroll.set_style(`max-height:${Math.max(110, maxListHeightCss || 240)}px;`);
    const listBox = new St.BoxLayout({vertical: true, style_class: 'lp-cal-pop-list'});
    if (!list.length) {
        listBox.add_actor(new St.Label({text: 'No calendars available yet.', style_class: 'lp-muted lp-cal-empty-msg'}));
    } else {
        for (const cal of list) {
            const hidden = isCalendarHidden(cal, hiddenSet);
            const btn = new St.Button({
                style_class: 'lp-button lp-cal-pop-item' + (hidden ? ' lp-cal-pop-item-muted' : ''),
                can_focus: true,
                x_expand: true,
                accessible_name: (hidden ? 'Show ' : 'Hide ') + cal.name
            });
            const row = new St.BoxLayout({style_class: 'lp-cal-pop-row', x_expand: true});
            const check = new St.Widget({
                layout_manager: new Clutter.BinLayout(),
                style_class: 'lp-cal-pop-check' + (hidden ? ' lp-cal-pop-check-off' : ''),
                y_align: Clutter.ActorAlign.CENTER
            });
            check.set_style(hidden
                ? `border-color:${cal.color}; background-color:transparent;`
                : `border-color:${cal.color}; background-color:${cal.color};`);
            const mark = new St.Label({
                text: hidden ? '' : '✓',
                style_class: 'lp-cal-pop-mark',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER
            });
            const rgb = parseHexRgb(cal.color);
            const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
            mark.set_style(`color:${lum > 0.55 ? '#10141c' : '#ffffff'};`);
            check.add_child(mark);

            const nameCol = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            const nameLbl = new St.Label({text: cal.name, style_class: 'lp-cal-pop-name', y_align: Clutter.ActorAlign.CENTER});
            nameLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            nameCol.add_actor(nameLbl);
            const freshness = cal.lastSynced ? 'Last synced ' + cal.lastSynced.slice(0, 16).replace('T', ' ') : '';
            const detail = [cal.account, cal.syncError ? 'Cached' : '', freshness].filter(Boolean).join(' · ');
            if (detail) {
                const accLbl = new St.Label({text: detail, style_class: 'lp-muted lp-cal-pop-acc'});
                accLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                nameCol.add_actor(accLbl);
            }

            const cntLbl = new St.Label({
                text: String(cal.count || 0),
                style_class: 'lp-muted lp-cal-pop-cnt',
                y_align: Clutter.ActorAlign.CENTER
            });
            row.add_actor(check);
            addBoxChild(row, nameCol, {expand: true, x_fill: true});
            row.add_actor(cntLbl);
            btn.set_child(row);
            btn.connect('clicked', () => onToggleCalendar?.(cal));
            listBox.add_actor(btn);
        }
    }
    scroll.add_actor(listBox);
    addBoxChild(container, scroll, {expand: true, x_fill: true, y_fill: true});

    const foot = new St.BoxLayout({style_class: 'lp-section-head lp-cal-pop-foot'});
    const statusText = syncStatus === 'demo' ? 'Demo schedule'
        : syncStatus === 'needs_configuration' ? 'Connect Google account'
        : syncStatus === 'authentication_required' ? 'Sign-in needed'
        : (syncNote || 'Synced');
    const noteLbl = new St.Label({text: statusText, style_class: 'lp-muted lp-cal-status', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    noteLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    addBoxChild(foot, noteLbl, {expand: true, x_fill: true});
    if (!isDemo && onSync) {
        const syncBtn = new St.Button({style_class: 'lp-link lp-cal-pop-sync', can_focus: true, accessible_name: 'Sync Google Calendar'});
        syncBtn.set_child(new St.Label({text: 'Sync now'}));
        syncBtn.connect('clicked', () => onSync());
        foot.add_actor(syncBtn);
    }
    container.add_actor(foot);
}

function buildEventDetailContent(container, ev, opts) {
    const {maxBodyHeightCss, onOpenUrl, onClose} = opts;
    container.destroy_all_children();
    const launch = url => {
        if (onOpenUrl) onOpenUrl(url);
        else openSafeUrl(url);
    };

    // Header: calendar color swatch + calendar name + close button
    const head = new St.BoxLayout({style_class: 'lp-section-head lp-cal-ev-head'});
    const swatch = new St.Widget({style_class: 'lp-cal-ev-swatch', y_align: Clutter.ActorAlign.CENTER});
    swatch.set_style(`background-color:${ev.calColor || '#7BA7E1'};`);
    head.add_actor(swatch);
    const calTitle = ev.calAccount ? `${ev.calName || 'Calendar'}  ·  ${ev.calAccount}` : (ev.calName || 'Calendar');
    const calLbl = new St.Label({text: calTitle, style_class: 'lp-muted lp-cal-ev-detail-cal', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    calLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    addBoxChild(head, calLbl, {expand: true, x_fill: true});
    const closeBtn = new St.Button({style_class: 'lp-button lp-action', can_focus: true, accessible_name: 'Close event details'});
    closeBtn.set_child(new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14, icon_type: St.IconType.SYMBOLIC}));
    closeBtn.connect('clicked', () => onClose?.());
    head.add_actor(closeBtn);
    container.add_actor(head);

    // Event title + status + date/time + recurrence
    const titleLbl = new St.Label({text: ev.title || 'Untitled event', style_class: 'lp-heading lp-cal-ev-detail-title'});
    _wrapLabel(titleLbl);
    container.add_actor(titleLbl);

    if (ev.status && (ev.status === 'tentative' || ev.status === 'cancelled')) {
        const statText = ev.status === 'cancelled' ? 'Cancelled' : 'Tentative';
        container.add_actor(new St.Label({text: statText, style_class: 'lp-muted lp-cal-ev-status-pill'}));
    }

    const whenLbl = new St.Label({text: formatEventWhen(ev), style_class: 'lp-cal-ev-detail-when'});
    _wrapLabel(whenLbl);
    container.add_actor(whenLbl);

    if (ev.recurrence) {
        const recLbl = new St.Label({text: `↻  ${ev.recurrence}`, style_class: 'lp-muted lp-cal-ev-detail-rec'});
        _wrapLabel(recLbl);
        container.add_actor(recLbl);
    }

    const scroll = new St.ScrollView({
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
        y_expand: true
    });
    if (maxBodyHeightCss > 0) scroll.set_style(`max-height:${Math.max(96, maxBodyHeightCss)}px;`);
    const body = new St.BoxLayout({vertical: true, style_class: 'lp-cal-ev-detail-body'});

    const links = eventLinks(ev);
    const confLink = links.find(l => l.kind === 'conference');
    const htmlLink = links.find(l => l.kind === 'calendar');
    const otherLinks = links.filter(l => l !== confLink && l !== htmlLink);

    // Primary conference CTA (Google Meet / Zoom / Teams)
    if (confLink) {
        const joinBtn = new St.Button({
            style_class: 'lp-button lp-cal-ev-join-btn',
            can_focus: true,
            x_expand: true,
            accessible_name: confLink.label
        });
        const jCol = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'lp-cal-ev-join-inner'});
        jCol.add_actor(new St.Label({text: `${confLink.label}  ↗`, style_class: 'lp-cal-ev-join-label', x_align: Clutter.ActorAlign.START}));
        const jUrl = new St.Label({text: confLink.url, style_class: 'lp-muted lp-cal-ev-link-url', x_align: Clutter.ActorAlign.START});
        jUrl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        jCol.add_actor(jUrl);
        joinBtn.set_child(jCol);
        joinBtn.connect('clicked', () => launch(confLink.url));
        body.add_actor(joinBtn);
    }

    // Location
    if (ev.loc) {
        body.add_actor(new St.Label({text: 'LOCATION', style_class: 'lp-muted lp-cal-ev-sec-label'}));
        const locUrl = cleanEventUrl(ev.loc);
        if (locUrl) {
            const locBtn = new St.Button({style_class: 'lp-link lp-cal-ev-link-inline', can_focus: true, x_expand: true, x_align: Clutter.ActorAlign.START});
            const locLbl = new St.Label({text: `${ev.loc}  ↗`, x_align: Clutter.ActorAlign.START});
            _wrapLabel(locLbl);
            locBtn.set_child(locLbl);
            locBtn.connect('clicked', () => launch(locUrl));
            body.add_actor(locBtn);
        } else {
            const locLbl = new St.Label({text: ev.loc, style_class: 'lp-cal-ev-detail-text'});
            _wrapLabel(locLbl);
            body.add_actor(locLbl);
        }
    }

    // Description / Notes
    if (ev.desc) {
        body.add_actor(new St.Label({text: 'DESCRIPTION', style_class: 'lp-muted lp-cal-ev-sec-label'}));
        const descLbl = new St.Label({text: ev.desc, style_class: 'lp-cal-ev-desc'});
        _wrapLabel(descLbl);
        body.add_actor(descLbl);
    }

    // All clickable links (attachments, Todoist, Docs, URLs in description/location)
    if (otherLinks.length) {
        body.add_actor(new St.Label({
            text: otherLinks.length === 1 ? 'LINK' : `LINKS (${otherLinks.length})`,
            style_class: 'lp-muted lp-cal-ev-sec-label'
        }));
        for (const item of otherLinks) {
            const linkBtn = new St.Button({
                style_class: 'lp-button lp-cal-ev-link-btn',
                can_focus: true,
                x_expand: true,
                accessible_name: `${item.label} ${item.url}`
            });
            const lCol = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'lp-cal-ev-link-inner'});
            const lTitle = new St.Label({text: `${item.label}  ↗`, style_class: 'lp-link lp-cal-ev-link-title', x_align: Clutter.ActorAlign.START});
            lTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            const lUrl = new St.Label({text: item.url, style_class: 'lp-muted lp-cal-ev-link-url', x_align: Clutter.ActorAlign.START});
            lUrl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            lCol.add_actor(lTitle);
            lCol.add_actor(lUrl);
            linkBtn.set_child(lCol);
            linkBtn.connect('clicked', () => launch(item.url));
            body.add_actor(linkBtn);
        }
    }

    // Organizer & Guests
    if (ev.organizer || (Array.isArray(ev.attendees) && ev.attendees.length)) {
        body.add_actor(new St.Label({text: 'GUESTS', style_class: 'lp-muted lp-cal-ev-sec-label'}));
        if (ev.organizer) {
            const orgName = ev.organizer.name && ev.organizer.email && ev.organizer.name !== ev.organizer.email
                ? `${ev.organizer.name} (${ev.organizer.email})`
                : (ev.organizer.name || ev.organizer.email);
            const orgLbl = new St.Label({text: `Organizer: ${orgName}`, style_class: 'lp-cal-ev-detail-text'});
            _wrapLabel(orgLbl);
            body.add_actor(orgLbl);
        }
        if (Array.isArray(ev.attendees) && ev.attendees.length) {
            const glyph = st => st === 'accepted' ? '✓' : st === 'declined' ? '✗' : st === 'tentative' ? '?' : '·';
            for (const att of ev.attendees) {
                const name = att.name || att.email || 'Guest';
                const statusTag = att.status === 'accepted' ? '' : att.status === 'declined' ? ' (declined)' : att.status === 'tentative' ? ' (maybe)' : ' (awaiting)';
                const gLbl = new St.Label({text: `${glyph(att.status)}  ${name}${statusTag}`, style_class: 'lp-muted lp-cal-ev-guest'});
                gLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                body.add_actor(gLbl);
            }
        }
    }

    if (!confLink && !ev.loc && !ev.desc && !otherLinks.length && !ev.organizer && !(ev.attendees && ev.attendees.length)) {
        body.add_actor(new St.Label({text: 'No additional details or links for this event.', style_class: 'lp-muted lp-cal-empty-msg'}));
    }

    scroll.add_actor(body);
    addBoxChild(container, scroll, {expand: true, x_fill: true, y_fill: true});

    if (htmlLink) {
        const foot = new St.BoxLayout({style_class: 'lp-cal-pop-foot'});
        const openCalBtn = new St.Button({style_class: 'lp-link', can_focus: true, accessible_name: 'Open in Google Calendar'});
        openCalBtn.set_child(new St.Label({text: 'Open in Google Calendar  ↗'}));
        openCalBtn.connect('clicked', () => launch(htmlLink.url));
        foot.add_actor(openCalBtn);
        container.add_actor(foot);
    }
}

class ScheduleView {
    constructor(callbacks) {
        this.callbacks = callbacks; // {onHover(text,x,y,actor), onSelectDate(date), onSelectEvent(ev, rect, date), onToggleCalendar(cal), onJumpToday()}
        this.actor = new St.BoxLayout({vertical: true, style_class: 'lp-schedule-root', x_expand: true, y_expand: true});

        // Main split / full body container
        this.contentArea = new St.BoxLayout({style_class: 'lp-cal-content', x_expand: true, y_expand: true});
        addBoxChild(this.actor, this.contentArea, {expand: true, x_fill: true, y_fill: true});

        // Cairo surface widget (used by Month & Week views)
        this.canvasWrap = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            can_focus: true, accessible_name: 'Calendar grid',
            reactive: true,
            track_hover: true,
            clip_to_allocation: true,
            style_class: 'lp-cal-canvas-wrap'
        });
        this.canvas = new St.DrawingArea({x_expand: true, y_expand: true});
        this.canvasWrap.add_child(this.canvas);
        addBoxChild(this.contentArea, this.canvasWrap, {expand: true, x_fill: true, y_fill: true});

        // Month Day Inspector sidebar
        this.inspector = UI.inspector();
        this.inspectorTitle = new St.Label({text: '', style_class: 'lp-heading lp-cal-day-title'});
        _wrapLabel(this.inspectorTitle);
        this.inspectorSub = new St.Label({text: '', style_class: 'lp-muted lp-cal-day-sub'});
        this.inspector.add_actor(this.inspectorTitle);
        this.inspector.add_actor(this.inspectorSub);
        this.inspectorScroll = new St.ScrollView({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            overlay_scrollbars: false
        });
        this.inspectorList = new St.BoxLayout({vertical: true, style_class: 'lp-cal-agenda-list'});
        this.inspectorScroll.add_actor(this.inspectorList);
        addBoxChild(this.inspector, this.inspectorScroll, {expand: true, x_fill: true, y_fill: true});
        this.contentArea.add_actor(this.inspector);

        this.canvasWrap.connect('notify::mapped',actor=>{if (!actor.mapped) this._cancelClick();});
        this.resetSource();

        this.paintId = this.canvas.connect('repaint', area => {
            if (!this.state) return;
            const [sw, sh] = area.get_surface_size();
            const w = this.canvasW || sw;
            const h = this.canvasH || sh;
            const cr = area.get_context();
            try {
                const drawState = {...this.state, hoverDate: this.hoverDate, hoverEvent: this.hoverEvent};
                if (this.state.mode === 'month') this.hitInfo = paintMonthCanvas(cr, w, h, drawState);
                else if (this.state.mode === 'week') this.hitInfo = paintWeekCanvas(cr, w, h, drawState);
            } finally {
                cr.$dispose();
            }
        });
        this.ids = [
            this.canvasWrap.connect('key-press-event', (_a,event) =>
                this._handleKey(event.get_key_symbol()) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE),
            this.canvasWrap.connect('key-focus-out', () => this._clearHover()),
            this.canvasWrap.connect('motion-event', (_a, ev) => {
                const [sx, sy] = ev.get_coords();
                this._handleHover(sx, sy);
                return Clutter.EVENT_PROPAGATE;
            }),
            this.canvasWrap.connect('leave-event', () => {
                this._clearHover();
                return Clutter.EVENT_PROPAGATE;
            }),
            this.canvasWrap.connect('button-press-event', (_a, ev) => {
                if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                this._pressCoords = ev.get_coords();
                return Clutter.EVENT_STOP;
            }),
            this.canvasWrap.connect('button-release-event', (_a, ev) => {
                if (ev.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
                const [sx, sy] = ev.get_coords();
                const press = this._pressCoords;
                this._pressCoords = null;
                if (press && Math.hypot(sx - press[0], sy - press[1]) > 14 * (this.state?.scale || 1)) {
                    return Clutter.EVENT_STOP;
                }
                return this._handleClick(sx, sy) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            })
        ];
    }

    _cancelClick() {
        if (this.pendingClick) GLib.source_remove(this.pendingClick.timer);
        this.pendingClick=null;
    }

    _activateEvent(ev,rect,day) {
        const url=googleLink(ev);
        const previous=this.pendingClick;
        this._cancelClick();
        const details=()=>this.callbacks.onSelectEvent?.(ev,rect,day);
        if (!url) return details();
        if (previous?.url===url) {
            this.callbacks.onHover?.(null);
            if (!this._openUrl(url)) details();
            return;
        }
        const timer=GLib.timeout_add(GLib.PRIORITY_DEFAULT,Clutter.Settings.get_default().double_click_time||400,()=>{
            this.pendingClick=null;
            details();
            return GLib.SOURCE_REMOVE;
        });
        this.pendingClick={timer,url};
    }

    resetSource() {
        this._cancelClick();
        // A queued repaint must not leave the previous calendar clickable.
        this.state = this.summary = null;
        this.hitInfo = {hitCells: [], hitEvents: []};
        this.hoverDate = this.hoverEvent = this.keyboardEventKey = null;
        this._pressCoords = this.lastSelectedDate = null;
        this.paintKey = this.inspectorKey = '';
        this.canvasWrap.accessible_name = 'Calendar grid';
        this.inspectorList.destroy_all_children();
    }

    _stageRectForBox(x, y, w, h) {
        try {
            const [ax, ay] = this.canvasWrap.get_transformed_position();
            return [ax + x, ay + y, w, h];
        } catch (e) {
            return [x, y, w, h];
        }
    }

    _stageRectForActor(actor) {
        try {
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            return [ax, ay, aw, ah];
        } catch (e) {
            return null;
        }
    }

    _hitTest(stageX, stageY) {
        const [ok, x, y] = this.canvasWrap.transform_stage_point(stageX, stageY);
        if (!ok) return {eventHit: null, cellHit: null};
        const events = this.hitInfo?.hitEvents || [];
        let eventHit = null;
        for (let i = events.length - 1; i >= 0; i--) {
            const item = events[i];
            if (x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h) {
                eventHit = item;
                break;
            }
        }
        const cellHit = (this.hitInfo?.hitCells || []).find(
            c => x >= c.x && x <= c.x + c.w && y >= c.y && y <= c.y + c.h
        ) || null;
        return {eventHit, cellHit};
    }

    _handleHover(stageX, stageY) {
        if (!this.state) return;
        const {eventHit, cellHit} = this._hitTest(stageX, stageY);
        const nextDate = cellHit ? cellHit.date : null;
        const nextEvent = eventHit ? eventHit.ev : null;
        if (nextDate !== this.hoverDate || nextEvent !== this.hoverEvent) {
            this.hoverDate = nextDate;
            this.hoverEvent = nextEvent;
            this.canvas.queue_repaint();
        }
        if (eventHit && this.state.tooltips) {
            const ev = eventHit.ev;
            const timePart = ev.allDay ? 'All day' : `${ev.startTime || ''}–${ev.endTime || ''}`;
            const locPart = ev.loc ? `\n${ev.loc}` : '';
            const hasLinks = eventLinks(ev).length > 0;
            const hint = googleLink(ev)?'\nClick for details · Double-click to open Google Calendar':hasLinks ? '\nClick for details & links' : '\nClick for details';
            this.callbacks.onHover?.(`${ev.title}\n${timePart}  ·  ${ev.calName}${locPart}${hint}`, stageX, stageY, this.canvasWrap);
        } else if (cellHit && this.state.mode === 'month' && this.state.tooltips) {
            const evs = this.state.dayMap[cellHit.date] || [];
            if (evs.length) {
                const head = SHORT_DATE_FMT.format(asDate(cellHit.date)) + `  ·  ${evs.length} event${evs.length === 1 ? '' : 's'}`;
                const lines = evs.slice(0, 5).map(e => `${e.allDay ? 'All day' : e.startTime}  ${e.title} (${e.calName})`);
                if (evs.length > 5) lines.push(`+${evs.length - 5} more`);
                this.callbacks.onHover?.(head + '\n' + lines.join('\n'), stageX, stageY, this.canvasWrap);
            } else {
                this.callbacks.onHover?.(null);
            }
        } else {
            this.callbacks.onHover?.(null);
        }
    }

    _clearHover() {
        if (this.hoverDate || this.hoverEvent) {
            this.hoverDate = null;
            this.hoverEvent = null;
            this.canvas.queue_repaint();
        }
        this.callbacks.onHover?.(null);
    }

    _handleKey(key) {
        const state = this.state;
        if (!state) return false;
        const isWeek = state.mode === 'week';
        const first = isWeek ? state.range.start : state.range.gridStart;
        const end = isWeek && !state.showWeekends ? addDays(first,4) : isWeek ? state.range.end : state.range.gridEnd;
        const active = state.selectedDate >= first && state.selectedDate <= end ? state.selectedDate : first;
        if (key === Clutter.KEY_Left || key === Clutter.KEY_Right ||
            (!isWeek && (key === Clutter.KEY_Up || key === Clutter.KEY_Down))) {
            const offsets = {[Clutter.KEY_Left]:-1, [Clutter.KEY_Right]:1, [Clutter.KEY_Up]:-7, [Clutter.KEY_Down]:7};
            const next = addDays(active, offsets[key]);
            this.keyboardEventKey = null;
            this.callbacks.onSelectDate?.(next < first ? first : next > end ? end : next);
            return true;
        }
        const events = this.hitInfo.hitEvents.filter(item => item.date === active)
            .sort((a,b) => a.y - b.y || a.x - b.x);
        if (!events.length) return false;
        const current = events.findIndex(item => eventKey(item.ev) === this.keyboardEventKey);
        if (isWeek && (key === Clutter.KEY_Up || key === Clutter.KEY_Down)) {
            const delta = key === Clutter.KEY_Up ? -1 : 1;
            const index = current < 0 ? (delta > 0 ? 0 : events.length - 1)
                : (current + delta + events.length) % events.length;
            this.hoverEvent = events[index].ev;
            this.keyboardEventKey = eventKey(this.hoverEvent);
            this.canvasWrap.accessible_name = `Calendar · ${active} · ${this.hoverEvent.title}`;
            this.canvas.queue_repaint();
            return true;
        }
        if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
            const hit = events[Math.max(0,current)];
            this.callbacks.onSelectEvent?.(hit.ev,this._stageRectForBox(hit.x,hit.y,hit.w,hit.h),hit.date);
            return true;
        }
        return false;
    }

    _handleClick(stageX, stageY) {
        if (!this.state) return false;
        const {eventHit, cellHit} = this._hitTest(stageX, stageY);
        if (eventHit) {
            if (this.state.mode === 'month' && eventHit.date !== this.state.selectedDate) {
                this.callbacks.onSelectDate?.(eventHit.date);
            }
            const rect = this._stageRectForBox(eventHit.x, eventHit.y, eventHit.w, eventHit.h);
            this._activateEvent(eventHit.ev,rect,eventHit.date);
            return true;
        }
        if (cellHit) {
            this.callbacks.onSelectDate?.(cellHit.date);
            return true;
        }
        return false;
    }

    _openUrl(url) {
        return openSafeUrl(url);
    }

    _buildEventRow(ev, compact = false, date = '', selectedEventKey = '') {
        const isSelected = Boolean(selectedEventKey && eventKey(ev) === selectedEventKey);
        const box = new St.BoxLayout({style_class: 'lp-cal-ev-row' + (isSelected ? ' lp-cal-ev-active' : '')});
        const dot = new St.Widget({style_class: 'lp-cal-dot lp-cal-ev-dot', y_align: Clutter.ActorAlign.START});
        dot.set_style(`background-color:${ev.calColor};`);
        box.add_actor(dot);

        const body = new St.BoxLayout({vertical: true, x_expand: true, style_class: 'lp-cal-ev-body'});
        const topLine = new St.BoxLayout({style_class: 'lp-cal-ev-top'});
        const timeText = ev.allDay ? 'All day' : `${ev.startTime || ''}${ev.endTime ? '–' + ev.endTime : ''}`;
        const timeLbl = new St.Label({text: timeText, style_class: 'lp-muted lp-cal-ev-time', y_align: Clutter.ActorAlign.CENTER});
        topLine.add_actor(timeLbl);

        const links = eventLinks(ev);
        const hints = [];
        if (ev.recurrence) hints.push('↻');
        if (links.length) hints.push(links.length > 1 ? `↗ ${links.length}` : '↗ Link');
        else if (ev.habitId) hints.push(ev.completed?'Done':'Planned');
        else if (ev.desc) hints.push('Notes');
        if (hints.length) {
            topLine.add_actor(new St.Label({
                text: hints.join(' · '),
                style_class: 'lp-muted lp-cal-ev-badge',
                y_align: Clutter.ActorAlign.CENTER
            }));
        }

        const calLbl = new St.Label({text: ev.calName, style_class: 'lp-muted lp-cal-ev-cal', x_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
        calLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        topLine.add_child(calLbl);
        body.add_actor(topLine);

        const titleLbl = new St.Label({text: ev.title, style_class: 'lp-cal-ev-title'});
        titleLbl.clutter_text.line_wrap = !compact;
        titleLbl.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        titleLbl.clutter_text.ellipsize = compact ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.NONE;
        body.add_actor(titleLbl);

        if (ev.loc) {
            const locLbl = new St.Label({text: ev.loc, style_class: 'lp-muted lp-cal-ev-loc'});
            locLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            body.add_actor(locLbl);
        }

        const btn = new St.Button({
            style_class: 'lp-cal-ev-btn',
            can_focus: true,
            x_expand:true, x_fill:true,
            accessible_name: ev.title || 'Event details'
        });
        btn.set_child(body);
        btn.connect('clicked', () => {
            this._activateEvent(ev, this._stageRectForActor(btn), date || ev.startDate);
        });
        addBoxChild(box, btn, {expand: true, x_fill: true});
        return box;
    }

    _buildInspector(selectedDate, today, dayMap, allEvents, calendarMap, hiddenSet, listHeightPx, selectedEventKey) {
        const activity=this.summary;
        // Next upcoming events after selectedDate
        const endPreview = addDays(selectedDate, 21);
        const upcomingMap = groupEventsByDay(allEvents, addDays(selectedDate, 1), endPreview, calendarMap, hiddenSet);
        const nextItems = [];
        for (const d of Object.keys(upcomingMap).sort()) {
            for (const ev of upcomingMap[d]) {
                nextItems.push({date: d, ev});
                if (nextItems.length >= 4) break;
            }
            if (nextItems.length >= 4) break;
        }
        const key = JSON.stringify([activity, selectedDate, today, dayMap[selectedDate], listHeightPx, selectedEventKey, nextItems]);
        if (key === this.inspectorKey) return;
        this.inspectorKey = key;

        if (selectedDate !== this.lastSelectedDate) {
            this.lastSelectedDate = selectedDate;
            if (this.inspectorScroll?.vscroll?.adjustment) {
                this.inspectorScroll.vscroll.adjustment.value = 0;
            }
        }

        const isToday = selectedDate === today;
        const dText = FULL_DATE_FMT.format(asDate(selectedDate));
        this.inspectorTitle.set_text(activity?.title || (isToday ? `${dText}  ·  Today` : dText));
        const dayEvs = dayMap[selectedDate] || [];
        this.inspectorSub.set_text(dayEvs.length ? `${dayEvs.length} scheduled event${dayEvs.length === 1 ? '' : 's'}` : 'No events scheduled');
        this.inspectorScroll.set_style(`max-height:${Math.max(120, listHeightPx)}px;`);
        this.inspectorList.hide();
        this.inspectorList.destroy_all_children();

        UI.daySummary(this.inspectorList,activity,this.callbacks.onWorkspace,{title:false,activity:false,agenda:false});
        if (dayEvs.length) {
            UI.add(this.inspectorList,UI.label('Schedule','lp-heading lp-side-heading'));
            for (const ev of dayEvs) this.inspectorList.add_actor(this._buildEventRow(ev, false, selectedDate, selectedEventKey));
        }
        UI.daySummary(this.inspectorList,activity,this.callbacks.onWorkspace,{title:false,progress:false,agenda:false});
        if (nextItems.length) {
            const sep = new St.Widget({style_class: 'lp-cal-divider'});
            this.inspectorList.add_actor(sep);
            this.inspectorList.add_actor(new St.Label({text: 'Upcoming', style_class: 'lp-heading lp-cal-up-head'}));
            for (const {date, ev} of nextItems) {
                const upBtn = new St.Button({
                    style_class: 'lp-button lp-cal-up-btn',
                    can_focus: true,
                    x_expand:true, x_fill:true,
                    accessible_name: ev.title || 'Upcoming event'
                });
                const row = new St.BoxLayout({style_class: 'lp-cal-up-row', x_expand: true});
                const dot = new St.Widget({style_class: 'lp-cal-dot', y_align: Clutter.ActorAlign.CENTER});
                dot.set_style(`background-color:${ev.calColor};`);
                const when = `${SHORT_DATE_FMT.format(asDate(date))} · ${ev.allDay ? 'All day' : ev.startTime}`;
                const txt = new St.Label({text: `${when}  —  ${ev.title}`, style_class: 'lp-cal-up-text', x_expand: true});
                txt.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                row.add_actor(dot);
                row.add_child(txt);
                upBtn.set_child(row);
                upBtn.connect('clicked', () => {
                    this._activateEvent(ev, this._stageRectForActor(upBtn), date);
                });
                this.inspectorList.add_actor(upBtn);
            }
        }
        this.inspectorList.show();
    }

    update(opts) {
        const {
            mode, anchorDay, selectedDate, selectedEventKey = '', today, schedule, hiddenRaw,
            theme, width, height, uiScale, scale, fontSize, tooltips, nowMinutes
        } = opts;
        const range = periodRange(mode, anchorDay);
        const hiddenSet = parseHiddenCalendars(hiddenRaw);
        const calendars = schedule?.calendars || [];
        const calendarMap = Object.fromEntries(calendars.map(c => [c.id, c]));
        const queryStart = mode === 'month' ? range.gridStart : range.start;
        const queryEnd = mode === 'month' ? range.gridEnd : range.end;
        const dayMap = groupEventsByDay(schedule?.events || [], queryStart, queryEnd, calendarMap, hiddenSet);
        this.canvasWrap.accessible_name = `Calendar ${mode} · ${selectedDate || today}`;

        const bodyH = Math.max(180, height);

        this.contentArea.vertical = width < Math.round(815 * (uiScale || 1));
        this.summary=opts.summary;
        if (opts.collapsed) {
            this.inspector.hide();
            this.canvasWrap.show();
            this.canvasW = width;
            this.canvasH = bodyH;
            this.canvasWrap.set_size(width, bodyH);
            this.canvas.set_size(width, bodyH);
        } else {
            this.canvasWrap.show();
            this.inspector.show();
            const stacked = this.contentArea.vertical;
            const inspW = stacked ? width : UI.sidebarWidth(width,uiScale || 1);
            const canvasW = stacked ? width : Math.max(180, width - inspW - Math.ceil(12 * (uiScale || 1)));
            const canvasH = stacked ? Math.round(bodyH * 0.62) : bodyH;
            const inspH = stacked ? Math.max(120, bodyH - canvasH - Math.ceil(8 * (uiScale || 1))) : bodyH;
            this.canvasW = canvasW;
            this.canvasH = canvasH;
            this.canvasWrap.set_size(canvasW, canvasH);
            this.canvas.set_size(canvasW, canvasH);
            this.inspector.set_width(inspW);
            const inspTitleH = Math.ceil(46 * (uiScale || 1));
            const inspScrollCss = Math.max(96, Math.floor((inspH - inspTitleH) / (uiScale || 1)));
            const activeSelected = selectedDate || today;
            this._buildInspector(activeSelected, today, dayMap, schedule?.events || [], calendarMap, hiddenSet, inspScrollCss, selectedEventKey);
        }

        const nextState = {
            mode: mode === 'week' ? 'week' : 'month',
            range, selectedDate: selectedDate || today, selectedEventKey, today, dayMap,
            theme, scale, fontSize, tooltips, nowMinutes,
            showWeekends: opts.showWeekends !== false
        };
        const paintKey = JSON.stringify([nextState.mode, range.start, range.end, nextState.selectedDate, selectedEventKey, today,
            theme?.id, width, bodyH, this.canvasW, this.canvasH, scale, fontSize, opts.showWeekends, mode==='week' && nowMinutes, hiddenRaw,
            dayMap]);
        this.state = nextState;
        if (paintKey !== this.paintKey) {
            this.paintKey = paintKey;
            this.canvas.queue_repaint();
        }
    }

    dispose() {
        this._cancelClick();
        if (this.paintId) this.canvas.disconnect(this.paintId);
        this.paintId = 0;
        for (const id of this.ids || []) this.canvasWrap.disconnect(id);
        this.ids = [];
    }
}

module.exports = {
    SCHEDULE_MODES,
    ScheduleView,
    periodRange,
    movePeriod,
    parseHiddenCalendars,
    isCalendarHidden,
    sortScheduleCalendars,
    groupEventsByDay,
    layoutDayTimedEvents,
    weekHourBounds,
    parseHexRgb,
    drawPango,
    eventKey,
    eventLinks,
    formatEventWhen,
    formatDurationMinutes,
    labelForLink,
    openSafeUrl,
    buildCalendarsPopoverContent,
    buildEventDetailContent,
    paintMonthCanvas,
    paintWeekCanvas
};
