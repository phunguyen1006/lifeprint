'use strict';

const {Clutter, Pango, St} = imports.gi;
const {Tooltip} = imports.ui.tooltips;
const Calendar = require('./calendar');

const numberFormat = new Intl.NumberFormat('en-US');
const amount = n => numberFormat.format(n);
const days = n => amount(n) + (n === 1 ? ' day' : ' days');

function computerTime(minutes) {
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    if (!hours) return rest + 'm';
    return amount(hours) + 'h' + (rest ? ' ' + rest + 'm' : '');
}

const METRICS = {
    active_days:   {label:'Active days',    source:'combined', field:'active'},
    current_streak:{label:'Current streak', source:'combined', field:'current', format:days},
    longest_streak:{label:'Longest streak', source:'combined', field:'longest', format:days},
    computer_time: {label:'Computer time',  source:'activitywatch', format:computerTime},
    chess_games:   {label:'Chess games',    source:'chess'},
    anki_reviews:  {label:'Anki reviews',   source:'anki'},
    journal_words: {label:'Journal words',  source:'journal'},
    reading_time:  {label:'Reading time',   source:'readest', format:computerTime},
    task_time:     {label:'Task time',      source:'super_productivity', format:computerTime},
    github_commits:{label:'GitHub commits', source:'github'},
    local_commits: {label:'Local Git commits', source:'local_git'}
};

const SLOT_KEYS = ['summary-metric-1','summary-metric-2','summary-metric-3'];
const MONTH_SLOT_KEYS = ['month-metric-1','month-metric-2','month-metric-3'];
const WEEK_SLOT_KEYS = ['week-metric-1','week-metric-2','week-metric-3'];
const RANGE_METRICS = {...METRICS, anki_days:{label:'Anki study days',source:'anki',format:days}};
delete RANGE_METRICS.current_streak;
delete RANGE_METRICS.longest_streak;

function selectedMetrics(slots, mode='year') {
    const catalog = mode === 'year' ? METRICS : RANGE_METRICS;
    return [...new Set(slots.filter(id => Object.hasOwn(catalog,id)))];
}

function hasHistory(source, data) {
    return source === 'combined' || Boolean(data?.last_success || ['connected','demo'].includes(data?.status) ||
        Object.keys(data?.days || {}).length);
}

function sourceToday(source, data, today, snapshotToday=today) {
    return source === 'anki' && snapshotToday === today && data?.today < today ? data.today : today;
}

function rangeTotals(data, dates) {
    const values = data?.days || {};
    let total = 0, active = 0, recorded = 0;
    for (const day of dates) {
        const count = values[day] || 0;
        total += count;
        if (Object.hasOwn(values,day)) recorded++;
        if (count > 0 || data?.study_minutes?.[day] > 0 || data?.task_counts?.[day] > 0) active++;
    }
    return {total,active,recorded};
}

function metricValue(id, sources, year, today) {
    const metric = METRICS[id];
    const label = id === 'current_streak' && year < Number(today.slice(0,4)) ? 'Year-end streak' : metric.label;
    const data = sources[metric.source];
    const stats = data?.years?.[year];
    let known = false;
    if (data) {
        if (metric.source === 'activitywatch') {
            // An idle recording counts as zero. A year without recordings has no measured time.
            known = stats?.active > 0 || Object.keys(data.days || {}).some(day => day.startsWith(year + '-') && day <= today);
        } else {
            known = stats?.active > 0 || hasHistory(metric.source,data);
        }
    }
    const value = known ? (metric.format || amount)(stats?.[metric.field || 'total'] ?? 0) : '—';
    return {label,value};
}

function weekRange(anchor, today) {
    const week = Calendar.rangeFor('week',anchor);
    const previous = Calendar.rangeFor('week',Calendar.moveDate(week.start,'week',-1));
    return {dates:Calendar.rangeDates(week),previous:Calendar.rangeDates(previous),today};
}

function metricCount(id, totals) {
    return id === 'active_days' || id === 'anki_days' ? totals.active : totals.total;
}

function monthMetricValue(id, sources, dates, today, snapshotToday) {
    const metric = RANGE_METRICS[id], data = sources[metric.source];
    const elapsed = dates.filter(day => day <= sourceToday(metric.source,data,today,snapshotToday));
    const totals = rangeTotals(data,elapsed);
    const known = metric.source === 'activitywatch' ? totals.recorded > 0 : hasHistory(metric.source,data);
    const value = elapsed.length && known ? (metric.format || amount)(metricCount(id,totals)) : '—';
    return {label:metric.label,value};
}

function weekMetricValue(id, sources, week, snapshotToday) {
    const metric = RANGE_METRICS[id], data = sources[metric.source];
    const boundary = sourceToday(metric.source,data,week.today,snapshotToday);
    const elapsed = week.dates.filter(day => day <= boundary);
    const complete = elapsed.filter(day => day < boundary);
    const previous = week.previous.slice(0,complete.length);
    const computer = metric.source === 'activitywatch';
    const known = hasHistory(metric.source,data);
    const totals = rangeTotals(data,elapsed);
    const format = metric.format || amount;
    const value = known && elapsed.length && (!computer || totals.recorded) ? format(metricCount(id,totals)) : '—';
    let delta = '—', note = 'No complete days to compare yet.';
    if (complete.length) {
        note = Calendar.dateRange(complete[0],complete[complete.length-1],true) + ' vs ' +
            Calendar.dateRange(previous[0],previous[previous.length-1],true);
        const current = rangeTotals(data,complete), before = rangeTotals(data,previous);
        if (known && (!computer || (current.recorded === complete.length && before.recorded === previous.length))) {
            const change = metricCount(id,current) - metricCount(id,before);
            const formatChange = id === 'active_days' ? days : format;
            delta = change ? (change > 0 ? '+' : '−') + formatChange(Math.abs(change)) + ' vs last week' : 'Same as last week';
        } else {
            note += computer ? '\nIncomplete ActivityWatch coverage.' : '\nNo data for this source.';
        }
    }
    if (computer && elapsed.length) note += '\n' + totals.recorded + ' of ' + elapsed.length + ' days recorded this week.';
    return {label:metric.label,value,delta,note};
}

