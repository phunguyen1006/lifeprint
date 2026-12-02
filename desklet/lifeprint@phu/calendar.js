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

function geometry(year, width, cellSize, gap, scale, maxHeight=0, stretch=false, radius=2, showAxes=true) {
    const first = new Date(0);
    first.setUTCFullYear(year, 0, 1);
    const start = first.getTime();
    const offset = mondayIndex(first);
    const next = new Date(start);
    next.setUTCFullYear(year + 1);
    const length = Math.round((next.getTime() - start) / DAY);
    const columns = Math.ceil((offset + length) / 7);
    const left = showAxes ? Math.min(AXIS_GUTTER * scale, width * 0.14) : 0;
    const cellRadius = Math.max(0, radius * scale);
    if (!stretch && !(maxHeight > 0)) {
        const top = showAxes ? 20 * scale : 0;
        const pitch = Math.min((cellSize + gap) * scale, (width - left) / columns);
        const cell = Math.max(pitch * 0.48, pitch - gap * scale);
        return {mode:'year',start,offset,length,columns,rows:7,width,left,top,showAxes:Boolean(showAxes),
            pitchX:pitch,pitchY:pitch,cellWidth:cell,cellHeight:cell,cellRadius,height:Math.ceil(top+7*pitch)};
    }
    const top = showAxes
        ? (maxHeight > 0 ? Math.min(20 * scale, Math.max(11 * scale, Math.floor(maxHeight * 0.2))) : 20 * scale)
        : 0;
    const widthPitch = Math.max(2.5, (width - left) / columns);
    let pitch = stretch ? widthPitch : Math.min((cellSize + gap) * scale, widthPitch);
    if (maxHeight > 0) {
        const heightPitch = Math.max(3.2 * scale, (maxHeight - top) / 7);
        pitch = Math.min(pitch, heightPitch);
    }
    const gapRatio = gap / Math.max(1, cellSize + gap);
    const effGap = Math.max(0.8 * scale, Math.min(gap * scale * 2.2, pitch * gapRatio));
    const cell = Math.max(pitch * 0.48, pitch - effGap);
    return {mode:'year',start,offset,length,columns,rows:7,width,left,top,showAxes:Boolean(showAxes),
        pitchX:pitch,pitchY:pitch,cellWidth:cell,cellHeight:cell,cellRadius,height:Math.ceil(top+7*pitch)};
}

function rangeGeometry(range, width, cellSize, gap, scale, maxHeight=0, stretch=false, radius=2, showAxes=true) {
    if (range.mode === 'year') return geometry(range.year,width,cellSize,gap,scale,maxHeight,stretch,radius,showAxes);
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
    if (!(count > 0)) return 0;
    let level = 1;
    for (let i = 0; i < cuts.length; i++) {
        if (count > cuts[i]) level++;
    }
    return level;
}

function resolveTheme(view) {
    const t = view && view.theme ? view.theme : null;
    if (t && t.id) return t;
    const light = Boolean(view && view.light);
    return {
        id: light ? 'light' : 'dark',
        light,
        strictMono: false,
        binaryOnly: false,
        cellShape: 'rounded',
        cairoFont: 'Noto Sans',
        surfaceRgb: light ? [250, 251, 253] : [17, 20, 27],
    };
}

function rgbUnit(rgb255) {
    return [rgb255[0] / 255, rgb255[1] / 255, rgb255[2] / 255];
}

function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function chamfer(cr, x, y, width, height, cut) {
    const c = Math.max(0.8, Math.min(width * 0.34, height * 0.34, cut));
    if (c < 1) {
        cr.rectangle(x, y, width, height);
        return;
    }
    cr.newSubPath();
    cr.moveTo(x + c, y);
    cr.lineTo(x + width - c, y);
    cr.lineTo(x + width, y + c);
    cr.lineTo(x + width, y + height - c);
    cr.lineTo(x + width - c, y + height);
    cr.lineTo(x + c, y + height);
    cr.lineTo(x, y + height - c);
    cr.lineTo(x, y + c);
    cr.closePath();
}

function shapePath(cr, shape, x, y, width, height, radius) {
    if (shape === 'chamfer') {
        chamfer(cr, x, y, width, height, Math.max(1.4, Math.min(width, height) * 0.24));
        return;
    }
    if (shape === 'brutalist' || shape === 'pixel' || shape === 'bw_pattern') {
        cr.rectangle(x, y, width, height);
        return;
    }
    if (shape === 'cartoon') {
        rounded(cr, x, y, width, height, Math.max(radius, Math.min(width, height) * 0.23));
        return;
    }
    if (shape === 'clay') {
        rounded(cr, x, y, width, height, Math.max(radius, Math.min(width, height) * 0.25));
        return;
    }
    rounded(cr, x, y, width, height, radius);
}

function wobbleStroke(cr, x, y, width, height, seed, scale, passes, dashed) {
    const j = Math.min(1.4 * scale, width * 0.08, height * 0.08);
    const n = k => (((seed >> ((k % 6) * 4)) & 15) / 15 - 0.5) * 2 * j;
    if (dashed) {
        cr.save();
        cr.setDash([Math.max(2, 3 * scale), Math.max(1.5, 2.2 * scale)], 0);
    }
    for (let p = 0; p < passes; p++) {
        const d = p * 0.45 * scale;
        cr.newSubPath();
        cr.moveTo(x + d + n(p), y + d + n(p + 1));
        cr.lineTo(x + width - d + n(p + 2), y + d + n(p + 3));
        cr.lineTo(x + width - d + n(p + 4), y + height - d + n(p + 5));
        cr.lineTo(x + d + n(p + 6), y + height - d + n(p + 7));
        cr.closePath();
        cr.stroke();
    }
    if (dashed) cr.restore();
}

