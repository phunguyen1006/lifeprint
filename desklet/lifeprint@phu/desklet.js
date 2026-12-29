'use strict';

const {Clutter, Gio, GLib, Gtk, St, Pango} = imports.gi;
let Cinnamon = null;
try { Cinnamon = imports.gi.Cinnamon; } catch (e) {}
const Desklet = imports.ui.desklet;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const ByteArray = imports.byteArray;
const Calendar = require('./calendar');
const Planner = require('./planner');
const UI = require('./workspace');
const Themes = require('./themes');
const Schedule = require('./schedule');
const Tasks = require('./tasks');
const Habits = require('./habits');
const {CommandPalette} = require('./commands');
const {Heatmap} = require('./heatmap');
const {example, exampleSchedule, exampleTasks, exampleHabits} = require('./demo');
const {SummaryCard, SLOT_KEYS, MONTH_SLOT_KEYS, WEEK_SLOT_KEYS, selectedMetrics, metricValue, weekRange,
    weekMetricValue, monthMetricValue, rangeTotals, hasHistory, sourceToday, amount, computerTime} = require('./summary');

const CORE = ['chess','anki','github','journal','readest','super_productivity'];
const TRACKED = [...CORE,'activitywatch','local_git'];
const SOURCES = [...TRACKED,'combined'];
const PRACTICE = {all:'Languages', study4:'HSK', metroielts:'IELTS'};
const PRACTICE_KEYS = Object.keys(PRACTICE);
const MIN_YEAR = 2023;
const FIRST_DAY = MIN_YEAR + '-01-01';
const CALENDAR_MODES = {year:'Year',month:'Month',week:'Week'};
const OVERVIEW_SLOTS = {year:SLOT_KEYS,month:MONTH_SLOT_KEYS,week:WEEK_SLOT_KEYS};
const LABEL = {all:'All sources',languages:'Languages',chess:'Chess',anki:'Anki',github:'GitHub',journal:'Journal',readest:'Readest',
    super_productivity:'Super Productivity',activitywatch:'ActivityWatch',local_git:'Local Git',combined:'Combined'};
const UNIT = {languages:'attempt',chess:'game',anki:'review',github:'commit',journal:'word',readest:'minute',
    super_productivity:'minute',activitywatch:'minute',local_git:'commit',combined:'active source'};
const STATUS = {disabled:'Disabled',pending:'Not synced',cached:'Cached',connected:'Synced',disconnected:'Offline',
    needs_configuration:'Setup needed',authentication_required:'Sign-in needed',rate_limited:'Rate limited',
    syncing:'Syncing…',error:'Sync failed',demo:'Demo'};
const CHESS_KEYS = ['chess-provider','chesscom-user','lichess-user','chess-filter'];
const SP_KEYS = ['sp-api-url'];
const SOURCE_KEYS = ['gcal-enabled',...CHESS_KEYS,'anki-port','anki-decks','anki-rollover',
    'anki-all-types','github-user','journal-vault','readest-path','super-productivity-path',...SP_KEYS,'activitywatch-path',
    'local-git-enabled','local-repos','local-email','timezone'];
const TIMING = ['auto-sync',...TRACKED.map(s => 'interval-' + s),'interval-gcal','retry-max'];
const LEVELS = TRACKED.map(s => 'thresholds-' + s);
const BACKEND = ['enabled',...SOURCE_KEYS,...TIMING,...LEVELS];
// One row including the toolbar divider. Never size the frame from the previous tab.
const TOOLBAR_HEIGHT = 38;
const PRIMARY_TABS = {today:'Lifeprint', heatmaps:'Heatmaps', schedule:'Calendar', tasks:'Tasks', habits:'Habits'};
const TAB_KEYS = Object.keys(PRIMARY_TABS).map(id=>'show-tab-'+id);
const VISUAL = [...TAB_KEYS,'grid-columns','grid-rows','heatmap-order','fit-screen','lock-position','allow-desktop-resize','custom-width','custom-height','show-headings','show-stats',
    'show-summary','overview-view',...SLOT_KEYS,...MONTH_SLOT_KEYS,...WEEK_SLOT_KEYS,
    'desktop-tab','calendar-mode','show-view-year','show-view-month','show-view-week','schedule-view','schedule-show-weekends','gcal-hidden-calendars',
    'tasks-default-view','habits-default-view',
    'auto-hide-header','show-calendar-axes','display-year','theme','opacity','scale','cell-size','cell-gap','radius','section-gap','font-size',
    'tooltips','tooltip-detail','animations','click-behavior','demo',
    ...SOURCES.map(s => 'color-' + s),...SOURCES.map(s => 'show-' + s)];
const VIEW_MODE_KEYS = new Set(['show-view-year','show-view-month','show-view-week']);
const NON_VISUAL_SETTINGS = new Set(['lock-position','allow-desktop-resize','auto-hide-header','tooltip-detail','animations']);
const RENDER_KEYS = new Set(['enabled',...VISUAL.filter(k => !NON_VISUAL_SETTINGS.has(k))]);
const FIT_LAYOUT_KEYS = new Set(['grid-columns','grid-rows','show-summary',...SLOT_KEYS,...MONTH_SLOT_KEYS,...WEEK_SLOT_KEYS,
    ...SOURCES.map(s => 'show-' + s),'show-headings','show-stats','show-calendar-axes','scale','font-size','section-gap']);
const FLAT_STATS = {total:0,active:0,current:0,longest:0,average:0,week:0,month:0,best:null,cuts:[1,2,3]};
const path = (...parts) => GLib.build_filenamev(parts);
const file = name => Gio.File.new_for_path(name);
const dateFormat = new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const prettyDate = day => dateFormat.format(new Date(day + 'T00:00:00Z'));
const quantity = (n,unit) => amount(n) + ' ' + unit + (n === 1 ? '' : 's');

function practiceData(practice, filter) {
    const days = {};
    for (const key of PRACTICE_KEYS.slice(1)) {
        if (filter !== 'all' && filter !== key) continue;
        for (const [day,n] of Object.entries(practice?.[key] || {}))
            days[day] = (days[day] || 0) + n;
    }
    return {days, status:'cached', practice, filter};
}

function practiceInfo(data, day) {
    const count = data.days[day];
    if (!count) return 'No attempts recorded';
    const parts = PRACTICE_KEYS.slice(1).filter(k=>data.practice[k]?.[day])
        .map(k=>PRACTICE[k]+' '+data.practice[k][day]);
    return data.filter==='all' ? quantity(count,'attempt')+' · '+parts.join(' · ') :
        PRACTICE[data.filter]+' · '+quantity(count,'attempt');
}

function dayQuantity(src, day, data, detail) {
    const count = detail?.count ?? data?.days?.[day] ?? 0;
    if (src === 'activitywatch') {
        const recorded = detail?.recorded ?? Object.hasOwn(data?.days || {}, day);
        return recorded ? computerTime(count) + ' active' : 'No recording';
    }
    if (src === 'anki') {
        const minutes = detail ? detail.study_minutes : data?.study_minutes?.[day];
        if (minutes === null || (minutes === undefined && Object.hasOwn(data?.days || {}, day))) {
            return count === 0
                ? quantity(0, 'review') + ' · ' + quantity(0, 'minute')
                : quantity(count, 'review') + ' · study time unavailable';
        }
        const mins = minutes ?? 0;
        const duration = mins === 0 && count > 0 ? '<1 minute' : quantity(mins, 'minute');
        return quantity(count, 'review') + ' · ' + duration;
    }
    if (src !== 'super_productivity') return quantity(count, UNIT[src]);
    const tasks = detail ? detail.task_count : data?.task_counts?.[day];
    if (tasks === null || (tasks === undefined && Object.hasOwn(data?.days || {}, day)))
        return quantity(count, 'minute') + ' · task count unavailable';
    const duration = count === 0 && tasks > 0 ? '<1 minute' : quantity(count, 'minute');
    return duration + ' · ' + quantity(tasks ?? 0, 'task');
}

function shortAmount(n) {
    if (n >= 10000) return Math.round(n / 1000) + 'k';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return amount(n);
}

function weekCellValue(src, data, day, today, known) {
    const count = data.days?.[day] || 0;
    if (day > today || !known || ((src === 'activitywatch' || src === 'languages') && !Object.hasOwn(data.days || {},day)))
        return {text:'—',compact:'—',short:'—',main:'—',unit:'',muted:true};
    if (UNIT[src] === 'minute') {
        const subMinute = src === 'super_productivity' && !count && data.task_counts?.[day] > 0;
        const text = subMinute ? '<1m' : computerTime(count);
        const compact = text.replace(' ','');
        const muted = count === 0 && !subMinute && src !== 'activitywatch';
        return {text,compact,short:compact,main:text,unit:'',muted};
    }
    if (count === 0) return {text:quantity(0,UNIT[src]),compact:'0',short:'0',main:'0',unit:'',muted:true};
    const unit = count === 1 ? UNIT[src] : UNIT[src] + 's';
    const num = amount(count);
    return {text:quantity(count,UNIT[src]),compact:num,short:shortAmount(count),main:num,unit,muted:false};
}

function label(text, cls='', align=Clutter.ActorAlign.START) {
    return new St.Label({text, style_class:cls, x_align:align, y_align:Clutter.ActorAlign.CENTER});
}
function button(text, action, icon=null, cls='lp-button') {
    const b = new St.Button({style_class:cls, can_focus:true, accessible_name:text});
    const child = !icon ? label(text) : typeof icon === 'string'
        ? new St.Icon({icon_name:icon,icon_size:14,icon_type:St.IconType.SYMBOLIC})
        : new St.Icon({gicon:icon,icon_size:14,icon_type:St.IconType.SYMBOLIC});
    b.set_child(child);
    b.connect('clicked', action);
    return b;
}
function wrap(actor) {
    actor.clutter_text.line_wrap = true;
    actor.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
}
function ellipsize(actor) {
    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
}
function setStyle(actor, css) {
    const next = css ? css : null;
    if (!actor || actor._lpStyle === next) return;
    actor._lpStyle = next;
    actor.set_style(next);
}
function setStyleClass(actor, cls) {
    if (!actor || actor._lpClass === cls) return;
    actor._lpClass = cls;
    actor.set_style_class_name(cls);
}
function color(value) {
    const [ok, c] = Clutter.Color.from_string(value);
    return ok ? [c.red / 255, c.green / 255, c.blue / 255] : [0.7,0.74,0.73];
}
function dateAt(iso, zone, format) {
    const dt = GLib.DateTime.new_from_iso8601(iso, null);
    if (!dt) return '';
    const tz = zone && zone !== 'localtime' ? GLib.TimeZone.new_identifier(zone) : null;
    return (tz ? dt.to_timezone(tz) : dt.to_local()).format(format);
}

function popupPosition(cell, width, height, frameWidth, frameHeight, gap) {
    const clamp = (n, max) => Math.max(gap,Math.min(n,max-gap));
    const [x,y,w,h] = cell;
    const right = x+w+gap, left = x-width-gap;
    if (right+width <= frameWidth-gap || left >= gap)
        return [right+width <= frameWidth-gap ? right : left,clamp(y+h/2-height/2,frameHeight-height)];
    const below = y+h+gap;
    return [clamp(x+w/2-width/2,frameWidth-width),
        clamp(below+height <= frameHeight-gap ? below : y-height-gap,frameHeight-height)];
}

function resolveOrder(raw) {
    const seen = new Set();
    const ordered = [];
    if (Array.isArray(raw)) {
        for (const item of raw) {
            const src = typeof item === 'string' ? item : item?.source;
            if (SOURCES.includes(src) && !seen.has(src)) {
                seen.add(src);
                ordered.push(src);
            }
        }
    }
    for (const src of SOURCES) {
        if (!seen.has(src)) ordered.push(src);
    }
    return ordered;
}

function resolveGrid(count, prefCols=1, prefRows=0) {
    if (count <= 0) return {cols:1,totalRows:0};
    let cols = prefCols > 0 ? prefCols : (prefRows > 0 ? Math.ceil(count / prefRows) : 1);
    cols = Math.max(1,Math.min(cols,count));
    return {cols,totalRows:Math.ceil(count / cols)};
}

function fitGrid(count, grid, width, height, chrome, rowHeight, gap, ui) {
    const rowsThatFit = Math.max(1,Math.floor((height - chrome + gap) / (rowHeight + gap)));
    const columnsThatFit = Math.max(1,Math.floor(width / (200*ui)));
    const neededColumns = Math.min(columnsThatFit,Math.ceil(count / rowsThatFit));
    return neededColumns > grid.cols ? resolveGrid(count,neededColumns) : grid;
}

function cardGeometry(monitorWidth, uiScale, zoom, cellSize, gap, cols=1, sectionGap=12, opts={}) {
    const columns = Math.max(1,cols);
    const density = zoom / 100;
    const scale = uiScale * density;
    const padding = Math.max(8,Math.round(14*density));
    const edges = Math.ceil((padding*2+2)*uiScale);
    const plotInset = Math.ceil(8*uiScale);
    const colGapCss = columns > 1 ? Math.max(8,Math.round((sectionGap+4)*density)) : 0;
    const colGapPx = Math.ceil(colGapCss*uiScale);
    const rowGapPx = Math.ceil(Math.round(sectionGap*density)*uiScale);
    const totalGaps = (columns-1)*colGapPx;
    const screenCap = Math.max(columns+edges+plotInset,Math.floor(monitorWidth-28*uiScale));
    const boundMaxW = opts.maxWidth > 0
        ? Math.max(columns+edges+plotInset,Math.min(Math.floor(monitorWidth-12*uiScale),Math.floor(opts.maxWidth)))
        : screenCap;
    const minWidth = Math.min(boundMaxW,Math.ceil(260*uiScale));

    const customW = Math.max(0,Math.round(opts.customWidth || 0));
    const customH = Math.max(0,Math.round(opts.customHeight || 0));
    const fitScreen = Boolean(opts.fitScreen);
    const rows = Math.max(0,opts.rows || 0);
    const headPx = Math.max(0,opts.headPx || 0);
    const chromePx = Math.max(edges,opts.chromePx || edges);

    const targetHeight = customH > 0
        ? Math.max(Math.ceil(190*uiScale),fitScreen && opts.maxHeight > 0 ? Math.min(customH,Math.floor(opts.maxHeight)) : customH)
        : 0;
    const heightCap = targetHeight > 0 ? targetHeight : (fitScreen && opts.maxHeight > 0 ? Math.floor(opts.maxHeight) : 0);

    let rowMaxChartH = 0;
    if (heightCap > 0 && rows > 0) {
        const availRowsPx = heightCap - chromePx - (rows-1)*rowGapPx;
        rowMaxChartH = Math.max(Math.ceil(36*scale),Math.floor(availRowsPx / rows) - headPx);
    }

    let width;
    let stretch = false;
    const maxChartHeight = rowMaxChartH;

    const showAxes = opts.showAxes !== false;
    if (customW > 0) {
        const hardMaxW = fitScreen ? boundMaxW : Math.max(boundMaxW,Math.floor(monitorWidth-12*uiScale));
        width = Math.max(minWidth,Math.min(customW,hardMaxW));
        stretch = true;
    } else if (targetHeight > 0 && rowMaxChartH > 0) {
        stretch = true;
        const top = showAxes ? Math.min(20*scale,Math.max(11*scale,Math.floor(rowMaxChartH*0.2))) : 0;
        const heightPitch = Math.max(3.2*scale,(rowMaxChartH-top)/7);
        const singlePlot = Math.ceil((showAxes ? 32*scale : 0) + 54*heightPitch);
        const desired = Math.max(minWidth,columns*singlePlot+totalGaps+edges+plotInset);
        width = Math.min(desired,boundMaxW);
    } else {
        let singlePlot = Math.ceil(Calendar.preferredWidth(cellSize,gap,scale) - (showAxes ? 0 : 32*scale));
        if (maxChartHeight > 0) {
            const sample = Calendar.geometry(opts.year || 2024,singlePlot,cellSize,gap,scale,maxChartHeight,false,2,showAxes);
            singlePlot = Math.min(singlePlot,Math.ceil(sample.left + (sample.columns+0.35)*sample.pitchX));
        }
        const desired = Math.max(Math.ceil(280*uiScale),columns*singlePlot+totalGaps+edges+plotInset);
        width = Math.min(desired,boundMaxW);
    }

    const content = Math.max(columns,width-edges);
    const gridAvail = Math.max(columns,content-plotInset);
    const plot = Math.max(1,Math.floor((gridAvail-totalGaps)/columns));
    return {width,content,plot,scale,padding,density,columns,colGapPx,rowGapPx,maxChartHeight,stretch,targetHeight,edges};
}

function heatmapRowBudget(available, chrome, legend, rows, gap, heading) {
    if (!rows) return 0;
    return Math.floor((available - chrome - legend - (rows - 1) * gap) / rows) - heading;
}

class Lifeprint extends Desklet.Desklet {
    constructor(metadata, id) {
        super(metadata, id);
        this.dead = false;
        this.deskletDir = metadata?.path || path(GLib.get_user_data_dir(),'cinnamon','desklets',metadata.uuid);
        this.cancellable = new Gio.Cancellable();
        this.childrenProc = new Set();
        this.timers = new Map();
        this.monitors = [];
        this.cache = path(GLib.get_user_cache_dir(),'lifeprint');
        this.config = path(GLib.get_user_config_dir(),'lifeprint','config.json');
        this.data = path(GLib.get_user_data_dir(),'lifeprint');
        this.cli = path(this.data,'app','lifeprintctl');
        this.setHeader('Lifeprint');
        this.settings = new Settings.DeskletSettings(this, metadata.uuid, id);
        if (this.settings && typeof this.settings.remoteUpdate === 'function') {
            const origRemote = this.settings.remoteUpdate.bind(this.settings);
            this.settings.remoteUpdate = (key, payload) => {
                this.lastRemoteSettingsSync = Date.now();
                return origRemote(key, payload);
            };
        }
        for (const key of [...BACKEND,...VISUAL,'import-file','import-source']) {
            this.settings.bind(key, 'option_' + key, () => this._changed(key));
        }
        this.rows = {};
        this.edits = new Set();
        this.settingsWrites = Promise.resolve();
        this.manualSizeOverride = false;
        this._build();
        this._menuActions();
        this._syncDragLock();
        this.ready = true;
    }

    p(key) { return this.pendingViews?.get(key) ?? this['option_' + key]; }

    // Cinnamon writes the entire settings file synchronously. Apply navigation
    // immediately, then persist the last choices together once the user pauses.
    _rememberView(key, value) {
        if (!this.settings?.settingsData) return this._setSetting(key,value);
        if (this.p(key) === value) return;
        this.pendingViews ||= new Map();
        this.pendingViews.set(key,value);
        this._timer('save-views',400,()=>this._flushViews());
    }

    _flushViews() {
        if (!this.pendingViews?.size) return;
        const choices = [...this.pendingViews];
        this.pendingViews.clear();
        this._setSettings(choices);
    }

    _isPositionLocked() {
        return Boolean(this.p('lock-position') || global.settings?.get_boolean?.('lock-desklets'));
    }

    _syncDragLock() {
        if (this._draggable) {
            this._draggable.inhibit = Boolean(this.resizing || this._isPositionLocked());
        }
        this.lockMenuItem?.setToggleState?.(Boolean(this.p('lock-position')));
    }

    _onFrameButtonPress(event) {
        return (event?.get_button?.() === 1 && this._isPositionLocked())
            ? Clutter.EVENT_STOP
            : Clutter.EVENT_PROPAGATE;
    }

    _syncSavedPosition() {
        if (!this.actor || typeof this.actor.set_position !== 'function') return;
        const uuid = this._uuid || this.metadata?.uuid;
        const id = String(this.instance_id ?? '');
        const entries = global.settings?.get_strv?.('enabled-desklets');
        if (!uuid || !id || !Array.isArray(entries)) return;
        const prefix = uuid + ':' + id + ':';
        const match = entries.find(e => typeof e === 'string' && e.startsWith(prefix));
        if (!match) return;
        const parts = match.split(':');
        if (parts.length !== 4) return;
        const sx = Number(parts[2]), sy = Number(parts[3]);
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
        const [ax, ay] = typeof this.actor.get_position === 'function' ? this.actor.get_position() : [sx, sy];
        if (Math.round(ax) !== Math.round(sx) || Math.round(ay) !== Math.round(sy)) {
            this.actor.set_position(sx, sy);
        }
    }

    _setSetting(key, value) {
        this.lastLocalSettingsWrite = Date.now();
        if (JSON.stringify(this.p(key)) !== JSON.stringify(value)) this.settings.setValue(key, value);
    }

    _setSettings(entries) {
        const changed = [];
        for (const [key, value] of entries) {
            if (JSON.stringify(this.p(key)) !== JSON.stringify(value)) changed.push([key, value]);
        }
        if (!changed.length) return;
        this.lastLocalSettingsWrite = Date.now();
        if (this.settings?.settingsData && typeof this.settings._saveToFile === 'function') {
            const canBatch = changed.every(([key, value]) =>
                key in this.settings.settingsData && (value === null || typeof value !== 'object'));
            if (canBatch) {
                for (const [key, value] of changed) this.settings.settingsData[key].value = value;
                this.settings._saveToFile();
                return;
            }
        }
        for (const [key, value] of changed) this._setSetting(key, value);
    }

    _orderedSources() { return resolveOrder(this.p('heatmap-order')); }
    _orderedCore() { return this._orderedSources().filter(src => CORE.includes(src)); }

    _summaryMetrics(mode=this._calendarMode()) {
        const keys = OVERVIEW_SLOTS[mode] || SLOT_KEYS;
        return selectedMetrics(keys.map(key => this.p(key)),mode);
    }

    _enabledCalendarModes() {
        return Object.keys(CALENDAR_MODES).filter(mode => this.p('show-view-' + mode) !== false);
    }

    _calendarMode() {
        const raw = this.p('calendar-mode');
        const mode = Object.hasOwn(CALENDAR_MODES,raw) ? raw : 'year';
        const enabled = this._enabledCalendarModes();
        if (enabled.length && !enabled.includes(mode)) return enabled[0];
        return mode;
    }

    _visibleTabs() {
        const tabs = Object.keys(PRIMARY_TABS).filter(id => this.p('show-tab-'+id) !== false);
        return tabs.length ? tabs : ['today'];
    }

    _activeTab() {
        const raw = this.p('desktop-tab');
        const tab = Object.hasOwn(PRIMARY_TABS, raw) ? raw : 'heatmaps';
        const visible = this._visibleTabs();
        return visible.includes(tab) ? tab : visible[0];
    }

    _canOpenTab(tab) {
        if (this._visibleTabs().includes(tab)) return true;
        this._notice('Show '+PRIMARY_TABS[tab]+' in Settings → Display → Desktop tabs.');
        return false;
    }

    _tabVisibilityChanged(key) {
        this._closeCommands(false);
        if (TAB_KEYS.every(k => this.p(k) === false)) {
            this._setSetting(key, true);
            this._notice('Keep at least one desktop tab visible.');
            return;
        }
        const current = this.p('desktop-tab');
        if (!this._visibleTabs().includes(current)) {
            this._setDesktopTab(this._activeTab(), true);
        } else {
            this._render();
        }
    }

    _scheduleViewMode() {
        const raw = this.p('schedule-view');
        return Object.hasOwn(Schedule.SCHEDULE_MODES, raw) ? raw : 'month';
    }

    _tasksViewMode() {
        const raw = this.tasksModeOverride || this.p('tasks-default-view');
        return Object.hasOwn(Tasks.TASKS_MODES, raw) ? raw : 'today';
    }

    _habitsViewMode() {
        const raw = this.habitsModeOverride || this.p('habits-default-view');
        return Object.hasOwn(Habits.HABITS_MODES, raw) ? raw : 'checklist';
    }

    _scheduleData(today = this.today || this._today()) {
        if (this.p('demo')) return exampleSchedule(today);
        return this.snap?.schedule || {enabled: true, sync: {status: 'pending', note: ''}, calendars: [], events: []};
    }

    _tasksData(today = this.today || this._today()) {
        if (this.p('demo')) {
            if (!this.demoTasksData || this.demoTasksToday !== today) {
                this.demoTasksData = exampleTasks(today);
                this.demoTasksToday = today;
            }
            return this.demoTasksData;
        }
        const data=this.snap?.tasks;
        const past=data?.history?.[this._activeTab()==='today'?today:this.workspaceDay];
        if (past) return {...data,items:data.items.concat(past)};
        return data || {apiConfigured: false, apiConnected: false, apiError: '', mode: 'backup', pendingOps: 0, currentTaskId: '', projects: [], items: []};
    }

    _habitsData(today = this.today || this._today()) {
        if (this.p('demo')) {
            if (!this.demoHabitsData || this.demoHabitsToday !== today) {
                this.demoHabitsData = exampleHabits(today);
                this.demoHabitsToday = today;
            }
            return this.demoHabitsData;
        }
        return this.snap?.habits || {summary: {enabledCount: 0, completedTodayCount: 0}, items: []};
    }

    _workDay() { return this.workspaceDay || this.today || this._today(); }

