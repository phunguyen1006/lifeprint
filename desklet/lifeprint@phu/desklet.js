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
const Themes = require('./themes');
const {Heatmap} = require('./heatmap');
const {example} = require('./demo');
const {SummaryCard, SLOT_KEYS, MONTH_SLOT_KEYS, WEEK_SLOT_KEYS, selectedMetrics, metricValue, weekRange,
    weekMetricValue, monthMetricValue, rangeTotals, hasHistory, sourceToday, amount, computerTime} = require('./summary');

const CORE = ['chess','anki','github','journal','readest','super_productivity'];
const TRACKED = [...CORE,'activitywatch','local_git'];
const SOURCES = [...TRACKED,'combined'];
const MIN_YEAR = 2023;
const FIRST_DAY = MIN_YEAR + '-01-01';
const CALENDAR_MODES = {year:'Year',month:'Month',week:'Week'};
const OVERVIEW_SLOTS = {year:SLOT_KEYS,month:MONTH_SLOT_KEYS,week:WEEK_SLOT_KEYS};
const LABEL = {all:'All sources',chess:'Chess',anki:'Anki',github:'GitHub',journal:'Journal',readest:'Readest',
    super_productivity:'Super Productivity',activitywatch:'ActivityWatch',local_git:'Local Git',combined:'Combined'};
const UNIT = {chess:'game',anki:'review',github:'commit',journal:'word',readest:'minute',
    super_productivity:'minute',activitywatch:'minute',local_git:'commit',combined:'active source'};
const STATUS = {pending:'Not synced',cached:'Cached',connected:'Synced',disconnected:'Offline',
    needs_configuration:'Setup needed',authentication_required:'Sign-in needed',rate_limited:'Rate limited',
    syncing:'Syncing…',error:'Sync failed',demo:'Demo'};
const CHESS_KEYS = ['chess-provider','chesscom-user','lichess-user'];
const SOURCE_KEYS = [...CHESS_KEYS,'anki-port','anki-decks','anki-rollover',
    'anki-all-types','github-user','journal-vault','readest-path','super-productivity-path','activitywatch-path',
    'local-repos','local-email','timezone'];
const TIMING = ['auto-sync',...TRACKED.map(s => 'interval-' + s),'retry-max'];
const LEVELS = TRACKED.map(s => 'thresholds-' + s);
const BACKEND = ['enabled',...SOURCE_KEYS,...TIMING,...LEVELS];
const VISUAL = ['grid-columns','grid-rows','heatmap-order','fit-screen','allow-desktop-resize','custom-width','custom-height','show-headings','show-stats',
    'show-summary',...SLOT_KEYS,...MONTH_SLOT_KEYS,...WEEK_SLOT_KEYS,
    'calendar-mode','show-view-year','show-view-month','show-view-week','auto-hide-header','show-calendar-axes','display-year','theme','opacity','scale','cell-size','cell-gap','radius','section-gap','font-size',
    'tooltips','tooltip-detail','animations','click-behavior','demo',
    ...SOURCES.map(s => 'color-' + s),...SOURCES.map(s => 'show-' + s)];
const VIEW_MODE_KEYS = new Set(['show-view-year','show-view-month','show-view-week']);
const NON_VISUAL_SETTINGS = new Set(['allow-desktop-resize','auto-hide-header','tooltip-detail','animations','click-behavior']);
const RENDER_KEYS = new Set(['enabled',...VISUAL.filter(k => !NON_VISUAL_SETTINGS.has(k))]);
const FIT_LAYOUT_KEYS = new Set(['grid-columns','grid-rows','show-summary',...SLOT_KEYS,...MONTH_SLOT_KEYS,...WEEK_SLOT_KEYS,
    ...SOURCES.map(s => 'show-' + s),'show-headings','show-stats','show-calendar-axes','scale','font-size','section-gap']);
const FLAT_STATS = {total:0,active:0,current:0,longest:0,average:0,week:0,month:0,best:null,cuts:[1,2,3]};
const path = (...parts) => GLib.build_filenamev(parts);
const file = name => Gio.File.new_for_path(name);
const dateFormat = new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const prettyDate = day => dateFormat.format(new Date(day + 'T00:00:00Z'));
const quantity = (n,unit) => amount(n) + ' ' + unit + (n === 1 ? '' : 's');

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
    if (day > today || !known || (src === 'activitywatch' && !Object.hasOwn(data.days || {},day)))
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
    if (!actor || actor._lpStyle === css) return;
    actor._lpStyle = css;
    actor.set_style(css);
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
    if (count <= 0) return {cols:1,totalRows:0,visibleRows:0};
    let cols = prefCols > 0 ? prefCols : (prefRows > 0 ? Math.ceil(count / prefRows) : 1);
    cols = Math.max(1,Math.min(cols,count));
    const totalRows = Math.ceil(count / cols);
    const visibleRows = prefRows > 0 ? Math.min(prefRows,totalRows) : 0;
    return {cols,totalRows,visibleRows};
}

