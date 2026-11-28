'use strict';

const {Clutter, Pango, St} = imports.gi;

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

function selectedMetrics(slots) {
    return [...new Set(slots.filter(id => Object.hasOwn(METRICS,id)))];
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
            known = metric.source === 'combined' || stats?.active > 0 || data.last_success ||
                ['connected','demo'].includes(data.status) || Object.keys(data.days || {}).length > 0;
        }
    }
    const value = known ? (metric.format || amount)(stats?.[metric.field || 'total'] ?? 0) : '—';
    return {label,value};
}

function textLabel(style) {
    const label = new St.Label({text:'',style_class:style});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

class SummaryCard {
    constructor() {
        this.actor = new St.BoxLayout({vertical:true,style_class:'lp-section',clip_to_allocation:true});
        this.heading = textLabel('lp-heading');
        this.heading.set_text('Year overview');
        this.actor.add_actor(this.heading);
        this.band = new St.BoxLayout({clip_to_allocation:true});
        this.actor.add_actor(this.band);
        this.slots = SLOT_KEYS.map((_,index) => {
            const box = new St.BoxLayout({vertical:true,y_align:Clutter.ActorAlign.CENTER,
                style_class:index ? 'lp-summary-divider' : '',clip_to_allocation:true});
            const value = textLabel('lp-summary-value'), caption = textLabel('lp-muted');
            box.add_actor(value);
            box.add_actor(caption);
            this.band.add_actor(box);
            return {box,value,caption};
        });
    }

    update(metrics, width, height, uiScale, font, showHeading) {
        this.actor.set_width(width);
        this.heading.visible = showHeading;
        this.band.set_size(width,height);
        const slotWidth = Math.floor(width / metrics.length);
        const inset = Math.min(Math.round(font),Math.floor(slotWidth / uiScale / 12));
        const longest = Math.max(...metrics.map(metric => metric.value.length));
        const available = slotWidth / uiScale - inset - 2;
        const valueSize = Math.max(9,Math.floor(Math.min(font * 1.9, available / (longest * 0.64),
            (height / uiScale - font * 1.25) / 1.35)));
        for (const [index,slot] of this.slots.entries()) {
            const metric = metrics[index];
            slot.box.visible = Boolean(metric);
            if (!metric) continue;
            slot.box.set_width(slotWidth);
            if (index) slot.box.set_style(`padding-left:${inset}px;`);
            slot.value.set_style(`font-size:${valueSize}px;`);
            slot.value.set_text(metric.value);
            slot.caption.set_text(metric.label);
            slot.box.accessible_name = metric.label + ', ' + (metric.value === '—' ? 'No data' : metric.value);
        }
    }
}

module.exports = {SummaryCard, SLOT_KEYS, selectedMetrics, metricValue, amount, computerTime};