    _rememberDay(day) {
        const today=this.today || this._today();
        if (!day || day<FIRST_DAY || day>(Number(today.slice(0,4))+1)+'-12-31') return false;
        if (day===today && this.workspaceDay) this._endDrillDown();
        this.workspaceDay=day===today?null:day;
        this.scheduleSelectedDate=day;
        this.scheduleDay=this.workspaceDay;
        // Calendar can plan ahead while Heatmaps is limited to observations.
        this.calendarDay=day>today?today:day;
        return true;
    }

    _chooseDay(day) {
        if (!this._rememberDay(day)) return;
        this.tip?.hide();
        if (this.selected) this._closeDetails();
        if (this.schedulePopupMode || this.scheduleEventDetail) this._closeCalendarPanels(true);
        this.crossPin=this.workspaceDay;
        this._render();
    }

    _openWorkspace(tab,day,source=null) {
        if (tab==='event') {this._openEvent(day,source);return;}
        if (!this._canOpenTab(tab)) return;
        if (tab==='heatmaps' && day>this.today) {
            this._notice('Heatmaps show recorded activity through today.');
            return;
        }
        if (!this._rememberDay(day)) return;
        this._endDrillDown();
        if (tab==='tasks' || tab==='habits') {
            this.temporaryTab=tab;
            if (tab==='tasks') {
                this.tasksModeOverride='today';
                if (!this.inspectTaskId && this.tasksView) this.tasksView.inspectedTaskId=this.tasksView.linking=null;
            } else {
                this.habitsModeOverride='checklist';
                if (!this.inspectHabit && this.habitsView) this.habitsView.detail=null;
            }
        }
        if (tab==='heatmaps' && this.p('enabled') && this.p('click-behavior')!=='none') {
            const src=source || this._orderedSources().find(k=>this.p('show-'+k));
            if (src && this.p('show-'+src)) {
                this._select(src,day);
                return;
            }
        }
        this._expandInspector(tab);
        if (this._activeTab()===tab) this._render();
        else this._setDesktopTab(tab);
        if (tab==='heatmaps' && source && !this.p('show-'+source))
            this._notice('Enable '+LABEL[source]+' in Heatmaps to inspect this source.');
    }

    _endDrillDown() {
        if (this.temporaryTab==='tasks') this.tasksModeOverride=null;
        if (this.temporaryTab==='habits') this.habitsModeOverride=null;
        this.temporaryTab=null;
    }

    _expandInspector(tab=this._activeTab()) {
        if (this.collapsed) this.collapsed[tab]=false;
        if (this.sidebarButton && this._activeTab()===tab) {
            this.sidebarButton.accessible_name='Hide day details';
            setStyleClass(this.sidebarButton,'lp-button lp-action lp-active');
        }
    }

    _toggleInspector() {
        const tab=this._activeTab();
        if (tab==='heatmaps') {
            if (this.selected) this._closeDetails();
            else this._openWorkspace('heatmaps',this._workDay());
            return;
        }
        this.collapsed ||= {};
        this.collapsed[tab]=!this.collapsed[tab];
        if (this.collapsed[tab] && this.scheduleEventDetail) this._closeEventDrawer(true);
        this._render();
    }

    _inspectHabit(id,day) {
        if (!this._canOpenTab('habits')) return;
        this.inspectHabit=id;
        this._openWorkspace('habits',day);
    }

    _sourceColors(theme) {
        return Object.fromEntries(TRACKED.map(src=>{
            const rgb=Themes.effectiveAccent(theme,color(this.p('color-'+src)));
            return [src,'#'+rgb.map(c=>Math.round(c*255).toString(16).padStart(2,'0')).join('')];
        }));
    }

    _dayContext(day,theme) {
        const colors=this._sourceColors(theme);
        const habits=this._habitsData().items.map((h,i)=>Habits.decorate(h,i,theme,colors));
        const dueHabits=habits.filter(h=>Habits.due(h,day));
        const byId=new Map(habits.map(h=>[h.id,h]));
        const taskData=this._tasksData();
        const tasks=taskData.items.filter(t=>!t.parentId);
        const due=tasks.filter(t=>t.dueDay===day && !t.isDone).length;
        const completed=tasks.filter(t=>t.doneDay===day).length;
        const future=day>this.today, past=day<this.today;
        const source=this._scheduleData();
        const hidden=Schedule.parseHiddenCalendars(this.p('gcal-hidden-calendars') || '');
        const calendars=Object.fromEntries((source.calendars || []).map(c=>[c.id,c]));
        const schedule={...source,events:(source.events || []).map(e=>{
            const h=byId.get(e.habitId);
            if (!h) return e;
            return {...e,habitColor:h.tint,completed:Habits.done(h,e.startDate)};
        })};
        const events=Schedule.groupEventsByDay(schedule.events,day,day,calendars,hidden)[day] || [];
        const visible=Object.values(calendars).filter(c=>c.enabled!==false && !Schedule.isCalendarHidden(c,hidden));
        const inRange=!source.window || (day>=source.window[0] && day<=source.window[1]);
        const covered=this.p('demo') || (visible.length && inRange && visible.every(c=>
            !c.syncError && c.coveredFrom<=day && c.coveredThrough>=day));
        const planned=UI.plannedMinutes(events);
        const time=dateAt(new Date().toISOString(),this.snap?.timezone,'%H:%M');
        const next=events.filter(e=>!e.allDay && e.startTime && (past || (!e.completed &&
            (future || e.startTime>=time)))).sort((a,b)=>a.startTime.localeCompare(b.startTime)).slice(0,3);
        const sources=[];
        if (!future) for (const id of this._orderedSources()) {
            const data=this.dataSources?.[id];
            if (id==='combined' || id==='super_productivity' || !this.p('show-'+id) ||
                !Object.hasOwn(data?.days || {},day)) continue;
            const n=data.days[day];
            sources.push({id,name:LABEL[id],value:UNIT[id]==='minute'?UI.duration(n):quantity(n,UNIT[id]),tint:colors[id]});
        }
        const taskText=future?due+' due':completed+' done · '+due+' due';
        const plannedText=!inRange?'Outside sync range':covered?UI.duration(planned):
            planned?UI.duration(planned)+' shown':visible.length?'No coverage':'No visible calendar';
        const habitText=future?dueHabits.length+' planned':dueHabits.length?
            dueHabits.filter(h=>Habits.done(h,day)).length+' / '+dueHabits.length+' done':'None due';
        const summary={title:prettyDate(day)+(day===this.today?' · Today':''),day,tab:this._activeTab(),
            tasks:taskText,habits:habitText,sources,future,past,
            planned:plannedText,
            focus:taskData.workMinutes?.[day] ?? this.dataSources?.super_productivity?.days?.[day],next};
        const linkedEvents=summary.tab!=='tasks' ? [] : schedule.events.filter(e=>e.taskId && calendars[e.cal]?.enabled!==false &&
            !Schedule.isCalendarHidden(calendars[e.cal] || {id:e.cal},hidden)).map(e=>({...e,
                calColor:calendars[e.cal]?.color || '#7BA7E1',calName:calendars[e.cal]?.name || 'Calendar'}));
        return {summary,schedule,habits,colors,events,linkedEvents};
    }

    _openEvent(day,event) {
        if (!this._canOpenTab('schedule')) return;
        this._openWorkspace('schedule',day);
        this._openScheduleEvent(event,null,day);
    }

    _inspectTask(id,day) {
        if (!this._canOpenTab('tasks')) return;
        const all=this._tasksData();
        const task=all.items.find(t=>t.id===id) ||
            Object.values(all.history || {}).flat().find(t=>t.id===id);
        if (!task) {
            this._notice('This task is no longer in the local task list. Its recorded progress is kept.');
            return;
        }
        this.inspectTaskId=id;
        this._openWorkspace('tasks',day);
    }

    _workspaceHint(body,x,y,actor) {
        if (!body || !this.p('tooltips')) this.tip?.hide();
        else this._showTooltip(body,x,y,actor);
    }

    _datePicker(first=null) {
        if (!first && this.schedulePopupMode==='date') {this._closeSchedulePopup();return;}
        if (this.selected) this._closeDetails();
        if (this.scheduleEventDetail) this._closeEventDrawer(true);
        this.schedulePopupMode='date';
        this._applySchedulePanelTheme(this.schedulePopup);
        this.schedulePopup.destroy_all_children();
        const selected=this._workDay();
        const grid=UI.monthGrid({first:first || selected.slice(0,8)+'01',selected,today:this.today,
            min:FIRST_DAY,max:(Number(this.today.slice(0,4))+1)+'-12-31',ui:global.ui_scale || 1,
            onChange:month=>this._datePicker(month),
            onPick:day=>{
                this._chooseDay(day);
                if (this._activeTab()==='heatmaps' && day>this.today) this._setDesktopTab('schedule');
            },
            onHover:(...args)=>this._workspaceHint(...args)});
        this.schedulePopup.add_actor(grid);
        this.scheduleBackdrop.visible=this.scheduleBackdrop.reactive=true;
        this.schedulePopup.show();
        this._updateHeaderVisibility();
        this._positionSchedulePopup();
        this._queueSchedulePopupPosition();
        this._focusDay(this.schedulePopup);
    }

    _setDesktopTab(tab, force=false) {
        if (!this._canOpenTab(tab)) return;
        if (this.focusStage?.visible && this.snap?.tasks?.focus) this.miniSession=this.snap.tasks.focus.id;
        if (!force && tab === this._activeTab()) {
            if (this.focusStage?.visible) this._render();
            return;
        }
        this.tip?.hide();
        this.hoverDay = this.hoverSource = null;
        if (this.tasksInputFocused) {
            this.tasksInputFocused = false;
            this._releaseDayFocus();
        }
        // A primary tab switch resumes that tab. Only explicit drill-downs change its mode.
        if (this.temporaryTab && this.temporaryTab!==tab) this._endDrillDown();
        if (this.undoBar) this.undoBar.hide();
        if (tab !== 'heatmaps' && this.selected) this._closeDetails();
        if (tab === 'heatmaps' && !this.selected) this.crossPin=this.workspaceDay>this.today?null:this.workspaceDay;
        if (this.schedulePopupMode==='date') this._closeSchedulePopup();
        if (tab !== 'schedule') this._closeCalendarPanels?.(true);
        this._rememberView('desktop-tab', tab);
        this._render();
    }

    _setTasksViewMode(mode) {
        if (!Object.hasOwn(Tasks.TASKS_MODES, mode)) return;
        this._endDrillDown();
        this.tasksModeOverride = mode;
        this._rememberView('tasks-default-view', mode);
        this._render();
    }

    _setHabitsViewMode(mode) {
        if (!Object.hasOwn(Habits.HABITS_MODES, mode)) return;
        this._endDrillDown();
        this.habitsModeOverride = mode;
        this._rememberView('habits-default-view', mode);
        this._render();
    }

    _recomputeDemoHabits(today) {
        if (!this.demoHabitsData) return;
        let doneToday = 0;
        for (const h of this.demoHabitsData.items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const tv = Number(days[today] || 0);
            h.todayValue = tv;
            if (tv >= minVal) doneToday++;
            let cursor = tv >= minVal ? today : this._shiftDay(today, -1);
            let cur = 0;
            while (Number(days[cursor] || 0) >= minVal) {
                cur++;
                cursor = this._shiftDay(cursor, -1);
            }
            h.currentStreak = cur;
            const doneKeys = Object.keys(days).filter(d => Number(days[d] || 0) >= minVal && d <= today).sort();
            h.totalDays = doneKeys.length;
            let best = 0;
            let run = 0;
            let prev = null;
            for (const d of doneKeys) {
                run = (prev && this._shiftDay(prev, 1) === d) ? (run + 1) : 1;
                if (run > best) best = run;
                prev = d;
            }
            h.longestStreak = best;
        }
        this.demoHabitsData.summary = {
            enabledCount: this.demoHabitsData.items.filter(h=>!h.skips?.includes(today)).length,
            completedTodayCount: doneToday
        };
    }

    _shiftDay(dayStr, delta) {
        const [y, m, d] = String(dayStr || '2026-01-01').split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
    }

    _habitFeedback(habit,day,receipt) {
        if (!this.undoBar || !receipt || this._activeTab()!=='habits') return;
        this.undoAction=()=>{
            this.undoBar.hide();
            if (this.p('demo')) {
                const data=this._habitsData();
                const item=data.items.find(h=>h.id===habit.id);
                if (!item || (item.days[day]||0)!==receipt.after) return;
                if (receipt.before) item.days[day]=receipt.before;
                else delete item.days[day];
                this._recomputeDemoHabits(this.today);
                this._render();
            } else {
                this._ctl(['habit','undo',habit.id,receipt,'--day',day],res=>{
                    if (res?.error) this._notice(res.error);
                    this._checkSnapshot();
                });
            }
        };
        this.undoMessage.set_text(UI.dayLabel(day)+' · '+habit.title+' updated');
        this.undoBar.show();
        this._timer('habit-feedback',8500,()=>{this.undoBar.hide();this.undoAction=null;});
    }

    _handleHabitToggle(habit, dayStr = null) {
        const today = this.today || this._today();
        const targetDay = dayStr || today;
        if (targetDay > today) return;
        if (this.p('demo')) {
            const d = this._habitsData(today);
            const item = d.items.find(h => h.id === habit.id);
            if (item) {
                const minVal = Math.max(1, item.streakMinValue || 1);
                const cur = Number((item.days && item.days[targetDay]) || 0);
                if (!item.days) item.days = {};
                if (cur >= minVal) delete item.days[targetDay];
                else item.days[targetDay] = minVal;
                this._habitFeedback(habit,targetDay,{before:cur,after:item.days[targetDay]||0});
                this._recomputeDemoHabits(today);
            }
            this._render();
            return;
        }
        this._ctl(['habit', 'toggle', habit.id, '--day', targetDay], res => {
            if (res && res.ok === false && res.error) this._notice(res.error);
            if (res?.ok) this._habitFeedback(habit,targetDay,res.undo);
            this._checkSnapshot();
        });
    }

    _handleHabitStep(habit, delta, dayStr = null) {
        const today = this.today || this._today();
        const targetDay = dayStr || today;
        if (targetDay > today) return;
        if (this.p('demo')) {
            const d = this._habitsData(today);
            const item = d.items.find(h => h.id === habit.id);
            if (item) {
                if (!item.days) item.days = {};
                const cur = Number(item.days[targetDay] || 0);
                const next = Math.max(0, cur + Number(delta || 0));
                if (next > 0) item.days[targetDay] = next;
                else delete item.days[targetDay];
                this._habitFeedback(habit,targetDay,{before:cur,after:next});
                this._recomputeDemoHabits(today);
            }
            this._render();
            return;
        }
        this._ctl(['habit', 'step', habit.id, '--delta', String(delta), '--day', targetDay], res => {
            if (res && res.ok === false && res.error) this._notice(res.error);
            if (res?.ok) this._habitFeedback(habit,targetDay,res.undo);
            this._checkSnapshot();
        });
    }

    _handleHabitAdd(title, type = 'ClickCounter', goal = 1) {
        const today = this.today || this._today();
        const cleanTitle = String(title || '').trim();
        if (!cleanTitle) return;
        if (this.p('demo')) {
            const d = this._habitsData(today);
            d.items.push({
                id: 'dh_' + Date.now(),
                title: cleanTitle,
                type: type || 'ClickCounter',
                source: 'demo',
                isOn: false,
                isTrackStreaks: true,
                streakMinValue: Math.max(1, Number(goal) || 1),
                todayValue: 0,
                currentStreak: 0,
                longestStreak: 0,
                totalDays: 0,
                days: {}
            });
            this._recomputeDemoHabits(today);
            this._render();
            return;
        }
        return this._ctl(['habit', 'add', cleanTitle, '--type', type || 'ClickCounter', '--goal', String(Math.max(1, Number(goal) || 1))], res => {
            if (res && res.ok === false && res.error) this._notice(res.error);
            this._checkSnapshot();
        });
    }

    _handleHabitEnabled(habit, enabled) {
        const today = this.today || this._today();
        if (this.p('demo')) {
            const d = this._habitsData(today);
            d.archived ||= [];
            const from = enabled ? d.archived : d.items;
            const to = enabled ? d.items : d.archived;
            const index = from.findIndex(h => h.id === habit.id);
            if (index >= 0) to.push(from.splice(index,1)[0]);
            this._recomputeDemoHabits(today);
            this._render();
            return;
        }
        this._ctl(['habit', 'enable', habit.id, '--enabled', enabled ? '1' : '0'], res => {
            if (res && res.ok === false && res.error) this._notice(res.error);
            this._checkSnapshot();
        });
    }

    _recomputeDemoCounts() {
        if (!this.demoTasksData) return;
        const counts = Object.create(null);
        for (const t of this.demoTasksData.items) {
            if (t.parentId) continue;
            const pid = t.projectId || 'INBOX_PROJECT';
            if (!counts[pid]) counts[pid] = [0, 0];
            counts[pid][1]++;
            if (!t.isDone) counts[pid][0]++;
        }
        for (const p of this.demoTasksData.projects) {
            const c = counts[p.id] || [0, 0];
            p.openCount = c[0];
            p.totalCount = c[1];
        }
    }

    _handleTaskAdd(title, projectId, dueToday) {
        const today = this.today || this._today();
        const dueDay = this._workDay();
        if (this.p('demo')) {
            const d = this._tasksData(today);
            d.items.unshift({
                id: 'dt_' + Date.now(),
                title,
                projectId: projectId || 'INBOX_PROJECT',
                parentId: '',
                dueDay: dueToday ? dueDay : '',
                isDone: false,
                doneOn: null,
                timeSpent: 0,
                timeEstimate: 0,
                pending: false
            });
            this._recomputeDemoCounts();
            this._render();
            return;
        }
        const args = ['task', 'add', title];
        if (projectId) args.push('--project', projectId);
        if (dueToday) args.push('--due', dueDay);
        return this._ctl(args, res => {
            if (res?.note) this._notice(res.note);
            this._checkSnapshot();
        });
    }

    _handleTaskToggle(task) {
        const today = this.today || this._today();
        if (this.p('demo')) {
            const d = this._tasksData(today);
            const item = d.items.find(t => t.id === task.id);
            if (item) {
                item.isDone = !item.isDone;
                item.doneOn = item.isDone ? Date.now() : null;
                item.doneDay = item.isDone ? today : null;
                if (item.isDone && d.currentTaskId === item.id) d.currentTaskId = '';
            }
            this._recomputeDemoCounts();
            this._render();
            return;
        }
        this._ctl(['task', 'toggle', task.id, '--done', task.isDone ? '0' : '1'], res => {
            if (res?.note) this._notice(res.note);
            this._checkSnapshot();
        });
    }

    _handleTaskMove(task, nextProj) {
        const today = this.today || this._today();
        if (this.p('demo')) {
            const d = this._tasksData(today);
            const item = d.items.find(t => t.id === task.id);
            if (item) item.projectId = nextProj.id;
            this._recomputeDemoCounts();
            this._render();
            return;
        }
        this._ctl(['task', 'move', task.id, '--project', nextProj.id], res => {
            if (res?.note) this._notice(res.note);
            this._checkSnapshot();
        });
    }

    _handleTaskTrack(task, isTracking) {
        const today = this.today || this._today();
        if (this.p('demo')) {
            const d = this._tasksData(today);
            d.currentTaskId = isTracking ? '' : task.id;
            this._render();
            return;
        }
        this._ctl(isTracking ? ['task', 'stop'] : ['task', 'track', task.id], res => {
            if (res && res.ok === false && res.error) this._notice(res.error);
            this._checkSnapshot();
        });
    }

    _setScheduleView(mode) {
        if (mode === this._scheduleViewMode()) return;
        this.tip?.hide();
        this._closeCalendarPanels(true);
        this._rememberView('schedule-view', mode);
        this._render();
    }

    _jumpScheduleToday() {
        const today = this.today || this._today();
        if (this.selected) this._closeDetails();
        this._endDrillDown();
        this._rememberDay(today);
        this.crossPin=null;
        this.tip?.hide();
        this._closeCalendarPanels(true);
        this._render();
    }

    _showAllCalendars() {
        this._setSetting('gcal-hidden-calendars', '');
        this._render();
        if (this.schedulePopupMode === 'calendars' && this.schedulePopup?.visible) {
            this._renderSchedulePopup(false);
        }
    }

    _toggleHiddenCalendar(cal) {
        const cals = this._scheduleData().calendars || [];
        const raw = String(this.p('gcal-hidden-calendars') || '');
        const tokens = raw.split(',').map(s => s.trim()).filter(Boolean);
        const idLower = String(cal.id || '').toLowerCase();
        const nameLower = String(cal.name || '').trim().toLowerCase();
        const hasToken = tokens.some(t => t.toLowerCase() === idLower || t.toLowerCase() === nameLower);
        const dupName = cals.filter(c => String(c.name || '').trim().toLowerCase() === nameLower).length > 1;
        const labelToken = (!dupName && cal.name) ? cal.name.trim() : cal.id;
        const next = hasToken
            ? tokens.filter(t => t.toLowerCase() !== idLower && t.toLowerCase() !== nameLower)
            : [...tokens, labelToken];
        this._setSetting('gcal-hidden-calendars', next.join(', '));
        this._render();
        if (this.schedulePopupMode === 'calendars' && this.schedulePopup?.visible) {
            this._renderSchedulePopup(false);
        }
    }

    _overviewMode() {
        return this._calendarMode();
    }

    _gridItems(metrics=this._summaryMetrics(this._overviewMode())) {
        const sources = this._orderedSources().filter(src => this.p('show-' + src));
        if (!this.p('show-summary')) return sources;
        const first = PRACTICE_KEYS.includes(this.p('overview-view')) ? 'languages' : 'summary';
        if (first==='summary' && !metrics.length) return sources;
        return [first,...sources];
    }

    _chooseOverview(view) {
        if (view === this.p('overview-view')) return;
        this._rememberView('overview-view',view);
        this.hoverDay = this.hoverSource = null;
        this.tip.hide();
        this._render();
    }

    _practiceHeader(row, plot, ui, font, filter) {
        // A narrow column gets a single cycling filter in the same header line.
        const compact = plot < 37*ui*font;
        const tiny = plot < 24*ui*font;
        row.heading.visible = !compact;
        row.back.get_child().set_text(tiny ? '‹' : 'Overview');
        row.total.visible = !tiny;
        row.compact.visible = compact;
        row.compact.get_child().set_text(PRACTICE[filter]+' ›');
        row.compact.accessible_name=PRACTICE[filter]+' · Next language filter';
        for (const [key,control] of Object.entries(row.filters)) {
            control.visible = !compact;
            setStyleClass(control,'lp-button lp-mode-button'+(filter===key?' lp-active':''));
        }
        row.chart.actor.accessible_name = PRACTICE[filter]+' heatmap';
    }

    _viewWeek(day) {
        if (day) this._setCalendarMode('week',day);
    }

    _ensureValidOrder() {
        const raw = this.p('heatmap-order');
        const ordered = resolveOrder(raw);
        const valid = Array.isArray(raw) && raw.length === ordered.length &&
            raw.every((item, i) => item && typeof item === 'object' && item.source === ordered[i]);
        if (!valid && this.settings) {
            this._setSetting('heatmap-order', ordered.map(source => ({source})));
        }
    }

    _ensureSettingsRegistered() {
        if (this.dead || !this.settings || !Main.settingsManager) return;
        const uuid = this.settings.uuid, inst = this.settings.instanceId;
        if (!uuid || inst === undefined) return;
        if (Main.settingsManager.uuids?.[uuid]?.[inst] !== this.settings) {
            Main.settingsManager.register(uuid, inst, this.settings);
        }
    }

    configureDesklet(tab=0) {
        this._ensureSettingsRegistered();
        this._ensureValidOrder();
        super.configureDesklet(tab);
    }

