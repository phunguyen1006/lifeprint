'use strict';

const DAY = 86400000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const WEEKDAYS = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const AXIS_GUTTER = 32;
const asDate = day => new Date(day + 'T00:00:00Z');
const asDay = time => new Date(time).toISOString().slice(0,10);
const mondayIndex = date => (date.getUTCDay() + 6) % 7;
const shortRange = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const fullRange = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});

function dateRange(first, last, withYear=false) {
    const formatter = withYear ? fullRange : shortRange;
    return formatter.formatRange(asDate(first),asDate(last));
}

function rangeFor(mode, anchor) {
    const date = asDate(anchor);
    const year = date.getUTCFullYear(), month = date.getUTCMonth();
    if (mode === 'week') {
        const monday = date.getTime() - mondayIndex(date)*DAY;
        return {mode,year,start:asDay(monday),end:asDay(monday+6*DAY)};
    }
    if (mode === 'month') return {mode,year,start:asDay(Date.UTC(year,month,1)),end:asDay(Date.UTC(year,month+1,0))};
    return {mode:'year',year,start:year + '-01-01',end:year + '-12-31'};
}

function rangeDates(range) {
    const start = asDate(range.start).getTime();
    const length = Math.round((asDate(range.end).getTime()-start)/DAY)+1;
    return Array.from({length},(_,i) => asDay(start+i*DAY));
}

function moveDate(day, mode, step) {
    const date = asDate(day);
    if (mode === 'week') return asDay(date.getTime()+step*7*DAY);
    const year = date.getUTCFullYear() + (mode === 'year' ? step : 0);
    const month = date.getUTCMonth() + (mode === 'month' ? step : 0);
    const last = new Date(Date.UTC(year,month+1,0)).getUTCDate();
    return asDay(Date.UTC(year,month,Math.min(date.getUTCDate(),last)));
}

function rangeTitle(range) {
    if (range.mode === 'week') return dateRange(range.start,range.end,true);
    if (range.mode === 'month') return MONTHS[Number(range.start.slice(5,7))-1] + ' ' + range.year;
    return String(range.year);
}

function preferredWidth(cellSize, gap, scale) {
    return (AXIS_GUTTER + 54 * (cellSize + gap)) * scale;
}

function geometry(year, width, cellSize, gap, scale, maxHeight=0, stretch=false, radius=2) {
    const first = new Date(0);
    first.setUTCFullYear(year, 0, 1);
    const start = first.getTime();
    const offset = mondayIndex(first);
    const next = new Date(start);
    next.setUTCFullYear(year + 1);
    const length = Math.round((next.getTime() - start) / DAY);
    const columns = Math.ceil((offset + length) / 7);
    const left = Math.min(AXIS_GUTTER * scale, width * 0.14);
    const cellRadius = Math.max(0, radius * scale);
    if (!stretch && !(maxHeight > 0)) {
        const top = 20 * scale;
        const pitch = Math.min((cellSize + gap) * scale, (width - left) / columns);
        const cell = Math.max(pitch * 0.48, pitch - gap * scale);
        return {mode:'year',start,offset,length,columns,rows:7,width,left,top,
            pitchX:pitch,pitchY:pitch,cellWidth:cell,cellHeight:cell,cellRadius,height:Math.ceil(top+7*pitch)};
    }
    const top = maxHeight > 0
        ? Math.min(20 * scale, Math.max(11 * scale, Math.floor(maxHeight * 0.2)))
        : 20 * scale;
    const widthPitch = Math.max(2.5, (width - left) / columns);
    let pitch = stretch ? widthPitch : Math.min((cellSize + gap) * scale, widthPitch);
    if (maxHeight > 0) {
        const heightPitch = Math.max(3.2 * scale, (maxHeight - top) / 7);
        pitch = Math.min(pitch, heightPitch);
    }
    const gapRatio = gap / Math.max(1, cellSize + gap);
    const effGap = Math.max(0.8 * scale, Math.min(gap * scale * 2.2, pitch * gapRatio));
    const cell = Math.max(pitch * 0.48, pitch - effGap);
    return {mode:'year',start,offset,length,columns,rows:7,width,left,top,
        pitchX:pitch,pitchY:pitch,cellWidth:cell,cellHeight:cell,cellRadius,height:Math.ceil(top+7*pitch)};
}

