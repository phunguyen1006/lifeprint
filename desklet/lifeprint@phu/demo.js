'use strict';

// Synthetic rendering data lives only in the desklet process.
function example(year, today, weekDates=[]) {
    const sources = {}, dayMs = 86400000;
    const start = Date.UTC(year, 0, 1), end = Math.min(Date.UTC(year + 1, 0, 1) - dayMs, Date.parse(today));
    const core = ['chess','anki','github','journal','readest','super_productivity'];
    [...core,'activitywatch','local_git','combined'].forEach((src, index) => {
        const days = {};
        let current = 0, longest = 0, total = 0, active = 0, best = null, lastRun = 0, week = 0, month = 0;
        const scale = [2,19,3,112,12,15,65,1][index];
        const endDate = new Date(end);
        const weekStart = end - ((endDate.getUTCDay() + 6) % 7) * dayMs;
        for (let t = start, i = 0; t <= end; t += dayMs, i++) {
            const day = new Date(t).toISOString().slice(0,10);
            const value = src === 'combined' ? core.filter(s => sources[s].days[day]).length :
                ((i * (17 + index) + Math.floor(i / 9) * 5) % 13 > 4 ? (1 + (i * 3 + index) % 7) * scale : 0);
            lastRun = current;
            current = value ? current + 1 : 0;
            longest = Math.max(longest, current);
            if (value) {
                days[day] = value;
                total += value;
                active++;
                if (!best || value > days[best]) best = day;
                if (t >= weekStart) week += value;
                if (new Date(t).getUTCMonth() === endDate.getUTCMonth()) month += value;
            }
        }
        sources[src] = {days, status:'demo', years:{[year]:{total, active, best, longest, week, month,
            current: current || (endDate.toISOString().startsWith(today) ? lastRun : 0),
            average:active ? Math.round(total / active * 10) / 10 : 0,
            cuts:src === 'combined' ? [1,2,3] : src === 'journal' ? [99,299,699] :
                src === 'activitywatch' ? [120,240,360] : [2 * scale, 4 * scale, 6 * scale]}}};
        if (src === 'anki') {
            sources[src].study_minutes = Object.fromEntries(
                Object.entries(days).map(([day, reviews]) => [day, Math.floor(reviews / 4)]));
        }
        if (src === 'super_productivity') {
            sources[src].task_counts = Object.fromEntries(
                Object.entries(days).map(([day, minutes]) => [day, Math.ceil(minutes / 30)]));
        }
    });
    // A Monday–Sunday comparison can include dates on either side of New Year.
    const adjacent = weekDates.filter(day => day <= today && Number(day.slice(0,4)) !== year);
    for (const y of new Set(adjacent.map(day => Number(day.slice(0,4))))) {
        const other = example(y,today);
        for (const [src,data] of Object.entries(sources)) {
            data.years[y] = other[src].years[y];
            for (const field of ['days','study_minutes','task_counts'])
                for (const day of adjacent)
                    if (Object.hasOwn(other[src][field] || {},day)) data[field][day] = other[src][field][day];
        }
    }
    return sources;
}
module.exports = {example};