    _build() {
        this.frame = new St.Widget({
            layout_manager:new Clutter.BinLayout(),
            reactive:true,style_class:'lp-frame'
        });
        this.frame.connect('motion-event',()=>{
            if (this.focusStage?.visible) this.focusFace?.wake();
            return Clutter.EVENT_PROPAGATE;
        });
        this.frame.connect('button-press-event',(_a, ev) => this._onFrameButtonPress(ev));
        this.root = new St.BoxLayout({vertical:true,style_class:'lifeprint',x_expand:true,y_expand:true});
        this.frame.add_child(this.root);
        this.header = new St.BoxLayout({style_class:'lp-toolbar'});
        this.root.add_actor(this.header);
        this.brand = new St.BoxLayout({style_class:'lp-brand'});
        this.tabBar = new St.BoxLayout({style_class:'lp-segmented lp-tab-modes',y_align:Clutter.ActorAlign.CENTER});
        this.tabButtons = {};
        for (const [id,name] of Object.entries(PRIMARY_TABS)) {
            const home = id === 'today';
            const btn = button(name,() => home ? this._openPlanner('today') : this._setDesktopTab(id),null,'lp-button lp-mode-button');
            btn.accessible_name = home ? 'Lifeprint tab · Open Today' : name + ' tab';
            const cap = btn.get_child();
            btn.set_child(null);
            const stack = new St.BoxLayout({vertical:true, style_class:'lp-primary-tab-label'});
            btn.y_fill = true;
            stack.add(cap,{expand:true,y_fill:false});
            btn.indicator = new St.Widget({style_class:'lp-primary-tab-line', opacity:0});
            stack.add_actor(btn.indicator);
            btn.set_child(stack);
            this.tabButtons[id] = btn;
            this.tabBar.add_actor(btn);
            if (home) {
                this.title = cap;
                cap.set_style_class_name('lp-title');
                UI.tooltip(btn,'Open Today',(...args)=>this._workspaceHint(...args));
                this.lifeButton=button('Life Overview',()=>this._openStats('life'),'view-grid-symbolic','lp-button lp-action');
                UI.tooltip(this.lifeButton,'Life Overview',(...args)=>this._workspaceHint(...args));
                this.tabBar.add_actor(this.lifeButton);
            }
        }
        this.brand.add(this.tabBar,{x_fill:false,x_align:St.Align.START});

        this.views = new St.BoxLayout({style_class:'lp-brand'});
        this.brand.add(this.views,{x_fill:false,x_align:St.Align.START});
        this.modeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER});
        this.calendarButtons = {};
        for (const [mode,title] of Object.entries(CALENDAR_MODES)) {
            const control = button(title,() => this._setCalendarMode(mode),null,'lp-button lp-mode-button');
            control.accessible_name = title + ' calendar';
            this.calendarButtons[mode] = control;
            this.modeBar.add_actor(control);
        }
        this.views.add_actor(this.modeBar);

        this.scheduleModeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER,visible:false});
        this.scheduleModeButtons = {};
        for (const [mode,title] of Object.entries(Schedule.SCHEDULE_MODES)) {
            const control = button(title,() => this._setScheduleView(mode),null,'lp-button lp-mode-button');
            control.accessible_name = 'Calendar ' + title;
            this.scheduleModeButtons[mode] = control;
            this.scheduleModeBar.add_actor(control);
        }

        this.views.add_actor(this.scheduleModeBar);

        this.tasksModeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER,visible:false});
        this.tasksModeButtons = {};
        for (const [mode,title] of Object.entries(Tasks.TASKS_MODES)) {
            const control = button(title,() => this._setTasksViewMode(mode),null,'lp-button lp-mode-button');
            control.accessible_name = 'Tasks ' + title;
            this.tasksModeButtons[mode] = control;
            this.tasksModeBar.add_actor(control);
        }
        this.views.add_actor(this.tasksModeBar);

        this.habitsModeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER,visible:false});
        this.habitsModeButtons = {};
        for (const [mode,title] of Object.entries(Habits.HABITS_MODES)) {
            const control = button(title,() => this._setHabitsViewMode(mode),null,'lp-button lp-mode-button');
            control.accessible_name = 'Habits ' + title;
            this.habitsModeButtons[mode] = control;
            this.habitsModeBar.add_actor(control);
        }
        this.views.add_actor(this.habitsModeBar);
        this.todayMode='overview';
        this.todayModeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER,visible:false});
        this.todayButtons = {};
        for (const [id,name] of Object.entries(Planner.MODES)) {
            const b=button(name,()=>this._openPlanner(id),null,'lp-button lp-mode-button');
            b.accessible_name='Today '+name;
            this.todayButtons[id]=b;
            this.todayModeBar.add_actor(b);
        }
        this.views.add_actor(this.todayModeBar);
        this.stateBadge = label('','lp-muted');
        this.stateBadge.hide();
        this.modeBars = [this.modeBar,this.todayModeBar,this.scheduleModeBar,this.tasksModeBar,this.habitsModeBar];
        this.views.add_actor(this.stateBadge);
        this.header.add(this.brand,{expand:true,x_fill:false,x_align:St.Align.START});

        this.actions = new St.BoxLayout({style_class:'lp-actions'});
        this.header.add(this.actions,{x_fill:false,x_align:St.Align.END});
        this.dateActions = new St.BoxLayout({style_class:'lp-actions lp-date-actions'});
        this.actions.add(this.dateActions,{x_fill:false,x_align:St.Align.END});

        this.scheduleTodayButton = button('Today',() => this._jumpScheduleToday(),null,'lp-button lp-cal-today-btn');
        this.scheduleTodayButton.accessible_name = 'Jump to today';
        this.scheduleTodayButton.hide();
        this.contextDate=label('','lp-muted lp-context-date');
        this.contextDate.hide();
        this.dateActions.add_actor(this.contextDate);

        this.calendarsButton = new St.Button({
            style_class:'lp-button lp-cal-filter-btn',
            can_focus:true,
            visible:false,
            accessible_name:'Filter calendars'
        });
        const calBtnRow = new St.BoxLayout({style_class:'lp-cal-pill-inner'});
        this.calendarsDots = new St.BoxLayout({style_class:'lp-cal-dots',y_align:Clutter.ActorAlign.CENTER});
        this.calendarsBtnLabel = new St.Label({text:'Calendars',y_align:Clutter.ActorAlign.CENTER});
        const calChevron = new St.Label({text:'▾',style_class:'lp-muted lp-cal-chevron',y_align:Clutter.ActorAlign.CENTER});
        calBtnRow.add_actor(this.calendarsDots);
        calBtnRow.add_actor(this.calendarsBtnLabel);
        calBtnRow.add_actor(calChevron);
        this.calendarsButton.set_child(calBtnRow);
        this.calendarsButton.connect('clicked',() => this._toggleCalendarsPopover());
        this.dateActions.add_actor(this.calendarsButton);

        this.periodGroup = new St.BoxLayout({style_class:'lp-year-group'});
        this.previousButton = button('Previous year',() => this._moveCalendar(-1),'go-previous-symbolic','lp-button lp-year-arrow');
        this.periodButton = button('Return to current year',() => this._setYear(0),null,'lp-button lp-year-number');
        ellipsize(this.periodButton.get_child());
        this.nextButton = button('Next year',() => this._moveCalendar(1),'go-next-symbolic','lp-button lp-year-arrow');
        this.periodGroup.add_actor(this.previousButton);
        this.periodGroup.add_actor(this.periodButton);
        this.periodGroup.add_actor(this.nextButton);
        this.dateActions.add_actor(this.periodGroup);
        this.dateActions.add_actor(this.scheduleTodayButton);

        const tools = new St.BoxLayout({style_class:'lp-actions lp-toolbar-tools'});
        this.toolbarTools = tools;
        this.commandsButton = button('Search commands (Ctrl+K)',() => this._openCommands(),'system-search-symbolic','lp-button lp-action');
        this.dateButton=button('Choose date',()=>this._datePicker(),'x-office-calendar-symbolic','lp-button lp-action');
        this.sidebarButton=button('Day details',()=>this._toggleInspector(),'view-dual-symbolic','lp-button lp-action');
        tools.add_actor(this.sidebarButton);
        UI.tooltip(this.sidebarButton,'Toggle day details',(...args)=>this._workspaceHint(...args));
        tools.add_actor(this.dateButton);
        UI.tooltip(this.dateButton,'Choose date',(...args)=>this._workspaceHint(...args));
        tools.add_actor(this.commandsButton);
        const iconFile = path(this.deskletDir,'stats-symbolic.svg');
        const statsIcon = GLib.file_test(iconFile,GLib.FileTest.IS_REGULAR)
            ? Gio.FileIcon.new(file(iconFile))
            : 'power-statistics-symbolic';
        this.statsButton = button('Statistics',() => this._openStats(),statsIcon,'lp-button lp-action');
        this.statsButton.connect('enter-event',(_,e)=>{
            const [x,y]=e.get_coords();
            this._workspaceHint(this.statsButton.accessible_name,x,y,this.statsButton);
            return Clutter.EVENT_PROPAGATE;
        });
        this.statsButton.connect('leave-event',()=>{this.tip.hide();return Clutter.EVENT_PROPAGATE;});
        tools.add_actor(this.statsButton);

        this.refreshButton = new St.Button({
            style_class:'lp-button lp-action',
            can_focus:true,
            accessible_name:'Sync all sources'
        });
        this.refreshIcon = new St.Icon({icon_name:'view-refresh-symbolic',icon_size:14,icon_type:St.IconType.SYMBOLIC});
        this.refreshIcon.set_pivot_point(0.5, 0.5);
        this.refreshButton.set_child(this.refreshIcon);
        this.refreshButton.connect('clicked', () => {
            this._startSyncSpin();
            this.refreshAll();
        });
        tools.add_actor(this.refreshButton);
        tools.add_actor(button('Settings',() => this.configureDesklet(),'preferences-system-symbolic','lp-button lp-action'));
        this.syncStatusButton = button('',() => this.openDiagnostics(),null,'lp-button lp-sync-status');
        this.syncStatusButton.hide();
        this.dateActions.insert_child_at_index(this.syncStatusButton,0);
        this.actions.add(tools,{x_fill:false,x_align:St.Align.END});

        this.undoBar=new St.BoxLayout({style_class:'lp-feedback',visible:false});
        this.undoMessage=UI.add(this.undoBar,UI.label('','lp-heading'),true);
        UI.add(this.undoBar,UI.control('Undo','Undo the last habit change',()=>this.undoAction?.()));

        this.focusStage = new St.Bin({visible:false,x_align:St.Align.MIDDLE,y_align:St.Align.MIDDLE});
        this.root.add(this.focusStage,{expand:true,x_fill:true,y_fill:true});
        this.miniClock=UI.control('00:00','Expand focus timer',()=>this._openPlanner('focus'),'lp-button lp-clock-mini lp-active');
        this.miniClock.hide();
        this.dateActions.insert_child_at_index(this.miniClock,0);
        this.scroll = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
            vscrollbar_policy:Gtk.PolicyType.AUTOMATIC,overlay_scrollbars:true});
        this.scroll.connect('button-press-event',(_a, ev) =>
            ev.get_button() === 1 ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE);
        this.body = new St.BoxLayout({vertical:true});
        this.scroll.add_actor(this.body);
        this.root.add(this.scroll,{expand:true,x_fill:true,y_fill:true});

        // The overview and the week/month tiles can have different natural
        // heights. Give every row the same stride and align its contents at top.
        this.gridLayout = new Clutter.GridLayout({row_homogeneous:true,column_homogeneous:true});
        this.gridBox = new St.Widget({layout_manager:this.gridLayout});
        this.heatPane=UI.add(this.body,new St.BoxLayout({vertical:true,x_align:Clutter.ActorAlign.CENTER}));
        this.heatPane.add_actor(this.gridBox);
        this.legend = new St.BoxLayout({style_class:'lp-intensity-legend', x_align:Clutter.ActorAlign.END});
        this.legend.add_actor(label('Activity', 'lp-muted'));
        this.legend.add_actor(label('Low', 'lp-muted'));
        for (let level = 0; level < 5; level++) {
            const cell = new St.Widget({style_class:'lp-legend-cell', y_align:Clutter.ActorAlign.CENTER});
            cell.set_opacity(55 + level * 50);
            this.legend.add_actor(cell);
        }
        this.legend.add_actor(label('High', 'lp-muted'));
        this.heatPane.add_actor(this.legend);
        this.scheduleView = new Schedule.ScheduleView({
            onHover: (text, x, y, actor) => this._hoverSchedule(text, x, y, actor),
            onSelectDate: day=>this._chooseDay(day),

            onWorkspace: (...args)=>this._openWorkspace(...args),
            onSelectEvent: (ev, rect, date) => this._openScheduleEvent(ev, rect, date),
            onToggleCalendar: cal => this._toggleHiddenCalendar(cal),
            onJumpToday: () => this._jumpScheduleToday()
        });
        this.scheduleView.actor.hide();
        this.body.add_actor(this.scheduleView.actor);
        this.tasksView = new Tasks.TasksView({
            onAcquireFocus: entry => {
                this.tasksInputFocused = true;
                this._updateHeaderVisibility();
                this._focusDay(entry);
            },
            onReleaseFocus: () => {
                this.tasksInputFocused = false;
                this._updateHeaderVisibility();
                this._releaseDayFocus();
            },
            onPlanner:(...args)=>this._openPlanner(...args),
            onAddTask: (title, projectId, dueToday) => this._handleTaskAdd(title, projectId, dueToday),
            onToggleTask: task => this._handleTaskToggle(task),
            onMoveProject: (task, nextProj) => this._handleTaskMove(task, nextProj),
            onToggleTrack: (task, tracking) => this._handleTaskTrack(task, tracking),
            onSelectProject: () => this._render(),
            onHover: (...args)=>this._workspaceHint(...args),
            onCalendar: day=>this._openWorkspace('schedule',day),
            onWorkspace:(...args)=>this._openWorkspace(...args),
            onExpand:()=>this._expandInspector('tasks'),
            onHabit: (id,day)=>this._inspectHabit(id,day),
            onLink: (op,hid,tid)=>{
                if (!this.p('demo')) this._ctl(['habit',op,'--',hid,tid],()=>this._checkSnapshot());
            }
        });
        this.tasksView.actor.hide();
        this.body.add_actor(this.tasksView.actor);
        this.habitsView = new Habits.HabitsView({
            onAcquireFocus: entry => {
                this.tasksInputFocused = true;
                this._updateHeaderVisibility();
                this._focusDay(entry);
            },
            onReleaseFocus: () => {
                this.tasksInputFocused = false;
                this._updateHeaderVisibility();
                this._releaseDayFocus();
            },
            onDay: day=>this._chooseDay(day),
            onPlanner:(...args)=>this._openPlanner(...args),
            onInspect: (id,day)=>this._inspectHabit(id,day),
            onTask: (id,day)=>this._inspectTask(id,day),
            onExpand:()=>this._expandInspector('habits'),
            onEditable:button=>{
                button.connect('enter-event',()=>{this._setCursor(Cinnamon?.Cursor?.POINTING_HAND ?? null);return Clutter.EVENT_PROPAGATE;});
                button.connect('leave-event',()=>{this._setCursor(null);return Clutter.EVENT_PROPAGATE;});
                button.connect('destroy',()=>{if (this._customCursor===Cinnamon?.Cursor?.POINTING_HAND) this._setCursor(null);});
            },
            onHover: (...args)=>this._workspaceHint(...args),
            onWorkspace: (...args)=>this._openWorkspace(...args),
            onStats: (...args)=>this._openStats(...args),
            onAction: (op,id,arg,options=[],saved=null) => {
                if (!this.p('demo')) {
                    this._ctl(['habit',op,...options,'--',id,arg],res=>{
                        if (res?.ok) saved?.();
                        this._checkSnapshot();
                    });
                    return;
                }
                const data=this._habitsData();
                const i=data.items.findIndex(h=>h.id===id);
                const h=data.items[i];
                if (!h) return;
                if (op==='skip') {
                    h.skips=h.skips || [];
                    h.savedDays=h.savedDays || {};
                    if (h.skips.includes(arg)) {
                        h.skips=h.skips.filter(d=>d!==arg);
                        if (h.savedDays[arg]) h.days[arg]=h.savedDays[arg];
                        delete h.savedDays[arg];
                    } else {
                        h.skips.push(arg);
                        h.savedDays[arg]=h.days[arg];
                        delete h.days[arg];
                    }
                    this._recomputeDemoHabits(this.today);
                } else if (op==='move') {
                    const index=data.items.findIndex(item=>item.id===arg);
                    if (index>=0) data.items.splice(index,0,...data.items.splice(i,1));
                }
                this._render();
            },
            onToggleHabit: (habit, dayStr) => this._handleHabitToggle(habit, dayStr),
            onStepHabit: (habit, delta, dayStr) => this._handleHabitStep(habit, delta, dayStr),
            onAddHabit: (title, type, goal) => this._handleHabitAdd(title, type, goal),
            onSetHabitEnabled: (habit, enabled) => this._handleHabitEnabled(habit, enabled)
        });
        this.habitsView.summaryRow.add_actor(this.undoBar);
        this.habitsHost = new St.BoxLayout({visible:false});
        this.habitsView.actor.x_expand = false;
        this.habitsHost.add(this.habitsView.actor,{expand:false,x_fill:false,y_fill:false});
        this.body.add_actor(this.habitsHost);
        this.planner = new Planner.DesktopPlanner({
            open:(...args)=>this._openPlanner(...args),
            inspect:(kind,id,day)=>kind==='task'?this._inspectTask(id,day):this._inspectHabit(id,day),
            event:(day,e)=>this._openEvent(day,e),
            workspace:(...args)=>this._openWorkspace(...args),
            send:(body,after)=>this._plannerAction(body,after),
            hover:(...args)=>this._workspaceHint(...args),
            notice:text=>this._notice(text),
            render:()=>this._render(),
            focus:entry=>{
                this.tasksInputFocused=!!entry;
                this._updateHeaderVisibility();
                if (entry) this._focusDay(entry);
                else this._releaseDayFocus();
            }
        });
        this.body.add_actor(this.planner.actor);
        this.summaryCard = new SummaryCard();
        this.languageButton=UI.control('Languages','Show language heatmap',
            ()=>this._chooseOverview('all'),'lp-button lp-mode-button');
        this.summaryCard.header.add_actor(this.languageButton);

        for (const src of [...SOURCES,'languages']) {
            const box = new St.BoxLayout({vertical:true,style_class:'lp-section',y_align:Clutter.ActorAlign.START});
            const line = new St.BoxLayout({style_class:'lp-section-head'});
            const identity = new St.BoxLayout({style_class:'lp-source'});
            const dot = new St.Widget({style_class:'lp-source-dot',y_align:Clutter.ActorAlign.CENTER});
            identity.add_actor(dot);
            if (src!=='languages') identity.add_actor(label(LABEL[src],'lp-heading'));
            line.add_actor(identity);
            const total = new St.Label({
                text:'',style_class:'lp-total',
                x_expand:true,x_align:Clutter.ActorAlign.END,y_align:Clutter.ActorAlign.CENTER
            });
            ellipsize(total);
            line.add_child(total);
            box.add_actor(line);
            const chart = new Heatmap((day,x,y,actor) => this._hover(src,day,x,y,actor),day => this._select(src,day), LABEL[src]);
            box.add_actor(chart.actor);
            this.rows[src] = {box,line,identity,dot,total,chart};
            if (src==='languages') {
                const row=this.rows[src];
                row.heading=UI.add(identity,label('Languages','lp-heading'));
                row.back=UI.add(line,UI.control('Overview','Show overview',
                    ()=>this._chooseOverview('overview'),'lp-button lp-mode-button'));
                row.filters={};
                for (const key of PRACTICE_KEYS)
                    row.filters[key]=UI.add(identity,UI.control(key==='all'?'All':PRACTICE[key],key==='all'?'All attempts':PRACTICE[key]+' attempts',
                        ()=>this._chooseOverview(key),'lp-button lp-mode-button'));
                row.compact=UI.add(identity,UI.control('','Next language filter',()=>{
                    const next=(PRACTICE_KEYS.indexOf(this.p('overview-view'))+1)%PRACTICE_KEYS.length;
                    this._chooseOverview(PRACTICE_KEYS[next]);
                },'lp-button lp-mode-button lp-active'));
            }
        }

        this._buildDayPopup();
        this.commandShade = new St.Button({style_class:'lp-command-shade', visible:false,
            accessible_name:'Close commands', reactive:false, can_focus:false});
        this.commandShade.connect('clicked', () => this._closeCommands());
        this.dayLayer.add_child(this.commandShade);
        this.commandPalette = new CommandPalette(() => this._closeCommands());
        this.dayLayer.add_child(this.commandPalette.actor);
        this.frame.connect('allocation-changed', () => this._positionCommands());

        this.noticeLabel = label('','lp-notice');
        wrap(this.noticeLabel);
        this.root.add_actor(this.noticeLabel);
        this.noticeLabel.hide();

        const resizeEnabled = Boolean(this.p('allow-desktop-resize'));
        this.rightGrip = new St.Widget({
            style_class:'lp-resize-right',reactive:resizeEnabled,visible:resizeEnabled,
            x_expand:true,y_expand:true,x_align:Clutter.ActorAlign.END,y_align:Clutter.ActorAlign.FILL
        });
        this.bottomGrip = new St.Widget({
            style_class:'lp-resize-bottom',reactive:resizeEnabled,visible:resizeEnabled,
            x_expand:true,y_expand:true,x_align:Clutter.ActorAlign.FILL,y_align:Clutter.ActorAlign.END
        });
        this.cornerGrip = new St.Widget({
            style_class:'lp-resize-corner',reactive:resizeEnabled,visible:resizeEnabled,
            x_expand:true,y_expand:true,x_align:Clutter.ActorAlign.END,y_align:Clutter.ActorAlign.END
        });
        this.frame.add_child(this.rightGrip);
        this.frame.add_child(this.bottomGrip);
        this.frame.add_child(this.cornerGrip);
        this._bindResizeHandles();

        this.tip = label('','lp-tooltip');
        Main.uiGroup.add_actor(this.tip);
        this.tip.hide();
        this.setContent(this.frame);
        this._updateFrameClasses();
    }

    _clearHostDecoration() {
        if (this.content) {
            this.content.change_style_pseudo_class?.('highlight', false);
            setStyle(this.content, 'background-color:transparent; border:0px solid transparent; box-shadow:none; padding:0px;');
        }
        if (this.actor) {
            this.actor.change_style_pseudo_class?.('highlight', false);
            setStyle(this.actor, 'background-color:transparent; border:0px solid transparent; box-shadow:none;');
        }
        if (this.frame) {
            setStyle(this.frame, 'background-color:transparent; border:0px solid transparent; box-shadow:none;');
        }
    }

    _updateDecoration() {
        if (typeof super._updateDecoration === 'function') super._updateDecoration();
        this._clearHostDecoration();
    }

    highlight(_highlight) {
        // Cinnamon's Settings window calls highlight(true), which desktop themes such as
        // Space-transparency render as a bright red box under .desklet:highlight.
        this._clearHostDecoration();
    }

    _updateHeaderVisibility() {
        if (!this.header) return;
        if (this.focusStage?.visible) {this.header.hide();return;}
        const show = !this.p('auto-hide-header') || Boolean(this.commandPalette?.actor?.visible || this.frameHovered || this.selected || this.tasksInputFocused || this.schedulePopupMode || this.scheduleEventDetail);
        if (typeof this.header.set_opacity === 'function') this.header.set_opacity(show ? 255 : 0);
        this.header.reactive = show;
    }

    _updateFrameClasses() {
        if (!this.frame) return;
        this._clearHostDecoration();
        this._updateHeaderVisibility();
        const theme = Themes.getTheme(this.p('theme'));
        const light = Boolean(theme.light);
        const resizeEnabled = Boolean(this.p('allow-desktop-resize'));
        const frameClasses = ['lp-frame', 'lp-frame-' + theme.id];
        if (light) frameClasses.push('lp-light-frame');
        setStyleClass(this.frame, frameClasses.join(' '));
        for (const grip of [this.rightGrip, this.bottomGrip, this.cornerGrip]) {
            if (!grip) continue;
            grip.visible = resizeEnabled;
            grip.reactive = resizeEnabled;
        }
        if (!resizeEnabled && !this.resizing && this._customCursor !== null && this._customCursor !== undefined) {
            this._setCursor(null);
        }
        if (this.cornerGrip) {
            const cornerClasses = ['lp-resize-corner'];
            if (resizeEnabled && this.resizing) cornerClasses.push(light ? 'lp-resizing-light' : 'lp-resizing-dark');
            setStyleClass(this.cornerGrip, cornerClasses.join(' '));
        }
        if (this.rightGrip) {
            setStyleClass(this.rightGrip, resizeEnabled && this.resizing ? ('lp-resize-right ' + (light ? 'lp-resizing-light' : 'lp-resizing-dark')) : 'lp-resize-right');
        }
        if (this.bottomGrip) {
            setStyleClass(this.bottomGrip, resizeEnabled && this.resizing ? ('lp-resize-bottom ' + (light ? 'lp-resizing-light' : 'lp-resizing-dark')) : 'lp-resize-bottom');
        }
    }

    _mountPanel(panel,parent) {
        const previous=panel.get_parent();
        if (previous===parent) return;
        previous?.remove_child(panel);
        panel.set_position(0,0);
        panel.set_size(-1,-1);
        parent.add_child(panel);
    }

    _buildDayPopup() {
        // The floating panel follows the desklet's stacking/visibility without contributing to its size.
        this.dayLayer = new St.Widget({layout_manager:new Clutter.FixedLayout(),x_expand:true,y_expand:true,
            min_width:0,natural_width:0,min_height:0,natural_height:0,clip_to_allocation:true});
        this.frame.add_child(this.dayLayer);
        this.detailBox = new St.BoxLayout({vertical:true,reactive:true,can_focus:true,
            style_class:'lp-day-popup',visible:false});
        this.dayLayer.add_child(this.detailBox);
        this.detailBox.hide();
        const header = new St.BoxLayout({style_class:'lp-section-head'});
        this.detailTitle = label('','lp-heading');
        header.add(this.detailTitle,{expand:true,x_fill:false,x_align:St.Align.START});
        this.closeDayButton=button('Close day',() => this._closeDetails(),'window-close-symbolic','lp-button lp-action');
        header.add_actor(this.closeDayButton);
        this.detailHeader=header;
        this.detailBox.add_actor(header);
        this.detailScroll = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
            vscrollbar_policy:Gtk.PolicyType.AUTOMATIC,overlay_scrollbars:false});
        this.detailContent = new St.BoxLayout({vertical:true,style_class:'lp-day-content'});
        // Day totals are available immediately. Records arrive asynchronously
        // and should not replace the summary, links or the user's focus.
        const section=()=>UI.add(this.detailContent,new St.BoxLayout({vertical:true,style_class:'lp-day-section'}));
        this.detailProgress=UI.add(this.detailContent,new St.BoxLayout({vertical:true,style_class:'lp-facts'}));
        this.detailTotals=section();
        this.detailRecords=section();
        this.detailAgenda=section();
        this.detailError=UI.add(this.detailContent,label('','lp-muted'));
        wrap(this.detailError);
        this.detailScroll.add_actor(this.detailContent);
        this.detailBox.add(this.detailScroll,{expand:true,x_fill:true,y_fill:true});
        this.detailActions = new St.BoxLayout({style_class:'lp-day-actions'});
        this.noteButton = button('Open daily note',() => this._openDailyNote(),null,'lp-link');
        this.weekButton = button('View this week',() => this._viewWeek(this.selected.day),null,'lp-link');
        this.detailActions.add_actor(this.weekButton);
        this.reviewButton = button('Weekly review',() => this._openStats('review', this.selected?.day),null,'lp-link');
        this.detailActions.add_actor(this.reviewButton);
        this.detailActions.add_actor(this.noteButton);
        this.detailBox.add_actor(this.detailActions);
        this.dayLayer.connect('notify::allocation',() => {
            this._queueDayPosition();
            this._queueSchedulePopupPosition();
            this._queueEventDrawerPosition();
        });
        this.dayScrollSignal = this.scroll.vscroll.adjustment.connect('notify::value',() => this._queueDayPosition());
        this.scheduleBackdrop = new St.Widget({
            reactive:false,visible:false,style_class:'lp-cal-backdrop'
        });
        this.scheduleBackdrop.connect('button-press-event',(_a,ev) => {
            this._closeSchedulePopup();
            return ev.get_button() === 1 ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });
        this.dayLayer.add_child(this.scheduleBackdrop);
        this.schedulePopup = new St.BoxLayout({
            vertical:true,reactive:true,can_focus:true,style_class:'lp-day-popup lp-cal-popup',visible:false
        });
        this.schedulePopup.connect('button-press-event',(_a,ev) =>
            ev.get_button() === 1 ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE);
        this.dayLayer.add_child(this.schedulePopup);
        this.schedulePopup.hide();
        this.eventBackdrop = new St.Widget({
            reactive:false,visible:false,style_class:'lp-cal-backdrop'
        });
        this.eventBackdrop.connect('button-press-event',(_a,ev) => {
            this._closeEventDrawer();
            return ev.get_button() === 1 ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        });
        this.dayLayer.add_child(this.eventBackdrop);
        this.eventDrawer = new St.BoxLayout({
            vertical:true,reactive:true,can_focus:true,style_class:'lp-day-popup lp-cal-drawer',visible:false
        });
        this.eventDrawer.connect('button-press-event',(_a,ev) =>
            ev.get_button() === 1 ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE);
        this.dayLayer.add_child(this.eventDrawer);
        this.eventDrawer.hide();
        this.frame.connect('captured-event', (_actor,event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS) return Clutter.EVENT_PROPAGATE;
            const key = event.get_key_symbol();
            if ((key === Clutter.KEY_k || key === Clutter.KEY_K) &&
                (event.get_state() & Clutter.ModifierType.CONTROL_MASK)) return this._onDayKey(event);
            return Clutter.EVENT_PROPAGATE;
        });
        this.frame.connect('key-press-event',(actor,event) => this._onDayKey(event));
    }

    _commands() {
        const list = [
            ['heatmaps', 'Open Heatmaps', 'activity overview', () => this._setDesktopTab('heatmaps')],
            ['schedule', 'Open Calendar', 'schedule agenda', () => this._setDesktopTab('schedule')],
            ['tasks', 'Open Tasks', 'projects todo', () => this._setDesktopTab('tasks')],
            ['habits', 'Open Habits', 'checklist routines', () => this._setDesktopTab('habits')],
            ['tasks', 'Add task', 'create quick add', () => {
                this._setDesktopTab('tasks');
                this._focusDay(this.tasksView.entry.clutter_text);
            }],
            ['tasks', 'Find tasks', 'search filter project', () => {
                this._setDesktopTab('tasks');
                this.tasksView.openSearch();
            }],
            ['habits', 'Add habit', 'create checklist', () => {
                this.habitsModeOverride='checklist';
                this.habitsView.archivedOpen=false;
                this._openWorkspace('habits',this._workDay());
                this._focusDay(this.habitsView.entry.clutter_text);
            }],
            [null, 'Choose date', 'calendar jump day', () => this._datePicker()],
            [null, 'Go to today', 'date current calendar', () => this._chooseDay(this.today)],
            [null, 'Open Weekly Review', 'week reflection', () => this._openStats('review', this.selected?.day || this._workDay())],
            ['today', 'Open Today', 'daily planner agenda', ()=>this._openPlanner('today')],
            ['schedule', 'Plan time', 'time blocking calendar', ()=>this._openPlanner('plan')],
            ['today', 'Focus session', 'pomodoro timer stopwatch', ()=>this._openPlanner('focus')],
            ['habits', 'Smart Habits', 'automatic rules', ()=>this._openPlanner('rules')],
            ['today', 'Long-term goals', 'week quarter year', ()=>this._openPlanner('goals')],
            ['today', 'Smart Insights', 'observations', ()=>this._openPlanner('insights')],
            [null, 'Life Overview', 'all statistics year records', () => this._openStats('life')],
            [null, 'Open Statistics', 'charts analytics', () => this._openStats()],
            [null, 'Sync all sources', 'refresh reload', () => this.refreshAll()],
            [null, 'Open sync diagnostics', 'source health error', () => this.openDiagnostics()],
            [null, 'Open settings', 'preferences', () => this.configureDesklet()],
        ];
        if (this.selected) list.unshift([null, 'Open selected day in Weekly Review', 'inspect selected date',
            () => this._openStats('review', this.selected.day)]);
        const visible = this._visibleTabs();
        return list.filter(([tab]) => !tab || visible.includes(tab))
            .map(([, label, keywords, run]) => ({label, keywords, run}));
    }

    _positionCommands() {
        if (!this.commandPalette?.actor.visible) return;
        const available = this.frame.get_width();
        const panel = this.commandPalette.actor;
        const width = Math.max(1, Math.min(480 * (global.ui_scale || 1), available - 24));
        this.commandShade.set_size(available, this.frame.get_height());
        panel.set_width(width);
        this.commandPalette.scroll.set_style('max-height:' + Math.max(74, Math.min(300, Math.floor(this.frame.get_height() / (global.ui_scale || 1)) - 72)) + 'px;');
        panel.set_position(Math.round((available - width) / 2), 14);
    }

    _openCommands() {
        if (!this.commandPalette || this.commandPalette.actor.visible) return;
        this.commandFocus = global.stage?.get_key_focus?.() || this.commandsButton;
        this.tip?.hide();
        this.commandShade.show();
        this.commandShade.reactive = true;
        this._focusDay(this.commandPalette.open(this._commands()));
        this._positionCommands();
        this._updateHeaderVisibility();
    }

    _closeCommands(restoreFocus = true) {
        if (!this.commandPalette?.actor.visible) return;
        this.commandPalette.actor.hide();
        this.commandShade.hide();
        this.commandShade.reactive = false;
        const focus = this.commandFocus;
        this.commandFocus = null;
        if (restoreFocus && focus && this.frame.contains(focus)) focus.grab_key_focus();
        this._releaseDayFocus();
        this._updateHeaderVisibility();
    }

    _onDayKey(event) {
        const symbol = event.get_key_symbol();
        if ((symbol === Clutter.KEY_k || symbol === Clutter.KEY_K) &&
            (event.get_state?.() & Clutter.ModifierType.CONTROL_MASK)) {
            if (this.commandPalette?.actor.visible) this._closeCommands();
            else this._openCommands();
            return Clutter.EVENT_STOP;
        }
        if (symbol !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
        if (this.commandPalette?.actor.visible) {
            this._closeCommands();
            return Clutter.EVENT_STOP;
        }
        if (this.scheduleEventDetail || (this.eventDrawer?.visible && !this.eventDrawerClosing)) {
            this._closeEventDrawer();
            return Clutter.EVENT_STOP;
        }
        if (this.schedulePopupMode && this.schedulePopup?.visible) {
            this._closeSchedulePopup();
            return Clutter.EVENT_STOP;
        }
        if (this.focusStage?.visible) { this._miniFocus(); return Clutter.EVENT_STOP; }
        if (this.planner?.actor.visible && this.planner.cancel()) return Clutter.EVENT_STOP;
        if (this._activeTab()==='habits' && this.habitsView?.closeDetail?.()) return Clutter.EVENT_STOP;
        if (this._activeTab()==='tasks' && this.tasksView?.closeDetail?.()) return Clutter.EVENT_STOP;
        if (this._activeTab()==='heatmaps' && this.crossPin && !this.selected) {
            this.crossPin=null;
            this._syncDayMarks();
            return Clutter.EVENT_STOP;
        }
        if (this.selected) {
            this._closeDetails();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _focusDay(actor) {
        actor.grab_key_focus();
        if (Cinnamon?.StageInputMode && global.stage_input_mode === Cinnamon.StageInputMode.NORMAL) {
            // Give the desktop keyboard focus for Escape without grabbing the pointer.
            global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
            this.dayFocusMode = true;
        }
    }

    _releaseDayFocus() {
        if (!this.dayFocusMode) return;
        this.dayFocusMode = false;
        const focus = global.stage.get_key_focus();
        if (global.stage_input_mode === Cinnamon.StageInputMode.FOCUSED && (!focus || this.frame.contains(focus)))
            global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
    }

    _queueDayPosition() {
        if (this.dead || !this.selected || !this.detailBox.visible || this.dayPlacement) return;
        // Layout can still be invalid during a click, especially after switching
        // workspaces. Place the panel after allocation and before the first paint.
        this.dayPlacement=global.stage.connect('before-paint',()=>{
            global.stage.disconnect(this.dayPlacement);
            this.dayPlacement=0;
            this._positionDayPopup();
        });
        global.stage.queue_redraw();
    }

    _positionDayPopup() {
        if (!this.selected || !this.detailBox.visible) return;
        const chart = this.rows[this.selected.src].chart;
        const rect = Calendar.dayBounds(chart.grid,this.selected.day);
        if (!rect || !chart.actor.has_allocation() || !this.dayLayer.has_allocation()) return;
        const bounds = this._overlayBounds();
        if (!bounds) return;
        const {left, top, visibleW, visibleH, ui} = bounds;
        const gap = Math.ceil(6*ui);
        const wide = visibleW >= 815*ui;
        const [ax,ay] = chart.actor.get_transformed_position();
        const [aw,ah] = chart.actor.get_transformed_size();
        const [x,y,w,h] = rect;
        const sx = aw / chart.grid.width, sy = ah / chart.grid.height;
        const [ok,lx,ly] = this.dayLayer.transform_stage_point(ax+x*sx,ay+y*sy);
        if (!ok) return;
        const cellX=lx-left, cellY=ly-top;
        // If there is no room for a readable panel beside a cell, cap its
        // height so it can sit above or below the selected date.
        const beside=Math.floor(Math.max(cellX,visibleW-cellX-w*sx)-2*gap);
        const stacked=!wide && beside<260*ui;
        const width = wide ? UI.sidebarWidth(visibleW,ui)
            : Math.max(1,Math.min(Math.round(355*ui),stacked?visibleW-gap*2:beside));
        this.detailBox.set_width(width);
        // Constrain the viewport directly. Changing CSS here after mapping
        // would invalidate the styles of every link and label in the panel.
        const innerW = this.detailBox.get_theme_node().adjust_for_width(width);
        const chrome = this.detailHeader.get_preferred_height(innerW)[1] +
            (this.detailActions.visible ? this.detailActions.get_preferred_height(innerW)[1] : 0) + 32*ui;
        const room=stacked ? Math.max(cellY,visibleH-cellY-h*sy) : visibleH;
        const maxScroll = Math.max(24*ui,Math.floor(room-2*gap-chrome));
        const natural = this.detailContent.get_preferred_height(innerW)[1];
        this.detailScroll.set_height(natural>maxScroll ? maxScroll : -1);
        const height = wide ? 0 : this.detailBox.get_preferred_height(width)[1];
        // A floating inspector never participates in the grid allocation.
        // On wide desktops place it against the edge opposite the selected cell.
        const [px,py] = wide
            ? [cellX+w*sx/2 < visibleW/2 ? visibleW-width-gap : gap,gap]
            : popupPosition([cellX,cellY,w*sx,h*sy],width,height,visibleW,visibleH,gap);
        this.detailBox.set_position(Math.round(left+px),Math.round(top+py));
    }

    _closeCalendarPanels(immediate=false) {
        this._closeSchedulePopup();
        this._closeEventDrawer(immediate);
    }

    _overlayBounds() {
        const [frameW, frameH] = this.dayLayer.get_size();
        if (frameW <= 0 || frameH <= 0) return null;
        const ui = global.ui_scale || 1;
        let left = 0, top = 0, right = frameW, bottom = frameH;
        const monitor = Main.layoutManager?.findMonitorForActor?.(this.frame) || Main.layoutManager?.primaryMonitor;
        if (monitor) {
            const bounds = this._workBounds(monitor, ui);
            const [ok1, x1, y1] = this.dayLayer.transform_stage_point(bounds.workX, bounds.workY);
            const [ok2, x2, y2] = this.dayLayer.transform_stage_point(bounds.workX + bounds.workW, bounds.workY + bounds.workH);
            if (ok1 && ok2) {
                left = Math.max(left, x1); top = Math.max(top, y1);
                right = Math.min(right, x2); bottom = Math.min(bottom, y2);
            }
        }
        if (this.header?.has_allocation?.()) {
            const [hx, hy] = this.header.get_transformed_position();
            const [, hh] = this.header.get_transformed_size();
            const [ok,, headerEnd] = this.dayLayer.transform_stage_point(hx, hy + hh);
            if (ok && bottom - headerEnd >= 120 * ui) top = Math.max(top, headerEnd + Math.ceil(4 * ui));
        }
        const visibleW = right - left, visibleH = bottom - top;
        if (visibleW <= 0 || visibleH <= 0) return null;
        return {frameW, frameH, left, top, right, bottom, visibleW, visibleH, ui};
    }

    _closeSchedulePopup() {
        const prevBtn = this.schedulePopupMode === 'calendars' ? this.calendarsButton : this.dateButton;
        if (!this.scheduleEventDetail) this._releaseDayFocus();
        const focus = global.stage?.get_key_focus?.();
        if (focus && this.schedulePopup?.contains?.(focus) && prevBtn?.grab_key_focus) prevBtn.grab_key_focus();
        this.schedulePopupMode = null;
        this.schedulePopup?.hide();
        if (this.scheduleBackdrop) {
            this.scheduleBackdrop.visible = false;
            this.scheduleBackdrop.reactive = false;
        }
        this._updateHeaderVisibility();
    }

    _closeEventDrawer(immediate=false) {
        const hadDetail = Boolean(this.scheduleEventDetail);
        this.scheduleEventDetail = null;
        this.schedulePopupAnchor = null;
        this._releaseDayFocus();
        if (this.eventBackdrop) {
            this.eventBackdrop.visible = false;
            this.eventBackdrop.reactive = false;
        }
        const ticket = this.eventDrawerTicket = (this.eventDrawerTicket || 0) + 1;
        this.eventDrawerClosing = false;
        if (this.eventDrawer) {
            this.eventDrawer.remove_all_transitions?.();
            if (!this.eventDocked && !immediate && this.eventDrawer.visible && this.p('animations') !== false && typeof this.eventDrawer.ease === 'function') {
                this.eventDrawerClosing = true;
                const slideW = Math.max(240, this.eventDrawer.width || Math.round(370 * (global.ui_scale || 1)));
                this.eventDrawer.ease({
                    translation_x: slideW,
                    opacity: 0,
                    duration: 160,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: () => {
                        if (!this.dead && this.eventDrawerTicket === ticket && !this.scheduleEventDetail) {
                            this.eventDrawerClosing = false;
                            this.eventDrawer.hide();
                            this.eventDrawer.translation_x = 0;
                            this.eventDrawer.opacity = 255;
                        }
                    }
                });
            } else {
                this.eventDrawer.translation_x = 0;
                this.eventDrawer.opacity = 255;
                this.eventDrawer.hide();
            }
        }
        this._updateHeaderVisibility();
        if (hadDetail && !this.dead && this._activeTab() === 'schedule') this._render();
    }

    _toggleCalendarsPopover() {
        this.tip?.hide();
        if (this.schedulePopupMode === 'calendars' && this.schedulePopup?.visible) {
            this._closeSchedulePopup();
            return;
        }
        this._closeEventDrawer(true);
        this.schedulePopupMode = 'calendars';
        this._renderSchedulePopup(true);
    }

    _openScheduleEvent(ev, stageRect, _date) {
        if (!ev) return;
        this._rememberDay(_date || ev.startDate);
        this._expandInspector('schedule');
        if (ev.block) { this._openPlanner('plan',ev.block.kind,ev.block.target,ev.block); return; }
        if (ev.habitId) { this._inspectHabit(ev.habitId,_date || ev.startDate); return; }
        this.tip?.hide();
        if (this.schedulePopupMode) this._closeSchedulePopup();
        const sameEvent = this.scheduleEventDetail &&
            Schedule.eventKey(this.scheduleEventDetail) === Schedule.eventKey(ev) &&
            this.eventDrawer?.visible && !this.eventDrawerClosing;
        if (sameEvent) {
            this._closeEventDrawer();
            return;
        }
        const wasClosed = !this.eventDrawer?.visible || Boolean(this.eventDrawerClosing);
        this.scheduleEventDetail = ev;
        this.schedulePopupAnchor = Array.isArray(stageRect) ? stageRect : null;
        if (this._activeTab() === 'schedule') this._render();
        this._renderEventDrawer(wasClosed);
    }

    _queueSchedulePopupPosition() {
        if (!this.dead && this.schedulePopupMode && this.schedulePopup?.visible && this.timers && !this.timers.has('sched-pop-pos')) {
            this._timer('sched-pop-pos', 45, () => this._positionSchedulePopup());
        }
    }

    _queueEventDrawerPosition() {
        if (!this.dead && this.scheduleEventDetail && this.eventDrawer?.visible && this.timers && !this.timers.has('ev-drawer-pos')) {
            this._timer('ev-drawer-pos', 45, () => this._positionEventDrawer());
        }
    }

    _applySchedulePanelTheme(actor) {
        const theme = Themes.getTheme(this.p('theme'));
        const light = Boolean(theme.light);
        const cls = [actor === this.eventDrawer ? 'lp-day-popup lp-cal-drawer' : 'lp-day-popup lp-cal-popup', 'lp-popup-' + theme.id];
        if (light) cls.push('lp-light');
        if (theme.binaryOnly) cls.push('lp-bw');
        if (theme.maxRadius === 0) cls.push('lp-sharp');
        setStyleClass(actor, cls.join(' '));
        const fontCss = theme.fontFamily ? ' font-family:' + theme.fontFamily + ';' : '';
        setStyle(actor, 'font-size:' + Math.max(9, Math.round(this.p('font-size') * this.p('scale') / 100)) + 'px;' + fontCss);
    }

    _renderSchedulePopup(opening = false) {
        if (!this.schedulePopup || this.schedulePopupMode !== 'calendars') return;
        this._applySchedulePanelTheme(this.schedulePopup);

        const ui = global.ui_scale || 1;
        const frameH = this.dayLayer?.has_allocation?.() ? this.dayLayer.get_size()[1] : (this.lastRenderHeight || 480);
        const availCss = Math.max(120, Math.floor(frameH / ui) - 135);

        const sch = this._scheduleData(this.today || this._today());
        const hiddenSet = Schedule.parseHiddenCalendars(this.p('gcal-hidden-calendars') || '');
        const sync = sch.sync || {};
        Schedule.buildCalendarsPopoverContent(this.schedulePopup, {
            calendars: sch.calendars || [],
            hiddenSet,
            syncNote: sync.note || `${(sch.events || []).length} events`,
            syncStatus: sync.status || 'pending',
            isDemo: Boolean(this.p('demo')),
            maxListHeightCss: Math.min(280, availCss),
            onToggleCalendar: cal => this._toggleHiddenCalendar(cal),
            onShowAll: () => this._showAllCalendars(),
            onSync: () => {
                this._refresh('gcal');
                this._closeSchedulePopup();
            },
            onClose: () => this._closeSchedulePopup()
        });

        if (this.scheduleBackdrop) {
            this.scheduleBackdrop.visible = true;
            this.scheduleBackdrop.reactive = true;
        }
        this.schedulePopup.show();
        this._updateHeaderVisibility();
        this._positionSchedulePopup();
        this._queueSchedulePopupPosition();
        if (opening) {
            this._focusDay(this.schedulePopup);
            if (this.p('animations') && typeof this.schedulePopup.ease === 'function') {
                this.schedulePopup.opacity = 180;
                this.schedulePopup.ease({opacity: 255, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
    }

    _positionSchedulePopup() {
        if (!this.schedulePopupMode || !this.schedulePopup?.visible || !this.dayLayer?.has_allocation?.()) return;
        const box = this._overlayBounds();
        if (!box) return;
        if (this.scheduleBackdrop) {
            this.scheduleBackdrop.set_position(0, 0);
            this.scheduleBackdrop.set_size(box.frameW, box.frameH);
        }
        const gap = Math.ceil(6 * box.ui);
        const width = Math.max(180, Math.min(Math.round(295 * box.ui), box.visibleW - gap * 2));
        this.schedulePopup.set_width(width);
        const height = this.schedulePopup.get_preferred_height(width)[1];
        let px = box.visibleW - width - gap;
        let py = gap;
        const anchor=this.schedulePopupMode==='date'?this.dateButton:this.calendarsButton;
        if (anchor?.has_allocation?.()) {
            const [bx, by] = anchor.get_transformed_position();
            const [bw, bh] = anchor.get_transformed_size();
            const [ok, lx, ly] = this.dayLayer.transform_stage_point(bx, by + bh);
            if (ok) {
                px = Math.max(gap, Math.min((lx - box.left) + bw - width, box.visibleW - width - gap));
                py = Math.max(gap, Math.min(ly - box.top + Math.ceil(4 * box.ui), box.visibleH - height - gap));
            }
        }
        this.schedulePopup.set_position(Math.round(box.left + px), Math.round(box.top + py));
    }

    _renderEventDrawer(opening = false) {
        if (!this.eventDrawer || !this.scheduleEventDetail) return;
        this.eventDrawerTicket = (this.eventDrawerTicket || 0) + 1;
        this.eventDrawerClosing = false;
        this.eventDrawer.remove_all_transitions?.();
        this._applySchedulePanelTheme(this.eventDrawer);

        const ui = global.ui_scale || 1;
        const frameH = this.dayLayer?.has_allocation?.() ? this.dayLayer.get_size()[1] : (this.lastRenderHeight || 480);
        const docked=this.eventDocked;
        const availCss = Math.max(120, Math.floor((docked?this.scheduleView.canvasH:frameH)/ui) - 185);
        if (docked) {
            setStyleClass(this.eventDrawer,'lp-cal-inspector lp-side-body');
            this.scheduleView.inspector.hide();
        }
        Schedule.buildEventDetailContent(this.eventDrawer, this.scheduleEventDetail, {
            maxBodyHeightCss: availCss,
            onOpenUrl: url => {
                if (!Schedule.openSafeUrl(url)) this._notice('Could not open the link.');
            },
            onTask:id=>this._inspectTask(id,this._workDay()),
            onClose: () => this._closeEventDrawer()
        });

        if (this.eventBackdrop) {
            this.eventBackdrop.visible = !docked;
            this.eventBackdrop.reactive = !docked;
        }
        this.eventDrawer.show();
        this._updateHeaderVisibility();
        if (docked) {
            this.eventDrawer.translation_x=0;
            this.eventDrawer.opacity=255;
            if (opening) this._focusDay(this.eventDrawer);
            return;
        }
        const drawerW = this._positionEventDrawer();
        this._queueEventDrawerPosition();
        if (opening) {
            this._focusDay(this.eventDrawer);
            const slideW = drawerW || Math.round(370 * ui);
            if (this.p('animations') !== false && typeof this.eventDrawer.ease === 'function') {
                this.eventDrawer.translation_x = slideW;
                this.eventDrawer.opacity = 60;
                this.eventDrawer.ease({
                    translation_x: 0,
                    opacity: 255,
                    duration: 220,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD
                });
            } else {
                this.eventDrawer.translation_x = 0;
                this.eventDrawer.opacity = 255;
            }
        }
    }

    _positionEventDrawer() {
        if (this.eventDocked || !this.scheduleEventDetail || !this.eventDrawer?.visible || !this.dayLayer?.has_allocation?.()) return 0;
        const box = this._overlayBounds();
        if (!box) return 0;
        if (this.eventBackdrop) {
            this.eventBackdrop.set_position(0, 0);
            this.eventBackdrop.set_size(box.frameW, box.frameH);
        }
        const drawerW = Math.max(240, Math.min(Math.round(375 * box.ui), box.visibleW - Math.ceil(16 * box.ui)));
        const drawerH = Math.max(160, Math.round(box.visibleH - Math.ceil(4 * box.ui)));
        this.eventDrawer.set_size(drawerW, drawerH);
        this.eventDrawer.set_position(Math.round(box.right - drawerW), Math.round(box.top));
        return drawerW;
    }

    _cursorFor(axis) {
        if (!Cinnamon?.Cursor) return null;
        if (axis === 'x') return Cinnamon.Cursor.RESIZE_RIGHT;
        if (axis === 'y') return Cinnamon.Cursor.RESIZE_BOTTOM;
        return Cinnamon.Cursor.RESIZE_BOTTOM_RIGHT;
    }

    _setCursor(cursor) {
        this._customCursor = (cursor !== null && cursor !== undefined) ? cursor : null;
        if (!Cinnamon) return;
        try {
            if (this._customCursor !== null && typeof global.set_cursor === 'function')
                global.set_cursor(this._customCursor);
            else if (typeof global.unset_cursor === 'function')
                global.unset_cursor();
        } catch (e) {}
    }

    _bindResizeHandles() {
        this.gripSignals = [];
        const listen = (actor, sig, fn) => {
            const id = actor.connect(sig, fn);
            this.gripSignals.push([actor, id]);
        };
        listen(this.frame,'enter-event',() => {
            this.frameHovered = true;
            if (this.p('auto-hide-header')) this._updateHeaderVisibility();
            return Clutter.EVENT_PROPAGATE;
        });
        listen(this.frame,'leave-event',() => {
            this.frameHovered = false;
            if (this.p('auto-hide-header')) this._updateHeaderVisibility();
            return Clutter.EVENT_PROPAGATE;
        });
        const bindGrip = (grip, axis) => {
            const cursor = this._cursorFor(axis);
            listen(grip,'enter-event',() => {
                if (!this.dead && !this.resizing && this.p('allow-desktop-resize') && !global.settings?.get_boolean?.('lock-desklets'))
                    this._setCursor(cursor);
                return Clutter.EVENT_PROPAGATE;
            });
            listen(grip,'leave-event',() => {
                if (!this.resizing && this._customCursor !== null && this._customCursor !== undefined)
                    this._setCursor(null);
                return Clutter.EVENT_PROPAGATE;
            });
            listen(grip,'button-press-event',(actor, event) => this._startResize(grip,axis,cursor,event));
        };
        bindGrip(this.rightGrip,'x');
        bindGrip(this.bottomGrip,'y');
        bindGrip(this.cornerGrip,'xy');
    }

    _startResize(grip, axis, cursor, event) {
        if (this.dead || !this.p('allow-desktop-resize') || event.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        if (global.settings?.get_boolean?.('lock-desklets')) return Clutter.EVENT_PROPAGATE;
        if (typeof event.get_click_count === 'function' && event.get_click_count() >= 2) {
            this.resetSize();
            return Clutter.EVENT_STOP;
        }
        this._endResize(false);
        this.tip?.hide();
        let modal = false;
        if (typeof Main.pushModal === 'function') {
            let modalDenied = false;
            try {
                modal = Boolean(Main.pushModal(grip, event.get_time?.()));
                if (!modal) modalDenied = true;
            } catch (e) { modal = false; }
            if (modalDenied) return Clutter.EVENT_PROPAGATE;
        }
        const [startX,startY] = event.get_coords();
        let [startW,startH] = this.root.get_size();
        if (!(startW > 0)) startW = this.lastRenderWidth || 640;
        if (!(startH > 0)) startH = this.lastRenderHeight || 420;
        const prevInhibit = this._draggable ? Boolean(this._draggable.inhibit) : false;
        if (this._draggable) this._draggable.inhibit = true;

        const device = event.get_device?.();
        if (device && typeof device.grab === 'function') {
            try { device.grab(grip); } catch (e) {}
        }
        const eventId = grip.connect('event',(actor, ev) => this._onResizeEvent(ev));
        this.resizing = {
            grip,axis,startX,startY,startW,startH,
            width:axis.includes('x') ? Math.round(startW) : (this.p('custom-width') || 0),
            height:axis.includes('y') ? Math.round(startH) : (this.p('custom-height') || 0),
            moved:false,prevInhibit,modal,device,eventId
        };
        this._setCursor(cursor);
        this._updateFrameClasses();
        return Clutter.EVENT_STOP;
    }

    _onResizeEvent(event) {
        if (!this.resizing || this.dead) return Clutter.EVENT_PROPAGATE;
        if (!this.p('allow-desktop-resize') || global.settings?.get_boolean?.('lock-desklets')) {
            this._endResize(false);
            return Clutter.EVENT_PROPAGATE;
        }
        const type = event.type();
        if (type === Clutter.EventType.MOTION) {
            const btnMask = Clutter.ModifierType?.BUTTON1_MASK || 256;
            if (typeof event.get_state === 'function' && (event.get_state() & btnMask) === 0) {
                this._endResize(Boolean(this.resizing.moved));
                return Clutter.EVENT_PROPAGATE;
            }
            const [x,y] = event.get_coords();
            const dx = x - this.resizing.startX;
            const dy = y - this.resizing.startY;
            if (!this.resizing.moved && Math.hypot(dx,dy) < 2) return Clutter.EVENT_STOP;
            this.resizing.moved = true;
            const ui = global.ui_scale || 1;
            const monitor = Main.layoutManager?.findMonitorForActor?.(this.actor) || Main.layoutManager?.primaryMonitor;
            const bounds = this._workBounds(monitor,ui);
            const maxW = this.p('fit-screen') ? bounds.maxWidth : Math.max(bounds.maxWidth,(monitor?.width || 1920) - Math.ceil(12*ui));
            const maxH = this.p('fit-screen') ? bounds.maxHeight : Math.max(bounds.maxHeight,(monitor?.height || 1080) - Math.ceil(12*ui));
            if (this.resizing.axis.includes('x')) {
                this.resizing.width = Math.round(Math.max(Math.ceil(260*ui),Math.min(maxW,this.resizing.startW + dx)));
            }
            if (this.resizing.axis.includes('y')) {
                this.resizing.height = Math.round(Math.max(Math.ceil(190*ui),Math.min(maxH,this.resizing.startH + dy)));
            }
            this.liveResize = {width:this.resizing.width,height:this.resizing.height};
            if (!this.timers.has('resize-frame')) {
                this._timer('resize-frame',16,() => {
                    if (this.liveResize) this._render();
                });
            }
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.BUTTON_PRESS && event.get_button?.() !== 1) {
            this._endResize(false);
            return Clutter.EVENT_PROPAGATE;
        }
        if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._endResize(true);
            return Clutter.EVENT_STOP;
        }
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol?.() === Clutter.KEY_Escape) {
            this._endResize(false);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_STOP;
    }

    _endResize(commit=false) {
        if (!this.resizing) return;
        const state = this.resizing;
        this.resizing = null;
        this.liveResize = null;
        if (this.timers.has('resize-frame')) {
            GLib.source_remove(this.timers.get('resize-frame'));
            this.timers.delete('resize-frame');
        }
        if (state.eventId) {
            try { state.grip.disconnect(state.eventId); } catch (e) {}
        }
        if (state.device && typeof state.device.ungrab === 'function') {
            try { state.device.ungrab(); } catch (e) {}
        }
        if (state.modal && typeof Main.popModal === 'function') {
            try { Main.popModal(state.grip); } catch (e) {}
        }
        if (typeof this._syncDragLock === 'function') this._syncDragLock();
        else if (this._draggable) {
            this._draggable.inhibit = global.settings?.get_boolean?.('lock-desklets') ?? state.prevInhibit;
        }
        this._setCursor(null);
        this._updateFrameClasses();
        if (commit && state.moved && !this.dead) {
            this.manualSizeOverride = true;
            const updates = [];
            if (state.axis.includes('x')) updates.push(['custom-width',state.width]);
            if (state.axis.includes('y')) updates.push(['custom-height',state.height]);
            if (typeof this._setSettings === 'function') this._setSettings(updates);
            else for (const [k,v] of updates) this._setSetting(k,v);
            this._render();
            Main.layoutManager?.updateChrome?.();
        } else if (!this.dead) {
            this._render();
        }
    }

    _menuActions() {
        const add = (s, fn) => {
            const item = new PopupMenu.PopupMenuItem(s);
            item.connect('activate',fn);
            this._menu.addMenuItem(item);
        };
        add('Search commands',() => this._openCommands());
        add('Sync all sources',() => this.refreshAll());
        add('Sync Google Calendar',() => this._refresh('gcal'));
        add('Sync Super Productivity tasks',() => this._refresh('sp_tasks'));
        add('Sync selected source',() => this.selected?.src==='languages' ?
            this._notice('Open a results page in Chrome to sync language practice.') : this._refresh(this.selected?.src || 'all'));
        add('Open statistics',() => this._openStats());
        add('Weekly review',() => this._openStats('review', this.selected?.day || this.workspaceDay || (this.calendarRange?.mode === 'week' ? this.calendarRange.start : this.today)));
        add('Fit to screen',() => this.fitToScreen());
        add('Reset automatic size',() => this.resetSize());
        this.lockMenuItem = new PopupMenu.PopupSwitchMenuItem('Lock widget position',Boolean(this.p('lock-position')));
        this.lockMenuItem.connect('toggled',(_item, state) => {
            this._setSetting('lock-position',Boolean(state));
            this._syncDragLock();
        });
        this._menu.addMenuItem(this.lockMenuItem);
        add('Open data folder',() => this._open(this.data));
        add('Open configuration file',() => this._open(this.config));
        add('Sync diagnostics',() => this.openDiagnostics());
    }

    _timer(key, ms, callback, repeat=false) {
        if (this.timers.has(key)) GLib.source_remove(this.timers.get(key));
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT,ms,() => {
            if (!repeat) this.timers.delete(key);
            if (this.dead) return GLib.SOURCE_REMOVE;
            callback();
            return repeat ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
        this.timers.set(key,id);
    }

    on_desklet_added_to_desktop() {
        if (this.added) return;
        this.added = true;
        this._syncSavedPosition();
        this._syncDragLock();
        this._ensureSettingsRegistered();
        this._ensureValidOrder();
        if (!Object.hasOwn(Schedule.SCHEDULE_MODES, this.p('schedule-view'))) {
            this._setSetting('schedule-view', 'month');
        }
        // Cinnamon fades out a reloaded desklet over 500ms (DESKLET_DESTROY_TIME) and calls
        // oldDesklet.settings.finalize() at t=500ms, which unregisters our shared UUID slot.
        // Re-assert registration before and after that 500ms window so D-Bus settings never hang.
        this._timer('reg-250',250,() => this._ensureSettingsRegistered());
        this._timer('reg-600',600,() => this._ensureSettingsRegistered());
        this._timer('reg-1200',1200,() => this._ensureSettingsRegistered());

        const watch = (dir, basename, key, callback) => {
            try {
                const mon = file(dir).monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES,this.cancellable);
                const signal = mon.connect('changed',(m, a, b) => {
                    if (a?.get_basename() === basename || b?.get_basename() === basename)
                        this._timer(key,100,callback);
                });
                this.monitors.push([mon,signal]);
            } catch (e) { /* Periodic polling also covers missing directories at login. */ }
        };
        watch(this.cache,'snapshot.json','data',() => this._checkSnapshot());
        watch(GLib.path_get_dirname(this.config),'config.json','config',() => this._loadConfig());
        if (this.settings?.file) {
            const spPath = this.settings.file.get_path?.();
            if (spPath) {
                watch(GLib.path_get_dirname(spPath),GLib.path_get_basename(spPath),'spices-settings',() => {
                    const now = Date.now();
                    if (now - (this.lastLocalSettingsWrite || 0) > 600 &&
                        now - (this.lastRemoteSettingsSync || 0) > 600) {
                        this._syncSettingsFile();
                    }
                });
            }
        }
        if (this._draggable) {
            this.dragBeginSignal = this._draggable.connect('drag-begin',() => {
                this.tip?.hide();
                this._endResize(false);
            });
            this.dragCancelSignal = this._draggable.connect('drag-cancelled',() => {
                if (this._customCursor !== null && this._customCursor !== undefined) this._setCursor(null);
                this._render();
            });
            this.dragSignal = this._draggable.connect('drag-end',() => {
                if (this.p('fit-screen')) {
                    const m = Main.layoutManager?.findMonitorForActor?.(this.actor);
                    const movedMonitor = m && this._lastMonitorIndex !== undefined && m.index !== this._lastMonitorIndex;
                    if (!this.manualSizeOverride || movedMonitor) {
                        this.manualSizeOverride = false;
                        this.fitToScreen(true);
                        return;
                    }
                }
                this._render();
            });
        }
        this.layoutSignal = Main.layoutManager.connect('monitors-changed',() => {
            this._timer('auto-fit',80,() => {
                if (this.p('fit-screen')) {
                    this.manualSizeOverride = false;
                    this.fitToScreen(true);
                } else {
                    this._render();
                }
            });
        });
        if (global.display?.connect) {
            this.workareaSignal = global.display.connect('workareas-changed',() => {
                this._timer('auto-fit',80,() => {
                    if (this.p('fit-screen')) this._fitToScreenIfNeeded();
                    else this._render();
                });
            });
        }
        if (global.settings?.connect) {
            this.lockDeskletsSignal = global.settings.connect('changed::lock-desklets',() => {
                this._syncDragLock();
                this._timer('sync-drag-lock',0,() => this._syncDragLock());
            });
        }
        this._timer('focus-clock',1000,()=>this._updateClock(),true);
        this._timer('check',5000,() => {
            this._ensureSettingsRegistered();
            this._checkSnapshot();
            this._checkHealth();
            const today = this._today();
            const hhmm = (['today','schedule'].includes(this._activeTab()) && !this.tasksInputFocused && !this.planner?.dragging)
                ? dateAt(new Date().toISOString(), this.snap?.timezone, '%H:%M')
                : null;
            if (this.today !== today || (hhmm && hhmm !== this._lastScheduleMinute)) this._render();
        },true);
        this.manualSizeOverride = false;
        if (this.p('fit-screen')) {
            this.fitToScreen(true);
            this._timer('fit-settle-1',350,() => {
                if (this.p('fit-screen') && !this.manualSizeOverride) this._fitToScreenIfNeeded();
            });
            this._timer('fit-settle-2',1200,() => {
                if (this.p('fit-screen') && !this.manualSizeOverride) this._fitToScreenIfNeeded();
            });
        } else {
            this._render();
        }
        this._loadConfig();
        this._checkHealth();
        this._checkSnapshot();
    }

    _read(name, callback) {
        file(name).load_contents_async(this.cancellable,(f,res) => {
            if (this.dead) return;
            try {
                const [ok,bytes] = f.load_contents_finish(res);
                if (!ok) return;
                callback(JSON.parse(ByteArray.toString(bytes)));
            } catch (err) {
                if (name.endsWith('snapshot.json')) this._notice('Could not read snapshot update.');
            }
        });
    }

    _workspaceChanged(next) {
        const tab = this._activeTab();
        if (JSON.stringify(this.snap?.tasks?.focus)!==JSON.stringify(next.tasks?.focus)) return true;
        if (!this.snap || this.snap.today !== next.today || this.snap.timezone !== next.timezone ||
            this.p('demo')) return true;
        const planning=tab==='today' || (tab==='habits' && this._habitsViewMode()==='rules') ||
            (tab==='schedule' && this._scheduleViewMode()==='plan');
        if (planning && (this.planner?.dragging || this.tasksInputFocused)) return false;
        const shared=this.selected || planning || tab==='schedule' ||
            (this.sidebarButton && !this.collapsed?.[tab] && (tab==='tasks' || tab==='habits'));
        if (shared) {
            const day=tab==='today'?this.today:this._workDay();
            const inputs=s=>{
                const schedule=s.schedule;
                // Calendar freshness is only shown inside the filter popover.
                const filters=this.schedulePopupMode==='calendars';
                const calendars=filters?schedule?.calendars:
                    schedule?.calendars?.map(({lastSynced,...calendar})=>calendar);
                const setup=['needs_configuration','authentication_required'].includes(schedule?.sync?.status);
                return [s.tasks,s.habits,schedule?.events,calendars,schedule?.window,
                    filters?schedule?.sync:tab==='schedule' && setup,planning && s.planner,
                    TRACKED.map(k=>s.sources?.[k]?.days?.[day])];
            };
            if (JSON.stringify(inputs(this.snap))!==JSON.stringify(inputs(next))) return true;
            if (tab!=='heatmaps') return false;
        }
        if (tab === 'tasks' && JSON.stringify(this.snap.habits)!==JSON.stringify(next.habits)) return true;
        if (tab === 'tasks' || tab === 'habits')
            return JSON.stringify(this.snap[tab]) !== JSON.stringify(next[tab]);
        if (tab !== 'heatmaps') return true;
        if (JSON.stringify(this.snap.practice)!==JSON.stringify(next.practice)) return true;
        // Ignore poll timestamps. Keep content, source status and rollover changes visible.
        const visible = snap => SOURCES.map(s => {
            const d = snap.sources[s] || {};
            return [d.days,d.years,d.study_minutes,d.task_counts,d.today,d.status,d.last_error,Boolean(d.last_success)];
        });
        return JSON.stringify(visible(this.snap)) !== JSON.stringify(visible(next));
    }

    _checkSnapshot() {
        const p = path(this.cache,'snapshot.json');
        let tag;
        try {
            tag = file(p).query_info('etag::value',Gio.FileQueryInfoFlags.NONE,null).get_etag();
        } catch (e) { return; }
        if (tag === this.tag) return;
        this.tag = tag;
        this._read(p,obj => {
            if (this.tag !== tag) return;
            if (obj.schema_version !== 1 || !Array.isArray(obj.years) || !SOURCES.every(s =>
                (['super_productivity','activitywatch'].includes(s) && obj.sources?.[s] === undefined) ||
                (obj.sources?.[s]?.days && obj.sources[s].years)) || !/^\d{4}-\d{2}-\d{2}$/.test(obj.today)) {
                this._notice('Unrecognized calendar snapshot.');
                return;
            }
            const changed = this._workspaceChanged(obj);
            this.snap = obj;
            if (!changed) {
                this._syncStateIndicator();
                return;
            }
            this._render();
            if (this.selected && this.p('click-behavior') === 'detail') this._dayDetails();
        });
    }

    _checkHealth() {
        this._read(path(this.cache,'service.json'),state => {
            this.serviceOn = state.running && Number.isInteger(state.pid) &&
                GLib.file_test('/proc/' + state.pid, GLib.FileTest.IS_DIR);
            this._syncStateIndicator();
        });
    }

    _loadConfig() {
        this._read(this.config,cfg => {
            let enabledChanged = false;
            if (Date.now() - (this.lastBackendWrite || 0) >= 2500) {
                this.mirroring = true;
                try {
                    const updates = [];
                    for (const key of BACKEND) {
                        if (!this.edits.has(key) && Object.hasOwn(cfg,key) &&
                            JSON.stringify(this.p(key)) !== JSON.stringify(cfg[key])) {
                            if (key === 'enabled') enabledChanged = true;
                            updates.push([key,cfg[key]]);
                        }
                    }
                    if (updates.length) this._setSettings(updates);
                } finally { this.mirroring = false; }
            }
            if (enabledChanged) {
                if (this.p('enabled') && this.p('fit-screen')) {
                    this.manualSizeOverride = false;
                    this.fitToScreen(true);
                } else {
                    this._render();
                }
            }
        });
    }

    _resetSourceState() {
        // Invalidate pending replies even if Demo is toggled back before they arrive.
        this.demoRevision=(this.demoRevision || 0)+1;
        this.planner?.resetSource();
        this.scheduleView?.resetSource();
        this.lastDay=this.dayContext=null;
        this.inspectHabit=this.inspectTaskId=null;
        this.tasksInputFocused=false;
        this.miniSession=this.focusFace=this.faceKey=null;
        this.focusStage?.set_child(null);
        this.undoAction=null;
        this.undoMessage?.set_text('');
        this.undoBar?.hide();
        const tasks=this.tasksView;
        if (tasks) {
            // Clearing the search entry triggers a refresh. Detach the old snapshot first.
            tasks.lastOpts=null;
            tasks.inspectedTaskId=tasks.linking=null;
            tasks.selectedProject='ALL';
            tasks.composeProjectId='INBOX_PROJECT';
            tasks.expandedGroups.clear();
            tasks.entry.set_text('');
            tasks.search.set_text('');
        }
        if (this.habitsView) {
            this.habitsView.detail=null;
            this.habitsView.entry.set_text('');
        }
        this._endDrillDown();
        this._closeCommands(false);
        this._closeDetails();
        this._closeCalendarPanels(true);
        this._notice('');
        this._stopSyncSpin();
    }

    _changed(key) {
        if (!this.ready || this.dead || this.mirroring) return;
        this.pendingViews?.delete(key);
        this.tooltipSources=null;
        if (TAB_KEYS.includes(key)) return this._tabVisibilityChanged(key);
        if (BACKEND.includes(key)) this.edits.add(key);
        if (CHESS_KEYS.includes(key)) this._timer('chess-config',1100,() => this._saveChess());
        if (SP_KEYS.includes(key)) this._timer('sp-config',900,() => this._saveSp());
        if (key === 'enabled') {
            this._apply([key]);
            if (this.p('enabled') && this.p('fit-screen')) {
                this.manualSizeOverride = false;
                this._timer('render',85,() => this.fitToScreen(true));
                return;
            }
        }
        if (key === 'fit-screen') {
            if (this.p('fit-screen')) {
                this.manualSizeOverride = false;
                this._timer('render',85,() => this.fitToScreen(true));
                return;
            }
        }
        if (key === 'lock-position') {
            this._syncDragLock();
            return;
        }
        if (key === 'allow-desktop-resize') {
            if (!this.p('allow-desktop-resize')) {
                if (this.resizing) this._endResize(false);
                if (this._customCursor !== null && this._customCursor !== undefined) this._setCursor(null);
            }
            this._updateFrameClasses();
            return;
        }
        if (key === 'auto-hide-header') {
            this._updateHeaderVisibility();
            return;
        }
        if (VIEW_MODE_KEYS.has(key)) {
            const enabledModes = this._enabledCalendarModes();
            if (enabledModes.length && !enabledModes.includes(this.p('calendar-mode'))) {
                this._rememberView('calendar-mode', enabledModes[0]);
            }
        }
        if (key === 'custom-width' || key === 'custom-height') {
            this.manualSizeOverride = (this.p('custom-width') > 0 || this.p('custom-height') > 0);
            if (!this.manualSizeOverride && this.p('fit-screen')) {
                this._timer('render',85,() => this.fitToScreen(true));
                return;
            }
        }
        if (key === 'heatmap-order') this._timer('order-normalize',180,() => this._ensureValidOrder());
        if (key === 'display-year') this.calendarDay = null;
        if (key === 'desktop-tab' && this.p('desktop-tab') !== 'heatmaps') this._closeDetails();
        if (key === 'tasks-default-view') this.tasksModeOverride = null;
        if (key === 'habits-default-view') this.habitsModeOverride = null;
        if (key === 'display-year' || key === 'click-behavior') this._closeDetails();
        if (key === 'demo') {
            this._resetSourceState();
            this._render();
            return;
        }
        if (!RENDER_KEYS.has(key)) return;
        if (this.p('fit-screen') && !this.manualSizeOverride && FIT_LAYOUT_KEYS.has(key)) {
            this._timer('render',85,() => this.fitToScreen(true));
            return;
        }
        this._timer('render',85,() => this._render());
    }

    _ctl(args, callback) {
        const demo = this.p('demo'), revision = this.demoRevision;
        return new Promise(resolve => {
            let proc;
            try {
                proc = Gio.Subprocess.new([this.cli,...args], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            } catch (e) {
                this._notice('Lifeprint service files missing. Run scripts/install.sh.');
                resolve(false);
                return;
            }
            this.childrenProc.add(proc);
            proc.communicate_utf8_async(null,this.cancellable,(p,res) => {
                this.childrenProc.delete(p);
                let ok = false;
                try {
                    const [,out,err] = p.communicate_utf8_finish(res);
                    if (this.dead || this.demoRevision !== revision || this.p('demo') !== demo) return;
                    if (!p.get_successful()) {
                        this._notice((err || 'Command failed.').trim().slice(0,250));
                        return;
                    }
                    if (callback) callback(JSON.parse(out));
                    ok = true;
                } catch (e) {
                    if (!this.dead) this._notice('Could not read response from Lifeprint service.');
                } finally { resolve(ok); }
            });
        });
    }

    _syncSettingsFile() {
        if (typeof this.settings?._checkSettings === 'function') {
            try { this.settings._checkSettings(); } catch (e) {}
        }
    }

    _apply(keys, onlyEdited=false, notify=true) {
        this.settingsWrites = this.settingsWrites.then(() => {
            if (this.dead) return false;
            const patch = {};
            for (const k of keys) {
                if (!BACKEND.includes(k)) continue;
                if (!onlyEdited || this.edits.has(k)) {
                    const val = this.p(k);
                    patch[k] = typeof val === 'number' ? Math.round(val) : val;
                }
            }
            if (!Object.keys(patch).length) {
                if (!onlyEdited && notify) this._notice('Settings saved.');
                return true;
            }
            this.lastBackendWrite = Date.now();
            return this._ctl(['config','--patch',JSON.stringify(patch)],() => {
                this.lastBackendWrite = Date.now();
                for (const [key,value] of Object.entries(patch)) if (this.p(key) === value) this.edits.delete(key);
                if (!onlyEdited && notify) this._notice('Settings saved.');
            });
        });
        return this.settingsWrites;
    }

    _saveSection(keys) {
        this._ensureSettingsRegistered();
        this._ensureValidOrder();
        const isDisplaySection = keys.includes('enabled');
        if (isDisplaySection) this._render();
        // Gtk.SpinButton commits typed digits 300ms after focus moves to the Save button;
        // commit once cleanly after that window to avoid duplicate subprocess & file writes.
        this._timer('save-commit',340,() => {
            this._syncSettingsFile();
            const merged = [...new Set([...keys,...this.edits])];
            this._apply(merged,false,true);
            if (isDisplaySection) this._render();
        });
    }

    _saveChess() { return this._apply(CHESS_KEYS,true,false); }
    async _saveSp() {
        const ok = await this._apply(SP_KEYS,true,false);
        if (ok && !this.dead && !this.p('demo')) this._ctl(['task', 'sync'], () => this._checkSnapshot());
        return ok;
    }
    saveSettings() { this._saveSection(['enabled']); }
    setLichessToken() {
        if (this.p('demo')) return this._notice('Turn off Demo to manage your Lichess token.');
        return this._ctl(['config', '--lichess-token-prompt'], result => {
            if (result.saved) this._notice(result.removed ? 'Lichess token removed.' : 'Lichess token saved.');
        });
    }
    setSpToken() {
        return this._ctl(['config', '--sp-token-prompt'], result => {
            if (result.saved) this._notice('Super Productivity token saved.');
        });
    }
    applySources() { this._saveSection(SOURCE_KEYS); }
    applyTiming() { this._saveSection(TIMING); }
    applyLevels() { this._saveSection(LEVELS); }
    openDiagnostics() { this._open(path(this.cache,'diagnostics.json')); }
    _open(p) {
        if (this.p('demo')) { this._notice('Turn off Demo to open your local files.'); return; }
        try { Gio.AppInfo.launch_default_for_uri(file(p).get_uri(),null); }
        catch (e) { this._notice('Could not open file or folder.'); }
    }
    _import(preview) {
        const value = this.p('import-file');
        if (!value) { this._notice('Choose a CSV or JSON file in Settings.'); return; }
        const sourceFile = Gio.File.new_for_commandline_arg(value).get_path();
        if (!sourceFile) { this._notice('Choose a local file.'); return; }
        this._ctl(['import',sourceFile,'--source',this.p('import-source'),...(preview ? ['--preview'] : [])],
            r => this._notice(preview ? 'Preview · ' + quantity(r.inserted,'new record') : 'Imported ' + quantity(r.inserted,'record')));
    }
    previewImport() { this._import(true); }
    applyImport() { this._import(false); }
    refreshAll() { return this._refresh('all'); }
    async _refresh(s) {
        if (this.p('demo')) { this._notice('Turn off Demo to sync your sources.'); return false; }
        if (!this.p('enabled')) { this._notice('Enable Lifeprint to sync.'); return false; }
        this._startSyncSpin();
        const source = s === 'combined' ? 'all' : s;
        if ((source === 'all' || source === 'chess') && !await this._saveChess()) return false;
        if (this.dead || this.p('demo')) return false;
        return this._ctl(['refresh',source],() => {
            if (this.serviceOn === false) this._notice('Sync queued · Check lifeprint.service');
        });
    }

    _startSyncSpin(minMs=900) {
        if (this.dead || !this.refreshIcon || this.p('animations') === false) return;
        const now = GLib.get_monotonic_time();
        this.spinUntil = Math.max(this.spinUntil || 0, now + minMs * 1000);
        this.refreshButton?.add_style_class_name('lp-syncing');
        if (this.timers?.has('sync-spin')) return;
        this.spinLastTick = now;
        this.spinAngle = this.spinAngle || 0;
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => this._tickSyncSpin());
        this.timers?.set('sync-spin', id);
    }

    _tickSyncSpin() {
        if (this.dead || !this.refreshIcon) {
            this.timers?.delete('sync-spin');
            return GLib.SOURCE_REMOVE;
        }
        const t = GLib.get_monotonic_time();
        const dt = Math.min(0.08, Math.max(0.008, (t - (this.spinLastTick || t)) / 1e6));
        this.spinLastTick = t;
        const syncing = !this.p('demo') && Boolean(this.snap &&
            (TRACKED.some(s => this.snap.sources?.[s]?.status === 'syncing') ||
             this.snap.schedule?.sync?.status === 'syncing'));
        const keepGoing = syncing || t < (this.spinUntil || 0);
        const next = (this.spinAngle || 0) + dt * 450;
        if (!keepGoing && next >= 360) {
            this.spinAngle = 0;
            this.refreshIcon.rotation_angle_z = 0;
            this.refreshButton?.remove_style_class_name('lp-syncing');
            this.timers?.delete('sync-spin');
            return GLib.SOURCE_REMOVE;
        }
        this.spinAngle = keepGoing ? (next % 360) : next;
        this.refreshIcon.rotation_angle_z = this.spinAngle % 360;
        this.refreshButton?.add_style_class_name('lp-syncing');
        return GLib.SOURCE_CONTINUE;
    }

    _stopSyncSpin() {
        if (this.timers?.has('sync-spin')) {
            GLib.source_remove(this.timers.get('sync-spin'));
            this.timers.delete('sync-spin');
        }
        this.spinAngle = 0;
        this.spinUntil = 0;
        if (this.refreshIcon) this.refreshIcon.rotation_angle_z = 0;
        this.refreshButton?.remove_style_class_name('lp-syncing');
    }

    _openPlanner(page,kind='',target='',block=null) {
        const tab=page==='plan'?'schedule':page==='rules'?'habits':'today';
        if (!this._canOpenTab(tab)) return;
        this.tip?.hide();
        this._closeCalendarPanels?.(true);
        this._endDrillDown();
        if (page==='plan') {
            if (block) this._rememberDay(block.day);
            else if (this._activeTab()==='today') this._rememberDay(this.today);
            this._rememberView('schedule-view','plan');
        } else if (page==='rules') {
            this.habitsModeOverride='rules';
            this._rememberView('habits-default-view','rules');
        } else {
            this.todayMode=page==='today'?'overview':page;
            if (page==='focus' && !this.p('demo') && this.snap?.tasks?.focus) {
                this.miniSession=null;
                this._render();
                return;
            }
        }
        this.planner?.open(page,kind,target,block);
        if (this._activeTab()===tab) this._render();
        else this._setDesktopTab(tab);
    }

    async _plannerAction(body,after) {
        if (this.p('demo')) { this._notice('Demo is read-only. Turn off Demo to save changes.'); return; }
        if (this.plannerBusy) return;
        this.plannerBusy=true;
        const ok=await this._ctl(['planner',JSON.stringify(body)]);
        this.plannerBusy=false;
        if (this.dead || !ok) return;
        after?.();
        this._checkSnapshot();
        // The file monitor can have delivered the new snapshot before the CLI exits.
        this._render();
    }

    _miniFocus() {
        this.miniSession=this.snap?.tasks?.focus?.id;
        if (this.todayMode==='focus') this.todayMode='overview';
        this._render();
    }

    _updateClock() {
        const clock=this.p('demo')?null:this.snap?.tasks?.focus;
        if (!clock) return;
        if (this.focusStage?.visible) this.focusFace?.tick(clock);
        else this.miniClock?.get_child().set_text(Planner.clockText(clock,true));
    }

    _focusLayout(width,height,ui,theme) {
        if (!this.focusStage) return false;
        const clock=this.p('demo')?null:this.snap?.tasks?.focus;
        const full=!!clock && this.miniSession!==clock.id;
        this.header.visible=this.scroll.visible=!full;
        this.focusStage.visible=full;
        if (!full) this._updateHeaderVisibility();
        this.miniClock.visible=!!clock && !full;
        if (!clock) this.miniSession=null;
        if (full) {
            this._closeDetails();
            this._closeCalendarPanels?.(true);
            this._closeCommands?.(false);
            this.root.set_width(width);
            this.root.set_height(height);
            const key=JSON.stringify([clock,width,height,ui,theme.id,this.snap.planner?.sessions]);
            if (key!==this.faceKey) {
                this.faceKey=key;
                this.focusFace=new Planner.FocusFace(clock,width,height,ui,theme,this.snap,
                    op=>this._plannerAction({op,id:clock.id}),()=>this._miniFocus(),this.p('animations'));
                this.focusStage.set_child(this.focusFace.actor);
            }
        }
        this._updateClock();
        return full;
    }

    _openStats(tabOverride=null, week=null, extra={}) {
        this.tip?.hide();
        const currentYear = Math.max(MIN_YEAR, Number((this.today || this._today()).slice(0,4)));
        const y = this._clampYear(this.year || this.p('display-year'), currentYear);
        const origin = (typeof tabOverride === 'string' && tabOverride) ? tabOverride : this._activeTab();
        const languages=origin==='heatmaps' && this.selected?.src==='languages';
        const tab = origin==='today' || languages ? 'life' : origin;
        const today=this.today || this._today();
        const day=origin==='today'?today:this._workDay();
        const anchor=day>today && tab!=='schedule'?today:day;
        const context={day:anchor};
        let preset='30d', year=y;
        if (languages) {
            Object.assign(context,{languages:true,start:this.selected.day,end:this.selected.day});
        } else if (tab==='heatmaps') {
            const range=this.calendarRange || Calendar.rangeFor('year',anchor);
            if (range.mode==='year') preset='year';
            else Object.assign(context,{start:range.start,end:range.end});
            if (this.selected?.src && this.selected.src!=='combined') context.source=this.selected.src;
        } else if (tab==='schedule') {
            const range=this._scheduleViewMode()==='plan'?{start:day,end:day}:Calendar.rangeFor(this._scheduleViewMode(),day);
            Object.assign(context,{start:range.start,end:range.end});
            if (this.scheduleEventDetail?.cal) context.calendar=this.scheduleEventDetail.cal;
        } else {
            if (tab==='tasks' && this.tasksView?.selectedProject && this.tasksView.selectedProject!=='ALL')
                context.project=this.tasksView.selectedProject;
            if (tab==='habits' && this.habitsView?.detail) context.habit=this.habitsView.detail;
            const view=tab==='habits'?this._habitsViewMode():'';
            if (view==='week') Object.assign(context,Calendar.rangeFor('week',anchor));
            else if (view==='heatmap') {preset='year';year=Number(anchor.slice(0,4));}
            else if (anchor!==today) Object.assign(context,{start:UI.shift(anchor,-29),end:anchor});
        }
        if (this.p('demo')) {
            if (context.project) context.project=({'demo:study':'proj_chinese','demo:chess':'proj_health'})[context.project] || context.project;
            if (context.calendar) context.calendar=({'demo:working':'work','demo:study':'study','demo:todoist':'life','demo:reading':'study'})[context.calendar];
            if (context.habit) context.habit=({dh_read:'demo_read',dh_stretch:'demo_stretch'})[context.habit];
        }
        Object.assign(context,extra);
        if (context.start) preset='custom';
        const args=[this.cli,'stats-ui','--year',String(year),'--tab',tab,'--preset',preset,
            '--context',JSON.stringify(context)];
        if (week) args.push('--week', week);
        if (this.p('demo')) args.push('--demo');
        try {
            const [ok, pid] = GLib.spawn_async(null, args, null, GLib.SpawnFlags.DO_NOT_REAP_CHILD, null);
            if (!ok) {
                this._notice('Could not open Lifeprint Statistics.');
                return;
            }
            GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, childPid => {
                try { GLib.spawn_close_pid(childPid); } catch (e) {}
            });
        } catch (e) {
            this._notice('Lifeprint service files missing. Run scripts/install.sh.');
        }
    }

    _toggleStats() {
        this._openStats();
    }

    _clampYear(rawYear, currentYear) {
        const maxY = Math.max(MIN_YEAR, currentYear || MIN_YEAR);
        const y = Number(rawYear) || 0;
        return y > 0 ? Math.max(MIN_YEAR, Math.min(maxY, y)) : maxY;
    }

    _setYear(y) {
        if (['today','schedule'].includes(this._activeTab()) && y === 0) {
            this._jumpScheduleToday();
            return;
        }
        if (['tasks','habits'].includes(this._activeTab()) && y===0) {
            this._jumpScheduleToday();
            return;
        }
        if (!y) this._rememberDay(this.today || this._today());
        this.crossPin=null;
        const currentYear = Math.max(MIN_YEAR, Number((this.today || this._today()).slice(0,4)));
        const next = y === 0 ? 0 : this._clampYear(y, currentYear);
        this._rememberView('display-year', next);
        if (y) {
            const today=this.today || this._today();
            const anchor=this._workDay();
            const day=Calendar.moveDate(anchor,'year',next-Number(anchor.slice(0,4)));
            this._rememberDay(day>today?today:day);
            this.crossPin=this.workspaceDay;
        } else this.calendarDay=null;
        this._closeDetails();
        this._render();
    }
    _year(delta) {
        const currentYear = Math.max(MIN_YEAR, Number((this.today || this._today()).slice(0,4)));
        const y = this.year + delta;
        if (y >= MIN_YEAR && y <= currentYear) this._setYear(y);
    }

    _calendarAnchor(today) {
        const current = Number(today.slice(0,4));
        const year = this._clampYear(this.p('display-year'),current);
        const day = this.calendarDay || (year === current ? today : year + '-12-31');
        return day > today ? today : day < FIRST_DAY ? FIRST_DAY : day;
    }

    _canShowRange(range, today) {
        return range.start <= today && range.end >= FIRST_DAY;
    }

    _setCalendarMode(mode, day=this.selected?.day) {
        if (mode === this._calendarMode()) return;
        const today = this.today || this._today();
        if (!day || !this._canShowRange(Calendar.rangeFor(mode,day),today)) day = this._calendarAnchor(today);
        const anchorYear = Number(day.slice(0,4));
        const configuredYear = this._clampYear(this.p('display-year'),Number(today.slice(0,4)));
        if (mode === 'year' && anchorYear !== configuredYear) this._rememberView('display-year',anchorYear);
        this._rememberView('calendar-mode',mode);
        this.calendarDay = day >= today && anchorYear === configuredYear ? null : day;
        this._render();
    }

    _moveCalendar(delta) {
        const tab=this._activeTab();
        if (tab==='tasks' || tab==='habits') {
            const mode=tab==='tasks'?'day':this._habitsViewMode();
            const next=mode==='heatmap'?Calendar.moveDate(this._workDay(),'year',delta):
                UI.shift(this._workDay(),delta*(mode==='week'?7:1));
            this._chooseDay(next);
            return;
        }
        if (this._activeTab() === 'schedule') {
            const sMode = this._scheduleViewMode();
            const today = this.today || this._today();
            const cur = this.scheduleDay || today;
            const next = Schedule.movePeriod(sMode, cur, delta);
            const maxFuture = (Number(today.slice(0,4)) + 1) + '-12-31';
            if (next < FIRST_DAY || next > maxFuture) return;
            this._closeCalendarPanels?.(true);
            this._rememberDay(next);
            this._render();
            return;
        }
        const mode = this._calendarMode();
        if (mode === 'year') {
            this._year(delta);
            return;
        }
        const today = this.today || this._today();
        const day = Calendar.moveDate(this._calendarAnchor(today),mode,delta);
        if (!this._canShowRange(Calendar.rangeFor(mode,day),today)) return;
        this._rememberDay(day>today?today:day<FIRST_DAY?FIRST_DAY:day);
        this.crossPin=this.workspaceDay;
        this._closeDetails();
        this._render();
    }

    _updateCalendarControls(range, anchor) {
        const activeTab = this._activeTab();
        const isSchedule = activeTab === 'schedule';
        const isTasks = activeTab === 'tasks';
        const isHabits = activeTab === 'habits';
        const hMode = isHabits ? this._habitsViewMode() : 'checklist';
        if (this.tabButtons) {
            const visible = this._visibleTabs();
            if (this.lifeButton) this.lifeButton.visible = visible.includes('today');
            for (const [id, btn] of Object.entries(this.tabButtons)) {
                btn.visible = visible.includes(id);
                setStyleClass(btn, 'lp-button lp-mode-button' + (activeTab === id ? ' lp-active' : ''));
                if (btn.indicator) btn.indicator.set_opacity(activeTab === id ? 255 : 0);
            }
        }
        if (this.todayModeBar) this.todayModeBar.visible=activeTab==='today';
        if (this.statsButton) this.statsButton.accessible_name=({
            today:'Life',
            heatmaps:'Activity',schedule:'Calendar',tasks:'Task',habits:'Habit'
        })[activeTab]+' Statistics';
        const day=this._workDay();
        const away=day!==this.today;
        const futureReport=!isHabits && !isSchedule && !isTasks && day>this.today;
        if (this.sidebarButton) {
            const heat=activeTab==='heatmaps';
            const open=heat?Boolean(this.selected):!this.collapsed?.[activeTab];
            this.sidebarButton.visible=!heat || (this.p('click-behavior')==='detail' && !futureReport &&
                this.p('enabled') && this._orderedSources().some(k=>this.p('show-'+k)));
            this.sidebarButton.accessible_name=(open?'Hide':'Show')+' day details';
            setStyleClass(this.sidebarButton,'lp-button lp-action'+(open?' lp-active':''));
        }
        if (this.contextDate) {
            this.contextDate.visible=away && !isTasks && (!isHabits || hMode!=='checklist');
            this.contextDate.set_text(futureReport?UI.dayLabel(day)+' · Data through today':UI.dayLabel(day));
        }
        if (this.periodGroup) this.periodGroup.visible = !isHabits || !['streaks','rules'].includes(hMode);
        if (this.scheduleTodayButton) this.scheduleTodayButton.visible=away;
        if (this.dateButton) this.dateButton.accessible_name='Choose date · '+UI.dayLabel(day);
        for (const control of [this.tasksModeButtons?.today,this.habitsModeButtons?.checklist]) {
            const label=control?.get_child?.();
            if (!label?.set_text) continue;
            const text=label.clutter_text;
            if (text && label._dayFont!==text.get_font_name()) {
                // Measure the actual Clutter text without borrowing its Pango
                // font description across style changes or garbage collection.
                label.set_text('Today');
                label.set_width(text.get_preferred_width(-1)[1]);
                label._dayFont=text.get_font_name();
            }
            label.set_text(away?'Day':'Today');
        }
        if (this.previousButton) this.previousButton.visible = true;
        if (this.nextButton) this.nextButton.visible = true;
        if (this.calendarsButton) this.calendarsButton.visible = isSchedule;
        if (this.dateButton) this.dateButton.visible=activeTab!=='today' && !(isHabits && hMode==='rules');
        if (isHabits && hMode==='rules') {
            for (const control of [this.contextDate,this.sidebarButton,this.periodGroup,this.scheduleTodayButton]) if(control) control.hide();
        }
        if (activeTab==='today') {
            for (const group of [this.modeBar,this.scheduleModeBar,this.habitsModeBar,this.tasksModeBar,this.contextDate,this.periodGroup,this.scheduleTodayButton]) group?.hide();
            for (const [id,b] of Object.entries(this.todayButtons))
                setStyleClass(b,'lp-button lp-mode-button'+(this.todayMode===id?' lp-active':''));
            if (this.sidebarButton) this.sidebarButton.visible=['overview','insights'].includes(this.todayMode);
            return;
        }
        if (isHabits || isTasks) {
            const unit=isHabits && hMode==='week'?'week':isHabits && hMode==='heatmap'?'year':'day';
            for (const [step,control] of [[-1,this.previousButton],[1,this.nextButton]]) {
                const target=unit==='year'?Calendar.moveDate(day,'year',step):UI.shift(day,step*(unit==='week'?7:1));
                const maxYear=Number(this.today.slice(0,4))+(unit==='year'?0:1);
                const enabled=target>=FIRST_DAY && target<=maxYear+'-12-31';
                control.reactive=control.can_focus=enabled;
                control.accessible_name=(step<0?'Previous ':'Next ')+unit;
                control.set_opacity(enabled?255:80);
                if (enabled) control.remove_style_class_name('lp-disabled');
                else control.add_style_class_name('lp-disabled');
            }
        }
        if (isTasks) {
            const tMode = this._tasksViewMode();
            if (this.modeBar) this.modeBar.visible = false;
            if (this.scheduleModeBar) this.scheduleModeBar.visible = false;
            if (this.habitsModeBar) this.habitsModeBar.visible = false;
            if (this.tasksModeBar) this.tasksModeBar.visible = true;
            for (const [id, control] of Object.entries(this.tasksModeButtons || {})) {
                setStyleClass(control, 'lp-button lp-mode-button' + (tMode === id ? ' lp-active' : ''));
            }
            this.periodButton.get_child().set_text(UI.dayLabel(day));
            this.periodButton.accessible_name=UI.dayLabel(day)+' · Return to today';
            return;
        }
        if (isHabits) {
            if (this.modeBar) this.modeBar.visible = false;
            if (this.scheduleModeBar) this.scheduleModeBar.visible = false;
            if (this.tasksModeBar) this.tasksModeBar.visible = false;
            if (this.habitsModeBar) this.habitsModeBar.visible = true;
            for (const [id, control] of Object.entries(this.habitsModeButtons || {})) {
                setStyleClass(control, 'lp-button lp-mode-button' + (hMode === id ? ' lp-active' : ''));
            }
            const title=hMode==='heatmap'?day.slice(0,4):hMode==='week'?
                Calendar.rangeTitle(Calendar.rangeFor('week',day)):UI.dayLabel(day);
            this.periodButton.get_child().set_text(title);
            this.periodButton.accessible_name=title+' · Return to today';
            return;
        }
        if (isSchedule) {
            const sMode = this._scheduleViewMode();
            const sAnchor = this.scheduleDay || this.today;
            if (sMode==='plan') this.sidebarButton?.hide();
            const sRange = Schedule.periodRange(sMode, sAnchor);
            const maxFuture = (Number(this.today.slice(0,4)) + 1) + '-12-31';
            if (this.modeBar) this.modeBar.visible = false;
            if (this.tasksModeBar) this.tasksModeBar.visible = false;
            if (this.habitsModeBar) this.habitsModeBar.visible = false;
            if (this.scheduleModeBar) this.scheduleModeBar.visible = true;
            for (const [id, control] of Object.entries(this.scheduleModeButtons || {})) {
                setStyleClass(control, 'lp-button lp-mode-button' + (sMode === id ? ' lp-active' : ''));
            }
            this.periodButton.get_child().set_text(sMode === 'month'
                ? Calendar.rangeTitle(Calendar.rangeFor('month',sAnchor)) : sRange.title);
            this.periodButton.accessible_name = sRange.title + ' · Return to today';
            for (const [step, control] of [[-1,this.previousButton],[1,this.nextButton]]) {
                const target = Schedule.movePeriod(sMode, sAnchor, step);
                const enabled = target >= FIRST_DAY && target <= maxFuture;
                control.accessible_name = (step < 0 ? 'Previous ' : 'Next ') + sMode;
                control.reactive = control.can_focus = enabled;
                control.set_opacity(enabled ? 255 : 80);
                if (enabled) control.remove_style_class_name('lp-disabled');
                else control.add_style_class_name('lp-disabled');
            }
            this._updateScheduleToolbarControls(sMode);
            return;
        }
        const mode = range.mode;
        const title = Calendar.rangeTitle(range);
        this.periodButton.get_child().set_text(title);
        this.periodButton.accessible_name = title + ' · Return to current ' + mode;
        for (const [step,control] of [[-1,this.previousButton],[1,this.nextButton]]) {
            const nearby = Calendar.rangeFor(mode,Calendar.moveDate(anchor,mode,step));
            const enabled = this._canShowRange(nearby,this.today);
            control.accessible_name = (step < 0 ? 'Previous ' : 'Next ') + mode;
            control.reactive = control.can_focus = enabled;
            control.set_opacity(enabled ? 255 : 80);
            if (enabled) control.remove_style_class_name('lp-disabled');
            else control.add_style_class_name('lp-disabled');
        }
        const enabled = this._enabledCalendarModes();
        if (this.scheduleModeBar) this.scheduleModeBar.visible = false;
        if (this.tasksModeBar) this.tasksModeBar.visible = false;
        if (!isHabits && this.habitsModeBar) this.habitsModeBar.visible = false;
        if (!isHabits && this.modeBar) this.modeBar.visible = enabled.length > 0;
        for (const [id,control] of Object.entries(this.calendarButtons)) {
            control.visible = enabled.includes(id);
            setStyleClass(control, 'lp-button lp-mode-button' + (mode === id ? ' lp-active' : ''));
        }
    }

    _updateScheduleToolbarControls(sMode) {
        const sch = this._scheduleData(this.today || this._today());
        const hiddenSet = Schedule.parseHiddenCalendars(this.p('gcal-hidden-calendars') || '');
        const sorted = Schedule.sortScheduleCalendars(sch.calendars || []);
        const visibleCals = sorted.filter(c => c.enabled!==false && !Schedule.isCalendarHidden(c, hiddenSet));
        const syncStatus = sch.sync?.status || 'pending';

        if (this.scheduleTodayButton) {
            const away = Boolean(this.scheduleDay) ||
                (sMode === 'month' && Boolean(this.scheduleSelectedDate) && this.scheduleSelectedDate !== this.today);
            this.scheduleTodayButton.visible = away;
        }
        if (this.calendarsButton && this.calendarsBtnLabel) {
            let lblText = 'Calendars';
            if (syncStatus === 'needs_configuration' || syncStatus === 'authentication_required') {
                lblText = 'Calendars · Setup';
            } else if (sorted.length && visibleCals.length < sorted.length) {
                lblText = `Calendars ${visibleCals.length}/${sorted.length}`;
            }
            this.calendarsBtnLabel.set_text(lblText);
            this.calendarsButton.accessible_name = `${lblText} (${visibleCals.length} of ${sorted.length} active)`;
        }
        if (this.calendarsDots) {
            const dotColors = (visibleCals.length ? visibleCals : sorted).slice(0, 3).map(c => c.color || '#7BA7E1');
            const dotKey = JSON.stringify([dotColors, visibleCals.length > 0]);
            if (dotKey !== this.calendarsDotKey) {
                this.calendarsDotKey = dotKey;
                this.calendarsDots.destroy_all_children?.();
                for (const col of dotColors) {
                    const d = new St.Widget({style_class: 'lp-cal-mini-dot', y_align: Clutter.ActorAlign.CENTER});
                    d.set_style(`background-color:${col}; opacity:${visibleCals.length ? '1' : '0.35'};`);
                    this.calendarsDots.add_actor(d);
                }
            }
        }
    }

    _workBounds(monitor, ui) {
        const m = monitor || {x:0,y:0,width:1000,height:760};
        let wx = m.x || 0, wy = m.y || 0, ww = m.width || 1000, wh = m.height || 760;
        try {
            const ws = global.workspace_manager?.get_active_workspace?.() ||
                global.workspace_manager?.get_workspace_by_index?.(0);
            const idx = m.index ?? Main.layoutManager?.primaryIndex ?? 0;
            const wa = ws?.get_work_area_for_monitor?.(idx);
            if (wa && wa.width > 0 && wa.height > 0) {
                wx = wa.x; wy = wa.y; ww = wa.width; wh = wa.height;
            }
        } catch (e) {}
        const margin = Math.ceil(12*ui);
        let ax = wx + margin, ay = wy + margin;
        if (this.actor && typeof this.actor.get_position === 'function') {
            const [px,py] = this.actor.get_position();
            if (Number.isFinite(px) && Number.isFinite(py) && (px !== 0 || py !== 0 || this.added)) {
                ax = px;
                ay = py;
            }
        }
        const availRight = (wx + ww - margin) - ax;
        const availBottom = (wy + wh - margin) - ay;
        const maxWidth = Math.max(Math.ceil(260*ui),availRight);
        const maxHeight = Math.max(Math.ceil(190*ui),availBottom);
        return {workX:wx,workY:wy,workW:ww,workH:wh,margin,maxWidth,maxHeight};
    }

    _computeFitLayout() {
        const ui = global.ui_scale || 1;
        const monitor = Main.layoutManager?.findMonitorForActor?.(this.actor) || Main.layoutManager?.primaryMonitor;
        this._lastMonitorIndex = monitor?.index;
        const bounds = this._workBounds(monitor,ui);
        const availW = Math.max(Math.ceil(280*ui),bounds.workW - bounds.margin*2);
        const availH = Math.max(Math.ceil(220*ui),bounds.workH - bounds.margin*2);

        const items = this._gridItems();
        const visibleCount = items.length || 1;
        const grid = resolveGrid(visibleCount,this.p('grid-columns'),this.p('grid-rows'));
        const density = this.p('scale') / 100;
        const scale = ui * density;
        const padding = Math.max(8,Math.round(14*density));
        const edges = Math.ceil((padding*2+2)*ui);
        const plotInset = Math.ceil(8*ui);
        const sectionGap = this.p('section-gap');
        const rowGapPx = Math.ceil(Math.round(sectionGap*density)*ui);
        const fontCss = Math.max(9,Math.round(this.p('font-size')*density));
        const headPx = (this.p('show-headings') || this.p('show-stats') || ['summary','languages'].includes(items[0]))
            ? Math.ceil((fontCss*1.55 + 4)*ui)
            : 0;
        const headerPx = Math.ceil(TOOLBAR_HEIGHT*ui);
        const chromePx = edges + headerPx + Math.ceil(16*ui);
        const rowHeight = Math.max(headPx,Math.ceil(28*ui)) + Math.ceil(38*scale);
        const {cols,totalRows:rows} = fitGrid(visibleCount,grid,availW,availH,chromePx + Math.ceil(34*ui),rowHeight,rowGapPx,ui);
        const colGapPx = cols > 1 ? Math.ceil(Math.max(8,Math.round((sectionGap+4)*density))*ui) : 0;
        const totalGaps = (cols-1)*colGapPx;

        const maxPlotW = Math.max(60,Math.floor((availW - edges - plotInset - totalGaps) / cols));
        const showAxes = this.p('show-calendar-axes') !== false;
        const left = showAxes ? Math.min(32*scale,maxPlotW*0.14) : 0;
        const maxWPitch = (maxPlotW - left) / 54;
        const maxChartH = Math.max(Math.ceil(36*scale),Math.floor((availH - chromePx - (rows-1)*rowGapPx) / rows) - headPx);
        const top = showAxes ? Math.min(20*scale,Math.max(11*scale,Math.floor(maxChartH*0.2))) : 0;
        const maxHPitch = (maxChartH - top) / 7;
        const bestPitch = Math.max(3.5*scale,Math.min(maxWPitch,maxHPitch));

        const bestSinglePlot = Math.ceil(left + 54*bestPitch);
        const bestW = Math.round(Math.min(availW,cols*bestSinglePlot + totalGaps + edges + plotInset));
        const bestChartH = Math.ceil(top + 7*bestPitch);
        const bestH = Math.round(Math.min(availH,chromePx + rows*(headPx + bestChartH) + (rows-1)*rowGapPx + Math.ceil(4*ui)));

        let nx = null, ny = null;
        if (this.actor && typeof this.actor.get_position === 'function') {
            const [ax,ay] = this.actor.get_position();
            nx = Math.round(Math.max(bounds.workX + bounds.margin,Math.min(ax,bounds.workX + bounds.workW - bounds.margin - bestW)));
            ny = Math.round(Math.max(bounds.workY + bounds.margin,Math.min(ay,bounds.workY + bounds.workH - bounds.margin - bestH)));
        }
        return {monitor, bounds, bestW, bestH, nx, ny};
    }

    _fitToScreenIfNeeded() {
        if (this.dead || !this.p('fit-screen')) return;
        const layout = this._computeFitLayout();
        const [ax,ay] = this.actor && typeof this.actor.get_position === 'function' ? this.actor.get_position() : [null,null];
        const posChanged = layout.nx !== null && (Math.round(ax) !== layout.nx || Math.round(ay) !== layout.ny);
        const sizeChanged = this.p('custom-width') !== layout.bestW || this.p('custom-height') !== layout.bestH;
        const renderMismatch = this.lastRenderWidth !== layout.bestW || this.lastRenderHeight !== layout.bestH;
        if (posChanged || sizeChanged || renderMismatch) {
            this.fitToScreen(true);
        }
    }

    fitToScreen(silent=false) {
        const {monitor, bestW, bestH, nx, ny} = this._computeFitLayout();
        this._lastMonitorIndex = monitor?.index;
        if (nx !== null && this.actor && typeof this.actor.get_position === 'function' && typeof this.actor.set_position === 'function') {
            const [ax,ay] = this.actor.get_position();
            if (nx !== ax || ny !== ay) this.actor.set_position(nx,ny);
        }
        this.liveResize = null;
        this.manualSizeOverride = false;
        const updates = [['fit-screen',true],['custom-width',bestW],['custom-height',bestH]];
        if (typeof this._setSettings === 'function') this._setSettings(updates);
        else for (const [k,v] of updates) this._setSetting(k,v);
        this._render();
        Main.layoutManager?.updateChrome?.();
        if (!silent) this._notice('Sized to fit screen.');
    }

    resetSize() {
        this.liveResize = null;
        this.manualSizeOverride = true;
        const updates = [['custom-width',0],['custom-height',0]];
        if (typeof this._setSettings === 'function') this._setSettings(updates);
        else for (const [k,v] of updates) this._setSetting(k,v);
        this._render();
        Main.layoutManager?.updateChrome?.();
        this._notice('Size reset to automatic.');
    }

    resetOrder() {
        this._setSetting('heatmap-order',SOURCES.map(source => ({source})));
        this._render();
        this._notice('Heatmap order reset to default.');
    }

    _today() {
        return dateAt(new Date().toISOString(),this.snap?.timezone,'%Y-%m-%d');
    }

    _render() {
        if (!this.root || this.dead) return;
        const previousDay=this.today;
        this.today = this._today();
        if (previousDay!==this.today && (this.workspaceDay===this.today ||
            (!this.workspaceDay && this.calendarDay===previousDay))) this._rememberDay(this.today);
        if (!this.workspaceDay) this.scheduleSelectedDate=this.today;
        const currentYear = Math.max(MIN_YEAR, Number(this.today.slice(0,4)));
        const anchor = this._calendarAnchor(this.today);
        const range = Calendar.rangeFor(this._calendarMode(),anchor);
        if (this.calendarRange?.mode !== range.mode || this.calendarRange?.start !== range.start) {
            this.hoverDay = this.hoverSource = null;
            this.tip.hide();
        }
        this.calendarRange = range;
        this.year = range.year;
        const demo = this.p('demo');
        const enabled = this.p('enabled');
        const mode = this._overviewMode();
        const preview = range.mode === 'year';
        const week = mode === 'week' ? weekRange(anchor,this.today) : null;
        if (demo) {
            const key = this.today+'/'+this.year+'/'+(week ? range.start : '');
            if (this.demoSourcesKey!==key) {
                this.demoSources=example(this.year,this.today,week ? [...week.dates,...week.previous] : []);
                this.demoSourcesKey=key;
            }
        }
        this.dataSources = demo ? this.demoSources : this.snap?.sources || {};
        if (this.stateBadge) {
            const stateText = !enabled ? '· Paused' : demo ? '· Demo' : '';
            this.stateBadge.set_text(stateText);
            this.stateBadge.visible = Boolean(stateText);
        }
        const theme = Themes.getTheme(this.p('theme'));
        const light = Boolean(theme.light);
        const activeTab = this._activeTab();
        const isHeatmaps = activeTab === 'heatmaps';
        const ui = global.ui_scale || 1;
        const monitor = Main.layoutManager?.findMonitorForActor?.(this.actor) || Main.layoutManager?.primaryMonitor;
        this._lastMonitorIndex = monitor?.index;
        const bounds = this._workBounds(monitor,ui);

        const metrics = this._summaryMetrics(mode);
        const items = enabled ? this._gridItems(metrics) : [];
        const practiceView = items[0]==='languages' ? this.p('overview-view') : null;
        if (practiceView) {
            const practice = demo ? this.demoSources.practice : this.snap?.practice;
            if (this.practiceCache?.practice!==practice || this.practiceCache?.filter!==practiceView)
                this.practiceCache=practiceData(practice,practiceView);
        }
        if (this.selected && (!items.includes(this.selected.src) || this.selected.day < range.start || this.selected.day > range.end))
            this._closeDetails();
        const grid = resolveGrid(items.length,this.p('grid-columns'),this.p('grid-rows'));
        const sectionGap = this.p('section-gap');
        const font = this.p('font-size');
        const densityEst = this.p('scale') / 100;
        const fontCss = Math.max(9,Math.round(font*densityEst));
        const showHeadLine = Boolean(this.p('show-headings') || this.p('show-stats'));
        const headPx = showHeadLine ? Math.ceil((fontCss*1.55 + 4)*ui) : 0;
        const padEst = Math.max(8,Math.round(14*densityEst));
        const edgesEst = Math.ceil((padEst*2 + 2)*ui);
        const headerPxEst = Math.ceil(TOOLBAR_HEIGHT*ui);
        const chromePx = edgesEst + headerPxEst + Math.ceil(16*ui);

        const fitScreen = Boolean(this.p('fit-screen'));
        const showAxes = this.p('show-calendar-axes') !== false;
        const liveW = this.liveResize ? this.liveResize.width : (this.p('custom-width') || 0);
        const liveH = this.liveResize ? this.liveResize.height : (this.p('custom-height') || 0);
        const minChartHeight = Math.ceil(38*ui*densityEst);
        const rowHeight = Math.max(headPx,Math.ceil(28*ui)) + minChartHeight;
        const {cols,totalRows} = fitGrid(
            items.length,grid,Math.min(liveW || bounds.maxWidth,bounds.maxWidth),Math.min(liveH || bounds.maxHeight,bounds.maxHeight),
            chromePx + Math.ceil(34*ui),rowHeight,Math.ceil(sectionGap*ui*densityEst),ui);

        const {width,content,plot:fullPlot,scale,padding,density,colGapPx,rowGapPx,stretch,targetHeight} = cardGeometry(
            monitor?.width || 1000,ui,this.p('scale'),this.p('cell-size'),this.p('cell-gap'),cols,sectionGap,
            {
                maxWidth: fitScreen ? bounds.maxWidth : 0,
                maxHeight: fitScreen ? bounds.maxHeight : 0,
                customWidth: liveW,
                customHeight: liveH,
                fitScreen,
                showAxes,
                rows: totalRows,
                headPx,
                chromePx,
                year: this.year
            }
        );

        const rootCls = ['lifeprint', 'lp-theme-' + theme.id];
        if (light) rootCls.push('lp-light');
        if (theme.binaryOnly) rootCls.push('lp-bw');
        if (theme.maxRadius === 0) rootCls.push('lp-sharp');
        setStyleClass(this.root, rootCls.join(' '));
        this._updateFrameClasses();
        const tipCls = ['lp-tooltip', 'lp-tooltip-' + theme.id];
        if (light) tipCls.push('lp-tooltip-light');
        if (theme.binaryOnly) tipCls.push('lp-bw');
        setStyleClass(this.tip, tipCls.join(' '));
        const fontFamilyCss = theme.fontFamily ? ` font-family:${theme.fontFamily};` : '';
        setStyle(this.tip, theme.fontFamily ? `font-family:${theme.fontFamily};` : null);
        const bg = theme.surfaceRgb.join(',');
        const surfaceAlpha = theme.seamless ? 0 : (this.p('opacity') / 100);
        setStyle(this.root, `padding:${padding}px; background-color:rgba(${bg},${surfaceAlpha}); ` +
            `font-size:${fontCss}px;${fontFamilyCss}`);
        this.root.set_width(width);

        setStyle(this.title, `font-size:${Math.max(13,Math.round((font+3)*density))}px;`);
        const isSchedule = activeTab === 'schedule';
        const isTasks = activeTab === 'tasks';
        const isHabits = activeTab === 'habits';
        setStyle(this.body, 'spacing:0px; padding-right:4px;');

        this._updateCalendarControls(range,anchor);
        if (this.commandPalette) {
            setStyleClass(this.commandPalette.actor, 'lp-day-popup lp-command-palette' + (light ? ' lp-light' : ''));
        }
        if (this.legend) this.legend.visible = isHeatmaps && items.some(src => src !== 'summary') && !theme.binaryOnly;
        this._syncStateIndicator();

        // Automatic height follows the same year grid even when a different tab opens first.
        const autoLimit = fitScreen ? bounds.maxHeight : Math.max(240,(monitor?.height || 760) - Math.ceil(28*ui));
        const autoRow = targetHeight ? 0 : Calendar.geometry(this.year,fullPlot,this.p('cell-size'),
            this.p('cell-gap'),scale,0,stretch,this.p('radius'),showAxes).height + Math.max(headPx,28*ui);
        const height = targetHeight || Math.min(autoLimit,Math.max(360*ui,chromePx + Math.ceil(34*ui) +
            totalRows*autoRow + Math.max(0,totalRows-1)*rowGapPx));
        this.root.set_height(height);
        // Cinnamon can keep the host's old width-for-height allocation when
        // both dimensions change, until another workspace invalidates it.
        if (width!==this.lastRenderWidth || height!==this.lastRenderHeight)
            this.actor?.set_size?.(width,height);
        this.lastRenderWidth=width;
        this.lastRenderHeight=height;
        if (this._focusLayout(width,height,ui,theme)) return;
        this._layoutHeader(content,ui,fontCss);
        const headerActual = this.header?.get_preferred_height?.(content)?.[1] || Math.ceil((this.header.vertical ? 64 : 30)*scale);
        const chromeActual = Math.ceil((padding*2+2)*ui) + headerActual + Math.ceil(12*ui);
        const panelBodyH = Math.max(220,height - chromeActual - Math.ceil(4*ui));
        const adjustment = this.scroll?.vscroll?.adjustment;
        if (adjustment?.value) adjustment.value = 0;
        this.scroll?.set_policy?.(Gtk.PolicyType.NEVER,isHeatmaps ? Gtk.PolicyType.NEVER : Gtk.PolicyType.AUTOMATIC);
        // Re-styling this ancestor invalidates every hidden workspace in St.
        setStyle(this.scroll,`max-height:${Math.max(1,Math.ceil((height-chromeActual)/ui)+4)}px;`);
        const panelWidth = Math.max(220, content - Math.ceil(6 * ui));

        if (this.heatPane) this.heatPane.visible=isHeatmaps;
        else if (!isHeatmaps) this.gridBox.hide();
        const day=activeTab==='today'?this.today:this._workDay();
        const context=isHeatmaps && !this.selected ? null : this._dayContext(day,theme);
        this.dayContext=context;
        const common={summary:context?.summary,collapsed:!!this.collapsed?.[activeTab]};
        const page=activeTab==='today'?this.todayMode:
            isSchedule && this._scheduleViewMode()==='plan'?'plan':
            isHabits && this._habitsViewMode()==='rules'?'rules':null;
        // Populate an unmapped workspace before showing it. Adding controls
        // one by one to a mapped St container repeats style and layout work.
        const habitsHost=this.habitsHost || this.habitsView?.actor;
        if (!isHabits || page) habitsHost?.hide();
        if (this.planner && page) {
            this.scheduleView.actor.hide();
            this.tasksView.actor.hide();
            const time=dateAt(new Date().toISOString(),this.snap?.timezone,'%H:%M');
            this._lastScheduleMinute=time;
            this.planner.update({page,day,today:this.today,now:UI.minutes(time),context,theme,ui,
                tasks:this._tasksData(),data:demo?null:this.snap?.planner,demo,
                width:panelWidth,height:panelBodyH,collapsed:common.collapsed});
            return;
        }
        this.planner?.hide();
        if (isSchedule && this.scheduleView) {
            if (this.tasksView) this.tasksView.actor.hide();
            const hhmm = dateAt(new Date().toISOString(), this.snap?.timezone, '%H:%M');
            this._lastScheduleMinute = hhmm;
            const nowMinutes = (Number(hhmm.slice(0,2)) || 0) * 60 + (Number(hhmm.slice(3,5)) || 0);
            const sMode = this._scheduleViewMode();
            const sAnchor = this.scheduleDay || this.today;
            if (!this.scheduleSelectedDate) this.scheduleSelectedDate = this.today;
            this.scheduleView.update({
                mode: sMode,
                anchorDay: sAnchor,
                selectedDate: this.scheduleSelectedDate,
                selectedEventKey: Schedule.eventKey(this.scheduleEventDetail),
                today: this.today,
                ...common,
                schedule: context.schedule,
                hiddenRaw: this.p('gcal-hidden-calendars') || '',
                theme,
                width: panelWidth,
                height: panelBodyH,
                uiScale: ui,
                scale: scale,
                fontSize: font,
                tooltips: Boolean(this.p('tooltips')),
                showWeekends: this.p('schedule-show-weekends') !== false,
                nowMinutes
            });
            this.scheduleView.actor.show();
            if (this.schedulePopupMode && this.schedulePopup?.visible) this._renderSchedulePopup(false);
            if (this.eventDrawer && this.scheduleView.contentArea) {
                this.eventDocked=panelWidth>=815*ui;
                const parent=this.eventDocked?this.scheduleView.contentArea:this.dayLayer;
                this._mountPanel(this.eventDrawer,parent);
                if (this.eventDocked) this.eventDrawer.set_size(UI.sidebarWidth(panelWidth,ui),-1);
            }
            if (this.scheduleEventDetail && this.eventDrawer?.visible && !this.eventDrawerClosing) this._renderEventDrawer(false);
            return;
        }

        if (isTasks && this.tasksView) {
            if (this.scheduleView) this.scheduleView.actor.hide();
            this.tasksView.update({
                mode: this._tasksViewMode(),
                animations:this.p('animations'),
                today: this.today,
                tasksData: this._tasksData(this.today),
                selectedDate:this._workDay(),
                ...common,
                habits:context.habits,
                events:context.linkedEvents,
                inspect:this.inspectTaskId,
                theme,
                width: panelWidth,
                height: panelBodyH,
                uiScale: ui
            });
            this.tasksView.actor.show();
            this.inspectTaskId=null;
            return;
        }

        if (isHabits && this.habitsView) {
            if (this.scheduleView) this.scheduleView.actor.hide();
            if (this.tasksView) this.tasksView.actor.hide();
            const habitMode = this._habitsViewMode();
            const habitWidth = panelWidth;
            if (this.habitsHost) this.habitsView.actor.set_width(habitWidth);
            const habitRadius = Themes.effectiveRadius(theme, this.p('radius'));
            this.habitsView.update({
                mode: habitMode,
                animations:this.p('animations'),
                range:Calendar.rangeFor('year',this._workDay()),
                ...common,
                sourceColors:context.colors,
                selectedDate:this._workDay(),
                inspect:this.inspectHabit,
                today: this.today,
                habitsData: this._habitsData(this.today),
                theme,
                cellSize: this.p('cell-size'),
                cellGap: this.p('cell-gap'),
                scale,
                radius: habitRadius,
                showAxes,
                fontSize: font,
                stretch,
                width: habitWidth,
                height: panelBodyH,
                uiScale: ui
            });
            habitsHost.show();
            this.inspectHabit=null;
            return;
        }

        if (this.scheduleView) this.scheduleView.actor.hide();
        if (this.tasksView) this.tasksView.actor.hide();
        const arrangement = items.join(',') + ':' + cols;
        if (arrangement !== this.gridArrangement) {
            this.gridArrangement = arrangement;
            this.hoverDay = this.hoverSource = null;
            this.tip.hide();
            this.gridBox.remove_all_children();
            items.forEach((src,idx) => {
                const box = src === 'summary' ? this.summaryCard.actor : this.rows[src].box;
                const parent = box.get_parent();
                if (parent) parent.remove_child(box);
                this.gridLayout.attach(box,idx % cols,Math.floor(idx / cols),1,1);
            });
        }
        if (this.colSpacing!==colGapPx) this.gridLayout.set_column_spacing(colGapPx);
        if (this.rowSpacing!==rowGapPx) this.gridLayout.set_row_spacing(rowGapPx);
        this.colSpacing=colGapPx;
        this.rowSpacing=rowGapPx;
        this.gridBox.visible = items.length > 0;

        const dateYears = [...new Set([range.start.slice(0,4),range.end.slice(0,4)])];
        const legendReserve = this.legend?.visible
            ? Math.ceil(this.legend.get_preferred_height(content)[1] + rowGapPx) : 0;
        const noticeReserve = this.noticeLabel?.visible
            ? Math.ceil(this.noticeLabel.get_preferred_height(content)[1] + 10*ui) : 0;
        // All sources and the summary share a header baseline, even when only
        // one source has a total or a connection warning to display.
        const headings = showHeadLine || Boolean(practiceView) || items.some(id=>id!=='summary' && id!=='combined' &&
            this._sourceNeedsAttention(this.dataSources[id]));
        const lineHeight = headings ? Math.ceil(Math.max(18,fontCss*1.45)*ui) : 0;
        const headingReserve = lineHeight ? lineHeight+Math.ceil(2*ui) : 0;
        const maxChartHeight = Math.max(1,heatmapRowBudget(
            height,chromeActual + noticeReserve,legendReserve,totalRows,rowGapPx,headingReserve));
        const yearGrid = Calendar.geometry(this.year,fullPlot,this.p('cell-size'),
            this.p('cell-gap'),scale,maxChartHeight,stretch,this.p('radius'),showAxes);
        const plot = preview ? Math.min(fullPlot,Math.ceil(yearGrid.left + yearGrid.columns*yearGrid.pitchX)) : fullPlot;
        if (this.heatPane) {
            this.heatPane.set_width(plot*cols+(cols-1)*colGapPx);
            setStyle(this.heatPane,'spacing:'+Math.round(sectionGap*density)+'px;');
        }
        const heatKey = JSON.stringify([arrangement,practiceView,range,plot,scale,stretch,showAxes,maxChartHeight,font,
            theme.id,metrics,this.today,this.snap?.today,this.p('show-headings'),this.p('show-stats'),
            this.p('cell-size'),this.p('cell-gap'),this.p('radius'),this.p('tooltips'),
            items.map(src=>src==='summary'||src==='languages'?null:this.p('color-'+src))]);
        if (this.heatKey===heatKey && this.heatSources===this.dataSources &&
            (!practiceView || this.heatPractice===this.practiceCache)) {
            this._syncDayMarks();
            if (this.selected && this.p('click-behavior')==='detail') this._renderDayPopup();
            return;
        }
        const dates = Calendar.rangeDates(range);
        for (const src of items) {
            if (src === 'summary') continue;
            const row = this.rows[src];
            row.box.set_width(plot);
            const language = src==='languages';
            const data = language ? this.practiceCache : this.dataSources[src] || {};
            const allDays = data.days || {};
            const stats = data.years?.[this.year] || FLAT_STATS;
            const today = sourceToday(src,data,this.today,this.snap?.today);
            const elapsed = dates.filter(day => day <= today);
            const days = {};
            for (const day of elapsed) {
                if (Object.hasOwn(allDays,day)) {
                    const n = allDays[day];
                    // A task with less than a minute of logged time still gets the lightest shade.
                    days[day] = n === 0 && (data.task_counts?.[day] > 0 || data.study_minutes?.[day] > 0) ? 1 : n;
                }
            }
            const accent = Themes.effectiveAccent(theme, color(language ? '#58bfc4' : this.p('color-' + src)));
            const colorCSS = theme.binaryOnly ? theme.inkHex : ('rgb(' + accent.map(v => Math.round(v*255)).join(',') + ')');
            const dotSharp = ['bw_pattern', 'brutalist', 'pixel', 'chamfer'].includes(theme.cellShape);
            setStyle(row.dot, `background-color:${colorCSS}; border-radius:${dotSharp ? 0 : 6}px;`);
            row.identity.visible = language || this.p('show-headings');
            if (language) this._practiceHeader(row,plot,ui,fontCss,practiceView);
            const known = hasHistory(src,data) || Boolean(stats.active);
            const counts = this.p('show-stats') && known;
            const state = STATUS[data.status] || STATUS.pending;
            const needsAttention = src !== 'combined' && this._sourceNeedsAttention(data);
            const totals = preview && !language ? stats : rangeTotals(data,elapsed);
            const total = src === 'activitywatch' ? (!preview && !totals.recorded ? '—' : computerTime(totals.total)) :
                src === 'combined' ? quantity(totals.active,'active day') : quantity(totals.total,UNIT[src]);
            row.total.set_text(counts ? total : language && !known && this.p('show-stats') ? 'No attempts yet' : needsAttention ? state : '');
            row.line.visible = headings;
            row.line.set_height(lineHeight);
            const values = range.mode !== 'year' ? Object.fromEntries(dates.map(day => [day,weekCellValue(src,data,day,today,known)])) : null;
            const cutsByYear = dateYears.length > 1 ? Object.fromEntries(dateYears.map(year => [year,data.years?.[year]?.cuts])) : null;
            row.chart.update({
                range,width:plot,size:this.p('cell-size'),gap:this.p('cell-gap'),scale,fontSize:font,
                light,theme,accent,cuts:stats.cuts,cutsByYear,days,values,today,
                radius:Themes.effectiveRadius(theme, this.p('radius')),
                darkerLevels:src === 'activitywatch',
                maxHeight:maxChartHeight,stretch,showAxes
            });
            row.chart.highlight(this.hoverDay,this.selected?.day || this.crossPin);
        }
        if (items[0] === 'summary') {
            const summaryBandHeight = yearGrid.height;
            const values = metrics.map(id => {
                if (week) return weekMetricValue(id,this.dataSources,week,this.snap?.today);
                if (mode === 'month') return monthMetricValue(id,this.dataSources,dates,this.today,this.snap?.today);
                return metricValue(id,this.dataSources,this.year,this.today);
            });
            this.summaryCard.update(values,plot,summaryBandHeight,ui,fontCss,{mode,lineHeight,showHeading:this.p('show-headings'),
                tooltips:this.p('tooltips')});
        }

        this.heatKey=heatKey;
        this.heatPractice=this.practiceCache;
        this.heatSources=this.dataSources;
        if (this.selected && this.p('click-behavior') === 'detail') this._renderDayPopup();
    }

    _sourceNeedsAttention(data) {
        return !['connected','cached','demo'].includes(data?.status) &&
            !(data?.status==='disconnected' && data.last_success);
    }

    _layoutHeader(content,uiScale,fontCss) {
        // Use a shared wrap threshold across tabs. The filter and the longest
        // selector never appear together, and date labels can ellipsize.
        const width = actor => actor.get_preferred_width(-1)[1];
        this.brand.vertical = this.actions.vertical = false;
        this.actions.remove_style_class_name('lp-actions-compact');
        let brandWidth = width(this.brand), actionsWidth = width(this.actions);
        if (this.modeBars) {
            const compactTabs = content < (120 + 20*fontCss)*uiScale;
            setStyleClass(this.tabBar,'lp-segmented lp-tab-modes' + (compactTabs ? ' lp-tabs-compact' : ''));
            // The first button can read either Day or Today. Measure a stable
            // allowance even before the hidden selectors have been mapped.
            const modes = Math.max(...this.modeBars.map(width));
            const badge = this.stateBadge.visible ? width(this.stateBadge) + 12*uiScale : 0;
            brandWidth = width(this.tabBar) + 12*uiScale + modes + badge;
            const tools = this.toolbarTools.get_children();
            const allTools = width(this.toolbarTools) + tools.filter(b=>!b.visible)
                .reduce((w,b)=>w+width(b)+4*uiScale,0);
            const clockWidth = this.miniClock.visible ? width(this.miniClock)+4*uiScale : 0;
            const common = allTools + (86+16*fontCss)*uiScale + clockWidth;
            const calendar = this.scheduleModeBar ? width(this.scheduleModeBar) : modes;
            const filter = (24+8*fontCss)*uiScale;
            actionsWidth = common + Math.max(0,calendar+filter-modes);
            this.actions.vertical = content < allTools + 144*uiScale + clockWidth;
        }
        if (actionsWidth > content) this.actions.add_style_class_name('lp-actions-compact');
        this.brand.vertical = brandWidth > content;
        this.header.vertical = brandWidth + actionsWidth + 12*uiScale > content;
    }

    _syncStateIndicator() {
        if (!this.refreshButton) return;
        const syncing = !this.p('demo') && (
            TRACKED.some(s => this.snap?.sources?.[s]?.status === 'syncing') ||
            this.snap?.schedule?.sync?.status === 'syncing'
        );
        if (this.syncStatusButton) {
            const demo = this.p('demo');
            const active = this._activeTab();
            const calendar = this.snap?.schedule;
            const tasks = this.snap?.tasks;
            const stale = (calendar?.calendars || []).filter(cal => cal.syncError).length;
            const calendarStatus = stale ? `${stale} cached` :
                ['disconnected','error','authentication_required','needs_configuration'].includes(calendar?.sync?.status)
                    ? STATUS[calendar.sync.status] : '';
            const taskStatus = tasks?.attention?.length ? 'Needs attention' : tasks?.pendingOps ? 'Pending sync' :
                tasks && !tasks.apiConnected ? 'Cached tasks' : '';
            let status = '';
            if (!demo && syncing) status = 'Syncing…';
            else if (!demo && this.serviceOn === false) status = 'Offline';
            else if (!demo && active === 'schedule') status = calendarStatus;
            else if (!demo && active === 'tasks') status = taskStatus;
            this.syncStatusButton.get_child().set_text(status);
            this.syncStatusButton.accessible_name = status ? status + ' · Open sync diagnostics' : 'Open sync diagnostics';
            this.syncStatusButton.visible = Boolean(status);
        }
        if (syncing) {
            this.refreshButton.add_style_class_name('lp-syncing');
            this._startSyncSpin(300);
        } else if (!this.timers?.has('sync-spin')) {
            this.refreshButton.remove_style_class_name('lp-syncing');
        }
    }

    _notice(text) {
        this.message = text;
        if (!this.noticeLabel) return;
        if (text) {
            this.noticeLabel.set_text(text);
            this.noticeLabel.show();
            this._timer('notice',4500,() => {
                this.message = '';
                this.noticeLabel?.hide();
                if (this._activeTab() === 'heatmaps') this._render();
            });
        } else {
            this.noticeLabel.hide();
        }
        if (this._activeTab() === 'heatmaps') this._render();
    }

    _syncDayMarks() {
        for (const row of Object.values(this.rows || {}))
            if (row.box.get_parent()) row.chart.highlight(this.hoverDay,this.selected?.day || this.crossPin);
    }

    _dayInfo(src, day, detail) {
        const data = this.dataSources[src] || {};
        const today = sourceToday(src,data,this.today,this.snap?.today);
        if (day > today) return 'Future date';
        if (src==='languages') return practiceInfo(this.practiceCache,day);
        if (src !== 'activitywatch' && !hasHistory(src,data) && !detail?.count) return 'No data yet';
        return dayQuantity(src,day,data,detail);
    }

    _showTooltip(body, x, y, actor) {
        if (!body || !actor) { this.tip.hide(); return; }
        if (this.tip.get_text() !== body) this.tip.set_text(body);
        const m = Main.layoutManager.findMonitorForActor(actor) || Main.layoutManager.primaryMonitor;
        if (!m) return;
        this.tip.show();
        const [, , w, h] = this.tip.get_preferred_size();
        this.tip.set_position(Math.max(m.x, Math.min(x + 12, m.x + m.width - w)),
            Math.max(m.y, Math.min(y + 18, m.y + m.height - h)));
    }

    _hoverSchedule(body, x, y, actor) {
        if (!body || !this.p('tooltips') || this._activeTab() !== 'schedule') {
            this.tip.hide();
            return;
        }
        this._showTooltip(body, x, y, actor);
    }

    _hover(src, day, x, y, actor) {
        if (this._activeTab() !== 'heatmaps') { this.tip.hide(); return; }
        if (day && this.hoverDay===day && this.hoverSource===src && this.tip.visible &&
            this.tooltipSources===this.dataSources && this.p('tooltips')) {
            this._showTooltip(this.tip.get_text(),x,y,actor);
            return;
        }
        if (!day && this.hoverSource && this.hoverSource !== src) return;
        if (this.hoverDay !== day || this.hoverSource !== src) {
            this.hoverDay = day;
            this.hoverSource = day ? src : null;
            this._syncDayMarks();
        }
        if (!day || !this.p('tooltips') || day === this.selected?.day) { this.tip.hide(); return; }
        const data = this.dataSources[src] || {};
        this.tooltipSources=this.dataSources;
        const info = this._dayInfo(src,day);
        const visibleSources = this._orderedSources().filter(s => s !== 'combined' &&
            (this.p('show-' + s) || (src === 'combined' && CORE.includes(s))));
        const otherSources = src === 'combined' ? visibleSources : visibleSources.filter(s => s !== src);
        const headline = prettyDate(day) + '   ·   ' + (src !== 'combined' && LABEL[src] ? LABEL[src] + ': ' : '') + info;
        const breakdown = otherSources.length
            ? '\n' + otherSources.map(s => LABEL[s] + ': ' + this._dayInfo(s,day)).join('\n')
            : '';
        const cachedOffline = data.status === 'disconnected' && Boolean(data.last_success);
        const extra = this.p('tooltip-detail') === 'full' && data.status &&
            !['connected','cached','demo'].includes(data.status) && !cachedOffline
            ? '\n' + (STATUS[data.status] || '') : '';
        this._showTooltip(headline + breakdown + extra, x, y, actor);
    }

    _closeDetails() {
        this._releaseDayFocus();
        const chart = this.rows?.[this.selected?.src]?.chart.actor;
        const focus = global.stage?.get_key_focus?.();
        if (focus && this.detailBox?.contains(focus)) chart?.grab_key_focus();
        this.selected = null;
        this.hoverDay = this.hoverSource = this.detailResponse = null;
        this.detailTicket = (this.detailTicket || 0) + 1;
        this.detailBox?.hide();
        if (this.sidebarButton && this._activeTab()==='heatmaps') {
            this.sidebarButton.accessible_name='Show day details';
            setStyleClass(this.sidebarButton,'lp-button lp-action');
        }
        this.tip?.hide();
        this._syncDayMarks();
        this._updateHeaderVisibility();
    }
    _select(src,day) {
        if (!this._canOpenTab('heatmaps')) return;
        if (this.p('click-behavior') === 'none') return;
        this.tip.hide();
        if (this.selected?.day === day) {
            this.crossPin=null;
            this._closeDetails();
            return;
        }
        this._rememberDay(day);
        this.crossPin=null;
        this.selected = {src,day};
        this.detailResponse = this.lastDay?.snapshot===this.snap && this.lastDay?.src===src &&
            this.lastDay.day===day && !this.p('demo') ? this.lastDay.response : null;
        this.hoverDay = this.hoverSource = null;
        if (this._activeTab()!=='heatmaps') this._setDesktopTab('heatmaps');
        else if (this.calendarRange && (day<this.calendarRange.start || day>this.calendarRange.end)) this._render();
        else {
            this._syncDayMarks();
            this._updateHeaderVisibility();
            if (this.calendarRange) {
                this._updateCalendarControls(this.calendarRange,this._calendarAnchor(this.today));
                if (this.p('click-behavior')==='detail') {
                    this.dayContext=this._dayContext(day,Themes.getTheme(this.p('theme')));
                    this._renderDayPopup();
                }
            }
        }
        if (!this.selected) return;
        if (this.p('click-behavior') === 'detail') this._dayDetails(true);
        else this._focusDay(this.rows[src].chart.actor);
    }

    _dayDetails(opening=false) {
        const {src,day} = this.selected;
        const ticket = this.detailTicket = (this.detailTicket || 0) + 1;
        if (opening) {
            if (!this.detailBox.visible) this._renderDayPopup();
            this.detailScroll.vscroll.adjustment.value = 0;
            // Focusing the container restyles every record and link in St.
            this._focusDay(this.closeDayButton || this.detailBox);
            if (this.p('animations')) {
                this.detailBox.opacity = 180;
                this.detailBox.ease({opacity:255,duration:100,mode:Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
        if (src==='languages' || (opening && this.detailResponse)) return;
        const snapshot=this.snap;
        if (!this.p('demo') && day <= this.today) this._ctl(['day',src,day,'--journal-note'],response => {
            if (this.dead || this.p('demo') || this.detailTicket !== ticket) return;
            this.detailResponse = response;
            this.lastDay = {snapshot,src,day,response};
            this._renderDayPopup();
        });
    }

    _openDailyNote() {
        const pin = this.selected;
        if (!pin || !this.detailResponse?.journal_note || this.p('demo')) return;
        this._ctl(['day','journal',pin.day,'--journal-note'],response => {
            if (this.selected !== pin || this.dead || this.p('demo')) return;
            const note = response.journal_note;
            if (!note || !GLib.path_is_absolute(note)) {
                this.noteButton.hide();
                this._notice('The daily note is no longer available.');
                return;
            }
            try { Gio.AppInfo.launch_default_for_uri('obsidian://open?path=' + encodeURIComponent(note),null); }
            catch (err) { this._notice('Could not open Obsidian.'); }
        });
    }

    _renderDayPopup() {
        const {src,day} = this.selected;
        const theme = Themes.getTheme(this.p('theme'));
        const light = Boolean(theme.light);
        const popCls = ['lp-day-popup', 'lp-popup-' + theme.id];
        if (light) popCls.push('lp-light');
        if (theme.binaryOnly) popCls.push('lp-bw');
        setStyleClass(this.detailBox,popCls.join(' '));
        this.detailActions.vertical=!!this.detailResponse?.journal_note;
        const fontCss = theme.fontFamily ? ' font-family:' + theme.fontFamily + ';' : '';
        setStyle(this.detailBox, 'font-size:' + Math.max(9,Math.round(this.p('font-size') * this.p('scale') / 100)) + 'px;' + fontCss);
        this.detailTitle.set_text(this.dayContext?.summary?.day===day?this.dayContext.summary.title:prettyDate(day));
        const sources = this._orderedSources().filter(s => s !== 'combined' &&
            (this.p('show-' + s) || (src === 'combined' && CORE.includes(s))));
        this._fillDayContent(src,day,sources,this.detailResponse?.details || {});
        this.noteButton.visible = !this.p('demo') && Boolean(this.detailResponse?.journal_note);
        const mode = this._calendarMode();
        this.weekButton.visible = day <= this.today && mode !== 'week' && this.p('show-view-week') !== false;
        if (this.reviewButton) this.reviewButton.visible = day <= this.today;
        this.detailActions.visible = this.noteButton.visible || this.weekButton.visible || Boolean(this.reviewButton?.visible);
        this.detailBox.show();
        this._queueDayPosition();
    }

    _fillDayContent(src, day, sources, details) {
        const context=this.dayContext?.summary?.day===day?this.dayContext:null;
        const summary=context?.summary;
        this.detailProgress.visible=!!summary;
        if (summary) UI.dayProgress(this.detailProgress,summary,(...args)=>this._openWorkspace(...args));
        const shown=src==='languages' ? [] : sources.filter(s=>!context || s!=='super_productivity' || s===src ||
            details[s]?.entries || this.dataSources[s]?.last_error);
        const totalsKey=JSON.stringify(shown.map(s=>[s,context?.colors[s]]));
        if (this.detailTotals.contentKey!==totalsKey) {
            this.detailTotals.hide();
            this.detailTotals.destroy_all_children();
            this.detailTotalRows=shown.map(s=>UI.fact(this.detailTotals,LABEL[s],'',null,context?.colors[s]));
            this.detailTotals.visible=!!shown.length;
            this.detailTotals.contentKey=totalsKey;
        }
        shown.forEach((s,i)=>this.detailTotalRows[i].updateValue(this._dayInfo(s,day,details[s])));

        const practice = src==='languages' ? this.practiceCache.practice : null;
        const recordsKey=JSON.stringify([src,this.snap?.timezone,details,src==='languages' && day,
            practice && PRACTICE_KEYS.slice(1).map(k=>practice[k]?.[day])]);
        if (this.detailRecords.contentKey!==recordsKey) {
            this.detailRecords.hide();
            this.detailRecords.destroy_all_children();
            if (src==='languages') {
                this.detailRecords.add_actor(label('Language practice','lp-heading lp-records-title'));
                for (const key of PRACTICE_KEYS.slice(1))
                    UI.fact(this.detailRecords,PRACTICE[key],practice?.[key]?.[day] ? quantity(practice[key][day],'attempt') : '—');
                if (day<=this.today)
                    UI.add(this.detailRecords,UI.detailAction('View results ›','Open language results for this date',()=>this._openStats()));
            } else this._fillDayRecords(src,details);
            this.detailRecords.visible=this.detailRecords.get_n_children()>0;
            this.detailRecords.contentKey=recordsKey;
        }
        const events=(context?.events || []).slice(0,5);
        const agendaKey=JSON.stringify([day,events]);
        if (this.detailAgenda.contentKey!==agendaKey) {
            this.detailAgenda.hide();
            this.detailAgenda.destroy_all_children();
            if (events.length) this.detailAgenda.add_actor(label('Calendar','lp-heading lp-records-title'));
            for (const ev of events) {
                const timeStr = ev.allDay ? 'All day' : (ev.startTime || '');
                const txt = (timeStr ? timeStr + '   ' : '') + ev.title + ' (' + ev.calName + ')';
                const row=UI.add(this.detailAgenda,new St.BoxLayout({style_class:'lp-cal-up-row'}));
                UI.add(row,UI.dot(ev.calColor));
                const open=button(txt,()=>ev.habitId?this._inspectHabit(ev.habitId,day):this._openEvent(day,ev),null,'lp-link');
                wrap(open.get_child());
                UI.add(row,open,true);
            }
            this.detailAgenda.visible=!!events.length;
            this.detailAgenda.contentKey=agendaKey;
        }
        const state = this.dataSources[src];
        const error=state?.last_error && !(state.status==='disconnected' && state.last_success) ? state.last_error : '';
        this.detailError.set_text(error);
        this.detailError.visible=!!error;
    }

    _fillDayRecords(src,details) {
        const events = Object.entries(details).flatMap(([source,d]) => d.events.map(e => ({...e,source})));
        const entries = Object.values(details).reduce((n,d) => n + d.entries,0);
        if (events.length) this.detailRecords.add_actor(label(LABEL[src] + ' records','lp-heading lp-records-title'));
        events.sort((a,b) => (b.at || '').localeCompare(a.at || ''));
        for (const e of events.slice(0,8)) {
            const suffix = (e.source === 'readest' || e.source === 'journal') ? '   ·   ' + quantity(e.count,UNIT[e.source]) :
                (e.count > 1 ? '   ×' + e.count : '');
            const text = (e.at && e.source === 'github' ? 'Repository total   ' : e.at ? dateAt(e.at,this.snap?.timezone,'%H:%M') + '   ' : '') +
                (e.title || LABEL[e.source]) + suffix;
            if (/^https:\/\/(github\.com|(?:www\.)?chess\.com|lichess\.org)\//i.test(e.url)) {
                const link = button(text,() => {
                    try { Gio.AppInfo.launch_default_for_uri(e.url,null); }
                    catch (err) { this._notice('Could not open the link.'); }
                },null,'lp-link');
                ellipsize(link.get_child());
                this.detailRecords.add_actor(link);
            } else {
                const eventLabel = label(text);
                wrap(eventLabel);
                this.detailRecords.add_actor(eventLabel);
            }
        }
        if (entries > 8) this.detailRecords.add_actor(label('Latest 8 of ' + quantity(entries,'record'),'lp-muted'));
    }

    on_desklet_removed() {
        this._flushViews();
        this._closeCommands(false);
        this._endResize(false);
        if (this._customCursor !== null && this._customCursor !== undefined) this._setCursor(null);
        this._closeCalendarPanels?.(true);
        this._releaseDayFocus();
        this.dead = true;
        for (const id of this.timers.values()) GLib.source_remove(id);
        this.timers.clear();
        for (const [actor,id] of (this.gripSignals || [])) {
            try { actor.disconnect(id); } catch (e) {}
        }
        this.gripSignals = [];
        for (const [mon,id] of this.monitors) { mon.disconnect(id); mon.cancel(); }
        if (this.dragBeginSignal && this._draggable) this._draggable.disconnect(this.dragBeginSignal);
        if (this.dragCancelSignal && this._draggable) this._draggable.disconnect(this.dragCancelSignal);
        if (this.dragSignal && this._draggable) this._draggable.disconnect(this.dragSignal);
        if (this.layoutSignal) Main.layoutManager.disconnect(this.layoutSignal);
        if (this.workareaSignal && global.display?.disconnect) global.display.disconnect(this.workareaSignal);
        if (this.lockDeskletsSignal && global.settings?.disconnect) global.settings.disconnect(this.lockDeskletsSignal);
        if (this.dayPlacement) global.stage.disconnect(this.dayPlacement);
        if (this.dayScrollSignal) this.scroll.vscroll.adjustment.disconnect(this.dayScrollSignal);
        this.cancellable.cancel();
        for (const proc of this.childrenProc) { try { proc.force_exit(); } catch (e) {} }
        this.childrenProc.clear();
        for (const row of Object.values(this.rows)) row.chart.dispose();
        this.scheduleView?.dispose();
        this.tasksView?.dispose();
        this.habitsView?.dispose();
        this.summaryCard?.actor.destroy();
        this.tip.destroy();
        // Guard against Cinnamon's 500ms DESKLET_DESTROY_TIME race: if a reloaded desklet
        // has already registered in Main.settingsManager under the same uuid/instanceId,
        // restore its registration after finalize() so D-Bus updateSetting never hits null.
        const reg = Main.settingsManager?.uuids?.[this.settings?.uuid];
        const instId = this.settings?.instanceId;
        const activeReg = instId !== undefined ? reg?.[instId] : null;
        this.settings.finalize();
        if (reg && activeReg && activeReg !== this.settings) {
            reg[instId] = activeReg;
        }
    }
}
function main(metadata, id) { return new Lifeprint(metadata, id); }