function rangeGeometry(range, width, cellSize, gap, scale, maxHeight=0, stretch=false, radius=2) {
    if (range.mode === 'year') return geometry(range.year,width,cellSize,gap,scale,maxHeight,stretch,radius);
    const startDate = asDate(range.start), start = startDate.getTime();
    const length = Math.round((asDate(range.end).getTime()-start)/DAY)+1;

    if (range.mode === 'week') {
        const gapX = Math.min(width * 0.035, Math.max(2 * scale, (gap + 2.5) * scale));
        const cellWidth = Math.max(2, (width - 6 * gapX) / 7);
        const pitchX = cellWidth + gapX;
        const idealH = Math.round(82 * scale);
        const minH = Math.round((width < 220 * scale ? 42 : 56) * scale);
        const maxH = maxHeight > 0 ? Math.max(minH, Math.min(Math.round(94 * scale), Math.floor(maxHeight))) : idealH;
        const cellHeight = Math.max(minH, Math.min(idealH, maxH));
        const cellRadius = radius <= 0 ? 0 : Math.min(cellWidth / 2, cellHeight / 2, Math.max(radius * scale * 3.0, 6.5 * scale));
        return {mode:'week',start,offset:0,length,columns:7,rows:1,width,left:0,top:0,
            pitchX,pitchY:cellHeight,cellWidth,cellHeight,cellRadius,height:Math.ceil(cellHeight)};
    }

    // Month: 2-row near-square grid (or 4-row on narrow layouts) sized to fit cleanly inside 1 screen without scrolling.
    const rows = width >= 300 * scale ? 2 : 4;
    const columns = Math.ceil(length / rows);
    const gapX = Math.min(width * 0.028, Math.max(1.5 * scale, (gap + 1) * scale));
    const cellWidth = Math.max(2, (width - (columns - 1) * gapX) / columns);
    const pitchX = cellWidth + gapX;
    const gapY = Math.max(2.5 * scale, Math.min(6 * scale, (gap + 2) * scale));
    const idealCellH = Math.round((rows === 2 ? 44 : 23) * scale);
    const minCellH = Math.round((width < 220 * scale ? 16 : (rows === 2 ? 32 : 18)) * scale);
    let cellHeight = idealCellH;
    if (maxHeight > 0) {
        const fitted = Math.floor((maxHeight - (rows - 1) * gapY) / rows);
        cellHeight = Math.max(minCellH, Math.min(Math.round(52 * scale), fitted));
    }
    const pitchY = cellHeight + gapY;
    const cellRadius = radius <= 0 ? 0 : Math.min(cellWidth / 2, cellHeight / 2, Math.max(radius * scale * 2.5, 5.5 * scale));
    const height = Math.ceil(rows * cellHeight + Math.max(0, rows - 1) * gapY);
    return {mode:'month',start,offset:0,length,columns,rows,width,left:0,top:0,
        pitchX,pitchY,cellWidth,cellHeight,cellRadius,height};
}

function iso(g, i) {
    return asDay(g.start+i*DAY);
}

function bounds(g, i) {
    if (i < 0 || i >= g.length) return null;
    const n = i + g.offset;
    const [col,row] = g.mode === 'year'
        ? [Math.floor(n / 7), n % 7]
        : [n % g.columns, Math.floor(n / g.columns)];
    return [g.left+col*g.pitchX,g.top+row*g.pitchY,g.cellWidth,g.cellHeight];
}