function paintCornerBrackets(cr, x, y, width, height, arm, lineW) {
    const a = Math.max(2, Math.min(width * 0.38, height * 0.38, arm));
    cr.setLineWidth(lineW);
    cr.newSubPath();
    cr.moveTo(x, y + a); cr.lineTo(x, y); cr.lineTo(x + a, y);
    cr.moveTo(x + width - a, y); cr.lineTo(x + width, y); cr.lineTo(x + width, y + a);
    cr.moveTo(x + width, y + height - a); cr.lineTo(x + width, y + height); cr.lineTo(x + width - a, y + height);
    cr.moveTo(x + a, y + height); cr.lineTo(x, y + height); cr.lineTo(x, y + height - a);
    cr.stroke();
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

function contrastInk(bgRgb, light) {
    const bgLum = luminance(bgRgb);
    const darkInk = [0.065, 0.088, 0.128];
    const lightInk = [0.955, 0.968, 0.988];
    const cDark = (bgLum + 0.05) / (luminance(darkInk) + 0.05);
    const cLight = (luminance(lightInk) + 0.05) / (bgLum + 0.05);
    if (cDark !== cLight) return cDark >= cLight ? darkInk : lightInk;
    return light ? darkInk : lightInk;
}

function themeColors(theme, light) {
    const ground = theme?.surfaceRgb ? rgbUnit(theme.surfaceRgb) : (light ? [0.980, 0.984, 0.992] : [0.067, 0.078, 0.106]);
    const id = theme?.id || (light ? 'light' : 'dark');
    if (id === 'seamless_dark') return { ground: [0, 0, 0], ink: [0.929, 0.937, 0.949], outline: [0.18, 0.184, 0.196], muted: [0.490, 0.510, 0.549], emptyBg: [0.067, 0.067, 0.071], emptyBorder: [0.16, 0.165, 0.176], emptyRgba: [1, 1, 1, 0.068], emptyBorderRgba: [1, 1, 1, 0.12], futureAlpha: 0.022 };
    if (id === 'seamless_light') return { ground: [1, 1, 1], ink: [0.078, 0.086, 0.102], outline: [0.84, 0.85, 0.87], muted: [0.443, 0.463, 0.502], emptyBg: [0.945, 0.945, 0.950], emptyBorder: [0.84, 0.85, 0.87], emptyRgba: [0, 0, 0, 0.055], emptyBorderRgba: [0, 0, 0, 0.11], futureAlpha: 0.020 };
    if (id === 'bw_minimal') return { ground: [1, 1, 1], ink: [0.039, 0.039, 0.039], outline: [0.039, 0.039, 0.039], muted: [0.039, 0.039, 0.039], emptyBg: [1, 1, 1], emptyBorder: [0.039, 0.039, 0.039] };
    if (id === 'bw_noir') return { ground: [0.039, 0.039, 0.039], ink: [0.980, 0.980, 0.980], outline: [0.980, 0.980, 0.980], muted: [0.980, 0.980, 0.980], emptyBg: [0.039, 0.039, 0.039], emptyBorder: [0.980, 0.980, 0.980] };
    if (id === 'cartoon') return { ground, ink: [0.102, 0.086, 0.208], outline: [0.102, 0.086, 0.208], muted: [0.337, 0.314, 0.478], emptyBg: [0.969, 0.941, 0.847], emptyBorder: [0.102, 0.086, 0.208] };
    if (id === 'sketch') return { ground, ink: [0.137, 0.125, 0.118], outline: [0.169, 0.149, 0.137], muted: [0.388, 0.361, 0.329], emptyBg: [0.933, 0.898, 0.816], emptyBorder: [0.388, 0.361, 0.329] };
    if (id === 'angular') return { ground, ink: [0.886, 0.945, 1.0], outline: [0.149, 0.263, 0.369], muted: [0.478, 0.565, 0.659], emptyBg: [0.071, 0.106, 0.161], emptyBorder: [0.149, 0.263, 0.369] };
    if (id === 'brutalist') return { ground, ink: [0.067, 0.067, 0.067], outline: [0.067, 0.067, 0.067], muted: [0.290, 0.290, 0.275], emptyBg: [0.985, 0.980, 0.965], emptyBorder: [0.067, 0.067, 0.067] };
    if (id === 'retro_arcade') return { ground, ink: [0.949, 0.961, 1.0], outline: [0.224, 0.267, 0.502], muted: [0.549, 0.588, 0.784], emptyBg: [0.063, 0.078, 0.173], emptyBorder: [0.224, 0.267, 0.502] };
    if (id === 'riso') return { ground, ink: [0.114, 0.208, 0.569], outline: [0.114, 0.208, 0.569], muted: [0.286, 0.365, 0.620], emptyBg: [0.945, 0.914, 0.835], emptyBorder: [0.114, 0.208, 0.569] };
    if (id === 'clay') return { ground, ink: [0.145, 0.192, 0.298], outline: [0.816, 0.855, 0.925], muted: [0.431, 0.490, 0.608], emptyBg: [0.965, 0.976, 0.992], emptyBorder: [0.816, 0.855, 0.925] };
    return {
        ground,
        ink: light ? [0.09, 0.14, 0.22] : [0.95, 0.97, 1.0],
        outline: light ? [0.855, 0.875, 0.905] : [0.175, 0.196, 0.247],
        muted: light ? [0.41, 0.47, 0.56] : [0.53, 0.58, 0.67],
        emptyBg: light ? [0.937, 0.947, 0.963] : [0.106, 0.121, 0.157],
        emptyBorder: light ? [0.855, 0.875, 0.905] : [0.175, 0.196, 0.247]
    };
}

function tilePalette(accent, light, darkerLevels, theme) {
    const tc = themeColors(theme, light);
    const {ground, emptyBg, emptyBorder} = tc;
    if (theme && theme.binaryOnly) {
        return {
            ground,
            emptyBg: tc.ground,
            emptyBorder: tc.ink,
            fills: [tc.ground, tc.ground, tc.ground, tc.ground, tc.ink],
            borders: [tc.ink, tc.ink, tc.ink, tc.ink, tc.ink]
        };
    }
    if (darkerLevels) {
        // Recorded 0 -> peak gets darker while sitting cleanly on dark/light card surfaces.
        const pale = light ? accent.map(v => 0.88 + 0.10 * v) : accent.map(v => 0.74 + 0.12 * v);
        const deep = light ? accent.map(v => 0.06 + 0.44 * v) : accent.map(v => 0.13 + 0.34 * v);
        const fills = [0, 0.25, 0.5, 0.75, 1].map(k => mixRgb(pale, deep, k));
        const edgeTarget = tc.outline;
        const borders = fills.map(f => mixRgb(f, edgeTarget, 0.22));
        return {ground, emptyBg, emptyBorder, emptyRgba: tc.emptyRgba, emptyBorderRgba: tc.emptyBorderRgba, futureAlpha: tc.futureAlpha, fills, borders};
    }
    const shape = theme?.cellShape || 'rounded';
    const active = shape === 'clay'
        ? mixRgb(accent, [1, 1, 1], 0.18)
        : (light ? accent.map(v => v * 0.84) : accent);
    const weights = shape === 'brutalist' || shape === 'cartoon'
        ? [0, 0.30, 0.52, 0.76, 0.96]
        : [0, 0.18, 0.35, 0.56, 0.84];
    const fills = weights.map(k => k === 0 ? emptyBg : mixRgb(ground, active, k));
    const borders = weights.map((k, i) => {
        if (shape === 'cartoon' || shape === 'brutalist' || shape === 'riso') return tc.outline;
        if (i === 0) return emptyBorder;
        if (shape === 'clay') return mixRgb(fills[i], [1, 1, 1], 0.35);
        return mixRgb(fills[i], active, 0.36);
    });
    return {ground, emptyBg, emptyBorder, emptyRgba: tc.emptyRgba, emptyBorderRgba: tc.emptyBorderRgba, futureAlpha: tc.futureAlpha, fills, borders};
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

function paintBwYearCell(cr, x, y, w, h, scale, level, future, tc, day, today, hover, selected) {
    const px = Math.round(x), py = Math.round(y);
    const pw = Math.max(2, Math.round(x + w) - px), ph = Math.max(2, Math.round(y + h) - py);
    cr.setSourceRGB(...tc.ground);
    cr.rectangle(px, py, pw, ph);
    cr.fill();

    const lw = Math.max(1, Math.round(scale));
    cr.setSourceRGB(...tc.ink);
    if (future) {
        const tick = Math.max(1, Math.round(Math.min(pw, ph) * 0.22));
        cr.rectangle(px + Math.floor((pw - tick) / 2), py + Math.floor((ph - tick) / 2), tick, Math.max(1, Math.round(tick * 0.45)));
        cr.fill();
    } else if (level <= 0) {
        const d = Math.max(1.5, Math.round(Math.min(pw, ph) * 0.20));
        cr.rectangle(px + (pw - d) / 2, py + (ph - d) / 2, d, d);
        cr.fill();
    } else if (level === 1) {
        cr.setLineWidth(lw);
        cr.rectangle(px + lw / 2, py + lw / 2, pw - lw, ph - lw);
        cr.stroke();
    } else if (level === 2) {
        cr.setLineWidth(lw);
        cr.rectangle(px + lw / 2, py + lw / 2, pw - lw, ph - lw);
        cr.stroke();
        cr.newSubPath();
        cr.moveTo(px + pw, py);
        cr.lineTo(px + pw, py + ph);
        cr.lineTo(px, py + ph);
        cr.closePath();
        cr.fill();
    } else if (level === 3) {
        cr.rectangle(px, py, pw, ph);
        cr.fill();
        const hole = Math.max(2, Math.round(Math.min(pw, ph) * 0.34));
        cr.setSourceRGB(...tc.ground);
        cr.rectangle(px + (pw - hole) / 2, py + (ph - hole) / 2, hole, hole);
        cr.fill();
    } else {
        cr.rectangle(px, py, pw, ph);
        cr.fill();
    }

    if (day === selected || day === hover || day === today) {
        const ringW = Math.max(1, Math.round((day === selected ? 1.8 : 1.1) * scale));
        if (level >= 3) {
            cr.setSourceRGB(...tc.ground);
            cr.setLineWidth(Math.max(1, ringW));
            cr.rectangle(px + ringW, py + ringW, Math.max(1, pw - ringW * 2), Math.max(1, ph - ringW * 2));
            cr.stroke();
        }
        cr.setSourceRGB(...tc.ink);
        cr.setLineWidth(ringW);
        cr.rectangle(px + ringW / 2, py + ringW / 2, Math.max(1, pw - ringW), Math.max(1, ph - ringW));
        cr.stroke();
    }
}

function paintBwTileSurface(cr, x, y, w, h, scale, level, future, tc, day, today, hover, selected) {
    const px = Math.round(x), py = Math.round(y);
    const pw = Math.max(4, Math.round(x + w) - px), ph = Math.max(4, Math.round(y + h) - py);
    cr.setSourceRGB(...tc.ground);
    cr.rectangle(px, py, pw, ph);
    cr.fill();

    cr.setSourceRGB(...tc.ink);
    if (future || level < 0) {
        paintCornerBrackets(cr, px + 0.5, py + 0.5, pw - 1, ph - 1, Math.min(pw, ph) * 0.22, Math.max(1, Math.round(scale)));
    } else if (level >= 4) {
        cr.rectangle(px, py, pw, ph);
        cr.fill();
    } else {
        const bw = level === 3 ? Math.max(2, Math.round(2.4 * scale)) : Math.max(1, Math.round((level === 2 ? 1.4 : 1) * scale));
        cr.setLineWidth(bw);
        cr.rectangle(px + bw / 2, py + bw / 2, pw - bw, ph - bw);
        cr.stroke();
        if (level >= 1) {
            const tri = Math.max(4, Math.min(pw * 0.25, ph * 0.25, 8 * scale));
            cr.newSubPath();
            cr.moveTo(px + pw - tri, py);
            cr.lineTo(px + pw, py);
            cr.lineTo(px + pw, py + tri);
            cr.closePath();
            cr.fill();
        }
        if (level === 2) {
            const tri2 = Math.max(4, Math.min(pw * 0.22, ph * 0.22, 7 * scale));
            cr.newSubPath();
            cr.moveTo(px, py + ph - tri2);
            cr.lineTo(px + tri2, py + ph);
            cr.lineTo(px, py + ph);
            cr.closePath();
            cr.fill();
        } else if (level === 3) {
            const strip = Math.max(2, Math.round(2.5 * scale));
            cr.rectangle(px, py + ph - strip, pw, strip);
            cr.fill();
        }
    }

    if (day === selected || day === hover || day === today) {
        const rw = Math.max(1, Math.round((day === selected ? 2.2 : 1.4) * scale));
        if (level >= 4) {
            cr.setSourceRGB(...tc.ground);
            cr.setLineWidth(rw);
            cr.rectangle(px + rw * 1.4, py + rw * 1.4, Math.max(2, pw - rw * 2.8), Math.max(2, ph - rw * 2.8));
            cr.stroke();
        }
        cr.setSourceRGB(...tc.ink);
        cr.setLineWidth(rw);
        cr.rectangle(px + rw / 2, py + rw / 2, pw - rw, ph - rw);
        cr.stroke();
    }
    return level >= 4 ? tc.ground : tc.ink;
}

function paintShapeDetails(cr, shape, x, y, w, h, r, scale, fill, level, future, compact) {
    if (future || w < 6 * scale || h < 6 * scale) return;
    if (shape === 'rounded' || shape === 'brutalist' || shape === 'bw_pattern') return;
    if (shape === 'sketch' && level < 1) return;
    if (shape === 'cartoon' && level < 2) return;
    if (shape === 'chamfer' && level < 1) return;
    if (shape === 'riso' && level < 2) return;
    if (shape === 'pixel' && level < 1 && !compact) return;
    cr.save();
    shapePath(cr, shape, x, y, w, h, r);
    cr.clip();

    if (shape === 'sketch' && level >= 1) {
        const step = level >= 4 ? 4.2 * scale : level === 3 ? 4.5 * scale : level === 2 ? 6.5 * scale : 9.5 * scale;
        const alpha = compact ? 0.42 : 0.11;
        cr.setSourceRGBA(0.137, 0.125, 0.118, alpha);
        cr.setLineWidth(Math.max(0.75, 0.85 * scale));
        const span = w + h;
        for (let d = -h; d < span; d += step) {
            cr.moveTo(x + d, y + h);
            cr.lineTo(x + d + h, y);
        }
        cr.stroke();
        if (level >= 4) {
            for (let d = -h; d < span; d += step * 1.25) {
                cr.moveTo(x + d, y);
                cr.lineTo(x + d + h, y + h);
            }
            cr.stroke();
        }
    } else if (shape === 'cartoon' && level >= 2) {
        cr.setSourceRGBA(1, 1, 1, compact ? 0.50 : 0.42);
        const gx = x + Math.max(1.5, w * 0.16);
        const gy = y + Math.max(1.5, h * 0.16);
        const gw = Math.max(2, Math.min(w * 0.34, 14 * scale));
        const gh = Math.max(1.4, Math.min(h * 0.14, 3 * scale));
        rounded(cr, gx, gy, gw, gh, gh / 2);
        cr.fill();
    } else if (shape === 'pixel') {
        const b = Math.max(1, Math.min(2 * scale, w * 0.14, h * 0.14));
        if (level >= 1) {
            cr.setSourceRGBA(...mixRgb(fill, [1, 1, 1], 0.48), 0.9);
            cr.rectangle(x, y, w, b);
            cr.rectangle(x, y, b, h);
            cr.fill();
            cr.setSourceRGBA(...mixRgb(fill, [0, 0, 0], 0.52), 0.9);
            cr.rectangle(x, y + h - b, w, b);
            cr.rectangle(x + w - b, y, b, h);
            cr.fill();
        } else if (compact) {
            const dot = Math.max(1.5, 2 * scale);
            cr.setSourceRGBA(0.55, 0.60, 0.82, 0.45);
            cr.rectangle(x + (w - dot) / 2, y + (h - dot) / 2, dot, dot);
            cr.fill();
        }
    } else if (shape === 'clay') {
        const topRim = Math.max(1.2, Math.min(2.2 * scale, h * 0.11));
        cr.setSourceRGBA(1, 1, 1, level >= 1 ? 0.50 : 0.65);
        rounded(cr, x + w * 0.19, y + Math.max(1, h * 0.10), w * 0.62, topRim, topRim / 2);
        cr.fill();
        cr.setSourceRGBA(0.14, 0.20, 0.36, level >= 1 ? 0.14 : 0.08);
        rounded(cr, x + w * 0.20, y + h - topRim - Math.max(0.8, h * 0.08), w * 0.60, topRim, topRim / 2);
        cr.fill();
    } else if (shape === 'chamfer' && level >= 1) {
        const cut = Math.max(1.4, Math.min(w, h) * 0.24);
        cr.setSourceRGBA(...mixRgb(fill, [1, 1, 1], 0.55), 0.85);
        cr.setLineWidth(Math.max(1, 1.1 * scale));
        cr.moveTo(x + 1, y + cut + 1);
        cr.lineTo(x + cut + 1, y + 1);
        cr.lineTo(x + w - cut - 1, y + 1);
        cr.stroke();
    } else if (shape === 'riso' && level >= 2) {
        const step = compact ? 3.5 * scale : 5.5 * scale;
        const dr = compact ? 0.75 * scale : 0.9 * scale;
        cr.setSourceRGBA(0.114, 0.208, 0.569, compact ? 0.26 : 0.12);
        for (let py = y + step * 0.6; py < y + h - 1; py += step) {
            for (let px = x + step * 0.6; px < x + w - 1; px += step) {
                cr.newSubPath();
                cr.arc(px, py, dr, 0, Math.PI * 2);
                cr.fill();
            }
        }
    }

    cr.restore();
}

function paintYear(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today, radius} = view;
    const theme = resolveTheme(view);
    const shape = theme.cellShape || 'rounded';
    const tc = themeColors(theme, light);
    const pal = tilePalette(accent, light, view.darkerLevels, theme);
    const active = light ? accent.map(v => v * 0.78) : accent;
    const baseMix = theme.seamless ? tc.ground : tc.emptyBg;
    const palette = view.darkerLevels
        ? pal.fills
        : (shape === 'rounded'
            ? [0, 0.34, 0.55, 0.76, 1].map(k => baseMix.map((v, i) => v * (1 - k) + active[i] * k))
            : pal.fills);

    if (view.showAxes !== false) {
        cr.selectFontFace(theme.cairoFont || 'Noto Sans', 0, 0);
        const font = Math.max(8, Math.min(11, view.fontSize - 2)) * scale;
        cr.setSourceRGB(...tc.muted);
        cr.setFontSize(Math.min(font, Math.max(6, g.pitchX * 1.2)));
        for (const {text, x, y} of axisLabels(cr, g, cells, scale)) {
            cr.moveTo(x, y);
            cr.showText(text);
        }
    }

    const effR = radius * scale;
    if (shape === 'rounded') {
        const buckets = [[], [], [], [], [], [], []]; // 0..4 palette, 5 unrecorded darkerLevels, 6 future
        const overlays = [];
        for (const {day, box} of cells) {
            const level = intensity(days[day] || 0, (cutsByYear && cutsByYear[day.slice(0, 4)]) || cuts);
            const future = day > today;
            if (future) {
                buckets[6].push(box);
            } else if (view.darkerLevels && !Object.hasOwn(days, day)) {
                buckets[5].push(box);
            } else {
                buckets[level].push(box);
            }
            if (day === hover || day === selected || day === today) overlays.push([day, box]);
        }
        const fillBucket = (list, rgb, alpha) => {
            if (!list.length) return;
            cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], alpha);
            cr.newPath();
            for (let i = 0; i < list.length; i++) {
                const [x, y, w, h] = list[i];
                rounded(cr, x, y, w, h, effR);
            }
            cr.fill();
        };
        const emptyCol = tc.emptyRgba || tc.emptyBg;
        const emptyAlpha = tc.emptyRgba ? tc.emptyRgba[3] : 1;
        const futureCol = tc.emptyRgba || (view.darkerLevels ? tc.emptyBg : palette[0]);
        const futureAlpha = tc.emptyRgba ? (tc.futureAlpha ?? emptyAlpha * 0.35) : 0.35;
        fillBucket(buckets[0], view.darkerLevels ? palette[0] : emptyCol, view.darkerLevels ? 1 : emptyAlpha);
        for (let lv = 1; lv < 5; lv++) fillBucket(buckets[lv], palette[lv], 1);
        fillBucket(buckets[5], emptyCol, emptyAlpha);
        fillBucket(buckets[6], futureCol, futureAlpha);
        for (let i = 0; i < overlays.length; i++) {
            const [day, [x, y, w, h]] = overlays[i];
            cr.setSourceRGBA(...(day === today ? active : tc.ink), day === today ? 0.92 : 1);
            const line = Math.min(w / 3, h / 3, (day === selected ? 1.8 : 1.15) * scale);
            cr.setLineWidth(line);
            cr.newPath();
            rounded(cr, x + line / 2, y + line / 2, w - line, h - line, effR);
            cr.stroke();
        }
        return;
    }
    const isShadowShape = shape === 'cartoon' || shape === 'brutalist' || shape === 'riso';
    const isOutlineShape = shape === 'cartoon' || shape === 'brutalist' || shape === 'riso' || shape === 'chamfer';
    const maxShadowOff = isShadowShape ? Math.min(1.3 * scale, Math.max(0.8, (g.pitchX - g.cellWidth) * 0.6), Math.max(0.8, (g.pitchY - g.cellHeight) * 0.6)) : 0;

    for (const {day, box} of cells) {
        const [x, y, w, h] = box;
        const level = intensity(days[day] || 0, (cutsByYear && cutsByYear[day.slice(0, 4)]) || cuts);
        const future = day > today;

        if (shape === 'bw_pattern') {
            paintBwYearCell(cr, x, y, w, h, scale, level, future, tc, day, today, hover, selected);
            continue;
        }

        const fill = view.darkerLevels && !Object.hasOwn(days, day) ? tc.emptyBg : palette[level];
        const hasShadow = isShadowShape && w >= 5 * scale && !future;
        const off = hasShadow ? maxShadowOff : 0;
        const bx = x, by = y, bw = w - off * 0.35, bh = h - off * 0.35;

        if (shape === 'clay' && !future && level > 0 && w >= 5 * scale) {
            cr.setSourceRGBA(0.16, 0.22, 0.38, 0.16);
            shapePath(cr, shape, bx, by + Math.min(1.4 * scale, h * 0.14), bw, bh, effR);
            cr.fill();
        } else if (hasShadow && (level > 0 || shape === 'cartoon')) {
            if (shape === 'cartoon') {
                cr.setSourceRGBA(0.102, 0.086, 0.208, 0.92);
                shapePath(cr, shape, bx + off, by + off, bw, bh, effR);
                cr.fill();
            } else if (shape === 'brutalist' && level >= 2) {
                cr.setSourceRGBA(0.067, 0.067, 0.067, 1);
                cr.rectangle(bx + off, by + off, bw, bh);
                cr.fill();
            } else if (shape === 'riso' && level >= 1) {
                cr.setSourceRGBA(0.114, 0.208, 0.569, 0.55);
                cr.setLineWidth(Math.max(0.8, 0.9 * scale));
                rounded(cr, bx + off, by + off, bw, bh, effR);
                cr.stroke();
            }
        }

        cr.setSourceRGBA(...fill, future ? 0.35 : 1);
        shapePath(cr, shape, bx, by, bw, bh, effR);
        cr.fill();

        paintShapeDetails(cr, shape, bx, by, bw, bh, effR, scale, fill, level, future, true);

        if (shape === 'sketch') {
            cr.setSourceRGBA(...tc.outline, future ? 0.32 : (level > 0 ? 0.85 : 0.45));
            cr.setLineWidth(Math.max(0.8, 0.9 * scale));
            wobbleStroke(cr, bx + 0.4, by + 0.4, bw - 0.8, bh - 0.8, hashSeed(day), scale, level >= 2 ? 2 : 1, level === 0);
        } else if (isOutlineShape) {
            const borderCol = shape === 'chamfer' ? (level > 0 ? mixRgb(fill, active, 0.4) : tc.outline) : tc.outline;
            const lw = Math.min(bw / 4, bh / 4, (shape === 'cartoon' || shape === 'brutalist' ? 1.15 : 0.9) * scale);
            cr.setSourceRGBA(...borderCol, future ? 0.28 : (level === 0 && shape === 'chamfer' ? 0.55 : 0.90));
            cr.setLineWidth(lw);
            shapePath(cr, shape, bx + lw / 2, by + lw / 2, bw - lw, bh - lw, effR);
            cr.stroke();
        }

        if (day === hover || day === selected || day === today) {
            if (shape === 'chamfer') {
                cr.setSourceRGBA(...(day === today ? active : tc.ink), day === today ? 0.95 : 1);
                paintCornerBrackets(cr, bx, by, bw, bh, Math.min(bw, bh) * 0.35, Math.min(bw / 3, bh / 3, 1.4 * scale));
            } else {
                cr.setSourceRGBA(...(day === today ? active : tc.ink), day === today ? 0.92 : 1);
                const line = Math.min(bw / 3, bh / 3, (day === selected ? 1.8 : 1.15) * scale);
                cr.setLineWidth(line);
                shapePath(cr, shape, bx + line / 2, by + line / 2, bw - line, bh - line, effR);
                cr.stroke();
            }
        }
    }
}