function textLabel(style) {
    const label = new St.Label({text:'',style_class:style});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}
function setStyle(actor, css) {
    const next = css ? css : null;
    if (actor._lpStyle !== next) {
        actor._lpStyle = next;
        actor.set_style(next);
    }
}
function setStyleClass(actor, cls) {
    if (actor._lpClass !== cls) {
        actor._lpClass = cls;
        actor.set_style_class_name(cls);
    }
}

class SummaryCard {
    constructor() {
        this.actor = new St.BoxLayout({vertical:true,style_class:'lp-section',clip_to_allocation:true});
        this.header = new St.BoxLayout({style_class:'lp-section-head lp-summary-head'});
        this.heading = textLabel('lp-heading');
        this.header.add(this.heading,{expand:true,x_fill:true});
        this.actor.add_actor(this.header);
        this.band = new St.BoxLayout({clip_to_allocation:true});
        this.actor.add_actor(this.band);
        this.slots = SLOT_KEYS.map((_,index) => {
            const box = new St.BoxLayout({vertical:true,y_align:Clutter.ActorAlign.START,track_hover:true,
                style_class:index ? 'lp-summary-divider' : '',clip_to_allocation:true});
            const value = textLabel('lp-summary-value'), caption = textLabel('lp-muted');
            const delta = textLabel('lp-summary-delta lp-muted');
            const tooltip = new Tooltip(box,'');
            box.add_actor(value);
            box.add_actor(caption);
            box.add_actor(delta);
            this.band.add_actor(box);
            return {box,value,caption,delta,tooltip};
        });
        this.empty = textLabel('lp-muted');
        this.band.add_actor(this.empty);
    }

    update(metrics, width, height, uiScale, font, {mode,showHeading,tooltips}) {
        const headerH = Math.ceil((font * 1.55 + 4) * uiScale);
        this.actor.set_width(width);
        this.header.set_height(headerH);
        const weekly = mode === 'week';
        const title = {week:'Week overview',month:'Month overview',year:'Year overview'}[mode];
        this.heading.set_text(title);
        this.heading.visible = showHeading;
        this.header.visible = showHeading;
        this.band.set_size(width,height);
        this.empty.visible = !metrics.length;
        if (!metrics.length) this.empty.set_text('Choose ' + mode + ' statistics in Settings.');
        const slotWidth = Math.floor(width / Math.max(1,metrics.length));
        const inset = Math.min(Math.round(font),Math.floor(slotWidth / uiScale / 12));
        const rightInset = Math.max(4,Math.round(inset * 0.75));
        const longest = Math.max(1,...metrics.map(metric => metric.value.length));
        const available = slotWidth / uiScale - (metrics.length > 1 ? inset + rightInset : inset) - 2;
        const baseValSize = Math.max(9,Math.floor(Math.min(font * 1.75,(height / uiScale - font * 2.85) / 1.35)));
        const valueSize = Math.max(9,Math.floor(Math.min(baseValSize,available / (longest * 0.64))));
        const blockCssH = baseValSize * 1.3 + font * 1.35 + font * 0.88 * 1.3;
        const padTop = Math.max(2,Math.round((height / uiScale - blockCssH) / 2));
        for (const [index,slot] of this.slots.entries()) {
            const metric = metrics[index];
            slot.box.visible = Boolean(metric);
            if (!metric) {
                slot.tooltip.preventShow = true;
                slot.tooltip.hide();
                continue;
            }
            slot.box.set_size(slotWidth, height);
            const padLeft = index ? inset : 0;
            const padRight = index < metrics.length - 1 ? rightInset : 0;
            setStyle(slot.box,`padding-top:${padTop}px; padding-left:${padLeft}px; padding-right:${padRight}px;`);
            setStyle(slot.value,`font-size:${valueSize}px;`);
            slot.value.set_text(metric.value);
            slot.caption.set_text(metric.label);
            slot.box.reactive = weekly;
            slot.delta.visible = true;
            const deltaText = weekly ? (metric.delta || '') : '';
            slot.delta.set_text(deltaText || ' ');
            slot.delta.set_opacity(weekly && deltaText ? 255 : 0);
            const deltaCls = deltaText.startsWith('+') ? 'lp-summary-delta lp-delta-up' :
                deltaText.startsWith('−') ? 'lp-summary-delta lp-delta-down' : 'lp-summary-delta lp-muted';
            setStyleClass(slot.delta,deltaCls);
            const hint = weekly ? deltaText + '\n' + metric.note : '';
            if (slot.hint !== hint) {
                slot.hint = hint;
                slot.tooltip.hide();
                slot.tooltip.set_text(hint);
            }
            slot.tooltip.preventShow = !weekly || !tooltips;
            slot.box.accessible_name = [metric.label,metric.value === '—' ? 'No data' : metric.value,hint].filter(Boolean).join(', ');
        }
    }
}

module.exports = {SummaryCard, SLOT_KEYS, MONTH_SLOT_KEYS, WEEK_SLOT_KEYS, selectedMetrics, metricValue, weekRange,
    weekMetricValue, monthMetricValue, rangeTotals, hasHistory, sourceToday, amount, computerTime};
