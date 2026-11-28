'use strict';

const DAY = 86400000;
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const WEEKDAYS = [[0,'Mon'],[2,'Wed'],[4,'Fri'],[6,'Sun']];
const AXIS_GUTTER = 32;

function preferredWidth(cellSize, gap, scale) {
    return (AXIS_GUTTER + 54 * (cellSize + gap)) * scale;
}

function geometry(year, width, cellSize, gap, scale, maxHeight=0, stretch=false) {
    const first = new Date(0);
    first.setUTCFullYear(year, 0, 1);
    const start = first.getTime();
    const offset = (first.getUTCDay() + 6) % 7;
    const next = new Date(start);
    next.setUTCFullYear(year + 1);
    const length = Math.round((next.getTime() - start) / DAY);
    const columns = Math.ceil((offset + length) / 7);
    const left = Math.min(AXIS_GUTTER * scale, width * 0.14);
    if (!stretch && !(maxHeight > 0)) {
        const top = 20 * scale;
        const pitch = Math.min((cellSize + gap) * scale, (width - left) / columns);
        const cell = Math.max(pitch * 0.48, pitch - gap * scale);
        return {start, offset, length, columns, width, left, top, pitch, cell, height: Math.ceil(top + 7 * pitch)};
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
    return {start, offset, length, columns, width, left, top, pitch, cell, height: Math.ceil(top + 7 * pitch)};
}

function iso(g, i) {
    return new Date(g.start + i * DAY).toISOString().slice(0, 10);
}

function bounds(g, i) {
    if (i < 0 || i >= g.length) return null;
    const n = i + g.offset;
    return [g.left + Math.floor(n / 7) * g.pitch, g.top + n % 7 * g.pitch, g.cell, g.cell];
}

function hit(g, x, y) {
    const dx = x - g.left, dy = y - g.top;
    const col = Math.floor(dx / g.pitch), row = Math.floor(dy / g.pitch);
    if (dx < 0 || dy < 0 || row > 6 || col >= g.columns ||
        dx - col * g.pitch >= g.cell || dy - row * g.pitch >= g.cell) return null;
    const i = col * 7 + row - g.offset;
    return i >= 0 && i < g.length ? iso(g, i) : null;
}

function intensity(count, cuts) {
    return count > 0 ? 1 + cuts.filter(n => count > n).length : 0;
}

function rounded(cr, x, y, size, radius) {
    const r = Math.min(size / 2, radius);
    if (r < 0.5) {
        cr.rectangle(x, y, size, size);
        return;
    }
    cr.newSubPath();
    cr.arc(x + size - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + size - r, y + size - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + size - r, r, Math.PI / 2, Math.PI);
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
    for (const [row, name] of WEEKDAYS) {
        const text = cr.textExtents(name).xAdvance < g.left-4*scale ? name : name[0];
        const metrics = cr.textExtents(text);
        const center = g.top + row * g.pitch + g.cell / 2;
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

function paint(cr, g, cells, view) {
    const {scale, accent, light, cuts, days, selected, hover, today, radius} = view;
    const base = light ? [0.90, 0.92, 0.94] : [0.14, 0.16, 0.20];
    const ink = light ? [0.38, 0.44, 0.52] : [0.54, 0.59, 0.66];
    const active = light ? accent.map(v => v * 0.78) : accent;
    const palette = view.darkerLevels ? computerTimePalette(accent, light) :
        [0, 0.34, 0.55, 0.76, 1].map(k => base.map((v,i) => v * (1-k) + active[i] * k));
    cr.selectFontFace('Noto Sans', 0, 0);
    cr.setFontSize(Math.min(Math.max(8, Math.min(11, view.fontSize-2))*scale, Math.max(6,g.pitch*1.2)));
    cr.setSourceRGB(...ink);
    for (const {text,x,y} of axisLabels(cr,g,cells,scale)) {
        cr.moveTo(x,y);
        cr.showText(text);
    }
    for (const {day, box} of cells) {
        const [x,y,size] = box;
        const level = intensity(days[day] || 0, cuts);
        const fill = view.darkerLevels && !Object.hasOwn(days,day) ? base : palette[level];
        cr.setSourceRGBA(...fill, day > today ? 0.35 : 1);
        rounded(cr, x, y, size, radius * scale);
        cr.fill();
        if (day === hover || day === selected || day === today) {
            cr.setSourceRGBA(...(day === today ? active : ink), day === today ? 0.85 : 1);
            cr.setLineWidth(Math.min(size / 3, (day === selected ? 1.6 : 1) * scale));
            rounded(cr, x + 0.5 * scale, y + 0.5 * scale, Math.max(1,size - scale), radius * scale);
            cr.stroke();
        }
    }
}

module.exports = {geometry, preferredWidth, calendarCells, iso, bounds, hit, paint, intensity, axisLabels, computerTimePalette};