function hit(g, x, y) {
    const dx = x - g.left, dy = y - g.top;
    const col = Math.floor(dx/g.pitchX), row = Math.floor(dy/g.pitchY);
    if (dx < 0 || dy < 0 || row >= g.rows || col >= g.columns ||
        dx-col*g.pitchX >= g.cellWidth || dy-row*g.pitchY >= g.cellHeight) return null;
    const i = (g.mode === 'year' ? col*7+row : row*g.columns+col)-g.offset;
    return i >= 0 && i < g.length ? iso(g, i) : null;
}

function dayBounds(grid, day) {
    if (!grid || !day) return null;
    const index = (Date.parse(day + 'T00:00:00Z') - grid.start) / DAY;
    return Number.isInteger(index) ? bounds(grid,index) : null;
}

function intensity(count, cuts) {
    return count > 0 ? 1 + cuts.filter(n => count > n).length : 0;
}

function rounded(cr, x, y, width, height, radius) {
    const r = Math.min(width/2,height/2,radius);
    if (r < 0.5) {
        cr.rectangle(x,y,width,height);
        return;
    }
    cr.newSubPath();
    cr.arc(x+width-r,y+r,r,-Math.PI/2,0);
    cr.arc(x+width-r,y+height-r,r,0,Math.PI/2);
    cr.arc(x+r,y+height-r,r,Math.PI/2,Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}

function calendarCells(g) {
    return Array.from({length: g.length}, (_, i) => ({day: iso(g, i), box: bounds(g, i)}));
}

function axisLabels(cr, g, cells, scale) {
    const labels = [];
    let nextMonthX = 0;
    const monthY = Math.max(Math.ceil(g.top * 0.62), g.top - 7 * scale);
    for (const {day,box} of cells) {
        if (!day.endsWith('-01')) continue;
        const text = MONTHS[Number(day.slice(5,7))-1];
        const width = cr.textExtents(text).xAdvance;
        const x = Math.min(box[0],g.width-width);
        if (x < nextMonthX) continue;
        labels.push({text,x,y:monthY});
        nextMonthX = x + width + 7 * scale;
    }
    for (const row of [0,2,4,6]) {
        const name = WEEKDAYS[row];
        const text = cr.textExtents(name).xAdvance < g.left-4*scale ? name : name[0];
        const metrics = cr.textExtents(text);
        const center = g.top + row*g.pitchY + g.cellHeight/2;
        const y = Math.min(g.height - 1,center - metrics.yBearing - metrics.height / 2);
        labels.push({text,x:0,y});
    }
    return labels;
}

function computerTimePalette(accent, light) {
    // A recorded zero is pale. More time moves towards a deeper shade of the selected color.
    const pale = accent.map(v => 0.88 + 0.10 * v);
    const deep = accent.map(v => (light ? 0.06 : 0.20) + 0.44 * v);
    return [0, 0.25, 0.5, 0.75, 1].map(k => pale.map((v,i) => v * (1-k) + deep[i] * k));
}

function mixRgb(a, b, t) {
    return a.map((v, i) => v * (1 - t) + b[i] * t);
}

function luminance(rgb) {
    const linear = rgb.map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
    return 0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
}

function contrastInk(bgRgb) {
    const bgLum = luminance(bgRgb);
    const darkInk = [0.065, 0.088, 0.128];
    const lightInk = [0.955, 0.968, 0.988];
    const cDark = (bgLum + 0.05) / (luminance(darkInk) + 0.05);
    const cLight = (luminance(lightInk) + 0.05) / (bgLum + 0.05);
    return cDark >= cLight ? darkInk : lightInk;
}

function tilePalette(accent, light, darkerLevels) {
    const ground = light ? [0.980, 0.984, 0.992] : [0.067, 0.078, 0.106];
    const emptyBg = light ? [0.937, 0.947, 0.963] : [0.106, 0.121, 0.157];
    const emptyBorder = light ? [0.855, 0.875, 0.905] : [0.175, 0.196, 0.247];
    if (darkerLevels) {
        // Recorded 0 -> peak gets darker while sitting cleanly on dark/light card surfaces.
        const pale = light ? accent.map(v => 0.88 + 0.10 * v) : accent.map(v => 0.74 + 0.12 * v);
        const deep = light ? accent.map(v => 0.06 + 0.44 * v) : accent.map(v => 0.13 + 0.34 * v);
        const fills = [0, 0.25, 0.5, 0.75, 1].map(k => mixRgb(pale, deep, k));
        const edgeTarget = light ? [0.10, 0.15, 0.20] : [0.90, 0.95, 1.0];
        const borders = fills.map(f => mixRgb(f, edgeTarget, 0.14));
        return {ground, emptyBg, emptyBorder, fills, borders};
    }
    const active = light ? accent.map(v => v * 0.80) : accent;
    const weights = [0, 0.18, 0.35, 0.56, 0.84];
    const fills = weights.map(k => k === 0 ? emptyBg : mixRgb(ground, active, k));
    const borders = weights.map((k, i) => i === 0 ? emptyBorder : mixRgb(fills[i], active, 0.32));
    return {ground, emptyBg, emptyBorder, fills, borders};
}

function fitText(cr, candidates, maxWidth, baseSize, minSize=6) {
    for (const text of candidates) {
        if (!text) continue;
        cr.setFontSize(baseSize);
        const m = cr.textExtents(text);
        if (m.xAdvance <= maxWidth) return {text, size:baseSize, metrics:m};
    }
    const last = candidates[candidates.length - 1];
    if (!last || maxWidth <= 0) return null;
    cr.setFontSize(baseSize);
    const m0 = cr.textExtents(last);
    const scaled = m0.xAdvance > 0 ? Math.min(baseSize, baseSize * maxWidth / m0.xAdvance) : baseSize;
    if (scaled < minSize) return null;
    cr.setFontSize(scaled);
    return {text:last, size:scaled, metrics:cr.textExtents(last)};
}

function paintYear(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today, radius} = view;
    const base = light ? [0.90, 0.92, 0.94] : [0.14, 0.16, 0.20];
    const ink = light ? [0.38, 0.44, 0.52] : [0.54, 0.59, 0.66];
    const active = light ? accent.map(v => v * 0.78) : accent;
    const palette = view.darkerLevels ? computerTimePalette(accent, light) :
        [0, 0.34, 0.55, 0.76, 1].map(k => base.map((v,i) => v * (1-k) + active[i] * k));
    cr.selectFontFace('Noto Sans', 0, 0);
    const font = Math.max(8,Math.min(11,view.fontSize-2))*scale;
    cr.setSourceRGB(...ink);
    cr.setFontSize(Math.min(font,Math.max(6,g.pitchX*1.2)));
    for (const {text,x,y} of axisLabels(cr,g,cells,scale)) {
        cr.moveTo(x,y);
        cr.showText(text);
    }
    for (const {day, box} of cells) {
        const [x,y,w,h] = box;
        const level = intensity(days[day] || 0,cutsByYear?.[day.slice(0,4)] || cuts);
        const fill = view.darkerLevels && !Object.hasOwn(days,day) ? base : palette[level];
        cr.setSourceRGBA(...fill,day > today ? 0.35 : 1);
        rounded(cr,x,y,w,h,radius*scale);
        cr.fill();
        if (day === hover || day === selected || day === today) {
            cr.setSourceRGBA(...(day === today ? active : ink),day === today ? 0.85 : 1);
            const line = Math.min(w/3,h/3,(day === selected ? 1.6 : 1)*scale);
            cr.setLineWidth(line);
            rounded(cr,x+line/2,y+line/2,w-line,h-line,radius*scale);
            cr.stroke();
        }
    }
}