function paintTileBorder(cr, x, y, w, h, r, scale, border, accent, light, day, today, hover, selected, future, shape='rounded', themeInk=null) {
    if (day === selected || day === hover) {
        const ring = themeInk || (light ? [0.09, 0.14, 0.22] : [0.95, 0.97, 1.0]);
        const lw = Math.min(w / 4, h / 4, (day === selected ? 1.8 : 1.2) * scale);
        cr.setSourceRGBA(...ring, day === selected ? 0.95 : 0.68);
        if (shape === 'chamfer') {
            paintCornerBrackets(cr, x, y, w, h, Math.min(w, h) * 0.22, lw);
        } else {
            cr.setLineWidth(lw);
            shapePath(cr, shape, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
            cr.stroke();
        }
        return;
    }
    if (day === today) {
        const lw = Math.min(w / 4, h / 4, 1.45 * scale);
        cr.setSourceRGBA(...accent, 0.92);
        if (shape === 'chamfer') {
            paintCornerBrackets(cr, x, y, w, h, Math.min(w, h) * 0.20, lw);
        } else {
            cr.setLineWidth(lw);
            shapePath(cr, shape, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
            cr.stroke();
        }
        return;
    }
    if (shape === 'sketch') {
        cr.setSourceRGBA(...border, future ? 0.30 : 0.85);
        cr.setLineWidth(Math.min(w / 6, h / 6, 1.05 * scale));
        wobbleStroke(cr, x + 0.5, y + 0.5, w - 1, h - 1, hashSeed(day), scale, 2, future);
        return;
    }
    const baseLw = (shape === 'cartoon' || shape === 'brutalist') ? 1.55 * scale : 1 * scale;
    const lw = Math.min(w / 6, h / 6, baseLw);
    if (border.length === 4) {
        cr.setSourceRGBA(border[0], border[1], border[2], future ? border[3] * 0.45 : border[3]);
    } else {
        cr.setSourceRGBA(...border, future ? 0.34 : 0.92);
    }
    cr.setLineWidth(lw);
    shapePath(cr, shape, x + lw / 2, y + lw / 2, w - lw, h - lw, r);
    cr.stroke();
}

function paintTileBackground(cr, g, it, shape, pal, tc, scale, accent, light, today, hover, selected) {
    const [x, y, w, h] = it.box;
    if (shape === 'bw_pattern') {
        const ink = paintBwTileSurface(cr, x, y, w, h, scale, it.level, it.future, tc, it.day, today, hover, selected);
        return {bx: x, by: y, bw: w, bh: h, ink, invertedBw: it.level >= 4};
    }

    const fill = it.level < 0 ? pal.emptyBg : pal.fills[it.level];
    const useEmptyRgba = Boolean(pal.emptyRgba && (it.level < 0 || fill === pal.emptyBg));
    const border = useEmptyRgba && pal.emptyBorderRgba
        ? pal.emptyBorderRgba
        : (it.level < 0 ? pal.emptyBorder : pal.borders[it.level]);
    const hasShadow = ['cartoon', 'brutalist', 'riso'].includes(shape);
    const padOff = hasShadow ? Math.min(2.2 * scale, Math.max(1, (g.pitchX - w) * 0.65), Math.max(1, (g.pitchY - h) * 0.65), 2.5 * scale) : 0;
    const bx = x, by = y, bw = w - padOff * 0.45, bh = h - padOff * 0.45;

    if (shape === 'clay' && !it.future) {
        cr.setSourceRGBA(0.15, 0.22, 0.38, 0.14);
        shapePath(cr, shape, bx, by + Math.min(2.2 * scale, bh * 0.08), bw, bh, g.cellRadius);
        cr.fill();
    } else if (hasShadow && !it.future) {
        if (shape === 'cartoon') {
            cr.setSourceRGBA(...tc.outline, 0.95);
            shapePath(cr, shape, bx + padOff, by + padOff, bw, bh, g.cellRadius);
            cr.fill();
        } else if (shape === 'brutalist' && (it.level >= 1 || g.mode === 'week')) {
            cr.setSourceRGBA(...tc.outline, 1);
            cr.rectangle(bx + padOff, by + padOff, bw, bh);
            cr.fill();
        } else if (shape === 'riso' && it.level >= 1) {
            cr.setSourceRGBA(0.114, 0.208, 0.569, 0.55);
            cr.setLineWidth(Math.max(0.9, 1.1 * scale));
            shapePath(cr, shape, bx + padOff, by + padOff, bw, bh, g.cellRadius);
            cr.stroke();
        }
    }

    if (useEmptyRgba) {
        const ea = it.future ? (pal.futureAlpha ?? pal.emptyRgba[3] * 0.38) : pal.emptyRgba[3];
        cr.setSourceRGBA(pal.emptyRgba[0], pal.emptyRgba[1], pal.emptyRgba[2], ea);
    } else {
        cr.setSourceRGBA(...fill, it.future ? 0.42 : 1);
    }
    shapePath(cr, shape, bx, by, bw, bh, g.cellRadius);
    cr.fill();

    paintShapeDetails(cr, shape, bx, by, bw, bh, g.cellRadius, scale, fill, it.level, it.future, false);
    paintTileBorder(cr, bx, by, bw, bh, g.cellRadius, scale, border, accent, light, it.day, today, hover, selected, it.future, shape, tc.ink);

    const surface = useEmptyRgba ? pal.ground : (it.future ? mixRgb(pal.ground, fill, 0.42) : fill);
    let ink = contrastInk(surface, light);
    if (shape === 'riso' && luminance(surface) > 0.45) ink = tc.ink;
    return {bx, by, bw, bh, ink, invertedBw: false};
}

function paintMonth(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today} = view;
    const theme = resolveTheme(view);
    const shape = theme.cellShape || 'rounded';
    const fontFace = theme.cairoFont || 'Noto Sans';
    const tc = themeColors(theme, light);
    const pal = tilePalette(accent, light, view.darkerLevels, theme);
    const mutedInk = tc.muted;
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
    cr.selectFontFace(fontFace, 0, 1);
    for (const it of items) {
        if (it.muted) continue;
        const txt = preferShort ? it.short : it.compact;
        if (!txt) continue;
        cr.setFontSize(uniformValSize);
        const adv = cr.textExtents(txt).xAdvance;
        if (adv > availW) uniformValSize = Math.max(6.5 * scale, uniformValSize * availW / adv);
    }

    for (const it of items) {
        const {bx: x, by: y, bw: w, bh: h, ink, invertedBw} = paintTileBackground(cr, g, it, shape, pal, tc, scale, accent, light, today, hover, selected);
        const activeColor = it.level > 0 || (view.darkerLevels && it.level === 0);
        const showDot = it.day === today && w >= 20 * scale && h >= 20 * scale;
        const valText = preferShort ? it.short : it.compact;

        if (it.muted) {
            cr.selectFontFace(fontFace, 0, 0);
            const mutedSize = Math.min(uniformValSize * 0.88, 11.5 * scale);
            const mFitted = fitText(cr, [valText, it.short, '—'], availW, mutedSize, 5.5);
            if (mFitted) {
                const alpha = theme.binaryOnly ? 1 : (it.future ? 0.34 : 0.46);
                cr.setSourceRGBA(...(activeColor || theme.binaryOnly ? ink : mutedInk), alpha);
                cr.moveTo(x + w / 2 - mFitted.metrics.xBearing - mFitted.metrics.width / 2,
                    y + h / 2 - mFitted.metrics.yBearing - mFitted.metrics.height / 2);
                cr.showText(mFitted.text);
            }
        } else if (valText) {
            cr.selectFontFace(fontFace, 0, 1);
            const vFitted = fitText(cr, [valText, it.short], availW, uniformValSize, 5.5);
            if (vFitted) {
                cr.setSourceRGBA(...ink, theme.binaryOnly ? 1 : 0.96);
                cr.moveTo(x + w / 2 - vFitted.metrics.xBearing - vFitted.metrics.width / 2,
                    y + h / 2 - vFitted.metrics.yBearing - vFitted.metrics.height / 2);
                cr.showText(vFitted.text);
            }
        }

        if (showDot) {
            cr.setSourceRGB(...(invertedBw ? tc.ground : (it.level >= 2 ? ink : accent)));
            cr.newSubPath();
            cr.arc(x + w - 4.5 * scale, y + 4.5 * scale, Math.min(1.9 * scale, w * 0.07), 0, Math.PI * 2);
            cr.fill();
        }
    }
}

function paintWeek(cr, g, cells, view) {
    const {scale, accent, light, cuts, cutsByYear, days, selected, hover, today} = view;
    const theme = resolveTheme(view);
    const shape = theme.cellShape || 'rounded';
    const fontFace = theme.cairoFont || 'Noto Sans';
    const tc = themeColors(theme, light);
    const pal = tilePalette(accent, light, view.darkerLevels, theme);
    const mutedInk = tc.muted;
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
    cr.selectFontFace(fontFace, 0, 1);
    for (const it of items) {
        if (it.muted) continue;
        const txt = compactMode ? it.compact : it.main;
        if (!txt) continue;
        cr.setFontSize(uniformValSize);
        const adv = cr.textExtents(txt).xAdvance;
        if (adv > availW) uniformValSize = Math.max(7.5 * scale, uniformValSize * availW / adv);
    }

    for (const it of items) {
        const {bx: x, by: y, bw: w, bh: h, ink, invertedBw} = paintTileBackground(cr, g, it, shape, pal, tc, scale, accent, light, today, hover, selected);
        const activeColor = it.level > 0 || (view.darkerLevels && it.level === 0);

        const num = String(Number(it.day.slice(-2)));
        const fullHdr = WEEKDAYS[it.col] + ' ' + num;
        const shortHdr = WEEKDAYS[it.col].slice(0, 2) + ' ' + num;
        const showDot = it.day === today && w >= 28 * scale;
        const hdrRightReserve = showDot ? (compactMode ? 7.5 : 9) * scale : 0;
        const hdrAvail = Math.max(4, availW - hdrRightReserve);
        cr.selectFontFace(fontFace, 0, it.day === today ? 1 : 0);
        const hdrFitted = fitText(cr, [fullHdr, shortHdr, num], hdrAvail, daySize, 5.5);
        if (hdrFitted) {
            if (theme.binaryOnly) {
                cr.setSourceRGB(...ink);
            } else if (it.day === today) {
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
            cr.setSourceRGB(...(invertedBw ? tc.ground : (it.level >= 2 ? ink : accent)));
            cr.newSubPath();
            cr.arc(x + w - cellPadX - 1.8 * scale, y + padY + daySize * 0.42, 2.2 * scale, 0, Math.PI * 2);
            cr.fill();
        }

        const showUnit = Boolean(it.unit) && !compactMode && h >= 56 * scale && w >= 54 * scale;
        const valText = compactMode ? it.compact : it.main;
        if (it.muted) {
            cr.selectFontFace(fontFace, 0, 0);
            const mutedSize = Math.min(uniformValSize * 0.82, 14 * scale);
            const mFitted = fitText(cr, [valText, '—'], availW, mutedSize, 6);
            if (mFitted) {
                const alpha = theme.binaryOnly ? 1 : (it.future ? 0.34 : 0.48);
                cr.setSourceRGBA(...(activeColor || theme.binaryOnly ? ink : mutedInk), alpha);
                const vy = y + (showUnit ? h * 0.65 : h * 0.70);
                const vx = compactMode
                    ? x + w / 2 - mFitted.metrics.xBearing - mFitted.metrics.width / 2
                    : x + cellPadX;
                cr.moveTo(vx, vy);
                cr.showText(mFitted.text);
            }
        } else if (valText) {
            cr.selectFontFace(fontFace, 0, 1);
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
                cr.selectFontFace(fontFace, 0, 0);
                const uFitted = fitText(cr, [it.unit, it.unit.split(' ').pop()], availW, unitSize, 6);
                if (uFitted) {
                    cr.setSourceRGBA(...ink, theme.binaryOnly ? 1 : 0.70);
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
    axisLabels, computerTimePalette, tilePalette, contrastInk, resolveTheme, rangeFor, rangeDates, moveDate, rangeTitle, dateRange};