function cardGeometry(monitorWidth, uiScale, zoom, cellSize, gap, cols=1, sectionGap=12, opts={}) {
    const columns = Math.max(1,cols);
    const density = zoom / 100;
    const scale = uiScale * density;
    const padding = Math.max(8,Math.round(14*density));
    const edges = Math.ceil((padding*2+2)*uiScale);
    const scrollbar = Math.ceil(8*uiScale);
    const colGapCss = columns > 1 ? Math.max(8,Math.round((sectionGap+4)*density)) : 0;
    const colGapPx = Math.ceil(colGapCss*uiScale);
    const rowGapPx = Math.ceil(Math.round(sectionGap*density)*uiScale);
    const totalGaps = (columns-1)*colGapPx;
    const screenCap = Math.max(columns+edges+scrollbar,Math.floor(monitorWidth-28*uiScale));
    const boundMaxW = opts.maxWidth > 0
        ? Math.max(columns+edges+scrollbar,Math.min(Math.floor(monitorWidth-12*uiScale),Math.floor(opts.maxWidth)))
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
    let maxChartHeight = 0;

    const showAxes = opts.showAxes !== false;
    if (customW > 0) {
        const hardMaxW = fitScreen ? boundMaxW : Math.max(boundMaxW,Math.floor(monitorWidth-12*uiScale));
        width = Math.max(minWidth,Math.min(customW,hardMaxW));
        stretch = true;
        if (rowMaxChartH > 0 && targetHeight > 0) {
            const tempContent = Math.max(columns,width-edges);
            const tempPlot = Math.max(1,Math.floor((Math.max(columns,tempContent-scrollbar)-totalGaps)/columns));
            const left = showAxes ? Math.min(32*scale,tempPlot*0.14) : 0;
            const widthPitch = (tempPlot-left)/53;
            const top = showAxes ? Math.min(20*scale,Math.max(11*scale,Math.floor(rowMaxChartH*0.2))) : 0;
            const heightPitch = (rowMaxChartH-top)/7;
            if (heightPitch >= widthPitch*0.82) maxChartHeight = rowMaxChartH;
        }
    } else if (targetHeight > 0 && rowMaxChartH > 0) {
        stretch = true;
        maxChartHeight = rowMaxChartH;
        const top = showAxes ? Math.min(20*scale,Math.max(11*scale,Math.floor(rowMaxChartH*0.2))) : 0;
        const heightPitch = Math.max(3.2*scale,(rowMaxChartH-top)/7);
        const singlePlot = Math.ceil((showAxes ? 32*scale : 0) + 54*heightPitch);
        const desired = Math.max(minWidth,columns*singlePlot+totalGaps+edges+scrollbar);
        width = Math.min(desired,boundMaxW);
    } else {
        maxChartHeight = rowMaxChartH;
        let singlePlot = Math.ceil(Calendar.preferredWidth(cellSize,gap,scale) - (showAxes ? 0 : 32*scale));
        if (maxChartHeight > 0) {
            const sample = Calendar.geometry(opts.year || 2024,singlePlot,cellSize,gap,scale,maxChartHeight,false,2,showAxes);
            singlePlot = Math.min(singlePlot,Math.ceil(sample.left + (sample.columns+0.35)*sample.pitchX));
        }
        const desired = Math.max(Math.ceil(280*uiScale),columns*singlePlot+totalGaps+edges+scrollbar);
        width = Math.min(desired,boundMaxW);
    }

    const content = Math.max(columns,width-edges);
    const gridAvail = Math.max(columns,content-scrollbar);
    const plot = Math.max(1,Math.floor((gridAvail-totalGaps)/columns));
    return {width,content,plot,scale,padding,density,columns,colGapPx,rowGapPx,maxChartHeight,stretch,targetHeight,edges};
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
        this.ready = true;
    }

    p(key) { return this['option_' + key]; }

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

    _overviewMode() {
        return this._calendarMode();
    }

    _gridItems(metrics=this._summaryMetrics(this._overviewMode())) {
        const sources = this._orderedSources().filter(src => this.p('show-' + src));
        return this.p('show-summary') && metrics.length ? ['summary',...sources] : sources;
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
            reactive:true,track_hover:true,style_class:'lp-frame'
        });
        this.root = new St.BoxLayout({vertical:true,style_class:'lifeprint',x_expand:true,y_expand:true});
        this.frame.add_child(this.root);
        this.header = new St.BoxLayout({style_class:'lp-toolbar'});
        this.root.add_actor(this.header);
        this.brand = new St.BoxLayout({style_class:'lp-brand'});
        this.title = label('Lifeprint','lp-title');
        this.brand.add_actor(this.title);

        this.modeBar = new St.BoxLayout({style_class:'lp-segmented lp-calendar-modes',y_align:Clutter.ActorAlign.CENTER});
        this.calendarButtons = {};
        for (const [mode,title] of Object.entries(CALENDAR_MODES)) {
            const control = button(title,() => this._setCalendarMode(mode),null,'lp-button lp-mode-button');
            control.accessible_name = title + ' calendar';
            this.calendarButtons[mode] = control;
            this.modeBar.add_actor(control);
        }
        this.brand.add_actor(this.modeBar);
        this.stateBadge = label('','lp-muted');
        this.stateBadge.hide();
        this.brand.add_actor(this.stateBadge);
        this.header.add(this.brand,{expand:true,x_fill:false,x_align:St.Align.START});

        this.actions = new St.BoxLayout({style_class:'lp-actions'});
        this.header.add(this.actions,{x_fill:false,x_align:St.Align.END});

        const periodGroup = new St.BoxLayout({style_class:'lp-year-group'});
        this.previousButton = button('Previous year',() => this._moveCalendar(-1),'go-previous-symbolic','lp-button lp-year-arrow');
        this.periodButton = button('Return to current year',() => this._setYear(0),null,'lp-button lp-year-number');
        ellipsize(this.periodButton.get_child());
        this.nextButton = button('Next year',() => this._moveCalendar(1),'go-next-symbolic','lp-button lp-year-arrow');
        periodGroup.add_actor(this.previousButton);
        periodGroup.add_actor(this.periodButton);
        periodGroup.add_actor(this.nextButton);
        this.actions.add_actor(periodGroup);

        const tools = new St.BoxLayout({style_class:'lp-actions'});
        const iconFile = path(this.deskletDir,'stats-symbolic.svg');
        const statsIcon = GLib.file_test(iconFile,GLib.FileTest.IS_REGULAR)
            ? Gio.FileIcon.new(file(iconFile))
            : 'power-statistics-symbolic';
        this.statsButton = button('Statistics',() => this._openStats(),statsIcon,'lp-button lp-action');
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
        this.actions.add_actor(tools);

        this.scroll = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
            vscrollbar_policy:Gtk.PolicyType.AUTOMATIC,overlay_scrollbars:true});
        this.body = new St.BoxLayout({vertical:true});
        this.scroll.add_actor(this.body);
        this.root.add(this.scroll,{expand:true,x_fill:true,y_fill:true});

        this.gridLayout = new Clutter.GridLayout();
        this.gridBox = new St.Widget({layout_manager:this.gridLayout});
        this.body.add_actor(this.gridBox);
        this.summaryCard = new SummaryCard();

        for (const src of SOURCES) {
            const box = new St.BoxLayout({vertical:true,style_class:'lp-section'});
            const line = new St.BoxLayout({style_class:'lp-section-head'});
            const identity = new St.BoxLayout({style_class:'lp-source'});
            const dot = new St.Widget({style_class:'lp-source-dot',y_align:Clutter.ActorAlign.CENTER});
            const heading = label(LABEL[src],'lp-heading');
            identity.add_actor(dot);
            identity.add_actor(heading);
            line.add_actor(identity);
            const total = new St.Label({
                text:'',style_class:'lp-total',
                x_expand:true,x_align:Clutter.ActorAlign.END,y_align:Clutter.ActorAlign.CENTER
            });
            ellipsize(total);
            line.add_child(total);
            box.add_actor(line);
            const chart = new Heatmap((day,x,y,actor) => this._hover(src,day,x,y,actor),day => this._select(src,day));
            box.add_actor(chart.actor);
            this.rows[src] = {box,line,identity,dot,total,chart};
        }

        this._buildDayPopup();

        this.noticeLabel = label('','lp-notice');
        wrap(this.noticeLabel);
        this.root.add_actor(this.noticeLabel);
        this.noticeLabel.hide();

        const resizeEnabled = Boolean(this.p('allow-desktop-resize'));
        this.rightGrip = new St.Widget({
            style_class:'lp-resize-right',reactive:resizeEnabled,visible:resizeEnabled,track_hover:true,
            x_expand:true,y_expand:true,x_align:Clutter.ActorAlign.END,y_align:Clutter.ActorAlign.FILL
        });
        this.bottomGrip = new St.Widget({
            style_class:'lp-resize-bottom',reactive:resizeEnabled,visible:resizeEnabled,track_hover:true,
            x_expand:true,y_expand:true,x_align:Clutter.ActorAlign.FILL,y_align:Clutter.ActorAlign.END
        });
        this.cornerGrip = new St.Widget({
            style_class:'lp-resize-corner',reactive:resizeEnabled,visible:resizeEnabled,track_hover:true,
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
        const show = !this.p('auto-hide-header') || Boolean(this.frameHovered || this.selected);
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
        if (this.cornerGrip) {
            const cornerClasses = ['lp-resize-corner'];
            if (resizeEnabled && this.frameHovered) cornerClasses.push(light ? 'lp-hovered-light' : 'lp-hovered-dark');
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
        header.add_actor(button('Close day',() => this._closeDetails(),'window-close-symbolic','lp-button lp-action'));
        this.detailBox.add_actor(header);
        this.detailScroll = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
            vscrollbar_policy:Gtk.PolicyType.AUTOMATIC,overlay_scrollbars:true});
        this.detailContent = new St.BoxLayout({vertical:true,style_class:'lp-day-content'});
        this.detailScroll.add_actor(this.detailContent);
        this.detailBox.add(this.detailScroll,{expand:true,x_fill:true,y_fill:true});
        this.detailActions = new St.BoxLayout({style_class:'lp-day-actions'});
        this.noteButton = button('Open daily note',() => this._openDailyNote(),null,'lp-link');
        this.weekButton = button('View this week',() => this._viewWeek(this.selected.day),null,'lp-link');
        this.detailActions.add_actor(this.weekButton);
        this.detailActions.add_actor(this.noteButton);
        this.detailBox.add_actor(this.detailActions);
        this.dayLayer.connect('notify::allocation',() => this._queueDayPosition());
        this.dayScrollSignal = this.scroll.vscroll.adjustment.connect('notify::value',() => this._queueDayPosition());
        this.frame.connect('key-press-event',(actor,event) => this._onDayKey(event));
    }

    _onDayKey(event) {
        if (!this.selected || event.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
        this._closeDetails();
        return Clutter.EVENT_STOP;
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
        if (!this.dead && this.selected && this.detailBox.visible && !this.timers.has('day-position'))
            this._timer('day-position',0,() => this._positionDayPopup());
    }

    _positionDayPopup() {
        if (!this.selected || !this.detailBox.visible) return;
        const chart = this.rows[this.selected.src].chart;
        const rect = Calendar.dayBounds(chart.grid,this.selected.day);
        if (!rect || !chart.actor.has_allocation() || !this.dayLayer.has_allocation()) return;
        const [frameW,frameH] = this.dayLayer.get_size();
        const ui = global.ui_scale || 1;
        let left = 0, top = 0, right = frameW, bottom = frameH;
        const monitor = Main.layoutManager.findMonitorForActor(chart.actor);
        if (monitor) {
            const bounds = this._workBounds(monitor,ui);
            const [ok1,x1,y1] = this.dayLayer.transform_stage_point(bounds.workX,bounds.workY);
            const [ok2,x2,y2] = this.dayLayer.transform_stage_point(bounds.workX+bounds.workW,bounds.workY+bounds.workH);
            if (ok1 && ok2) {
                left = Math.max(left,x1); top = Math.max(top,y1);
                right = Math.min(right,x2); bottom = Math.min(bottom,y2);
            }
        }
        // Keep the range controls reachable while a day is pinned.
        if (this.header.has_allocation()) {
            const [hx,hy] = this.header.get_transformed_position();
            const [,hh] = this.header.get_transformed_size();
            const [ok,,headerEnd] = this.dayLayer.transform_stage_point(hx,hy+hh);
            if (ok && bottom-headerEnd >= 120*ui) top = Math.max(top,headerEnd);
        }
        const visibleW = right-left, visibleH = bottom-top;
        if (visibleW <= 0 || visibleH <= 0) return;
        const gap = Math.ceil(6*ui);
        const width = Math.max(1,Math.min(Math.round(355*ui),visibleW-gap*2));
        this.detailBox.set_width(width);
        const maxScroll = Math.max(24,Math.min(245,Math.floor(visibleH/ui)-98));
        this.detailScroll.set_style('max-height:' + maxScroll + 'px;');
        const height = this.detailBox.get_preferred_height(width)[1];
        const [ax,ay] = chart.actor.get_transformed_position();
        const [aw,ah] = chart.actor.get_transformed_size();
        const [x,y,w,h] = rect;
        const sx = aw / chart.grid.width, sy = ah / chart.grid.height;
        const [ok,lx,ly] = this.dayLayer.transform_stage_point(ax+x*sx,ay+y*sy);
        if (!ok) return;
        const [px,py] = popupPosition([lx-left,ly-top,w*sx,h*sy],width,height,visibleW,visibleH,gap);
        this.detailBox.set_position(Math.round(left+px),Math.round(top+py));
    }

    _cursorFor(axis) {
        if (!Cinnamon?.Cursor) return null;
        if (axis === 'x') return Cinnamon.Cursor.RESIZE_RIGHT;
        if (axis === 'y') return Cinnamon.Cursor.RESIZE_BOTTOM;
        return Cinnamon.Cursor.RESIZE_BOTTOM_RIGHT;
    }

    _setCursor(cursor) {
        if (!Cinnamon) return;
        try {
            if (cursor !== null && cursor !== undefined && typeof global.set_cursor === 'function')
                global.set_cursor(cursor);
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
            this._updateFrameClasses();
            return Clutter.EVENT_PROPAGATE;
        });
        listen(this.frame,'leave-event',() => {
            this.frameHovered = false;
            this._updateFrameClasses();
            return Clutter.EVENT_PROPAGATE;
        });
        const bindGrip = (grip, axis) => {
            const cursor = this._cursorFor(axis);
            listen(grip,'enter-event',() => {
                if (!this.resizing && this.p('allow-desktop-resize')) this._setCursor(cursor);
                return Clutter.EVENT_PROPAGATE;
            });
            listen(grip,'leave-event',() => {
                if (!this.resizing) this._setCursor(null);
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
        const [startX,startY] = event.get_coords();
        let [startW,startH] = this.root.get_size();
        if (!(startW > 0)) startW = this.lastRenderWidth || 640;
        if (!(startH > 0)) startH = this.lastRenderHeight || 420;
        const prevInhibit = this._draggable ? Boolean(this._draggable.inhibit) : false;
        if (this._draggable) this._draggable.inhibit = true;

        let modal = false;
        if (typeof Main.pushModal === 'function') {
            try { modal = Boolean(Main.pushModal(grip)); } catch (e) { modal = false; }
        }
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
        const type = event.type();
        if (type === Clutter.EventType.MOTION) {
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
        if (this._draggable) {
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
        add('Sync all sources',() => this.refreshAll());
        add('Sync selected source',() => this._refresh(this.selected?.src || 'all'));
        add('Open statistics',() => this._openStats());
        add('Fit to screen',() => this.fitToScreen());
        add('Reset automatic size',() => this.resetSize());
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
        this._ensureSettingsRegistered();
        this._ensureValidOrder();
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
        this._timer('check',5000,() => {
            this._ensureSettingsRegistered();
            this._checkSnapshot();
            this._checkHealth();
            if (this.today !== this._today()) this._render();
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
            this.snap = obj;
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

    _changed(key) {
        if (!this.ready || this.dead || this.mirroring) return;
        if (BACKEND.includes(key)) this.edits.add(key);
        if (CHESS_KEYS.includes(key)) this._timer('chess-config',1100,() => this._saveChess());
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
        if (key === 'allow-desktop-resize') {
            if (!this.p('allow-desktop-resize') && this.resizing) this._endResize(false);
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
                this._setSetting('calendar-mode', enabledModes[0]);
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
        if (key === 'display-year' || key === 'demo' || key === 'click-behavior') this._closeDetails();
        if (key === 'demo') {
            this._notice('');
            this._stopSyncSpin();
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
        const demo = this.p('demo');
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
                    if (this.dead || this.p('demo') !== demo) return;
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
    saveSettings() { this._saveSection(['enabled']); }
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
        if (this.dead || !this.refreshIcon) return;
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
        const syncing = !this.p('demo') && Boolean(this.snap && TRACKED.some(s => this.snap.sources?.[s]?.status === 'syncing'));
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

    _openStats() {
        const currentYear = Math.max(MIN_YEAR, Number((this.today || this._today()).slice(0,4)));
        const y = this._clampYear(this.year || this.p('display-year'), currentYear);
        const args = [this.cli, 'stats-ui', '--year', String(y)];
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
        const currentYear = Math.max(MIN_YEAR, Number((this.today || this._today()).slice(0,4)));
        const next = y === 0 ? 0 : this._clampYear(y, currentYear);
        this.calendarDay = null;
        this._setSetting('display-year', next);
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
        const updates = [];
        if (mode === 'year' && anchorYear !== configuredYear) updates.push(['display-year',anchorYear]);
        updates.push(['calendar-mode',mode]);
        if (typeof this._setSettings === 'function') this._setSettings(updates);
        else for (const [k,v] of updates) this._setSetting(k,v);
        this.calendarDay = day >= today && anchorYear === configuredYear ? null : day;
        this._render();
    }

    _moveCalendar(delta) {
        const mode = this._calendarMode();
        if (mode === 'year') {
            this._year(delta);
            return;
        }
        const today = this.today || this._today();
        const day = Calendar.moveDate(this._calendarAnchor(today),mode,delta);
        if (!this._canShowRange(Calendar.rangeFor(mode,day),today)) return;
        this.calendarDay = day;
        this._closeDetails();
        this._render();
    }

    _updateCalendarControls(range, anchor) {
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
        if (this.modeBar) this.modeBar.visible = enabled.length > 0;
        for (const [id,control] of Object.entries(this.calendarButtons)) {
            control.visible = enabled.includes(id);
            setStyleClass(control, 'lp-button lp-mode-button' + (mode === id ? ' lp-active' : ''));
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
        const {cols,totalRows,visibleRows} = resolveGrid(visibleCount,this.p('grid-columns'),this.p('grid-rows'));
        const rows = visibleRows > 0 ? visibleRows : Math.max(1,totalRows);
        const density = this.p('scale') / 100;
        const scale = ui * density;
        const padding = Math.max(8,Math.round(14*density));
        const edges = Math.ceil((padding*2+2)*ui);
        const scrollbar = Math.ceil(8*ui);
        const sectionGap = this.p('section-gap');
        const colGapPx = cols > 1 ? Math.ceil(Math.max(8,Math.round((sectionGap+4)*density))*ui) : 0;
        const rowGapPx = Math.ceil(Math.round(sectionGap*density)*ui);
        const totalGaps = (cols-1)*colGapPx;
        const fontCss = Math.max(9,Math.round(this.p('font-size')*density));
        const headPx = (this.p('show-headings') || this.p('show-stats') || items[0] === 'summary')
            ? Math.ceil((fontCss*1.55 + 4)*ui)
            : 0;
        const headerPx = Math.max(Math.ceil((this.header?.vertical ? 62 : 30)*scale),
            this.header?.get_preferred_height?.(availW)?.[1] || 0);
        const chromePx = edges + headerPx + Math.ceil(16*ui);

        const maxPlotW = Math.max(60,Math.floor((availW - edges - scrollbar - totalGaps) / cols));
        const showAxes = this.p('show-calendar-axes') !== false;
        const left = showAxes ? Math.min(32*scale,maxPlotW*0.14) : 0;
        const maxWPitch = (maxPlotW - left) / 54;
        const maxChartH = Math.max(Math.ceil(36*scale),Math.floor((availH - chromePx - (rows-1)*rowGapPx) / rows) - headPx);
        const top = showAxes ? Math.min(20*scale,Math.max(11*scale,Math.floor(maxChartH*0.2))) : 0;
        const maxHPitch = (maxChartH - top) / 7;
        const bestPitch = Math.max(3.5*scale,Math.min(maxWPitch,maxHPitch));

        const bestSinglePlot = Math.ceil(left + 54*bestPitch);
        const bestW = Math.round(Math.min(availW,cols*bestSinglePlot + totalGaps + edges + scrollbar));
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
        this.today = this._today();
        const currentYear = Math.max(MIN_YEAR, Number(this.today.slice(0,4)));
        const anchor = this._calendarAnchor(this.today);
        const range = Calendar.rangeFor(this._calendarMode(),anchor);
        if (this.calendarRange?.mode !== range.mode || this.calendarRange?.start !== range.start) {
            this.hoverDay = this.hoverSource = null;
            this.tip.hide();
        }
        this.calendarRange = range;
        this.year = range.year;
        const dates = Calendar.rangeDates(range);
        const dateYears = [...new Set([range.start.slice(0,4),range.end.slice(0,4)])];
        const demo = this.p('demo');
        const enabled = this.p('enabled');
        const mode = this._overviewMode();
        const preview = range.mode === 'year';
        const week = mode === 'week' ? weekRange(anchor,this.today) : null;
        this.dataSources = demo ? example(this.year,this.today,week ? [...week.dates,...week.previous] : []) : this.snap?.sources || {};
        this.title.set_text('Lifeprint');
        if (this.stateBadge) {
            const stateText = !enabled ? '· Paused' : demo ? '· Demo' : '';
            this.stateBadge.set_text(stateText);
            this.stateBadge.visible = Boolean(stateText);
        }
        const theme = Themes.getTheme(this.p('theme'));
        const light = Boolean(theme.light);
        const ui = global.ui_scale || 1;
        const monitor = Main.layoutManager?.findMonitorForActor?.(this.actor) || Main.layoutManager?.primaryMonitor;
        this._lastMonitorIndex = monitor?.index;
        const bounds = this._workBounds(monitor,ui);

        const metrics = this._summaryMetrics(mode);
        const items = enabled ? this._gridItems(metrics) : [];
        if (this.selected && (!items.includes(this.selected.src) || this.selected.day < range.start || this.selected.day > range.end))
            this._closeDetails();
        const {cols,totalRows,visibleRows} = resolveGrid(items.length,this.p('grid-columns'),this.p('grid-rows'));
        const rowsForFit = visibleRows > 0 ? visibleRows : totalRows;
        const sectionGap = this.p('section-gap');
        const font = this.p('font-size');
        const densityEst = this.p('scale') / 100;
        const fontCss = Math.max(9,Math.round(font*densityEst));
        const showHeadLine = Boolean(this.p('show-headings') || this.p('show-stats'));
        const headPx = showHeadLine ? Math.ceil((fontCss*1.55 + 4)*ui) : 0;
        const padEst = Math.max(8,Math.round(14*densityEst));
        const edgesEst = Math.ceil((padEst*2 + 2)*ui);
        const headerPxEst = Math.max(
            Math.ceil((this.header?.vertical ? 60 : 30)*ui*densityEst),
            this.header?.get_preferred_height?.(-1)?.[1] || 0
        );
        const chromePx = edgesEst + headerPxEst + Math.ceil(16*ui);

        const fitScreen = Boolean(this.p('fit-screen'));
        const showAxes = this.p('show-calendar-axes') !== false;
        const liveW = this.liveResize ? this.liveResize.width : (this.p('custom-width') || 0);
        const liveH = this.liveResize ? this.liveResize.height : (this.p('custom-height') || 0);

        const {width,content,plot,scale,padding,density,colGapPx,rowGapPx,maxChartHeight,stretch,targetHeight} = cardGeometry(
            monitor?.width || 1000,ui,this.p('scale'),this.p('cell-size'),this.p('cell-gap'),cols,sectionGap,
            {
                maxWidth: fitScreen ? bounds.maxWidth : 0,
                maxHeight: fitScreen ? bounds.maxHeight : 0,
                customWidth: liveW,
                customHeight: liveH,
                fitScreen,
                showAxes,
                rows: rowsForFit,
                headPx,
                chromePx,
                year: this.year
            }
        );

        const rootCls = ['lifeprint', 'lp-theme-' + theme.id];
        if (light) rootCls.push('lp-light');
        if (theme.binaryOnly) rootCls.push('lp-bw');
        setStyleClass(this.root, rootCls.join(' '));
        this._updateFrameClasses();
        const tipCls = ['lp-tooltip', 'lp-tooltip-' + theme.id];
        if (light) tipCls.push('lp-tooltip-light');
        if (theme.binaryOnly) tipCls.push('lp-bw');
        setStyleClass(this.tip, tipCls.join(' '));
        const fontFamilyCss = theme.fontFamily ? ` font-family:${theme.fontFamily};` : '';
        setStyle(this.tip, theme.fontFamily ? `font-family:${theme.fontFamily};` : '');
        const bg = theme.surfaceRgb.join(',');
        const surfaceAlpha = theme.seamless ? 0 : (this.p('opacity') / 100);
        setStyle(this.root, `padding:${padding}px; background-color:rgba(${bg},${surfaceAlpha}); ` +
            `font-size:${Math.max(9,Math.round(font*density))}px;${fontFamilyCss}`);
        if (this.selected && this.detailBox?.visible) this._renderDayPopup();
        this.root.set_width(width);
        this.root.set_height(targetHeight > 0 ? targetHeight : -1);
        setStyle(this.title, `font-size:${Math.max(13,Math.round((font+3)*density))}px;`);
        setStyle(this.body, `spacing:${Math.round(sectionGap*density)}px; padding-right:${Math.ceil(4*ui)}px;`);

        this._updateCalendarControls(range,anchor);
        this._layoutHeader(content,ui);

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
        this.gridLayout.set_column_spacing(colGapPx);
        this.gridLayout.set_row_spacing(rowGapPx);
        this.gridBox.visible = items.length > 0;

        let sampleChartHeight = 0;
        let sampleHeadVisible = false;
        for (const src of items) {
            if (src === 'summary') continue;
            const row = this.rows[src];
            row.box.set_width(plot);
            const data = this.dataSources[src] || {};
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
            const accent = Themes.effectiveAccent(theme, color(this.p('color-' + src)));
            const colorCSS = theme.binaryOnly ? theme.inkHex : ('rgb(' + accent.map(v => Math.round(v*255)).join(',') + ')');
            const dotSharp = ['bw_pattern', 'brutalist', 'pixel', 'chamfer'].includes(theme.cellShape);
            setStyle(row.dot, `background-color:${colorCSS}; border-radius:${dotSharp ? 0 : 6}px;`);
            row.identity.visible = this.p('show-headings');
            const cachedOffline = data.status === 'disconnected' && Boolean(data.last_success);
            const known = hasHistory(src,data) || Boolean(stats.active);
            const counts = this.p('show-stats') && known;
            const state = STATUS[data.status] || STATUS.pending;
            const needsAttention = src !== 'combined' && !['connected','cached','demo'].includes(data.status) && !cachedOffline;
            const totals = preview ? stats : rangeTotals(data,elapsed);
            const total = src === 'activitywatch' ? (!preview && !totals.recorded ? '—' : computerTime(totals.total)) :
                src === 'combined' ? quantity(totals.active,'active day') : quantity(totals.total,UNIT[src]);
            row.total.set_text(counts ? total : needsAttention ? state : '');
            row.line.visible = row.identity.visible || Boolean(row.total.get_text());
            sampleHeadVisible = sampleHeadVisible || row.line.visible;
            const values = range.mode !== 'year' ? Object.fromEntries(dates.map(day => [day,weekCellValue(src,data,day,today,known)])) : null;
            const cutsByYear = dateYears.length > 1 ? Object.fromEntries(dateYears.map(year => [year,data.years?.[year]?.cuts])) : null;
            row.chart.update({
                range,width:plot,size:this.p('cell-size'),gap:this.p('cell-gap'),scale,fontSize:font,
                light,theme,accent,cuts:stats.cuts,cutsByYear,days,values,today,
                radius:Themes.effectiveRadius(theme, this.p('radius')),
                darkerLevels:src === 'activitywatch',
                maxHeight:maxChartHeight,stretch,showAxes
            });
            row.chart.highlight(this.hoverDay,this.selected?.day);
            sampleChartHeight = row.chart.grid?.height || sampleChartHeight;
        }
        if (items[0] === 'summary') {
            const summaryBandHeight = Calendar.geometry(this.year,plot,this.p('cell-size'),
                this.p('cell-gap'),scale,maxChartHeight,stretch,this.p('radius'),showAxes).height;
            if (!sampleChartHeight) sampleChartHeight = summaryBandHeight;
            const values = metrics.map(id => {
                if (week) return weekMetricValue(id,this.dataSources,week,this.snap?.today);
                if (mode === 'month') return monthMetricValue(id,this.dataSources,dates,this.today,this.snap?.today);
                return metricValue(id,this.dataSources,this.year,this.today);
            });
            this.summaryCard.update(values,plot,summaryBandHeight,ui,fontCss,{mode,showHeading:this.p('show-headings'),
                tooltips:this.p('tooltips')});
            sampleHeadVisible = sampleHeadVisible || this.p('show-headings');
        }

        const headerActual = this.header?.get_preferred_height?.(content)?.[1] || Math.ceil((this.header.vertical ? 64 : 30)*scale);
        const chromeActual = Math.ceil((padding*2+2)*ui) + headerActual + Math.ceil(12*ui);
        const availCardHeight = targetHeight > 0
            ? targetHeight
            : (fitScreen ? bounds.maxHeight : Math.max(240,(monitor?.height || 760) - Math.ceil(28*ui)));
        const monitorCapCss = Math.max(96,Math.floor((availCardHeight - chromeActual) / ui));
        let maxHeightCss = monitorCapCss;
        if (targetHeight === 0 && visibleRows > 0 && visibleRows < totalRows && sampleChartHeight > 0) {
            const headCss = sampleHeadVisible ? Math.round((font+10)*density) : 0;
            const rowCss = Math.ceil(sampleChartHeight/ui) + headCss;
            const gapCss = Math.round(sectionGap*density);
            maxHeightCss = Math.min(monitorCapCss,visibleRows*rowCss + (visibleRows-1)*gapCss + 4);
        }
        setStyle(this.scroll, `max-height:${maxHeightCss}px;`);

        this.lastRenderWidth = width;
        this.lastRenderHeight = targetHeight > 0
            ? targetHeight
            : (chromeActual + rowsForFit * ((sampleHeadVisible ? headPx : 0) + sampleChartHeight) + Math.max(0,rowsForFit-1)*rowGapPx);

        if (this.selected && this.p('click-behavior') === 'detail') this._renderDayPopup();
        this._syncStateIndicator();
    }

    _layoutHeader(content,uiScale) {
        this.actions.vertical = false;
        this.actions.remove_style_class_name('lp-actions-compact');
        if (this.actions.get_preferred_width(-1)[1] > content) {
            this.actions.add_style_class_name('lp-actions-compact');
        }
        const actionsWidth = this.actions.get_preferred_width(-1)[1];
        this.actions.vertical = actionsWidth > content;
        const toolbarWidth = this.brand.get_preferred_width(-1)[1] + actionsWidth;
        this.header.vertical = toolbarWidth + 12*uiScale > content;
    }

    _syncStateIndicator() {
        if (!this.refreshButton) return;
        const syncing = !this.p('demo') && TRACKED.some(s => this.snap?.sources?.[s]?.status === 'syncing');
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
            });
        } else {
            this.noticeLabel.hide();
        }
    }

    _syncDayMarks() {
        for (const row of Object.values(this.rows || {}))
            if (row.box.get_parent()) row.chart.highlight(this.hoverDay,this.selected?.day);
    }

    _dayInfo(src, day, detail) {
        const data = this.dataSources[src] || {};
        const today = sourceToday(src,data,this.today,this.snap?.today);
        if (day > today) return 'Future date';
        if (src !== 'activitywatch' && !hasHistory(src,data) && !detail?.count) return 'No data yet';
        return dayQuantity(src,day,data,detail);
    }

    _hover(src, day, x, y, actor) {
        if (!day && this.hoverSource && this.hoverSource !== src) return;
        if (this.hoverDay !== day || this.hoverSource !== src) {
            this.hoverDay = day;
            this.hoverSource = day ? src : null;
            this._syncDayMarks();
        }
        if (!day || !this.p('tooltips') || day === this.selected?.day) { this.tip.hide(); return; }
        const data = this.dataSources[src] || {};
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
        const body = headline + breakdown + extra;
        if (this.tip.get_text() !== body) this.tip.set_text(body);
        const m = Main.layoutManager.findMonitorForActor(actor) || Main.layoutManager.primaryMonitor;
        if (!m) return;
        this.tip.show();
        const [, , w,h] = this.tip.get_preferred_size();
        this.tip.set_position(Math.max(m.x,Math.min(x+12,m.x+m.width-w)),
            Math.max(m.y,Math.min(y+18,m.y+m.height-h)));
    }

    _closeDetails() {
        this._releaseDayFocus();
        const chart = this.rows?.[this.selected?.src]?.chart.actor;
        const focus = global.stage?.get_key_focus?.();
        if (focus && this.detailBox?.contains(focus)) chart?.grab_key_focus();
        this.selected = null;
        this.hoverDay = this.hoverSource = this.detailResponse = null;
        this.popupData = this.popupResponse = null;
        this.detailTicket = (this.detailTicket || 0) + 1;
        this.detailBox?.hide();
        this.tip?.hide();
        this._syncDayMarks();
        this._updateHeaderVisibility();
    }
    _select(src,day) {
        if (this.p('click-behavior') === 'none') return;
        this.tip.hide();
        if (this.selected?.day === day) {
            this._closeDetails();
            return;
        }
        this.selected = {src,day};
        this.detailResponse = null;
        this.hoverDay = this.hoverSource = null;
        this._syncDayMarks();
        this._updateHeaderVisibility();
        if (this.p('click-behavior') === 'detail') this._dayDetails(true);
        else this._focusDay(this.rows[src].chart.actor);
    }

    _dayDetails(opening=false) {
        const {src,day} = this.selected;
        const ticket = this.detailTicket = (this.detailTicket || 0) + 1;
        if (opening) {
            this._renderDayPopup();
            this.detailScroll.vscroll.adjustment.value = 0;
            this._focusDay(this.detailBox);
            if (this.p('animations')) {
                this.detailBox.opacity = 180;
                this.detailBox.ease({opacity:255,duration:100,mode:Clutter.AnimationMode.EASE_OUT_QUAD});
            }
        }
        if (!this.p('demo') && day <= this.today) this._ctl(['day',src,day,'--journal-note'],response => {
            if (this.dead || this.p('demo') || this.detailTicket !== ticket) return;
            this.detailResponse = response;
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
        setStyleClass(this.detailBox, popCls.join(' '));
        const fontCss = theme.fontFamily ? ' font-family:' + theme.fontFamily + ';' : '';
        setStyle(this.detailBox, 'font-size:' + Math.max(9,Math.round(this.p('font-size') * this.p('scale') / 100)) + 'px;' + fontCss);
        this.detailTitle.set_text(prettyDate(day));
        const sources = this._orderedSources().filter(s => s !== 'combined' &&
            (this.p('show-' + s) || (src === 'combined' && CORE.includes(s))));
        // Moving or resizing a pinned desklet should preserve its links, scroll position, and focus.
        const key = [src,day,this.today,...sources].join('/');
        if (this.popupData !== this.dataSources || this.popupKey !== key || this.popupResponse !== this.detailResponse) {
            this.popupData = this.dataSources;
            this.popupKey = key;
            this.popupResponse = this.detailResponse;
            this._fillDayContent(src,day,sources,this.detailResponse?.details || {});
        }
        this.noteButton.visible = !this.p('demo') && Boolean(this.detailResponse?.journal_note);
        const mode = this._calendarMode();
        this.weekButton.visible = day <= this.today && mode !== 'week' && this.p('show-view-week') !== false;
        this.detailActions.visible = this.noteButton.visible || this.weekButton.visible;
        this.detailBox.show();
        this._positionDayPopup();
        this._queueDayPosition();
    }

    _fillDayContent(src, day, sources, details) {
        this.detailContent.destroy_all_children();
        for (const s of sources) {
            const row = new St.BoxLayout({style_class:'lp-section-head'});
            row.add(label(LABEL[s],s === src ? 'lp-heading' : 'lp-muted'),{expand:true,x_fill:false,x_align:St.Align.START});
            const value = label(this._dayInfo(s,day,details[s]),'lp-stat-num',Clutter.ActorAlign.END);
            ellipsize(value);
            row.add_actor(value);
            this.detailContent.add_actor(row);
        }
        const events = Object.entries(details).flatMap(([source,d]) => d.events.map(e => ({...e,source})));
        const entries = Object.values(details).reduce((n,d) => n + d.entries,0);
        if (events.length) this.detailContent.add_actor(label(LABEL[src] + ' records','lp-heading lp-records-title'));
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
                this.detailContent.add_actor(link);
            } else {
                const eventLabel = label(text);
                wrap(eventLabel);
                this.detailContent.add_actor(eventLabel);
            }
        }
        if (entries > 8) this.detailContent.add_actor(label('Latest 8 of ' + quantity(entries,'record'),'lp-muted'));
        const state = this.dataSources[src];
        if (state?.last_error && !(state.status === 'disconnected' && state.last_success)) {
            const error = label(state.last_error,'lp-muted'); wrap(error); this.detailContent.add_actor(error);
        }
    }

    on_desklet_removed() {
        this._endResize(false);
        this._releaseDayFocus();
        this.dead = true;
        for (const id of this.timers.values()) GLib.source_remove(id);
        this.timers.clear();
        for (const [actor,id] of (this.gripSignals || [])) {
            try { actor.disconnect(id); } catch (e) {}
        }
        this.gripSignals = [];
        for (const [mon,id] of this.monitors) { mon.disconnect(id); mon.cancel(); }
        if (this.dragSignal) this._draggable.disconnect(this.dragSignal);
        if (this.layoutSignal) Main.layoutManager.disconnect(this.layoutSignal);
        if (this.workareaSignal && global.display?.disconnect) global.display.disconnect(this.workareaSignal);
        if (this.dayScrollSignal) this.scroll.vscroll.adjustment.disconnect(this.dayScrollSignal);
        this.cancellable.cancel();
        for (const proc of this.childrenProc) { try { proc.force_exit(); } catch (e) {} }
        this.childrenProc.clear();
        for (const row of Object.values(this.rows)) row.chart.dispose();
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