function paintTileBorder(cr, x, y, w, h, r, scale, border, accent, light, day, today, hover, selected, future) {
    if (day === selected || day === hover) {
        const ring = light ? [0.09, 0.14, 0.22] : [0.95, 0.97, 1.0];
        const lw = Math.min(w / 4, h / 4, (day === selected ? 1.6 : 1.1) * scale);
        cr.setSourceRGBA(...ring, day === selected ? 0.92 : 0.65);
        cr.setLineWidth(lw);
        rounded(cr, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
        cr.stroke();
        return;
    }
    if (day === today) {
        const lw = Math.min(w / 4, h / 4, 1.35 * scale);
        cr.setSourceRGBA(...accent, 0.88);
        cr.setLineWidth(lw);
        rounded(cr, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
        cr.stroke();
        return;
    }
    const lw = Math.min(w / 6, h / 6, 1 * scale);
    cr.setSourceRGBA(...border, future ? 0.32 : 0.88);
    cr.setLineWidth(lw);
    rounded(cr, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
    cr.stroke();
}

function paintMonth(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today} = view;
    const pal = tilePalette(accent, light, view.darkerLevels);
    const mutedInk = light ? [0.41, 0.47, 0.56] : [0.53, 0.58, 0.67];
    const maxValSize = Math.max(8, Math.min(13, view.fontSize + 0.5)) * scale;
    const padX = Math.max(2 * scale, g.cellWidth * 0.08);
    const availW = Math.max(4, g.cellWidth - padX * 2);

    const items = cells.map(({day, box}) => {
        const recorded = Object.hasOwn(days, day);
        const count = days[day] || 0;
        const future = day > today;
        const level = view.darkerLevels && !recorded ? -1 : intensity(count, cutsByYear?.[day.slice(0,4)] || cuts);
        const v = view.values?.[day] || {};
        const main = v.main ?? (v.text || (future ? '—' : String(count)));
        const compact = v.compact || main;
        const short = v.short || compact;
        const muted = v.muted ?? (!count && !future);
        return {day, box, recorded, count, future, level, main, compact, short, muted};
    });

    // Pick one consistent font size across all active cells in this month card.
    const preferShort = items.some(it => !it.muted && it.compact.length >= 5) && g.cellWidth < 46 * scale;
    let uniformValSize = Math.min(maxValSize, g.cellHeight * 0.40);
    cr.selectFontFace('Noto Sans', 0, 1);
    for (const it of items) {
        if (it.muted) continue;
        const txt = preferShort ? it.short : it.compact;
        if (!txt) continue;
        cr.setFontSize(uniformValSize);
        const adv = cr.textExtents(txt).xAdvance;
        if (adv > availW) uniformValSize = Math.max(6.5 * scale, uniformValSize * availW / adv);
    }

    for (const it of items) {
        const [x,y,w,h] = it.box;
        const fill = it.level < 0 ? pal.emptyBg : pal.fills[it.level];
        const border = it.level < 0 ? pal.emptyBorder : pal.borders[it.level];

        cr.setSourceRGBA(...fill, it.future ? 0.40 : 1);
        rounded(cr, x, y, w, h, g.cellRadius);
        cr.fill();

        paintTileBorder(cr, x, y, w, h, g.cellRadius, scale, border, accent, light, it.day, today, hover, selected, it.future);

        const surface = it.future ? mixRgb(pal.ground, fill, 0.40) : fill;
        const ink = contrastInk(surface);
        const activeColor = it.level > 0 || (view.darkerLevels && it.level === 0);
        const showDot = it.day === today && w >= 20 * scale && h >= 20 * scale;
        const valText = preferShort ? it.short : it.compact;

        if (it.muted) {
            cr.selectFontFace('Noto Sans', 0, 0);
            const mutedSize = Math.min(uniformValSize * 0.88, 11.5 * scale);
            const mFitted = fitText(cr, [valText, it.short, '—'], availW, mutedSize, 5.5);
            if (mFitted) {
                cr.setSourceRGBA(...(activeColor ? ink : mutedInk), it.future ? 0.34 : 0.46);
                cr.moveTo(x + w / 2 - mFitted.metrics.xBearing - mFitted.metrics.width / 2,
                    y + h / 2 - mFitted.metrics.yBearing - mFitted.metrics.height / 2);
                cr.showText(mFitted.text);
            }
        } else if (valText) {
            cr.selectFontFace('Noto Sans', 0, 1);
            const vFitted = fitText(cr, [valText, it.short], availW, uniformValSize, 5.5);
            if (vFitted) {
                cr.setSourceRGBA(...ink, 0.96);
                cr.moveTo(x + w / 2 - vFitted.metrics.xBearing - vFitted.metrics.width / 2,
                    y + h / 2 - vFitted.metrics.yBearing - vFitted.metrics.height / 2);
                cr.showText(vFitted.text);
            }
        }

        if (showDot) {
            cr.setSourceRGB(...(it.level >= 2 ? ink : accent));
            cr.arc(x + w - 4.5 * scale, y + 4.5 * scale, Math.min(1.9 * scale, w * 0.07), 0, Math.PI * 2);
            cr.fill();
        }
    }
}

function paintWeek(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today} = view;
    const pal = tilePalette(accent, light, view.darkerLevels);
    const mutedInk = light ? [0.41, 0.47, 0.56] : [0.53, 0.58, 0.67];
    const padX = Math.max(4 * scale, Math.min(10 * scale, g.cellWidth * 0.12));
    const padY = Math.max(5 * scale, Math.min(10 * scale, g.cellHeight * 0.14));
    const daySize = Math.max(7.5, Math.min(10.5, view.fontSize - 1.5)) * scale;
    const unitSize = Math.max(7, Math.min(9.5, view.fontSize - 2.5)) * scale;
    const maxValSize = Math.max(10, Math.min(18, view.fontSize + 5)) * scale;

    // Pre-pass: find one uniform font size for all active primary values in this 7-day row.
    const items = cells.map(({day, box}, col) => {
        const recorded = Object.hasOwn(days, day);
        const count = days[day] || 0;
        const future = day > today;
        const level = view.darkerLevels && !recorded ? -1 : intensity(count, cutsByYear?.[day.slice(0,4)] || cuts);
        const v = view.values?.[day] || {};
        const main = v.main ?? (v.text || '');
        const compact = v.compact || main;
        const unit = v.unit || '';
        const muted = v.muted ?? (!count && !future);
        return {day, box, col, recorded, count, future, level, main, compact, unit, muted};
    });

    const compactMode = g.cellWidth < 54 * scale;
    const cellPadX = compactMode ? Math.max(2.5 * scale, g.cellWidth * 0.07) : padX;
    const availW = Math.max(6, g.cellWidth - cellPadX * 2);
    let uniformValSize = Math.min(maxValSize, g.cellHeight * 0.28);
    cr.selectFontFace('Noto Sans', 0, 1);
    for (const it of items) {
        if (it.muted) continue;
        const txt = compactMode ? it.compact : it.main;
        if (!txt) continue;
        cr.setFontSize(uniformValSize);
        const adv = cr.textExtents(txt).xAdvance;
        if (adv > availW) uniformValSize = Math.max(7.5 * scale, uniformValSize * availW / adv);
    }

    for (const it of items) {
        const [x,y,w,h] = it.box;
        const fill = it.level < 0 ? pal.emptyBg : pal.fills[it.level];
        const border = it.level < 0 ? pal.emptyBorder : pal.borders[it.level];

        cr.setSourceRGBA(...fill, it.future ? 0.42 : 1);
        rounded(cr, x, y, w, h, g.cellRadius);
        cr.fill();

        paintTileBorder(cr, x, y, w, h, g.cellRadius, scale, border, accent, light, it.day, today, hover, selected, it.future);

        const surface = it.future ? mixRgb(pal.ground, fill, 0.42) : fill;
        const ink = contrastInk(surface);
        const activeColor = it.level > 0 || (view.darkerLevels && it.level === 0);

        const num = String(Number(it.day.slice(-2)));
        const fullHdr = WEEKDAYS[it.col] + ' ' + num;
        const shortHdr = WEEKDAYS[it.col].slice(0, 2) + ' ' + num;
        const showDot = it.day === today && w >= 28 * scale;
        const hdrRightReserve = showDot ? (compactMode ? 7.5 : 9) * scale : 0;
        const hdrAvail = Math.max(4, availW - hdrRightReserve);
        cr.selectFontFace('Noto Sans', 0, it.day === today ? 1 : 0);
        const hdrFitted = fitText(cr, [fullHdr, shortHdr, num], hdrAvail, daySize, 5.5);
        if (hdrFitted) {
            if (it.day === today) {
                cr.setSourceRGB(...(it.level >= 2 ? ink : accent));
            } else if (activeColor) {
                cr.setSourceRGBA(...ink, 0.72);
            } else {
                cr.setSourceRGBA(...mutedInk, it.future ? 0.55 : 0.88);
            }
            const hx = compactMode
                ? x + cellPadX + Math.max(0, (hdrAvail - hdrFitted.metrics.width) / 2) - hdrFitted.metrics.xBearing
                : x + cellPadX;
            cr.moveTo(hx, y + padY + hdrFitted.metrics.height);
            cr.showText(hdrFitted.text);
        }
        if (showDot) {
            cr.setSourceRGB(...(it.level >= 2 ? ink : accent));
            cr.arc(x + w - cellPadX - 1.8 * scale, y + padY + daySize * 0.42, 2.2 * scale, 0, Math.PI * 2);
            cr.fill();
        }

        const showUnit = Boolean(it.unit) && !compactMode && h >= 56 * scale && w >= 54 * scale;
        const valText = compactMode ? it.compact : it.main;
        if (it.muted) {
            cr.selectFontFace('Noto Sans', 0, 0);
            const mutedSize = Math.min(uniformValSize * 0.82, 14 * scale);
            const mFitted = fitText(cr, [valText, '—'], availW, mutedSize, 6);
            if (mFitted) {
                cr.setSourceRGBA(...(activeColor ? ink : mutedInk), it.future ? 0.34 : 0.48);
                const vy = y + (showUnit ? h * 0.65 : h * 0.70);
                const vx = compactMode
                    ? x + w / 2 - mFitted.metrics.xBearing - mFitted.metrics.width / 2
                    : x + cellPadX;
                cr.moveTo(vx, vy);
                cr.showText(mFitted.text);
            }
        } else if (valText) {
            cr.selectFontFace('Noto Sans', 0, 1);
            const vFitted = fitText(cr, [valText, it.compact], availW, uniformValSize, 6);
            if (vFitted) {
                cr.setSourceRGB(...ink);
                const vy = y + (showUnit ? h * 0.63 : h * 0.71);
                const vx = compactMode
                    ? x + w / 2 - vFitted.metrics.xBearing - vFitted.metrics.width / 2
                    : x + cellPadX;
                cr.moveTo(vx, vy);
                cr.showText(vFitted.text);
            }
            if (showUnit) {
                cr.selectFontFace('Noto Sans', 0, 0);
                const uFitted = fitText(cr, [it.unit, it.unit.split(' ').pop()], availW, unitSize, 6);
                if (uFitted) {
                    cr.setSourceRGBA(...ink, 0.70);
                    cr.moveTo(x + cellPadX, y + h - padY * 0.85);
                    cr.showText(uFitted.text);
                }
            }
        }
    }
}

function paint(cr, g, cells, view) {
    if (g.mode === 'year') paintYear(cr, g, cells, view);
    else if (g.mode === 'month') paintMonth(cr, g, cells, view);
    else paintWeek(cr, g, cells, view);
}

module.exports = {geometry, rangeGeometry, preferredWidth, calendarCells, iso, bounds, dayBounds, hit, paint, intensity,
    axisLabels, computerTimePalette, tilePalette, contrastInk, rangeFor, rangeDates, moveDate, rangeTitle, dateRange};
