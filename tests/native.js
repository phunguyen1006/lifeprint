'use strict';

// Run in CJS with Cinnamon's own typelibs. All settings and the shell registry
// below belong to this temporary process. Cairo renders to an offscreen surface.
imports.gi.versions.Clutter = '0';
imports.gi.versions.Gdk = '3.0';
imports.gi.versions.Gtk = '3.0';
imports.gi.versions.Soup = '3.0';
const {Gio, GLib, GObject, St, Clutter, Gdk} = imports.gi;
const Cairo = imports.cairo;
const Bytes = imports.byteArray;
const dataDir = GLib.get_user_data_dir();
const errors = [];
globalThis.global = {userdatadir:dataDir,settings:new Gio.Settings({schema_id:'org.cinnamon'}),
    logError:e => errors.push(String(e)),logWarning:e => errors.push(String(e)),
    log:()=>{},get_md5_for_string:text=>GLib.compute_checksum_for_string(GLib.ChecksumType.MD5,text,-1)};
globalThis._ = s => s;
imports.searchPath.unshift('/usr/share/cinnamon/js');
const FU = imports.misc.fileUtils;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Extension = imports.ui.extension;
const dir = GLib.build_filenamev([GLib.get_current_dir(),'desklet','lifeprint@phu']);
const mod = src => FU.requireModule('./' + src,dir);
const read = name => JSON.parse(Bytes.toString(GLib.file_get_contents(dir+'/'+name)[1]));
function assert(ok,msg) { if (!ok) throw new Error(msg); }
let passed = 0;
function group(name,fn) { fn(); passed++; print('OK  ' + name); }
const cal=mod('calendar'), themes=mod('themes'), ui=mod('desklet'), heat=mod('heatmap'), demo=mod('demo'), summary=mod('summary'), sched=mod('schedule'), tasks=mod('tasks'), habits=mod('habits');
const meta=read('metadata.json'), schema=read('settings-schema.json');

group('Cinnamon imports and native APIs',() => {
    assert(typeof ui.main==='function' && typeof heat.Heatmap==='function','main');
    assert(ui.Lifeprint.prototype instanceof imports.ui.desklet.Desklet,'base class');
    for (const method of ['get_context','get_surface_size','queue_repaint']) assert(typeof St.DrawingArea.prototype[method]==='function',method);
    assert(GObject.signal_lookup('repaint',St.DrawingArea.$gtype),'repaint signal');
    assert(typeof Clutter.Actor.prototype.transform_stage_point==='function','hit testing');
    for (const prop of ['hscrollbar-policy','vscrollbar-policy'])
        assert(St.ScrollView.list_properties().some(p=>p.name===prop),prop);
    assert(meta.uuid==='lifeprint@phu' && meta['prevent-decorations'],'metadata');
    const theme=new St.Theme();
    assert(theme.load_stylesheet(dir+'/stylesheet.css'),'Cinnamon can load the desklet CSS');
});
group('Settings schema, callbacks, and actual Cinnamon bindings',() => {
    const all = Object.entries(schema).filter(([k,v])=>v.type!=='layout');
    for(const [key,v] of all) {
        if (v.type === 'custom') {
            assert(['type', 'file', 'widget', 'description'].every(f => Object.hasOwn(v, f)), key);
            assert(GLib.file_test(dir + '/' + v.file, GLib.FileTest.IS_REGULAR), 'custom widget missing ' + v.file);
            continue;
        }
        const desc=Settings.SETTINGS_TYPES[v.type] || Settings.NON_SETTING_TYPES[v.type];
        assert(desc,'unknown setting '+key);
        assert(desc['required-fields'].every(f=>Object.hasOwn(v,f)),key);
        if(v.type==='button') assert(typeof ui.Lifeprint.prototype[v.callback]==='function',v.callback);
        if(v.type==='combobox') assert(Object.values(v.options).includes(v.default),key);
    }
    const layout=Object.values(schema.layout).filter(v=>v.type==='section').flatMap(s=>s.keys);
    assert(new Set(layout).size===all.length && layout.every(k=>k in schema),'layout keys');
    Extension.extensions.push({uuid:meta.uuid,meta,dir:Gio.File.new_for_path(dir)});
    Main.settingsManager=new Settings.SettingsManager();
    const context={}, native=new Settings.DeskletSettings(context,meta.uuid,1);
    assert(native.isReady,'settings not ready');
    for (const [k,v] of all) {
        if (!('default' in v)) continue;
        native.bind(k,'p_'+k);
        assert(JSON.stringify(context['p_'+k])===JSON.stringify(v.default),'bound '+k);
    }
    native.setValue('cell-size',11);
    assert(context['p_cell-size']===11,'real setting write/read');
    native.finalize();
    assert(errors.length===0, errors.join('\n'));
});
group('Rapid navigation applies immediately and saves one set of preferences',()=>{
    const desk=Object.create(ui.Lifeprint.prototype);
    const settings=desk.settings=new Settings.DeskletSettings(desk,meta.uuid,1);
    for (const k of ['desktop-tab','calendar-mode']) settings.bind(k,'option_'+k);
    let flush,writes=0;
    desk._timer=(name,ms,run)=>{ assert(name==='save-views' && ms>0,'defer disk access');flush=run; };
    const save=settings._saveToFile.bind(settings);
    settings._saveToFile=()=>{writes++;save();};
    desk._rememberView('desktop-tab','today');
    desk._rememberView('calendar-mode','week');
    desk._rememberView('desktop-tab','habits');
    assert(desk._activeTab()==='habits' && desk.p('calendar-mode')==='week' && !writes,'use latest pending choice');
    flush();
    assert(writes===1 && desk['option_desktop-tab']==='habits' &&
        desk['option_calendar-mode']==='week','one write updates both Cinnamon bindings');
    desk._rememberView('desktop-tab','tasks');
    desk._rememberView('desktop-tab','habits');
    flush();
    assert(writes===1,'returning to the persisted tab needs no write');
    desk._setSettings([['desktop-tab',schema['desktop-tab'].default],['calendar-mode',schema['calendar-mode'].default]]);
    settings.finalize();
});
group('Calendar coordinates across 400 Gregorian years',() => {
    let count=0;
    for(let year=2000;year<2400;year++) {
        const g=cal.geometry(year,640,9,3,1);
        assert(cal.iso(g,0)===year+'-01-01' && cal.iso(g,g.length-1)===year+'-12-31','year boundaries');
        for(let i=0;i<g.length;i++) {
            const [x,y,w,h]=cal.bounds(g,i);
            assert(cal.hit(g,x+w/2,y+h/2)===cal.iso(g,i),'wrong day');
            assert(cal.hit(g,x+w+0.05,y+h/2)===null,'gap');
            assert(x+w<=640.001 && y+h<=g.height,'clipping'); count++;
        }
        assert(cal.hit(g,0,0)===null && cal.hit(g,640,100)===null,'out of bounds');
    }
    assert(count===146097,'day count');
    assert(cal.geometry(2012,640,9,3,1).columns===54,'leap Sunday needs 54 columns');
    assert(cal.geometry(2100,640,9,3,1).length===365,'century rule');
});
group('Month and week grid dates, scaling, and hit testing',() => {
    const month = cal.rangeFor('month','2024-02-29');
    assert(month.start === '2024-02-01' && month.end === '2024-02-29','leap month boundaries');
    assert(cal.rangeDates(cal.rangeFor('month','2100-02-20')).length === 28,'February in a common century year');
    assert(cal.moveDate('2024-01-31','month',1) === '2024-02-29' &&
        cal.moveDate('2024-02-29','year',1) === '2025-02-28','month and year moves clamp to valid days');
    assert(cal.rangeTitle(month) === 'Feb 2024','English month title');
    const week = cal.rangeFor('week','2025-01-01');
    assert(week.start === '2024-12-30' && week.end === '2025-01-05','week spans both years');
    assert(cal.rangeTitle(week).includes('2024') && cal.rangeTitle(week).includes('2025'),'both years visible in the week title');
    assert(cal.moveDate('2024-03-10','week',1) === '2024-03-17','civil dates across DST');

    for (const [mode,anchor,rows,cols] of [['month','2021-02-14',2,14],['month','2024-02-29',2,15],['month','2026-11-29',2,15],
        ['month','2026-12-10',2,16],['week','2026-12-31',1,7],['week','2026-09-02',1,7]]) {
        const range = cal.rangeFor(mode,anchor);
        for (const [width,scale] of [[635,1],[117,0.7],[450,1.6],[930,2]]) {
            const expectedRows = mode === 'month' && width < 300 * scale ? 4 : rows;
            const expectedCols = mode === 'month' && width < 300 * scale ? Math.ceil(cal.rangeDates(range).length / 4) : cols;
            const grid = cal.rangeGeometry(range,width,9,3,scale,104,true,2);
            assert(grid.rows===expectedRows && grid.columns===expectedCols,'responsive multi-row month and 7-day week grid');
            assert(grid.cellWidth>0 && grid.cellHeight>0 && (expectedCols-1)*grid.pitchX+grid.cellWidth<=width+0.01,'positive responsive cells fit cleanly');
            const dates = cal.rangeDates(range);
            assert(grid.length === dates.length,'geometry covers the requested dates');
            for (const day of dates) {
                const [x,y,w,h] = cal.dayBounds(grid,day);
                assert(x+w<=width+0.01 && y+h<=grid.height+0.01,'every cell fits');
                assert(cal.hit(grid,x+w/2,y+h/2)===day,'rectangular hit test');
                assert(!cal.hit(grid,x+w+0.01,y+h/2),'horizontal gap');
            }
            if (grid.length % expectedCols)
                assert(!cal.hit(grid,(expectedCols-1)*grid.pitchX+grid.cellWidth/2,(expectedRows-1)*grid.pitchY+grid.cellHeight/2),'trailing blanks');
        }
    }
    const wk = cal.rangeGeometry(week,642,9,3,1.1,101,true,2);
    const mo = cal.rangeGeometry(month,642,9,3,1.1,101,true,2);
    assert(mo.rows===2 && mo.height<=101 && mo.cellWidth>=32 && mo.cellHeight>=36,'month fits 101px row budget with near-square tiles');
    assert(wk.rows===1 && wk.height<=101 && wk.cellHeight>=56,'week fits 101px row budget with zero scroll');
    assert(wk.cellRadius>mo.cellRadius && cal.rangeGeometry(week,635,9,3,1,105,true,0).cellRadius===0,'proportional cell corner radii respect zero');
    for (const mode of ['year','month','week']) {
        const compact = cal.rangeGeometry(cal.rangeFor(mode,'2025-01-03'),240,9,3,1.5,18,true,2);
        assert(compact.height <= 18 && compact.cellHeight > 0,'tight layouts keep every cell within the hard height budget');
    }
});
group('Pinned year overview, statistic choices, and recording coverage',() => {
    const desk = Object.create(ui.Lifeprint.prototype);
    const options = Object.fromEntries(Object.entries(schema).map(([key,entry]) => [key,entry.default]));
    desk.p = key => options[key];
    const defaultMetrics = ['active_days','current_streak','computer_time'];
    assert(desk._summaryMetrics().join() === defaultMetrics.join(),'default statistics in display order');
    const items = desk._gridItems();
    assert(items[0] === 'summary' && items.length === 8 && ui.resolveGrid(items.length,2).totalRows === 4,
        'top-left summary and seven heatmaps fill four two-column rows');
    options['heatmap-order'] = [{source:'activitywatch'},{source:'journal'}];
    assert(desk._gridItems().slice(0,3).join() === 'summary,activitywatch,journal','pinned above a custom heatmap order');
    options['show-summary'] = false;
    assert(desk._gridItems().length === 7 && desk._gridItems()[0] === 'activitywatch','disabling restores heatmap positions');
    options['show-summary'] = true;
    for (const src of items.slice(1)) options['show-' + src] = false;
    assert(desk._gridItems().join() === 'summary','overview works with heatmaps hidden');
    for (const [i,id] of ['anki_reviews','none','anki_reviews'].entries()) options[summary.SLOT_KEYS[i]] = id;
    assert(desk._summaryMetrics().join() === 'anki_reviews','hidden and repeated statistics use no extra space');
    for (const key of summary.SLOT_KEYS) options[key] = 'none';
    assert(!desk._gridItems().length,'no empty overview when all year slots are off');
    options['calendar-mode'] = 'month';
    assert(desk._gridItems().join() === 'summary' && desk._summaryMetrics(desk._overviewMode()).join() ===
        'active_days,journal_words,computer_time','month has its own overview settings');
    options['calendar-mode'] = 'week';
    assert(desk._gridItems().join() === 'summary' && desk._summaryMetrics(desk._overviewMode()).join() ===
        'anki_days,reading_time,task_time','week has its own overview settings');
    assert(!('summary-mode' in schema),'summary-mode preview toggle removed from schema');
    assert(!summary.selectedMetrics(['unknown',null]).length,'unknown saved choices are ignored');

    const today = '2026-11-28';
    const sources = {
        combined:{years:{2025:{active:200,current:1,longest:82},2026:{active:172,current:8,longest:90}}},
        activitywatch:{days:{'2023-01-01':0,'2026-11-28':125},years:{2023:{active:0,total:0},2026:{active:1,total:125}}},
        anki:{status:'disconnected',last_success:today,years:{2026:{active:14,total:12500}}},
        journal:{status:'cached',days:{'2025-12-20':200},years:{2025:{active:1,total:200}}}
    };
    const metric = (id,y=2026) => summary.metricValue(id,sources,y,today);
    assert(metric('active_days').value === '172' && metric('longest_streak',2025).value === '82 days','combined year totals');
    assert(metric('current_streak').value === '8 days' && metric('current_streak',2025).label === 'Year-end streak' &&
        metric('current_streak',2025).value === '1 day','historical streak and singular day');
    assert(metric('computer_time').value === '2h 5m' && metric('computer_time',2023).value === '0m' &&
        metric('computer_time',2025).value === '—','hours and minutes, recorded zero, and missing coverage');
    assert(metric('anki_reviews').value === '12,500' && metric('chess_games').value === '—' &&
        metric('journal_words',2025).value === '200' && metric('journal_words').value === '0',
        'cached, unavailable, and imported sources');
    const demoSources = demo.example(2026,today);
    const choices = Object.values(schema[summary.SLOT_KEYS[0]].options);
    for (const key of summary.SLOT_KEYS)
        assert(Object.values(schema[key].options).join() === choices.join(),'each slot offers the same choices');
    for (const id of choices.filter(choice => choice !== 'none')) {
        assert(summary.selectedMetrics([id]).length === 1,'selectable metric ' + id);
        assert(summary.metricValue(id,demoSources,2026,today).value !== '—','demo metric ' + id);
    }
});
group('Monthly totals and readable weekly values',() => {
    const dates = cal.rangeDates(cal.rangeFor('month','2026-11-05'));
    const today = '2026-11-05';
    const sources = {
        combined:{days:{'2026-10-31':2,'2026-11-01':4,'2026-11-05':2,'2026-11-06':3}},
        journal:{status:'connected',days:{'2026-11-01':225,'2026-11-05':375,'2026-11-06':450}},
        activitywatch:{status:'connected',days:{'2026-11-01':0,'2026-11-04':378,'2026-11-08':900}},
        anki:{status:'connected',today:'2026-11-04',days:{'2026-11-01':0,'2026-11-05':98},
            study_minutes:{'2026-11-01':2,'2026-11-05':15}}
    };
    const read = id => summary.monthMetricValue(id,sources,dates,today).value;
    assert(read('active_days') === '2' && read('journal_words') === '600','month totals exclude other months and future dates');
    assert(read('computer_time') === '6h 18m' && read('anki_days') === '1 day','durations and Anki rollover');
    assert(summary.monthMetricValue('computer_time',sources,dates,'2026-11-02').value === '0m','observed zero');
    assert(summary.monthMetricValue('computer_time',sources,cal.rangeDates(cal.rangeFor('month','2026-10-01')),today).value === '—','no observation');
    const cell = (src,day,data=sources[src]) => ui.weekCellValue(src,data,day,today,true);
    assert(cell('activitywatch','2026-11-02').text === '—' && cell('activitywatch','2026-11-01').text === '0m','missing and idle computer days');
    assert(cell('activitywatch','2026-11-04').text === '6h 18m' && cell('activitywatch','2026-11-08').text === '—','duration and future day');
    assert(cell('anki','2026-11-05').text === '98 reviews' && cell('anki','2026-11-05').compact === '98','compact weekly count');
    assert(cell('super_productivity','2026-11-05',{days:{'2026-11-05':0},task_counts:{'2026-11-05':2}}).text === '<1m','sub-minute use');
    for (const key of summary.MONTH_SLOT_KEYS)
        for (const id of Object.values(schema[key].options).filter(id => id !== 'none'))
            assert(summary.selectedMetrics([id],'month').length === 1,'month setting ' + id);
});
group('Weekly overview, matched complete days, source coverage, and year boundaries',() => {
    const today = '2025-01-02', week = summary.weekRange(today,today);
    assert(week.dates[0] === '2024-12-30' && week.dates[6] === '2025-01-05' && week.previous[0] === '2024-12-23',
        'weeks follow Monday–Sunday across New Year');
    const sources = {
        readest:{status:'connected',days:{'2024-12-23':25,'2024-12-24':15,'2024-12-25':5,'2024-12-26':220,
            '2024-12-30':25,'2024-12-31':20,'2025-01-01':15,'2025-01-02':40,'2025-01-03':80}},
        activitywatch:{status:'connected',days:{'2024-12-30':0,'2024-12-31':60}},
        anki:{status:'connected',today:'2025-01-01',days:{'2024-12-30':35,'2025-01-01':0,'2025-01-02':8},
            study_minutes:{'2024-12-30':10,'2025-01-01':1}}
    };
    const value = (id,range=week) => summary.weekMetricValue(id,sources,range);
    const reading = value('reading_time');
    assert(reading.value === '1h 40m' && reading.delta === '+15m vs last week','today contributes only to the headline');
    assert(reading.note.includes('2024') && reading.note.includes('2025') && reading.note.includes(' vs '),'both comparison ranges');
    assert(value('anki_days').value === '2 days' && value('anki_days').delta === '+1 day vs last week','Anki rollover and study days');
    assert(value('computer_time').value === '1h' && value('computer_time').delta === '—' &&
        value('computer_time').note.includes('2 of 4 days'),'partial recordings give a total without a misleading delta');
    const monday = summary.weekRange('2024-12-30','2024-12-30');
    assert(value('computer_time',monday).value === '0m' && value('computer_time',monday).note.includes('No complete days'),'Monday and recorded idle day');
    assert(value('task_time').value === '—','source never synced');
    const old = summary.weekRange('2024-12-23',today);
    assert(value('computer_time',old).value === '—' && value('reading_time',old).value === '4h 25m','whole historical week');
    assert(summary.weekRange('2024-03-10',today).dates[6] === '2024-03-10','DST Sunday');
    const sample = demo.example(2025,today,[...week.dates,...week.previous]);
    const dec = demo.example(2024,today);
    for (const day of week.previous) assert(sample.anki.days[day] === dec.anki.days[day],'demo previous year');
    for (const key of summary.WEEK_SLOT_KEYS) {
        for (const id of Object.values(schema[key].options).filter(id => id !== 'none'))
            assert(summary.selectedMetrics([id],'week').length && summary.weekMetricValue(id,sample,week).value !== '—','weekly option '+id);
    }
});
group('Linked day outlines, pin actions, and popover placement',() => {
    const state = Object.create(ui.Lifeprint.prototype);
    const opts = {'tooltips':false,'click-behavior':'detail','display-year':2024,'calendar-mode':'year'};
    state.p = key => opts[key];
    const marker = () => ({set_size(w,h){this.size=[w,h];}});
    state.rows = {};
    for (const src of ['chess','journal','anki','readest','super_productivity','github','activitywatch']) {
        const chart = Object.assign(Object.create(heat.Heatmap.prototype),{
            hoverMark:marker(),pinMark:marker(),grid:cal.geometry(2024,600,9,3,1),actor:{grab_key_focus(){}}
        });
        state.rows[src] = {chart,box:{get_parent:()=>true}};
    }
    state.tip = {hide(){}};
    const all = Object.values(state.rows).map(row => row.chart);
    state.today = '2024-03-10';
    state._hover('anki','2024-02-29',1,1,null);
    assert(all.every(c=>c.hoverMark.visible && c.hover === '2024-02-29'),'one hover outlines all visible sources with tooltips off');
    const [mx,my,size] = cal.dayBounds(all[0].grid,'2024-02-29');
    assert(all.every(c=>c.hoverMark.translation_x===Math.round(mx) && c.hoverMark.translation_y===Math.round(my) &&
        c.hoverMark.size[0]===Math.round(size)), 'overlays match the painted leap-day cell');
    state._hover('chess','2024-03-01',1,1,null);
    state._hover('anki',null);
    assert(all.every(c=>c.hover === '2024-03-01'),'a late leave from another chart preserves the new hover');
    const responses = [], renders = [];
    state._renderDayPopup = () => renders.push(state.selected.day);
    state.detailBox = {grab_key_focus(){},hide(){}};
    state.detailScroll = {vscroll:{adjustment:{value:0}}};
    state._ctl = (args,callback) => responses.push(callback);
    state._select('anki','2024-02-29');
    state._hover('anki',null);
    assert(all.every(c=>c.pinMark.visible && c.selected === '2024-02-29'),'pin persists after leaving');
    state._select('chess','2024-03-01');
    responses[0]({journal_note:'/old'});
    assert(!state.detailResponse,'stale day response ignored');
    responses[1]({journal_note:'/current'});
    assert(state.detailResponse.journal_note === '/current','current response accepted');
    state._select('readest','2024-03-01');
    assert(!state.selected && all.every(c=>!c.pinMark.visible),'same day from any heatmap unpins');
    opts['click-behavior']='select';
    state._select('readest','2024-02-29');
    assert(state.selected && responses.length === 2,'select-only mode pins without loading details');
    assert(state._onDayKey({get_key_symbol:()=>Clutter.KEY_Escape})===Clutter.EVENT_STOP && !state.selected,'Escape unpins');
    state._select('readest','2024-02-29');
    let switchedTo = null;
    state._setCalendarMode = (mode,day) => { switchedTo = [mode,day]; };
    state._viewWeek('2024-02-29');
    assert(switchedTo && switchedTo[0]==='week' && switchedTo[1]==='2024-02-29','View this week switches to week calendar for the pinned day');
    state._closeDetails();
    opts['click-behavior']='none';
    state._select('readest','2024-02-29');
    assert(!state.selected && responses.length===2,'disabled clicks leave no selection or request');
    for (const [w,h] of [[1300,599],[280,190],[650,400]]) {
        const pw = Math.min(355,w-12), ph = Math.min(255,h-12);
        for (const cell of [[5,8,8,8],[w-16,h-16,8,8],[w/2,h/2,8,8]]) {
            const [x,y] = ui.popupPosition(cell,pw,ph,w,h,6);
            assert(x>=0 && x+pw<=w && y>=0 && y+ph<=h,'popover stays within the desklet');
        }
    }
});
group('Calendar mode changes through the desklet render path',() => {
    const desk = Object.create(ui.Lifeprint.prototype);
    const options = Object.fromEntries(Object.entries(schema).map(([key,entry]) => [key,entry.default]));
    Object.assign(options,{'grid-columns':2,'grid-rows':2,'custom-width':1328,'custom-height':620,'click-behavior':'select'});
    const actor = () => ({
        show(){ this.visible=true; },hide(){ this.visible=false; },
        set_style(){},set_style_class_name(){},remove_style_class_name(){},add_style_class_name(){},
        set_width(w){ this.width=w; },set_height(h){ this.height=h; },set_size(w,h){ this.width=w; this.height=h; },
        set_text(text){ this.text=text; },get_text(){ return this.text; },get_child(){ return this; },
        get_parent(){ return this.parent; },set_opacity(){},get_preferred_height(){ return [26,26]; }
    });
    for (const field of ['root','title','tip','body','scroll','header','periodButton','previousButton','nextButton'])
        desk[field] = actor();
    desk.calendarButtons = {year:actor(),month:actor(),week:actor()};
    desk.heatPane = actor();
    desk.gridBox = {remove_all_children(){
        for (const box of [desk.summaryCard.actor,...Object.values(desk.rows).map(r=>r.box)]) box.parent=null;
    }};
    desk.gridLayout = {attach(child){ child.parent=desk.gridBox; },set_column_spacing(){},set_row_spacing(){}};
    desk.summaryCard = {actor:actor(),update(values,w,h,uiScale,font,view){ this.values=values; this.width=w; this.height=h; this.view=view; }};
    desk.rows = Object.fromEntries([...ui.resolveOrder(null),'languages'].map(src => [src,{
        box:actor(),line:actor(),identity:actor(),dot:actor(),total:actor(),
        chart:Object.assign(Object.create(heat.Heatmap.prototype),{actor:actor(),hoverMark:actor(),pinMark:actor(),canvas:{queue_repaint(){}}})
    }]));
    const lang=desk.rows.languages;
    Object.assign(lang,{heading:actor(),back:actor(),compact:actor(),filters:{all:actor(),study4:actor(),metroielts:actor()}});
    desk._layoutHeader = () => {};
    desk.timers = new Map();
    desk._timer = () => {};
    desk.p = key => options[key];
    desk._setSetting = (key,value) => { options[key]=value; };
    desk._today = () => '2025-01-03';
    Main.layoutManager = {primaryMonitor:{width:1366,height:768}};
    desk.snap = {today:'2025-01-03',sources:{
        combined:{days:{'2024-12-31':1,'2025-01-03':3},years:{2025:{active:1,total:3,cuts:[1,2,3]}}},
        activitywatch:{status:'connected',days:{'2024-12-31':150,'2025-01-01':0,'2025-01-03':120},
            years:{2024:{total:150,cuts:[60,120,180]},2025:{total:120,active:1,cuts:[120,240,360]}}},
        journal:{status:'connected',days:{'2024-12-31':400,'2025-01-03':600},years:{2025:{total:600,cuts:[99,299,699]}}}
    }};
    desk._render();
    const watch = desk.rows.activitywatch;
    const chartHeight = watch.chart.grid.height;
    assert(desk._gridItems().length === 8 && 4 * (28 + chartHeight) + 3 * 12 < desk.root.height,
        'all four heatmap rows fit even with a two-row preference');
    const width = desk.root.width, plot = watch.chart.grid.width;
    const summaryW = desk.summaryCard.width, summaryH = desk.summaryCard.height;
    assert(desk.periodButton.text==='2025' && !desk.nextButton.reactive && desk.summaryCard.view.mode==='year','year overview on launch');
    for (const id of desk._gridItems().slice(1)) {
        const row=desk.rows[id];
        assert(row.line.height===desk.summaryCard.view.lineHeight && row.chart.grid.height===summaryH,
            'aligned heading and year grid for '+id);
    }
    const fullWidth=desk.heatPane.width, grid=watch.chart.grid;
    const existing=desk._gridItems().slice(1).join();
    desk.snap.practice={study4:{'2025-01-01':1,'2025-01-02':1},metroielts:{'2025-01-01':2,'2024-12-31':4,'2025-01-04':10}};
    desk._chooseOverview('all');
    assert(desk._gridItems()[0]==='languages' && desk._gridItems().slice(1).join()===existing &&
        desk.heatPane.width===fullWidth && watch.chart.grid===grid && lang.chart.grid.height===summaryH &&
        lang.chart.grid.width===summaryW,'switching the first cell keeps all seven plots in place');
    assert(lang.total.text==='4 attempts' && lang.chart.view.days['2025-01-01']===3 &&
        !lang.chart.view.days['2025-01-04'] && !lang.compact.visible,'year totals ignore future and adjacent days');
    assert(desk._dayInfo('languages','2025-01-01')==='3 attempts · HSK 1 · IELTS 2','practice breakdown');
    desk._chooseOverview('study4');
    assert(lang.total.text==='2 attempts' && lang.chart.view.days['2025-01-01']===1,'filter by HSK');
    desk._chooseOverview('metroielts');
    assert(lang.total.text==='2 attempts' && !lang.chart.view.days['2025-01-02'],'filter by IELTS');
    assert(lang.heading.visible && lang.back.text==='Overview','fixed heading and return control');
    desk._chooseOverview('overview');
    assert(desk._gridItems()[0]==='summary' && desk.heatPane.width===fullWidth,'restore summary');
    const update=watch.chart.update.bind(watch.chart);
    let updates=0;
    watch.chart.update=v=>{updates++;update(v);};
    desk.detailBox=actor();
    desk.detailScroll={vscroll:{adjustment:{value:0}}};
    desk._renderDayPopup=()=>desk.detailBox.show();
    desk._focusDay=()=>{};
    let reads=0;
    desk._ctl=(_args,done)=>{reads++;done({details:{}});};
    options.animations=false;
    options['click-behavior']='detail';
    desk._toggleInspector();
    assert(desk.detailBox.visible && desk.selected.day===desk.today,'date opens in the inspector');
    desk._render();
    assert(desk.heatPane.width===fullWidth && watch.chart.grid===grid && !updates,
        'the open inspector never changes heatmap geometry');
    desk._toggleInspector();
    desk._toggleInspector();
    assert(reads===1 && !updates,'reopening an unchanged date reuses its response and charts');
    desk._toggleInspector();
    assert(!desk.detailBox.visible && !desk.selected && !updates,'closing does not re-render the grid');
    desk.snap={...desk.snap,sources:{...desk.snap.sources}};
    desk._render();
    desk._toggleInspector();
    assert(reads===2 && updates===1,'a new snapshot invalidates cached rows and day records');
    desk._toggleInspector();
    options['click-behavior']='select';
    desk.selected = {src:'activitywatch',day:'2025-01-01'};
    desk._setCalendarMode('month');
    assert(desk.periodButton.text==='Jan 2025' && desk.summaryCard.view.mode==='month',
        'month title drives its overview');
    assert(desk.summaryCard.width===summaryW && desk.summaryCard.height===summaryH,'summary frame stays locked in month mode');
    assert(watch.total.text==='2h' && watch.chart.view.values['2025-01-03'].text==='2h' &&
        desk.summaryCard.values.map(v=>v.value).join()==='1,600,2h','January excludes December and passes cell values');
    assert(watch.chart.pinMark.visible && desk.selected.day==='2025-01-01','month keeps the pin');
    const monthCell = watch.chart.pinMark.height;
    desk._setCalendarMode('week');
    assert(desk.summaryCard.width===summaryW && desk.summaryCard.height===summaryH,'summary frame stays locked in week mode');
    assert(watch.chart.grid.rows===1 && watch.chart.pinMark.height>monthCell && desk.selected?.day==='2025-01-01','week redraws the same pin');
    assert(watch.total.text==='4h 30m' && watch.chart.view.values['2025-01-01'].text==='0m' &&
        watch.chart.view.values['2025-01-02'].text==='—' && watch.chart.view.cutsByYear['2024'][0]===60,'week includes December and its own thresholds');
    assert(desk.root.width===width && watch.chart.grid.width===plot && desk._gridItems().length===8,'same two-column layout');
    desk._chooseOverview('all');
    assert(lang.total.text==='8 attempts' && lang.chart.view.values['2024-12-31'].main==='4' &&
        lang.chart.view.values['2025-01-03'].text==='—','week includes December and marks unobserved days');
    desk._chooseOverview('overview');
    desk._moveCalendar(-1);
    assert(!desk.selected && desk.calendarRange.start==='2024-12-23' && watch.total.text==='—','previous week clears out-of-range pin');
    desk._setCalendarMode('year');
    assert(desk.periodButton.text==='2024' && desk.p('display-year')===2024,'year follows the browsed date');
    desk._setCalendarMode('month');
    desk._setYear(0);
    assert(desk.periodButton.text==='Jan 2025' && desk.p('calendar-mode')==='month','return to present in the selected mode');
    desk.calendarDay = '2023-01-01';
    desk._setCalendarMode('week');
    assert(desk.calendarRange.start==='2022-12-26' && !desk.previousButton.reactive,'first supported week displays all seven dates');

    Main.layoutManager.primaryMonitor = {width:800,height:576};
    Object.assign(options,{'grid-columns':1,'custom-width':776,'custom-height':484});
    desk._setCalendarMode('year');
    assert(desk.gridArrangement.endsWith(':2') && watch.chart.grid.height >= 40,
        'short desktop uses another column to keep all charts readable');
    desk._chooseOverview('all');
    assert(lang.compact.visible && !lang.filters.all.visible,'narrow layout uses a cycling filter');
    for (const [w,h,theme] of [[1366,768,'seamless_dark'],[1920,1080,'light'],[800,576,'dark']]) {
        Main.layoutManager.primaryMonitor={width:w,height:h};
        Object.assign(options,{'grid-columns':2,'custom-width':w-40,'custom-height':h-120,theme,demo:true,scale:110});
        desk._today=()=>'2026-12-19';
        desk.calendarDay='2026-12-19';
        desk._render();
        const g=lang.chart.grid;
        assert(g.height===watch.chart.grid.height && g.width===watch.chart.grid.width &&
            desk._gridItems().length===8 && desk.heatPane.width<w && desk.root.height<h,'language layout fits '+w);
        const surface=new Cairo.ImageSurface(Cairo.Format.ARGB32,g.width,g.height);
        const cr=new Cairo.Context(surface);
        const bg=theme==='light'?0.97:0.06;
        cr.setSourceRGB(bg,bg,bg);cr.paint();
        cal.paint(cr,g,lang.chart.cells,lang.chart.view);
        cr.$dispose();
        if (GLib.getenv('LIFEPRINT_PREVIEW_DIR'))
            surface.writeToPNG(GLib.build_filenamev([GLib.getenv('LIFEPRINT_PREVIEW_DIR'),'practice-'+w+'.png']));
    }
});
group('English month labels, Cairo rendering, and scaling',() => {
    const pic=new Cairo.ImageSurface(Cairo.Format.ARGB32,680,800);
    const cr=new Cairo.Context(pic);
    cr.setSourceRGB(.10,.12,.12);cr.paint();
    const data=demo.example(2024,'2024-11-26');
    const colors=[[.84,.68,.45],[.70,.60,.85],[.51,.73,.62],[.9,.64,.61],[.48,.65,.88],[.60,.62,.91],[.33,.59,.58]];
    for(const [idx,src] of ['chess','anki','github','journal','readest','super_productivity','activitywatch'].entries()) {
        cr.save();cr.translate(11,6+idx*113);
        const g=cal.geometry(2024,651,9,3,1);
        cal.paint(cr,g,cal.calendarCells(g),{scale:1,accent:colors[idx],light:false,
            cuts:data[src].years[2024].cuts,days:data[src].days,darkerLevels:src==='activitywatch',
            radius:2,today:'2024-11-26',selected:'2024-02-29',fontSize:12});
        cr.restore();
    }
    for (const light of [true,false]) {
        const palette=cal.computerTimePalette(colors[6],light);
        assert(palette.every((rgb,i)=>i===0 || rgb.every((v,c)=>v<palette[i-1][c])),
            'each ActivityWatch level gets darker');
    }
    const cuts = data.activitywatch.years[2024].cuts;
    assert([0,120,121,240,241,360,361].map(n=>cal.intensity(n,cuts)).join() === '0,1,2,2,3,3,4',
        'computer time intensity thresholds in minutes');
    cr.setFontSize(10);
    const main=cal.geometry(2024,650,9,3,1);
    const labels=cal.axisLabels(cr,main,cal.calendarCells(main),1).map(a=>a.text);
    assert(labels.includes('Jan') && labels.includes('Dec') && labels.includes('Mon'),'English axis labels');
    for (const width of [250,300,550,650]) {
        const grid=cal.geometry(2024,width,9,3,1);
        const months=cal.axisLabels(cr,grid,cal.calendarCells(grid),1).filter(a=>a.x>0);
        let end=0;
        for (const m of months) {
            assert(m.x >= end,'Compact labels must not overlap');
            end=m.x+cr.textExtents(m.text).xAdvance;
            assert(end <= width,'Label must fit in the plot');
        }
    }
    pic.writeToPNG(GLib.build_filenamev([dataDir,'native-render.png']));
    // Verify Month & Week Cairo painting across dark, light, narrow, and ActivityWatch modes
    for (const mode of ['month','week']) {
        const range = cal.rangeFor(mode,'2024-11-26');
        const dates = cal.rangeDates(range);
        for (const [w,light,aw] of [[640,false,false],[640,true,true],[320,false,false]]) {
            const g = cal.rangeGeometry(range,w,9,3,1,103,true,2);
            const srf = new Cairo.ImageSurface(Cairo.Format.ARGB32,w,g.height);
            const ctx = new Cairo.Context(srf);
            const src = aw ? 'activitywatch' : 'anki';
            const values = ui.weekCellValue ? Object.fromEntries(dates.map(d => [d,ui.weekCellValue(src,data[src],d,'2024-11-26',true)])) : null;
            cal.paint(ctx,g,cal.calendarCells(g),{scale:1,accent:colors[aw ? 6 : 1],light,
                cuts:data[src].years[2024].cuts,days:data[src].days,darkerLevels:aw,isDuration:aw,
                radius:2,today:'2024-11-26',selected:'2024-11-25',fontSize:12,values});
            ctx.$dispose();
        }
    }
    cr.$dispose();
    for(const w of [310,620,740,1360]) for(const s of [.6,1,1.5,2]) {
        const g=cal.geometry(2012,w,9,3,s);
        for(const cell of cal.calendarCells(g)) {
            const [x,y,size]=cell.box;
            assert(x+size<=w+.01 && cal.hit(g,x+size/2,y+size/2)===cell.day,'scaled layout');
        }
    }
    assert([0,1,3,6,12].every((n,i)=>cal.intensity(n,[2,5,10])===i),'intensity');
});
group('Hover, date selection, and cleanup',() => {
    const state=Object.create(ui.Lifeprint.prototype);
    const opts={'tooltips':true,'tooltip-detail':'full','click-behavior':'detail','show-chess':true,'show-anki':true};
    state.p=k=>opts[k];
    state.tip={get_text:()=>'',set_text:t=>state.tipText=t,get_preferred_size:()=>[0,0,120,25],
        set_position:(x,y)=>{state.xy=[x,y];},show:()=>{},hide:()=>{},destroy:()=>state.tipGone=true};
    Main.layoutManager={findMonitorForActor:()=>({x:-300,y:0,width:300,height:200})};
    state.today='2024-02-29';state.dataSources={chess:{days:{'2024-02-29':3},status:'connected'}};
    state._hover('chess','2024-02-29',-2,199,{});
    assert(state.tipText.includes('Feb 29, 2024') && state.tipText.includes('3 games') && state.xy[0]<=-120 && state.xy[1]<=175,'tooltip edge');
    state.dataSources.super_productivity={days:{'2024-02-29':67,'2024-02-28':0},
        task_counts:{'2024-02-29':3,'2024-02-28':1},status:'connected',last_success:'2024-02-29'};
    state._hover('super_productivity','2024-02-29',0,0,{});
    assert(state.tipText.includes('67 minutes · 3 tasks'),'both Super Productivity day metrics');
    state._hover('super_productivity','2024-02-28',0,0,{});
    assert(state.tipText.includes('<1 minute · 1 task'),'a short tracked task stays visible');
    state._hover('super_productivity','2024-02-27',0,0,{});
    assert(state.tipText.includes('0 minutes · 0 tasks'),'a day without tracked tasks');
    state.dataSources.activitywatch={days:{'2024-02-29':197,'2024-02-28':0},status:'connected',last_success:'2024-02-29'};
    state._hover('activitywatch','2024-02-29',0,0,{});
    assert(state.tipText.includes('3h 17m active'),'daily active computer time in hours and minutes');
    state._hover('activitywatch','2024-02-28',0,0,{});
    assert(state.tipText.includes('0m active'),'idle-only day');
    state._hover('activitywatch','2024-02-27',0,0,{});
    assert(state.tipText.includes('No recording'),'day without ActivityWatch coverage');
    state.dataSources.anki={days:{'2024-02-29':45,'2024-02-28':2,'2024-02-26':12},
        study_minutes:{'2024-02-29':14,'2024-02-28':0,'2024-02-26':null},status:'connected',last_success:'2024-02-29'};
    state._hover('anki','2024-02-29',0,0,{});
    assert(state.tipText.includes('45 reviews · 14 minutes'),'both Anki day metrics');
    state._hover('anki','2024-02-28',0,0,{});
    assert(state.tipText.includes('2 reviews · <1 minute'),'a short Anki study session stays visible');
    state._hover('anki','2024-02-27',0,0,{});
    assert(state.tipText.includes('0 reviews · 0 minutes'),'a day without Anki reviews');
    state._hover('anki','2024-02-26',0,0,{});
    assert(state.tipText.includes('12 reviews · study time unavailable'),'Anki day without study time');
    // Hovering any single heatmap cell lists all visible heatmaps' counts on that day
    opts['show-super_productivity'] = true;
    opts['show-activitywatch'] = true;
    opts['show-github'] = false;
    state._hover('chess','2024-02-29',0,0,{});
    assert(state.tipText.includes('Chess: 3 games') &&
        state.tipText.includes('Anki: 45 reviews · 14 minutes') &&
        state.tipText.includes('Super Productivity: 67 minutes · 3 tasks') &&
        state.tipText.includes('ActivityWatch: 3h 17m active') &&
        !state.tipText.includes('GitHub:'),
        'hovering a single cell shows all other visible heatmaps on that date');
    state._render=()=>{};state._dayDetails=()=>{state.opened=true;};state._select('chess','2024-02-29');
    assert(state.selected.day==='2024-02-29' && state.opened,'select');
    state._select('chess','2024-02-29');assert(!state.selected,'deselect');
    assert(!('default-view' in schema),'default-view filter removed from schema');
    assert(typeof ui.Lifeprint.prototype._toggleFilter === 'undefined','filter dropdown removed');
    state.timers=new Map();state._timer('sample',30000,()=>{throw new Error('leaked timer')});
    const timer=state.timers.get('sample');
    state.monitors=[[{disconnect:()=>{},cancel:()=>state.monitorGone=true},1]];
    state.settings={finalize:()=>state.settingsGone=true};
    state.cancellable=new Gio.Cancellable();state.childrenProc=new Set();
    state.rows={a:{chart:{dispose:()=>state.chartGone=true}}};state.on_desklet_removed();
    assert(!GLib.MainContext.default().find_source_by_id(timer) && state.cancellable.is_cancelled(),'timer/cancel');
    assert(state.monitorGone && state.settingsGone && state.chartGone && state.tipGone,'cleanup');
});
group('Demo clears live details and discards pending day requests',() => {
    const state = Object.create(ui.Lifeprint.prototype);
    state.ready = true;
    state.today = '2024-02-29';
    state.selected = {src:'readest',day:state.today};
    state.detailResponse = {journal_note:'fixture'};
    state.timers = new Map();
    let pending, rendered = false;
    state._render = () => { rendered = true; };
    state._renderDayPopup = () => { throw new Error('Displayed stale details'); };
    state._ctl = (args, callback) => { pending = callback; };
    state._dayDetails();
    assert(typeof pending === 'function','started live day request');
    state.option_demo = true;
    state._changed('demo');
    pending({journal_note:'old fixture'});
    assert(rendered && state.selected === null && state.detailResponse === null,'cleared private details immediately');
    state._ctl = () => { throw new Error('Requested live details in Demo'); };
    state.selected = {src:'readest',day:state.today};
    state._dayDetails();
});
group('Planner drafts survive refreshes but never cross a Demo switch',()=>{
    const day='2026-12-28', grid=mod('timeGrid');
    const page=new (mod('planner').DesktopPlanner)({hover(){}});
    const desk=Object.create(ui.Lifeprint.prototype);
    // Use the same date and target ID in both sources to expose accidental reuse.
    const options=()=>({page:'plan',day,today:day,now:480,width:1300,height:600,
        theme:themes.getTheme('dark'),ui:1,demo:desk.option_demo,
        tasks:{items:[{id:'a',title:desk.option_demo?'Demo item':'Private fixture'}]},
        context:{habits:[],events:[],summary:{}}});
    Object.assign(desk,{ready:true,option_demo:false,planner:page,_render(){page.update(options());}});
    const render=grid.render;
    let shown;
    try {
        grid.render=p=>{shown={item:p.items[0].title,edit:p.edit,picked:p.picked};};
        desk._render();
        for (const next of [true,false]) {
            const title=shown.item;
            page.open('plan','task','a',{id:'b',kind:'task',target:'a',title,day,at:'12:00',minutes:25});
            page.edit.at='12:15';
            page.open('focus','task','a');
            page.open('goals','','goal');
            page.open('rules','','habit');
            page.drafts['goal:goal']={title};
            page.dailyLog={day,value:'42'};
            page.expanded.add(title);
            desk._render();
            assert(shown.edit?.at==='12:15' && page.drafts['goal:goal'].title===title,
                'a fresh snapshot in the same mode preserves in-progress edits');
            desk.option_demo=next;
            desk._changed('demo');
            assert(shown.item!==title && !shown.edit && !shown.picked,'old block absent at first Plan render');
            assert(!page.focusSetup && !page.goalId && !page.ruleId && !page.dailyLog &&
                !Object.keys(page.drafts).length && !page.expanded.size,'clear source-specific forms and selections');
        }
        page.overview=()=>page.actor.add_actor(new St.Label({text:'Private fixture'}));
        page.update({...options(),page:'overview'});
        page.hide();
        assert(page.actor.get_n_children()===1,'Today normally caches its controls while hidden');
        desk._render=()=>{};
        desk.option_demo=true;
        desk._changed('demo');
        assert(!page.actor.get_n_children() && !page.o && !page.overviewKey && !page.items.length,
            'switching from another tab immediately drops the hidden overview');
    } finally {
        grid.render=render;
        page.actor.destroy();
    }
});
group('Demo switches invalidate pending replies, calendar hits and unsaved quick entries',()=>{
    const entry=()=>({text:'Draft',set_text(v){this.text=v;}});
    const tasksView={entry:entry(),search:entry(),expandedGroups:new Set(['Draft']),selectedProject:'work'};
    const habitsView={entry:entry(),detail:'habit'};
    const schedule=Object.assign(Object.create(sched.ScheduleView.prototype),{
        state:{mode:'week'},hoverEvent:{title:'Draft'},keyboardEventKey:'work',
        hitInfo:{hitEvents:[{ev:{title:'Draft'}}]},canvasWrap:{},inspectorList:new St.BoxLayout()
    });
    const desk=Object.assign(Object.create(ui.Lifeprint.prototype),{
        ready:true,option_demo:false,tasksView,habitsView,scheduleView:schedule,
        cli:'/usr/bin/printf',childrenProc:new Set(),cancellable:new Gio.Cancellable(),_render(){}
    });
    // Queue a local response, then switch twice before CJS dispatches it.
    let delivered=false;
    desk._ctl(['{}'],()=>{delivered=true;});
    assert(desk.childrenProc.size===1,'response pending');
    for (const next of [true,false]) {
        desk.option_demo=next;
        desk._changed('demo');
        assert(!tasksView.entry.text && !tasksView.search.text && !habitsView.entry.text &&
            tasksView.selectedProject==='ALL' && !tasksView.expandedGroups.size && !habitsView.detail,
            'clear drafts, searches and source IDs on a switch');
        assert(!schedule.hoverEvent && !schedule.keyboardEventKey && !schedule.hitInfo.hitEvents.length &&
            !schedule._handleClick(0,0),'old events cannot be opened before repaint');
        tasksView.entry.text=tasksView.search.text=habitsView.entry.text='Another draft';
    }
    while (desk.childrenProc.size) GLib.MainContext.default().iteration(true);
    assert(!delivered,'ignore replies from before a Demo round trip');
    schedule.inspectorList.destroy();
});
group('Save chess settings from Cinnamon before syncing',() => {
    const state=Object.create(ui.Lifeprint.prototype);
    const native=new Settings.DeskletSettings(state,meta.uuid,1);
    const settingsPath=native.file.get_path();
    const configPath=GLib.build_filenamev([GLib.get_user_config_dir(),'lifeprint','config.json']);
    const queue=Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(),'lifeprint','requests']));
    const readJson=p=>JSON.parse(Bytes.toString(GLib.file_get_contents(p)[1]));
    const update=(name,key='chesscom-user')=>{
        const edited=readJson(settingsPath);
        edited[key].value=name;
        GLib.file_set_contents(settingsPath,JSON.stringify(edited));
        native.remoteUpdate(key,JSON.stringify(name));
    };
    function queued() {
        const list=queue.enumerate_children('standard::name',Gio.FileQueryInfoFlags.NONE,null);
        const sources=[];
        try {
            for(let item=list.next_file(null);item;item=list.next_file(null))
                sources.push(readJson(queue.get_child(item.get_name()).get_path()).source);
        } finally { list.close(null); }
        return sources;
    }
    // The config CLI checks for a Super Productivity token. Give only its
    // subprocesses an empty keyring, independent of the host session bus.
    Gio.File.new_for_path(dataDir+'/secret-tool').make_symbolic_link('/usr/bin/false',null);
    const cli=GLib.build_filenamev([GLib.get_current_dir(),'scripts','lifeprintctl']);
    const run=state._ctl.bind(state);
    Object.assign(state,{ready:true,dead:false,settingsWrites:Promise.resolve(),edits:new Set(),
        timers:new Map(),childrenProc:new Set(),cancellable:new Gio.Cancellable(),
        cli:'/usr/bin/env',_ctl:(args,done)=>run(['PATH='+dataDir+':/usr/bin:/bin',cli,...args],done),
        _notice:text=>state.notice=text});
    for (const key of ['enabled','chess-provider','chesscom-user','lichess-user','chess-filter'])
        native.bind(key,'option_'+key,() => state._changed(key));
    const loop=new GLib.MainLoop(null,false);
    const start=GLib.get_monotonic_time(), timings={};
    const mark=step=>timings[step]=Math.round((GLib.get_monotonic_time()-start)/1000);
    let failure=null;
    const deadline=GLib.timeout_add(GLib.PRIORITY_DEFAULT,7000,() => {
        failure=new Error('Chess settings did not finish. Elapsed ms '+JSON.stringify(timings));
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    const yieldLoop=ms=>new Promise(resolve=>{
        GLib.timeout_add(GLib.PRIORITY_DEFAULT,ms,() => {resolve(); return GLib.SOURCE_REMOVE;});
    });
    (async () => {
        update('both','chess-provider');
        update('Second-Player','lichess-user');
        update('lichess','chess-filter');
        update('test-old');
        update(' Test-Player ');
        mark('edited');
        assert(await state._refresh('chess'),'manual refresh');
        mark('queued');
        assert(readJson(configPath)['chesscom-user']==='test-player','saved before refresh');
        const saved=readJson(configPath);
        assert(saved['chess-provider']==='both' && saved['lichess-user']==='second-player' &&
            saved['chess-filter']==='lichess','both accounts and filter saved');
        assert(queued().join()==='chess','refresh enqueued');
        update('next-player');
        await yieldLoop(1400);
        await state.settingsWrites;
        mark('autosaved');
        assert(readJson(configPath)['chesscom-user']==='next-player','autosaved');
        assert(queued().length===1,'autosave did not request a redundant manual sync');
        update('invalid player');
        await state._refresh('chess');
        mark('invalid');
        assert(queued().length===1 && readJson(configPath)['chesscom-user']==='next-player','invalid edit');
        assert(state.notice.includes('Invalid username'),'invalid edit feedback');
    })().then(() => loop.quit(),err => {failure=err;loop.quit();});
    loop.run();
    if (GLib.getenv('LIFEPRINT_BENCHMARK')==='1') print(JSON.stringify({chess_elapsed_ms:timings}));
    if (GLib.MainContext.default().find_source_by_id(deadline)) GLib.source_remove(deadline);
    state.dead=true;
    state.cancellable.cancel();
    for (const id of state.timers.values()) GLib.source_remove(id);
    native.finalize();
    if (failure) throw failure;
});
group('Header, multi-column grid layout, year floor 2023, and spinning sync',() => {
    assert(JSON.stringify(ui.resolveGrid(5,1,0)) === JSON.stringify({cols:1,totalRows:5}),'1 col default');
    assert(JSON.stringify(ui.resolveGrid(5,2,0)) === JSON.stringify({cols:2,totalRows:3}),'2 cols');
    assert(JSON.stringify(ui.resolveGrid(5,0,2)) === JSON.stringify({cols:3,totalRows:2}),'auto cols for 2 rows');
    assert(JSON.stringify(ui.resolveGrid(5,2,2)) === JSON.stringify({cols:2,totalRows:3}),'fixed columns show all rows');
    assert(JSON.stringify(ui.resolveGrid(1,3,2)) === JSON.stringify({cols:1,totalRows:1}),'single source');
    for (const monitor of [480,800,1366,1920]) for (const uiScale of [1,1.5,2]) {
        for (const zoom of [60,100,155]) for (const cols of [1,2,3]) {
            const d=ui.cardGeometry(monitor,uiScale,zoom,9,3,cols,12);
            assert(d.width < monitor && d.content < d.width && cols*d.plot + (cols-1)*d.colGapPx < d.content,'card gutters');
            const grid=cal.geometry(2012,d.plot,9,3,d.scale);
            const [x,,size]=cal.bounds(grid,grid.length-1);
            assert(x+size<=d.plot+.01,'last week fits');
        }
    }
    const header=Object.create(ui.Lifeprint.prototype);
    header.header={};header.brand={get_preferred_width:()=>[0,95]};
    header.compact=false;
    header.actions={
        remove_style_class_name(){header.compact=false;},
        add_style_class_name(){header.compact=true;},
        get_preferred_width:()=>[0,header.compact ? 178 : 220]
    };
    header._layoutHeader(650,1);assert(!header.header.vertical && !header.compact,'wide toolbar');
    header._layoutHeader(275,1);assert(header.header.vertical && !header.compact,'stacked toolbar');
    header._layoutHeader(200,1);assert(header.header.vertical && header.compact,'compact toolbar');
    const measured = w=>({get_preferred_width:()=>[0,w],set_style_class_name(){}});
    Object.assign(header,{tabBar:measured(368),modeBars:[measured(161),measured(296)],
        toolbarTools:{...measured(183),get_children:()=>[]},stateBadge:{visible:false},
        miniClock:{visible:false},today:'2026-12-13'});
    for (const activeWidth of [153,320,451]) {
        header.actions.get_preferred_width=()=>[130,activeWidth];
        for (const [content,stack,wrap] of [[1312,false,false],[940,true,false],[596,true,true],[406,true,true],[316,true,true]]) {
            header._layoutHeader(content,1,13);
            assert(header.header.vertical===stack && header.brand.vertical===wrap && header.actions.vertical===(content<327),
                'toolbar rows stay fixed for different active commands at '+content);
        }
    }
    assert(!('footer' in header) && typeof ui.Lifeprint.prototype._openStats === 'function' &&
        typeof ui.Lifeprint.prototype._toggleStats === 'function' &&
        typeof ui.Lifeprint.prototype._renderStats === 'undefined','standalone stats launcher without footer or inline stats');

    // View mode button switches and fallback mode resolution
    const viewOpts = {'calendar-mode':'year', 'show-view-year':true, 'show-view-month':false, 'show-view-week':true};
    const vDesk = Object.create(ui.Lifeprint.prototype);
    const vBtn = () => ({visible:true, _lpClass:'', set_style_class_name(c){this._lpClass=c;}});
    vDesk.modeBar = {visible:true};
    vDesk.calendarButtons = {year:vBtn(), month:vBtn(), week:vBtn()};
    vDesk.periodButton = {accessible_name:'', get_child:()=>({set_text(){}})};
    vDesk.previousButton = {accessible_name:'', reactive:true, can_focus:true, set_opacity(){}, remove_style_class_name(){}, add_style_class_name(){}};
    vDesk.nextButton = {accessible_name:'', reactive:true, can_focus:true, set_opacity(){}, remove_style_class_name(){}, add_style_class_name(){}};
    vDesk.today = '2026-12-02';
    vDesk.p = k => viewOpts[k];
    vDesk._setSetting = (k,v) => { viewOpts[k] = v; };
    vDesk._updateCalendarControls({mode:'year', year:2026, start:'2026-01-01', end:'2026-12-31'}, '2026-12-02');
    assert(vDesk.modeBar.visible && vDesk.calendarButtons.year.visible && !vDesk.calendarButtons.month.visible && vDesk.calendarButtons.week.visible,
        'mode buttons obey show-view-* switches');
    viewOpts['show-view-year'] = false;
    assert(vDesk._calendarMode() === 'week', 'falls back to next enabled view when current view button disabled');
    vDesk._updateCalendarControls({mode:'week', year:2026, start:'2026-11-30', end:'2026-12-06'}, '2026-12-02');
    assert(!vDesk.calendarButtons.year.visible && vDesk.calendarButtons.week._lpClass.includes('lp-active'), 'active fallback highlighted cleanly');
    viewOpts['show-view-week'] = false;
    vDesk._updateCalendarControls({mode:'week', year:2026, start:'2026-11-30', end:'2026-12-06'}, '2026-12-02');
    assert(!vDesk.modeBar.visible, 'hides segmented modeBar completely when all 3 view switches are off');

    // Year floor at 2023 + sync spin animation
    assert(ui.MIN_YEAR === 2023,'minimum year is 2023');
    assert(header._clampYear(2019, 2026) === 2023 && header._clampYear(0, 2026) === 2026,'_clampYear respects 2023 floor');
    header.today = '2026-11-27';
    header.year = 2023;
    let steppedTo = null;
    header._setYear = y => { steppedTo = y; };
    header._year(-1);
    assert(steppedTo === null,'cannot step earlier than 2023');
    header._year(1);
    assert(steppedTo === 2024,'can step forward from 2023');

    header.dead = false;
    header.timers = new Map();
    header.refreshIcon = {rotation_angle_z: 0};
    header.refreshButton = {
        classes: new Set(),
        add_style_class_name(c){this.classes.add(c);},
        remove_style_class_name(c){this.classes.delete(c);}
    };
    header._startSyncSpin(100);
    assert(header.timers.has('sync-spin') && header.refreshButton.classes.has('lp-syncing'),'sync spin started');
    header.spinLastTick = GLib.get_monotonic_time() - 100000;
    header._tickSyncSpin();
    assert(header.refreshIcon.rotation_angle_z > 0,'sync icon rotates clockwise');
    header.spinUntil = 0;
    header.spinAngle = 355;
    header.spinLastTick = GLib.get_monotonic_time() - 50000;
    const cont = header._tickSyncSpin();
    assert(cont === GLib.SOURCE_REMOVE && header.refreshIcon.rotation_angle_z === 0 && !header.timers.has('sync-spin'),
        'sync spin stops cleanly at 0 deg');
});
group('Reload race protection, fit-to-screen bounds, and desktop drag-to-resize',() => {
    // 1. Cinnamon 500ms DESKLET_DESTROY_TIME reload race protection
    Main.settingsManager = new Settings.SettingsManager();
    const oldState = Object.create(ui.Lifeprint.prototype);
    const oldSettings = new Settings.DeskletSettings(oldState, meta.uuid, 1);
    Object.assign(oldState, {
        dead:false, timers:new Map(), monitors:[], gripSignals:[],
        cancellable:new Gio.Cancellable(), childrenProc:new Set(), rows:{},
        tip:{destroy:()=>{}}, settings:oldSettings
    });
    const newState = Object.create(ui.Lifeprint.prototype);
    const newSettings = new Settings.DeskletSettings(newState, meta.uuid, 1);
    newSettings.bind('cell-size', 'option_cell-size');
    newState.settings = newSettings;
    newState.dead = false;
    // Old desklet finishes fade-out AFTER new desklet registered: must NOT clobber newSettings!
    oldState.on_desklet_removed();
    assert(Main.settingsManager.uuids[meta.uuid][newSettings.instanceId] === newSettings,
        'old desklet finalize must preserve newer settings registration');
    const spPath = newSettings.file.get_path();
    const spJson = JSON.parse(Bytes.toString(GLib.file_get_contents(spPath)[1]));
    spJson['cell-size'].value = 14;
    GLib.file_set_contents(spPath, JSON.stringify(spJson));
    Main.settingsManager.uuids[meta.uuid][newSettings.instanceId].remoteUpdate('cell-size', '14');
    assert(newState['option_cell-size'] === 14, 'D-Bus remoteUpdate works immediately after reload');
    // Self-healing if slot was ever nulled externally
    Main.settingsManager.uuids[meta.uuid][newSettings.instanceId] = null;
    newState._ensureSettingsRegistered();
    assert(Main.settingsManager.uuids[meta.uuid][newSettings.instanceId] === newSettings,
        '_ensureSettingsRegistered restores registration');

    // 2. Fit-to-screen on 1366x768 laptop (5 rows in 1 col, and 2 cols)
    const fit1 = ui.cardGeometry(1366, 1, 100, 9, 3, 1, 12, {
        maxWidth: 1329, maxHeight: 706, fitScreen: true, rows: 5, headPx: 22, chromePx: 74, year: 2026
    });
    const g1 = cal.geometry(2026, fit1.plot, 9, 3, fit1.scale, fit1.maxChartHeight, fit1.stretch);
    const totalH1 = 74 + 5 * (22 + g1.height) + 4 * fit1.rowGapPx;
    assert(fit1.width <= 1329 && totalH1 <= 706, '5 heatmaps fit inside 1366x768 workarea height');
    for (const c of cal.calendarCells(g1)) {
        const [x, y, size] = c.box;
        assert(x + size <= fit1.plot + 0.01 && cal.hit(g1, x + size / 2, y + size / 2) === c.day, 'fit cell hit');
    }
    const fit2 = ui.cardGeometry(1366, 1, 100, 9, 3, 2, 12, {
        maxWidth: 1329, maxHeight: 706, fitScreen: true, rows: 3, headPx: 22, chromePx: 74, year: 2026
    });
    assert(25 + fit2.width <= 1354, '2-column layout stays within 1366px screen width');

    // 3. Stretch scaling + interactive desktop resize & fitToScreen / resetSize
    const stretched = ui.cardGeometry(1920, 1, 100, 9, 3, 1, 12, {
        maxWidth: 1600, maxHeight: 900, customWidth: 1100, customHeight: 0, fitScreen: true, rows: 2, headPx: 22, chromePx: 74
    });
    const gs = cal.geometry(2026, stretched.plot, 9, 3, stretched.scale, stretched.maxChartHeight, stretched.stretch);
    assert(stretched.width === 1100 && gs.pitchX > 15, 'dragging wider stretches cells proportionally');

    const desk = Object.create(ui.Lifeprint.prototype);
    for (const key of ['fit-screen','allow-desktop-resize','custom-width','custom-height','grid-columns','grid-rows','scale','show-summary',...summary.SLOT_KEYS,
        'section-gap','font-size','show-headings','show-stats','show-chess','show-anki','show-github','show-journal','show-readest',
        'show-super_productivity','show-activitywatch']) {
        newSettings.bind(key, 'option_' + key);
    }
    const gripActor = () => ({visible:false, reactive:false, styleClass:'', set_style_class_name(c){this.styleClass=c;}});
    Object.assign(desk, {
        dead:false, added:true, ready:true, settings:newSettings, timers:new Map(), edits:new Set(),
        actor:{pos:[25,50], get_position(){return this.pos;}, set_position(x,y){this.pos=[x,y];}, set_style(){}, change_style_pseudo_class(){}},
        root:{get_size:()=>[650,700]}, header:{vertical:false}, frame:{set_style_class_name(){}, set_style(){}},
        rightGrip:gripActor(), bottomGrip:gripActor(), cornerGrip:gripActor(),
        _draggable:{inhibit:false},
        p:k=>newState['option_'+k], _render:()=>{desk.rendered=(desk.rendered||0)+1;}, _notice:()=>{}
    });
    Main.layoutManager = {findMonitorForActor:()=>({index:0,x:0,y:0,width:1366,height:768}), updateChrome:()=>{}};
    const fakeGrip = {connect:()=>1, disconnect:()=>{}};
    assert(desk.p('allow-desktop-resize') === false, 'allow-desktop-resize must default to false');
    const blockedRet = desk._startResize(fakeGrip, 'xy', null, {get_button:()=>1, get_click_count:()=>1, get_coords:()=>[650,700], get_device:()=>null});
    assert(blockedRet === Clutter.EVENT_PROPAGATE && !desk.resizing, 'desktop edge drag disabled when allow-desktop-resize is false');
    const rendersBeforeToggle = desk.rendered || 0;
    newState['option_allow-desktop-resize'] = true;
    desk._changed('allow-desktop-resize');
    assert((desk.rendered || 0) === rendersBeforeToggle && desk.rightGrip.visible && desk.rightGrip.reactive &&
        desk.cornerGrip.visible && desk.cornerGrip.reactive, 'enabling allow-desktop-resize activates grips without full re-render');
    desk._startResize(fakeGrip, 'xy', null, {get_button:()=>1, get_click_count:()=>1, get_coords:()=>[650,700], get_device:()=>null});
    assert(desk.resizing && desk._draggable.inhibit, 'resize inhibits DND when enabled');
    desk._onResizeEvent({type:()=>Clutter.EventType.MOTION, get_coords:()=>[850,620]});
    assert(desk.liveResize.width === 850 && desk.liveResize.height === 620, 'live resize tracks cursor');
    desk._onResizeEvent({type:()=>Clutter.EventType.BUTTON_RELEASE});
    assert(!desk.resizing && !desk._draggable.inhibit && desk.p('custom-width') === 850 && desk.p('custom-height') === 620,
        'releasing mouse commits resized dimensions');
    desk._startResize(fakeGrip, 'xy', null, {get_button:()=>1, get_click_count:()=>1, get_coords:()=>[850,620], get_device:()=>null});
    assert(desk.resizing, 'started second resize');
    newState['option_allow-desktop-resize'] = false;
    desk._changed('allow-desktop-resize');
    assert(!desk.resizing && !desk.cornerGrip.visible && !desk.cornerGrip.reactive, 'disabling allow-desktop-resize cancels active drag and hides grips');
    desk.fitToScreen();
    assert(desk.p('fit-screen') && desk.p('custom-width') > 0 && desk.p('custom-height') > 0 && desk.p('custom-height') <= 744,
        'fitToScreen computes screen-fitted dimensions');
    desk.resetSize();
    assert(desk.p('custom-width') === 0 && desk.p('custom-height') === 0, 'resetSize restores automatic dimensions');

    // 4. Custom heatmap ordering, deduplication, fallback append, and resetOrder
    assert(ui.resolveOrder(null).join(',') === 'chess,anki,github,journal,readest,super_productivity,activitywatch,local_git,combined',
        'default heatmap order');
    assert(ui.resolveOrder([{source:'super_productivity'},{source:'readest'},{source:'super_productivity'},{source:'unknown'}]).slice(0,3).join(',') ===
        'super_productivity,readest,chess', 'deduplicates, ignores unknown keys, appends remaining sources');
    newSettings.bind('heatmap-order', 'option_heatmap-order');
    newSettings.setValue('heatmap-order', [{source:'super_productivity'},{source:'anki'},{source:'chess'}]);
    desk._ensureValidOrder();
    assert(desk.p('heatmap-order').length === 9 && desk.p('heatmap-order')[0].source === 'super_productivity' &&
        desk.p('heatmap-order')[1].source === 'anki', '_ensureValidOrder preserves user order and heals missing entries');
    desk.resetOrder();
    assert(desk.p('heatmap-order')[0].source === 'chess' && desk.p('heatmap-order')[5].source === 'super_productivity',
        'resetOrder restores default sequence');
    newSettings.finalize();
});
group('Multi-theme rendering across Year, Month, Week, and desklet chrome',() => {
    const optionIds = Object.values(schema.theme.options);
    assert(themes.THEME_ORDER.length === 14, 'expected 14 themes');
    assert(optionIds.length === themes.THEME_ORDER.length &&
        themes.THEME_ORDER.every(id => optionIds.includes(id) && GLib.file_test(dir + '/previews/' + id + '.png', GLib.FileTest.IS_REGULAR)),
        'every theme must have schema option and PNG preview');
    assert(themes.THEMES.bw_minimal.binaryOnly && themes.THEMES.bw_minimal.swatches.length === 2, 'bw_minimal strictly 2-color');
    assert(themes.THEMES.bw_noir.binaryOnly && themes.THEMES.bw_noir.swatches.length === 2, 'bw_noir strictly 2-color');
    assert(themes.THEMES.seamless_dark.seamless && JSON.stringify(themes.THEMES.seamless_dark.surfaceRgb) === '[0,0,0]' &&
        themes.THEMES.seamless_dark.frameBorderWidth === 0 && !themes.THEMES.seamless_dark.light,
        'seamless_dark must be borderless pure-black seamless');
    assert(themes.THEMES.seamless_light.seamless && JSON.stringify(themes.THEMES.seamless_light.surfaceRgb) === '[255,255,255]' &&
        themes.THEMES.seamless_light.frameBorderWidth === 0 && themes.THEMES.seamless_light.light,
        'seamless_light must be borderless pure-white seamless');
    for (const id of themes.THEME_ORDER) {
        const ff = themes.getTheme(id).fontFamily || '';
        assert(!ff.includes(','), 'St CSS single fontFamily without comma fallbacks for ' + id + ': ' + ff);
    }
    const customAccent = [0.2, 0.7, 0.4];
    assert(JSON.stringify(themes.effectiveAccent('bw_minimal', customAccent)) !== JSON.stringify(customAccent), 'bw_minimal overrides source rainbow');
    assert(JSON.stringify(themes.effectiveAccent('cartoon', customAccent)) === JSON.stringify(customAccent), 'cartoon preserves source accent');
    assert(themes.effectiveRadius('brutalist', 6) === 0 && themes.effectiveRadius('cartoon', 1) === 4, 'effectiveRadius clamps per theme');

    const data = demo.example(2026, '2026-11-30');
    const weekDates = cal.rangeDates(cal.rangeFor('week', '2026-11-30'));
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 680, 180);
    const cr = new Cairo.Context(surface);
    for (const id of themes.THEME_ORDER) {
        const themeCfg = themes.getTheme(id);
        for (const mode of ['year', 'month', 'week']) {
            const range = cal.rangeFor(mode, '2026-11-30');
            const g = cal.rangeGeometry(range, 640, mode === 'year' ? 9 : 24, 3, 1, 0, false, themes.effectiveRadius(themeCfg, 2));
            const cells = cal.calendarCells(g);
            const vals = mode === 'year' ? null : Object.fromEntries(weekDates.map(d => [d, {main: String(data.github.days[d] || 0), compact: String(data.github.days[d] || 0), short: String(data.github.days[d] || 0), unit: 'commits', muted: !(data.github.days[d] || 0)}]));
            cal.paint(cr, g, cells, {
                scale: 1,
                accent: themes.effectiveAccent(themeCfg, [0.48, 0.65, 0.88]),
                light: themeCfg.light,
                theme: themeCfg,
                cuts: data.github.years[2026].cuts,
                days: data.github.days,
                values: vals,
                radius: themes.effectiveRadius(themeCfg, 2),
                today: '2026-11-30',
                hover: '2026-11-29',
                selected: '2026-11-28',
                fontSize: 12,
                darkerLevels: mode === 'week'
            });
        }
    }
    cr.$dispose();

    for (const sid of ['seamless_dark', 'seamless_light']) {
        const sTheme = themes.getTheme(sid);
        const sPal = cal.tilePalette([0.48, 0.65, 0.88], sTheme.light, false, sTheme);
        assert(Array.isArray(sPal.emptyRgba) && sPal.emptyRgba[3] < 0.1, sid + ' emptyRgba must use subtle translucency');
        assert(Array.isArray(sPal.emptyBorderRgba) && sPal.emptyBorderRgba[3] < 0.2, sid + ' emptyBorderRgba must be subtle');
        const range = cal.rangeFor('year', '2026-11-30');
        const g = cal.rangeGeometry(range, 640, 9, 3, 1, 0, false, 2);
        const surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 640, 140);
        const scr = new Cairo.Context(surf);
        cal.paint(scr, g, cal.calendarCells(g), {
            scale: 1, accent: [0.48, 0.65, 0.88], light: sTheme.light, theme: sTheme,
            cuts: [1, 3, 6], days: {'2026-11-30': 4}, values: null, radius: 2,
            today: '2026-11-30', hover: null, selected: null, fontSize: 12, darkerLevels: false
        });
        scr.$dispose();
        surf.flush();
        // Corner pixel outside grid must remain completely transparent (alpha === 0)
        const cornerPx = Gdk.pixbuf_get_from_surface(surf, 639, 139, 1, 1).get_pixels();
        assert(cornerPx[3] === 0, sid + ' canvas gutters must stay completely transparent');
        // Empty cell center must use whisper translucency rather than opaque grey fill
        const emptyBox = cal.dayBounds(g, '2026-01-05');
        const emptyPx = Gdk.pixbuf_get_from_surface(surf, Math.round(emptyBox[0] + emptyBox[2] / 2), Math.round(emptyBox[1] + emptyBox[3] / 2), 1, 1).get_pixels();
        assert(emptyPx[3] > 0 && emptyPx[3] < 30, sid + ' empty cell alpha must stay subtle (' + emptyPx[3] + ')');
    }

    const noAxisRange = cal.rangeFor('year', '2026-11-30');
    const gNoAxes = cal.rangeGeometry(noAxisRange, 640, 9, 3, 1, 0, false, 2, false);
    assert(gNoAxes.left === 0 && gNoAxes.top === 0 && gNoAxes.showAxes === false,
        'showAxes=false removes top and left calendar axis gutters');
    const noAxisCells = cal.calendarCells(gNoAxes);
    const firstBox = cal.dayBounds(gNoAxes, '2026-01-01');
    const firstMondayBox = cal.dayBounds(gNoAxes, '2026-01-05');
    assert(firstBox[0] === 0 && firstMondayBox[1] === 0, 'first column/row starts at (0, 0) when axes are hidden');
    assert(cal.hit(gNoAxes, firstBox[0] + 2, firstBox[1] + 2) === '2026-01-01',
        'hit-testing remains accurate when axes are hidden');
    const noAxisSurf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 640, 120);
    const noAxisCr = new Cairo.Context(noAxisSurf);
    cal.paint(noAxisCr, gNoAxes, noAxisCells, {
        scale: 1, accent: [0.48, 0.65, 0.88], light: false, theme: themes.getTheme('seamless_dark'),
        cuts: [1, 3, 6], days: {'2026-11-30': 4}, values: null, radius: 2,
        today: '2026-11-30', hover: null, selected: null, fontSize: 12, darkerLevels: false, showAxes: false
    });
    noAxisCr.$dispose();

    const options = Object.fromEntries(Object.entries(schema).filter(([, entry]) => 'default' in entry).map(([key, entry]) => [key, entry.default]));
    const desk = Object.create(ui.Lifeprint.prototype);
    const actor = () => ({
        visible:true,
        styleClass:'', style:'',
        show(){ this.visible=true; }, hide(){ this.visible=false; },
        set_style(s){ this.style=s; }, set_style_class_name(c){ this.styleClass=c; },
        get_style_class_name(){ return this.styleClass; },
        remove_style_class_name(){}, add_style_class_name(){},
        set_width(w){ this.width=w; }, set_height(h){ this.height=h; }, set_size(w,h){ this.width=w; this.height=h; },
        set_text(text){ this.text=text; }, get_text(){ return this.text; }, get_child(){ return this; },
        get_parent(){ return this.parent; }, set_opacity(){}, get_preferred_height(){ return [26,26]; }
    });
    for (const field of ['frame','root','title','tip','body','scroll','header','periodButton','previousButton','nextButton','detailBox','detailTitle','noteButton','weekButton','detailActions'])
        desk[field] = actor();
    desk.calendarButtons = {year:actor(),month:actor(),week:actor()};
    desk.gridBox = {remove_all_children(){}};
    desk.gridLayout = {attach(child){ child.parent=desk.gridBox; },set_column_spacing(){},set_row_spacing(){}};
    desk.summaryCard = {actor:actor(),update(){}};
    desk.rows = Object.fromEntries(ui.resolveOrder(null).map(src => [src,{
        box:actor(),line:actor(),identity:actor(),dot:actor(),total:actor(),
        chart:Object.assign(Object.create(heat.Heatmap.prototype),{actor:actor(),hoverMark:actor(),pinMark:actor(),canvas:{queue_repaint(){}}})
    }]));
    desk._layoutHeader = () => {};
    desk._fillDayContent = () => {};
    desk._positionDayPopup = () => {};
    desk._queueDayPosition = () => {};
    desk.p = key => options[key];
    desk._setSetting = (key,value) => { options[key]=value; };
    desk._today = () => '2026-11-30';
    Main.layoutManager = {primaryMonitor:{width:1366,height:768}};
    desk.snap = {today:'2026-11-30',sources:data};
    desk.selected = {src:'github', day:'2026-11-30'};

    for (const id of themes.THEME_ORDER) {
        options.theme = id;
        desk._render();
        const themeCfg = themes.getTheme(id);
        assert(desk.root.styleClass.includes('lp-theme-' + id), 'missing class lp-theme-' + id);
        assert(desk.root.styleClass.includes('lp-light') === themeCfg.light, 'lp-light mismatch for ' + id);
        assert(desk.root.styleClass.includes('lp-bw') === themeCfg.binaryOnly, 'lp-bw mismatch for ' + id);
        assert(desk.frame.styleClass.includes('lp-frame-' + id), 'missing frame class for ' + id);
        assert(desk.tip.styleClass.includes('lp-tooltip-' + id), 'missing tooltip class for ' + id);
        assert(desk.detailBox.styleClass.includes('lp-popup-' + id), 'missing popup class for ' + id);
        assert(desk.root.style.includes('rgba(' + themeCfg.surfaceRgb.join(',') + ','), 'surface RGB mismatch for ' + id);
        if (themeCfg.seamless) {
            assert(desk.root.style.includes('background-color:rgba(' + themeCfg.surfaceRgb.join(',') + ',0);'),
                'seamless theme must force transparent background alpha 0 for ' + id);
            assert(desk.frame.style.includes('background-color:transparent'),
                'seamless frame host must stay transparent for ' + id);
        }
        if (themeCfg.binaryOnly) {
            assert(desk.rows.github.dot.style.includes(themeCfg.inkHex), 'bw dot must use ink color for ' + id);
        }
    }
});
group('Persistent fit-to-screen, hover class isolation, and settings throttling',() => {
    const options = Object.fromEntries(Object.entries(schema).filter(([, entry]) => 'default' in entry).map(([key, entry]) => [key, entry.default]));
    Object.assign(options, {'grid-columns':2, 'fit-screen':true, 'custom-width':0, 'custom-height':0});
    const desk = Object.create(ui.Lifeprint.prototype);
    const makeActor = () => ({
        styleCalls:0, classCalls:0, style:'', styleClass:'', pos:[50,50],
        opacity:255, reactive:true,
        set_opacity(v){ this.opacity=v; },
        set_style(s){ this.style=s; this.styleCalls++; },
        set_style_class_name(c){ this.styleClass=c; this.classCalls++; },
        get_position(){ return this.pos; },
        set_position(x,y){ this.pos=[x,y]; },
        get_preferred_height(){ return [26,26]; }
    });
    desk.frame = makeActor();
    desk.actor = makeActor();
    desk.content = {
        style:'', pseudo:true,
        set_style(s){ this.style=s; },
        change_style_pseudo_class(cls, val){ if (cls === 'highlight') this.pseudo = val; }
    };
    desk.highlight(true);
    assert(desk.content.pseudo === false && desk.content.style.includes('background-color:transparent'),
        'highlight(true) from Cinnamon Settings must never paint crimson .desklet:highlight behind desklet');
    desk.cornerGrip = makeActor();
    desk.rightGrip = makeActor();
    desk.bottomGrip = makeActor();
    desk.header = makeActor();
    desk.dead = false;
    desk.ready = true;
    desk.added = false;
    desk.manualSizeOverride = false;
    desk.timers = new Map();
    desk.monitors = [];
    desk.edits = new Set();
    desk.p = key => options[key];
    desk._setSetting = (key,val) => { options[key]=val; };
    desk._setSettings = entries => { desk.batchCalls = (desk.batchCalls||0) + 1; for (const [k,v] of entries) options[k]=v; };
    desk._notice = msg => { desk.lastNotice = msg; };
    desk._render = () => {
        desk.renders = (desk.renders||0) + 1;
        desk.lastRenderWidth = options['custom-width'];
        desk.lastRenderHeight = options['custom-height'];
    };
    let activeMon = {index:0, x:0, y:0, width:1366, height:768};
    Main.layoutManager = {findMonitorForActor:() => activeMon, primaryMonitor:activeMon, updateChrome:() => {}};

    // Frame hover leaves resize grip styles unchanged.
    desk.frameHovered = false;
    desk._updateFrameClasses();
    const baseFrameCalls = desk.frame.classCalls;
    const lockedCornerCalls = desk.cornerGrip.classCalls;
    desk.frameHovered = true;
    desk._updateFrameClasses();
    desk.frameHovered = false;
    desk._updateFrameClasses();
    assert(desk.frame.classCalls === baseFrameCalls && desk.cornerGrip.classCalls === lockedCornerCalls,
        'hover enter/leave does zero grip work when allow-desktop-resize is false');
    options['allow-desktop-resize'] = true;
    desk.frameHovered = true;
    desk._updateFrameClasses();
    desk.frameHovered = false;
    desk._updateFrameClasses();
    assert(desk.frame.classCalls === baseFrameCalls, 'hover enter/leave must not restyle frame');
    assert(desk.cornerGrip.classCalls === lockedCornerCalls, 'hover keeps the same corner grip style when resize is enabled');

    // Silent auto-fit on boot/enable and adaptation across monitor changes
    desk.fitToScreen(true);
    assert(desk.lastNotice === undefined, 'silent fit does not show banner notice');
    assert(options['custom-width'] === 1342 && options['custom-height'] > 500 && options['custom-height'] <= 744,
        'initial fit computes 1366x768 screen-fitted size');
    assert(desk.actor.pos[0] === 12, 'actor X clamped cleanly inside workarea margin');
    const prevRenders = desk.renders;
    desk._fitToScreenIfNeeded();
    assert(desk.renders === prevRenders, '_fitToScreenIfNeeded is a no-op when bounds and size already match');

    activeMon = {index:1, x:1366, y:0, width:1920, height:1080};
    Main.layoutManager.primaryMonitor = activeMon;
    desk.actor.pos = [1416, 40];
    desk._fitToScreenIfNeeded();
    assert(options['custom-width'] === 1896 && options['custom-height'] > 700 && options['custom-height'] <= 1056,
        're-fits automatically to 1920x1080 monitor');
    assert(desk.actor.pos[0] === 1378, 'clamps actor X within second monitor margin');

    // Non-visual settings never queue desklet re-renders
    const scheduled = [];
    desk._timer = (key, ms, cb) => scheduled.push([key, ms, cb]);
    for (const k of ['timezone', 'journal-vault', 'interval-anki', 'thresholds-chess', 'tooltip-detail', 'animations']) {
        desk._changed(k);
    }
    assert(!scheduled.some(([key]) => key === 'render'), 'non-visual settings skip render timer');
    desk._changed('opacity');
    assert(scheduled.some(([key]) => key === 'render'), 'visual settings schedule render timer');

    // Resetting custom-width/custom-height to 0 while fit-screen is ON restores auto-fit
    options['custom-width'] = 900;
    options['custom-height'] = 500;
    desk._changed('custom-width');
    assert(desk.manualSizeOverride === true, 'positive custom dimension marks manual override');
    scheduled.length = 0;
    options['custom-width'] = 0;
    options['custom-height'] = 0;
    desk._changed('custom-height');
    assert(!desk.manualSizeOverride && scheduled.some(([key]) => key === 'render'), 'zeroing custom dimensions restores auto-fit');

    // Auto-hide header and calendar axes defaults & behavior
    assert(schema['auto-hide-header'].default === false && schema['show-calendar-axes'].default === true,
        'auto-hide-header defaults false and show-calendar-axes defaults true');
    options['auto-hide-header'] = false;
    desk.frameHovered = false;
    desk.selected = null;
    desk._changed('auto-hide-header');
    assert(desk.header.opacity === 255 && desk.header.reactive === true, 'header visible and reactive when auto-hide-header is disabled');
    scheduled.length = 0;
    options['auto-hide-header'] = true;
    desk._changed('auto-hide-header');
    assert(!scheduled.some(([key]) => key === 'render'), 'toggling auto-hide-header skips full re-render');
    assert(desk.header.opacity === 0 && desk.header.reactive === false, 'auto-hide-header hides idle header when unhovered and unpinned');
    desk.frameHovered = true;
    desk._updateFrameClasses();
    assert(desk.header.opacity === 255 && desk.header.reactive === true, 'hovering desklet reveals auto-hidden header');
    desk.frameHovered = false;
    desk.selected = {src:'github', day:'2026-11-30'};
    desk._updateFrameClasses();
    assert(desk.header.opacity === 255 && desk.header.reactive === true, 'pinning a day keeps auto-hidden header visible');
    desk.selected = null;
    desk._updateFrameClasses();
    assert(desk.header.opacity === 0 && desk.header.reactive === false, 'unpinning and unhovering hides header again');
    scheduled.length = 0;
    options['show-calendar-axes'] = false;
    desk._changed('show-calendar-axes');
    assert(scheduled.some(([key]) => key === 'render'), 'toggling show-calendar-axes queues visual render');
});
group('Calendar tab (Month, Week), B&W + calendar colors, live Week clock, and Demo isolation',() => {
    // 1. Period navigation (month, week, including future periods; Agenda removed cleanly)
    assert(Object.keys(sched.SCHEDULE_MODES).join(',') === 'month,week,plan', 'Calendar offers Month, Week and Plan');
    const mr = sched.periodRange('month', '2026-12-02');
    assert(mr.start === '2026-12-01' && mr.end === '2026-12-31' && mr.title === 'December 2026' && mr.gridDates.length === 35,
        'month range aligns Monday..Sunday grid');
    assert(sched.movePeriod('month', '2026-12-02', 1) === '2027-01-02', 'month step forward crosses year into future');
    const wr = sched.periodRange('week', '2026-12-02');
    assert(wr.start === '2026-11-30' && wr.end === '2026-12-06' && wr.dates.length === 7, 'week range starts Monday');
    assert(sched.periodRange('agenda', '2026-12-02').mode === 'month', 'legacy agenda mode falls back cleanly to month');

    // 2. Multi-day timed splitting, overlap columns, and calendar filter hiding (UID vs unique name)
    const calMap = {
        'uid:study': {id: 'uid:study', name: 'Study', color: '#52798C', backend: 'caldav'},
        'uid:work': {id: 'uid:work', name: 'Working', color: '#FD7941', backend: 'caldav'}
    };
    const sampleEvents = [
        {id: 'e1', cal: 'uid:study', title: 'Tiếng Việt Học bài', startDate: '2026-12-02', endDate: '2026-12-02', startTime: '09:00', endTime: '10:30', allDay: false, loc: '', url: ''},
        {id: 'e2', cal: 'uid:work', title: 'Overlapping sync', startDate: '2026-12-02', endDate: '2026-12-02', startTime: '09:30', endTime: '11:00', allDay: false, loc: 'Meet', url: 'https://meet.google.com/abc'},
        {id: 'e3', cal: 'uid:work', title: 'Overnight sprint', startDate: '2026-12-03', endDate: '2026-12-04', startTime: '22:00', endTime: '02:00', allDay: false, loc: '', url: ''}
    ];
    const hiddenStudy = sched.parseHiddenCalendars('study');
    const filteredMap = sched.groupEventsByDay(sampleEvents, '2026-11-30', '2026-12-06', calMap, hiddenStudy);
    assert(filteredMap['2026-12-02'].length === 1 && filteredMap['2026-12-02'][0].id === 'e2', 'calendar hiding filters by case-insensitive name');
    const fullMap = sched.groupEventsByDay(sampleEvents, '2026-11-30', '2026-12-06', calMap, new Set());
    assert(fullMap['2026-12-03'][0].endTime === '24:00' && fullMap['2026-12-04'][0].startTime === '00:00', 'multi-day timed events split cleanly across midnight');
    assert(fullMap['2026-12-03'][0].origStartDate === '2026-12-03' && fullMap['2026-12-03'][0].origEndDate === '2026-12-04' &&
        fullMap['2026-12-03'][0].origStartTime === '22:00' && fullMap['2026-12-03'][0].origEndTime === '02:00',
        'grouped day slices preserve original multi-day event timing for detail popups');
    assert(sched.formatEventWhen(fullMap['2026-12-03'][0]).includes('22:00') && sched.formatEventWhen(fullMap['2026-12-03'][0]).includes('02:00'),
        'formatEventWhen renders full multi-day timed range');
    assert(sched.formatEventWhen({startDate: '2026-12-02', endDate: '2026-12-02', startTime: '14:00', endTime: '16:30', allDay: false}).includes('(2h 30m)'),
        'formatEventWhen computes timed duration');
    assert(sched.formatEventWhen({startDate: '2026-12-06', endDate: '2026-12-06', allDay: true}).includes('All day'),
        'formatEventWhen formats all-day events');

    const richEv = {
        id: 'rich1', cal: 'uid:study', title: 'Exam prep',
        url: 'https://meet.google.com/abc-defg-hij',
        loc: 'https://meet.google.com/abc-defg-hij',
        desc: 'Submit via https://app.todoist.com/app/task/55 and ignore http://insecure.example/x',
        links: [{url: 'https://docs.google.com/document/d/notes', label: 'Course Notes', kind: 'link'}]
    };
    const extractedLinks = sched.eventLinks(richEv);
    assert(extractedLinks.length === 3 && extractedLinks.some(l => l.label === 'Course Notes') &&
        extractedLinks.some(l => l.label === 'Join with Google Meet') &&
        extractedLinks.some(l => l.label === 'Open in Todoist') &&
        !extractedLinks.some(l => l.url.startsWith('http://')),
        'eventLinks deduplicates, labels, and restricts clickable URLs to https');

    const manyCals = Array.from({length: 12}, (_, i) => ({id: 'c' + i, name: 'Cal ' + i, color: '#7BA7E1', backend: 'caldav', count: i}));
    assert(sched.sortScheduleCalendars(manyCals).length === 12, 'sortScheduleCalendars retains all calendars without 10-item truncation');
    const laidOut = sched.layoutDayTimedEvents(fullMap['2026-12-02']);
    assert(laidOut.length === 2 && laidOut[0].cols === 2 && laidOut[1].cols === 2 && laidOut[0].col !== laidOut[1].col,
        'overlapping week events allocate distinct side-by-side columns');
    assert(sched.weekHourBounds(fullMap, wr.dates)[1] >= 24, 'weekHourBounds expands up to midnight events');
    assert(sched.weekHourBounds({}, wr.dates, 22 * 60 + 32, true)[1] === 23, 'weekHourBounds expands late evening to keep current time bar visible');
    assert(sched.weekHourBounds({}, wr.dates, 75, true)[0] === 1, 'weekHourBounds expands early morning to keep current time bar visible');

    // 3. Cairo rendering of Month and Week canvases in seamless_dark, seamless_light, and bw_minimal
    for (const [tid, nowMin] of [['seamless_dark', 615], ['seamless_light', 22 * 60 + 32], ['bw_minimal', 1395]]) {
        const themeCfg = themes.getTheme(tid);
        const mSurf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 760, 460);
        const mCr = new Cairo.Context(mSurf);
        const mRes = sched.paintMonthCanvas(mCr, 760, 460, {
            mode: 'month', range: mr, selectedDate: '2026-12-02', today: '2026-12-02',
            dayMap: fullMap, theme: themeCfg, scale: 1, fontSize: 11, showWeekends: true, tooltips: true
        });
        mCr.$dispose();
        assert(mRes.hitCells.length === 35 && mRes.hitEvents.length >= 3, 'Month Cairo canvas records cell & event hit boxes for ' + tid);

        const wSurf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 760, 460);
        const wCr = new Cairo.Context(wSurf);
        const wRes = sched.paintWeekCanvas(wCr, 760, 460, {
            mode: 'week', range: wr, selectedDate: '2026-12-02', today: '2026-12-02',
            dayMap: fullMap, theme: themeCfg, scale: 1, fontSize: 11, showWeekends: true, nowMinutes: nowMin
        });
        wCr.$dispose();
        assert(wRes.hitCells.length === 7 && wRes.hitEvents.length >= 3, 'Week Cairo canvas draws live clock marker and hit boxes for ' + tid);
    }

    // 4. Desklet tab integration, duplicate calendar UID toggle, and Demo isolation
    const options = Object.fromEntries(Object.entries(schema).filter(([, e]) => 'default' in e).map(([k, e]) => [k, e.default]));
    const desk = Object.create(ui.Lifeprint.prototype);
    const makeMock = () => ({
        visible: true, reactive: true, opacity: 255, style: '', styleClass: '', text: '',
        show(){ this.visible = true; }, hide(){ this.visible = false; },
        set_style(s){ this.style = s; }, set_style_class_name(c){ this.styleClass = c; },
        remove_style_class_name(){}, add_style_class_name(){},
        set_width(w){ this.width = w; }, set_height(h){ this.height = h; }, set_size(w, h){ this.width = w; this.height = h; },
        set_position(x, y){ this.x = x; this.y = y; },
        set_text(t){ this.text = t; }, get_text(){ return this.text; }, get_child(){ return this; },
        get_parent(){ return this.parent; }, set_opacity(v){ this.opacity = v; }, get_preferred_height(){ return [26, 26]; }
    });
    for (const field of ['root','frame','title','tip','body','scroll','header','periodButton','previousButton','nextButton','modeBar','scheduleModeBar','tabBar','calendarsButton','calendarsBtnLabel','scheduleTodayButton','scheduleBackdrop','eventBackdrop'])
        desk[field] = makeMock();
    desk.calendarsDots = Object.assign(makeMock(), {children: [], destroy_all_children(){ this.children = []; }, add_actor(c){ this.children.push(c); }});
    desk.schedulePopup = Object.assign(makeMock(), {children: [], destroy_all_children(){ this.children = []; }, add_actor(c){ this.children.push(c); }, set_position(){}, get_preferred_height(){ return [120, 120]; }, grab_key_focus(){}, contains(){ return false; }, ease(){}});
    const drawerEases = [];
    desk.eventDrawer = Object.assign(makeMock(), {
        children: [], translation_x: 0,
        destroy_all_children(){ this.children = []; }, add_actor(c){ this.children.push(c); },
        set_position(x, y){ this.x = x; this.y = y; }, get_preferred_height(){ return [400, 400]; },
        grab_key_focus(){}, contains(){ return false; }, remove_all_transitions(){},
        ease(params){ drawerEases.push({...params}); if (params.onComplete) params.onComplete(); }
    });
    desk.dayLayer = Object.assign(makeMock(), {has_allocation(){ return true; }, get_size(){ return [1200, 600]; }, transform_stage_point(x, y){ return [true, x, y]; }});
    desk.scroll = Object.assign(makeMock(), {vscroll: {adjustment: {value: 0}}});
    desk.tabButtons = {heatmaps: makeMock(), schedule: makeMock()};
    desk.calendarButtons = {year: makeMock(), month: makeMock(), week: makeMock()};
    desk.scheduleModeButtons = {month: makeMock(), week: makeMock()};
    desk.gridBox = Object.assign(makeMock(), {remove_all_children(){}});
    desk.gridLayout = {attach(child){ child.parent = desk.gridBox; }, set_column_spacing(){}, set_row_spacing(){}};
    desk.summaryCard = {actor: makeMock(), update(){}};
    desk.rows = Object.fromEntries(ui.resolveOrder(null).map(src => [src, {
        box: makeMock(), line: makeMock(), identity: makeMock(), dot: makeMock(), total: makeMock(),
        chart: Object.assign(Object.create(heat.Heatmap.prototype), {actor: makeMock(), hoverMark: makeMock(), pinMark: makeMock(), canvas: {queue_repaint(){}}})
    }]));
    desk.scheduleView = {
        actor: makeMock(), lastOpts: null,
        update(o){ this.lastOpts = o; },
        dispose(){ this.disposed = true; }
    };
    desk._layoutHeader = () => {};
    desk.timers = new Map();
    desk._timer = () => {};
    desk.p = key => options[key];
    desk._setSetting = (key, val) => { options[key] = val; };
    desk._setSettings = entries => { for (const [k, v] of entries) options[k] = v; };
    desk._closeDetails = () => {};
    desk._today = () => '2026-12-02';
    Main.layoutManager = {primaryMonitor: {index: 0, x: 0, y: 0, width: 1366, height: 768}};
    desk.snap = {
        today: '2026-12-02', timezone: 'Asia/Ho_Chi_Minh', sources: {},
        schedule: {
            enabled: true,
            sync: {status: 'connected', note: 'EDS'},
            calendars: [
                {id: 'uid:dup1', name: 'Todoist', color: '#F83A22', backend: 'caldav', count: 0},
                {id: 'uid:dup2', name: 'Todoist', color: '#D94436', backend: 'caldav', count: 5},
                {id: 'uid:study', name: 'Study', color: '#52798C', backend: 'caldav', count: 3}
            ],
            events: sampleEvents
        }
    };
    desk._setDesktopTab('schedule');
    assert(desk._activeTab() === 'schedule' && !desk.gridBox.visible && desk.scheduleView.actor.visible,
        'switching to Calendar tab hides heatmaps and shows ScheduleView');
    assert(desk.calendarsButton.visible && desk.calendarsBtnLabel.text === 'Calendars' && desk.calendarsDots.children.length === 2,
        'Calendar tab shows compact Calendars popover trigger with active color dots');
    assert(!desk.modeBar.visible && desk.scheduleModeBar.visible && desk.periodButton.text === 'Dec 2026' && desk.periodButton.accessible_name.includes('December 2026'),
        'Calendar tab exposes Month|Week switcher and current month title');
    options['schedule-view'] = 'agenda';
    assert(desk._scheduleViewMode() === 'month', 'legacy agenda preference resolves to month');
    options['schedule-view'] = 'month';
    assert(desk.nextButton.reactive === true && desk.scheduleView.lastOpts.schedule.sync.status === 'connected',
        'Calendar tab allows advancing into future months and shows live schedule');
    desk._moveCalendar(1);
    assert(desk.periodButton.text === 'Jan 2027' && desk.scheduleTodayButton.visible, 'next button advances schedule to January 2027 and reveals Today button');
    desk._setScheduleView('week');
    assert(desk._scheduleViewMode() === 'week' && desk.scheduleView.lastOpts.mode === 'week', 'switching to Week mode updates ScheduleView');
    desk._setYear(0);
    assert(desk.scheduleDay === null && desk.scheduleSelectedDate === '2026-12-02' && !desk.scheduleTodayButton.visible, 'clicking period title in Calendar tab jumps back to Today');
    desk._toggleHiddenCalendar({id: 'uid:dup2', name: 'Todoist'});
    assert(options['gcal-hidden-calendars'].includes('uid:dup2') && !options['gcal-hidden-calendars'].includes('uid:dup1'),
        'toggling duplicate calendar name stores exact UID rather than ambiguous name');
    assert(desk.calendarsBtnLabel.text === 'Calendars 1/2', 'hiding a calendar updates compact Calendars button fraction label');
    desk._showAllCalendars();
    assert(options['gcal-hidden-calendars'] === '' && desk.calendarsBtnLabel.text === 'Calendars', 'Show all restores all calendars cleanly');

    // Open & dismiss Calendars and Event Detail popovers (stubbing St widget builders for headless CJS)
    const origBuildCalPop = sched.buildCalendarsPopoverContent;
    const origBuildEvPop = sched.buildEventDetailContent;
    let lastCalPopOpts = null, lastEvPopOpts = null;
    sched.buildCalendarsPopoverContent = (container, opts) => { lastCalPopOpts = opts; container.children.push('cals'); };
    sched.buildEventDetailContent = (container, ev, opts) => { lastEvPopOpts = {ev, opts}; container.children.push('ev'); };
    try {
        desk._toggleCalendarsPopover();
        assert(desk.schedulePopup.visible && desk.schedulePopupMode === 'calendars' && desk.scheduleBackdrop.visible &&
            lastCalPopOpts?.calendars?.length === 3,
            'clicking Calendars button opens Calendars checklist popover');
        assert(desk._onDayKey({get_key_symbol: () => Clutter.KEY_Escape}) === Clutter.EVENT_STOP && !desk.schedulePopup.visible,
            'pressing Escape closes open schedule popover');
        desk._openScheduleEvent(richEv, [100, 120, 140, 24], '2026-12-02');
        assert(desk.eventDrawer.visible && desk.scheduleEventDetail?.id === 'rich1' && lastEvPopOpts?.ev?.id === 'rich1' &&
            drawerEases.length >= 1 && drawerEases[0].translation_x === 0 && desk.eventDrawer.x > 700,
            'clicking an event slides open right-side Event Details drawer with full event payload');
        assert(desk._onDayKey({get_key_symbol: () => Clutter.KEY_Escape}) === Clutter.EVENT_STOP &&
            !desk.eventDrawer.visible && !desk.eventBackdrop.visible && !desk.scheduleEventDetail,
            'pressing Escape closes sliding Event Details drawer and backdrop');
    } finally {
        sched.buildCalendarsPopoverContent = origBuildCalPop;
        sched.buildEventDetailContent = origBuildEvPop;
    }

    // ScheduleView Month day selection & Week event click hit-testing (headless-safe)
    const svSelections = [];
    const svEvents = [];
    const realEvents = [
        ...sampleEvents,
        {id: 'e6', cal: 'uid:study', title: 'Sunday Exam Prep', startDate: '2026-12-06', endDate: '2026-12-06', startTime: '10:00', endTime: '11:30', allDay: false, loc: 'Room 402', url: 'https://app.todoist.com/app/task/60', desc: 'Bring notes'}
    ];
    const sv = Object.create(sched.ScheduleView.prototype);
    sv.callbacks = {
        onSelectDate: d => svSelections.push(d),
        onSelectEvent: (ev, rect, d) => svEvents.push({ev, rect, d})
    };
    sv.canvasWrap = {
        transform_stage_point: (x, y) => [true, x, y],
        get_transformed_position: () => [20, 40]
    };
    const svSched = {
        enabled: true, sync: {status: 'connected', note: 'EDS'},
        calendars: [{id: 'uid:study', name: 'Study', color: '#52798C', backend: 'caldav', count: 2}, {id: 'uid:work', name: 'Working', color: '#FD7941', backend: 'caldav', count: 2}],
        events: realEvents
    };
    const svCalMap = Object.fromEntries(svSched.calendars.map(c => [c.id, c]));
    const svMonthRange = sched.periodRange('month', '2026-12-02');
    const svMonthMap = sched.groupEventsByDay(realEvents, svMonthRange.gridStart, svMonthRange.gridEnd, svCalMap, new Set());
    sv.state = {
        mode: 'month', range: svMonthRange, selectedDate: '2026-12-02', today: '2026-12-02',
        dayMap: svMonthMap, theme: themes.getTheme('seamless_dark'), scale: 1, fontSize: 11, tooltips: false, showWeekends: true
    };
    const mSurf2 = new Cairo.ImageSurface(Cairo.Format.ARGB32, 600, 460);
    const mCr2 = new Cairo.Context(mSurf2);
    sv.hitInfo = sched.paintMonthCanvas(mCr2, 600, 460, sv.state);
    mCr2.$dispose();
    const dec6Cell = sv.hitInfo.hitCells.find(c => c.date === '2026-12-06');
    const dec6EvHit = sv.hitInfo.hitEvents.find(e => e.date === '2026-12-06');
    assert(sv._handleClick(dec6Cell.x + dec6Cell.w - 4, dec6Cell.y + dec6Cell.h - 4) === true &&
        svSelections[svSelections.length - 1] === '2026-12-06',
        'clicking a day cell in Month view selects that clicked date');
    assert(sv._handleClick(dec6EvHit.x + 4, dec6EvHit.y + 4) === true &&
        svEvents.length === 1 && svEvents[0].ev.id === 'e6' && svEvents[0].rect[0] === 20 + dec6EvHit.x,
        'clicking an event chip in Month view selects that date and opens its Event Details');

    const svWeekRange = sched.periodRange('week', '2026-12-02');
    const svWeekMap = sched.groupEventsByDay(realEvents, svWeekRange.start, svWeekRange.end, svCalMap, new Set());
    sv.state = {
        mode: 'week', range: svWeekRange, selectedDate: '2026-12-02', today: '2026-12-02',
        dayMap: svWeekMap, theme: themes.getTheme('seamless_dark'), scale: 1, fontSize: 11, tooltips: false, showWeekends: true, nowMinutes: 600
    };
    const wSurf2 = new Cairo.ImageSurface(Cairo.Format.ARGB32, 760, 460);
    const wCr2 = new Cairo.Context(wSurf2);
    sv.hitInfo = sched.paintWeekCanvas(wCr2, 760, 460, sv.state);
    wCr2.$dispose();
    const wkEv = sv.hitInfo.hitEvents.find(e => e.ev.id === 'e2');
    assert(sv._handleClick(wkEv.x + 6, wkEv.y + 6) === true &&
        svEvents.length === 2 && svEvents[1].ev.id === 'e2',
        'clicking a timed block in Week view opens its Event Details');

    options.demo = true;
    desk._render();
    assert(desk.scheduleView.lastOpts.schedule.sync.status === 'demo' &&
        !desk.scheduleView.lastOpts.schedule.events.some(e => e.title.includes('Tiếng Việt')),
        'Demo mode strictly isolates real Google Calendar schedule');
});
group('Tasks tab (Today | Open | Done), Projects filter, Quick Add, Demo isolation, and REST privacy', () => {
    assert(tasks.formatDurationMs(0) === '' && tasks.formatDurationMs(60000) === '1m' && tasks.formatDurationMs(3720000) === '1h 2m',
        'formatDurationMs formats SP milliseconds into compact labels');

    const sampleProjects = [
        {id: 'INBOX_PROJECT', title: 'Inbox', color: '#90BBA5', openCount: 1, totalCount: 1},
        {id: 'p_study', title: 'Chinese', color: '#EC407A', openCount: 2, totalCount: 3}
    ];
    const sampleItems = [
        {id: 't1', title: 'Morning Anki', projectId: 'p_study', parentId: '', dueDay: '2026-12-02', isDone: false, timeSpent: 900000, pending: false},
        {id: 't2', title: 'Read article', projectId: 'p_study', parentId: '', dueDay: '2026-12-09', isDone: false, timeSpent: 0, pending: false},
        {id: 't2_sub', title: 'Highlight notes', projectId: 'p_study', parentId: 't2', dueDay: '2026-12-02', isDone: true, timeSpent: 0, pending: false},
        {id: 't3', title: 'Inbox errand', projectId: 'INBOX_PROJECT', parentId: '', dueDay: '2026-12-01', isDone: false, timeSpent: 0, pending: true},
        {id: 't4', title: 'Finished warmup', projectId: 'p_study', parentId: '', dueDay: '2026-12-02', isDone: true, timeSpent: 1200000, pending: false}
    ];
    const pMap = tasks.projectMap(sampleProjects);
    assert(pMap.p_study.color === '#EC407A', 'projectMap retains exact project color');
    const subs = tasks.subtaskCounts(sampleItems);
    assert(subs.t2.total === 1 && subs.t2.done === 1, 'subtaskCounts tallies done and total child tasks');
    assert(tasks.filterTasks(sampleItems, 'today', 'ALL', '2026-12-02').map(t => t.id).join(',') === 't1,t3',
        'Today filter shows open due/overdue root tasks without subtasks');
    assert(tasks.filterTasks(sampleItems, 'open', 'p_study', '2026-12-02').map(t => t.id).join(',') === 't1,t2',
        'Open + project filter narrows to active root tasks in selected project');
    assert(tasks.filterTasks(sampleItems, 'done', 'ALL', '2026-12-02').map(t => t.id).join(',') === 't4',
        'Done filter isolates completed root tasks');

    // Live connection status omits redundant 127.0.0.1 banner and hides footer bar
    const tv = Object.create(tasks.TasksView.prototype);
    tv.footer = {visible: true};
    tv.statusText = {text: 'old', set_text(t) { this.text = t; }};
    const updateFooter = (data, isDemo) => {
        let status = '';
        if (isDemo) status = 'Demo · interactive preview (not saved)';
        else if (data.apiConnected) status = data.pendingOps ? `${data.pendingOps} syncing` : '';
        tv.statusText.set_text(status);
        tv.footer.visible = Boolean(status);
    };
    updateFooter({apiConnected: true, pendingOps: 0}, false);
    assert(tv.statusText.text === '' && tv.footer.visible === false &&
        !/Live · Super Productivity/.test(String(tasks.TasksView.prototype.update)),
        'TasksView removes Live · Super Productivity (127.0.0.1:3876) text cleanly');

    const demoSet = demo.exampleTasks('2026-12-02');
    assert(demoSet.projects.length >= 2 && demoSet.items.length >= 4 && demoSet.mode === 'demo',
        'exampleTasks builds self-contained demo projects and tasks');

    // Verify real St/Clutter TasksView instantiation and desklet tab/action routing
    const ctlCalls = [];
    const options = Object.fromEntries(Object.entries(schema).filter(([, e]) => 'default' in e).map(([k, e]) => [k, e.default]));
    const desk = Object.create(ui.Lifeprint.prototype);
    const makeMock = () => ({
        visible: true, reactive: true, opacity: 255, style: '', styleClass: '', text: '', accessible_name: '',
        show(){ this.visible = true; }, hide(){ this.visible = false; },
        set_style(s){ this.style = s; }, set_style_class_name(c){ this.styleClass = c; },
        remove_style_class_name(){}, add_style_class_name(){},
        set_width(w){ this.width = w; }, set_height(h){ this.height = h; }, set_size(w, h){ this.width = w; this.height = h; },
        set_position(x, y){ this.x = x; this.y = y; },
        set_text(t){ this.text = t; }, get_text(){ return this.text; }, get_child(){ return this; },
        get_parent(){ return this.parent; }, set_opacity(v){ this.opacity = v; }, get_preferred_height(){ return [26, 26]; }
    });
    for (const field of ['root','frame','title','tip','body','scroll','header','periodButton','previousButton','nextButton','modeBar','scheduleModeBar','tasksModeBar','tabBar','refreshButton'])
        desk[field] = makeMock();
    desk.scroll = Object.assign(makeMock(), {vscroll: {adjustment: {value: 0}}});
    desk.tabButtons = {heatmaps: makeMock(), schedule: makeMock(), tasks: makeMock()};
    desk.calendarButtons = {year: makeMock(), month: makeMock(), week: makeMock()};
    desk.scheduleModeButtons = {month: makeMock(), week: makeMock()};
    desk.tasksModeButtons = {today: makeMock(), open: makeMock(), done: makeMock()};
    desk.gridBox = Object.assign(makeMock(), {remove_all_children(){}});
    desk.gridLayout = {attach(child){ child.parent = desk.gridBox; }, set_column_spacing(){}, set_row_spacing(){}};
    desk.summaryCard = {actor: makeMock(), update(){}};
    desk.rows = Object.fromEntries(ui.resolveOrder(null).map(src => [src, {
        box: makeMock(), line: makeMock(), identity: makeMock(), dot: makeMock(), total: makeMock(),
        chart: Object.assign(Object.create(heat.Heatmap.prototype), {actor: makeMock(), hoverMark: makeMock(), pinMark: makeMock(), canvas: {queue_repaint(){}}})
    }]));
    desk.scheduleView = {actor: makeMock(), update(){}, dispose(){}};
    desk.tasksView = {
        actor: makeMock(), lastOpts: null, disposed: false,
        update(o){ this.lastOpts = o; },
        dispose(){ this.disposed = true; }
    };
    desk._layoutHeader = () => {};
    desk.timers = new Map();
    desk._timer = () => {};
    desk.p = key => options[key];
    desk._setSetting = (key, val) => { options[key] = val; };
    desk._setSettings = entries => { for (const [k, v] of entries) options[k] = v; };
    desk._closeDetails = () => {};
    desk._releaseDayFocus = () => {};
    desk._notice = () => {};
    desk._today = () => '2026-12-02';
    desk._ctl = (args, cb) => { ctlCalls.push(args); if (cb) cb({ok: true}); return Promise.resolve({ok: true}); };
    desk._checkSnapshot = () => {};
    Main.layoutManager = {primaryMonitor: {index: 0, x: 0, y: 0, width: 1366, height: 768}};
    desk.snap = {
        today: '2026-12-02', timezone: 'Asia/Ho_Chi_Minh', sources: {},
        schedule: {enabled: false, sync: {status: 'disabled', note: ''}, calendars: [], events: []},
        tasks: {
            apiConfigured: false, apiConnected: false, apiError: '', mode: 'backup',
            pendingOps: 1, currentTaskId: '',
            projects: sampleProjects,
            items: sampleItems
        }
    };

    desk._setDesktopTab('tasks');
    assert(desk._activeTab() === 'tasks' && desk.tasksView.actor.visible && !desk.gridBox.visible && !desk.scheduleView.actor.visible,
        'switching to Tasks tab shows TasksView actor and hides Heatmaps/Schedule');
    assert(desk.tasksModeBar.visible && !desk.modeBar.visible && !desk.scheduleModeBar.visible,
        'Tasks tab swaps top segmented mode bar to Today|Open|Done');
    assert(desk.previousButton.visible && desk.nextButton.visible && desk.periodButton.text === 'Dec 2, 2026',
        'Tasks tab keeps the shared date navigation');
    assert(desk.tasksView.lastOpts?.mode === 'today' && desk.tasksView.lastOpts?.tasksData?.projects.length === 2,
        'TasksView receives current mode, date, and SP projects/tasks');

    desk._setTasksViewMode('open');
    assert(desk._tasksViewMode() === 'open' && desk.tasksView.lastOpts?.mode === 'open',
        'switching Tasks mode updates TasksView to Open');
    desk._setYear(0);
    assert(desk._tasksViewMode() === 'open' && !ctlCalls.some(c => c[0] === 'task' && c[1] === 'sync'),
        'returning to today preserves Open without triggering a sync');

    desk._handleTaskAdd('Practice chess endgames', 'p_study', true);
    desk._handleTaskToggle(sampleItems[0]);
    desk._handleTaskMove(sampleItems[0], sampleProjects[0]);
    desk._handleTaskTrack(sampleItems[0], false);
    assert(ctlCalls.some(c => c[0] === 'task' && c[1] === 'add' && c[2] === 'Practice chess endgames' && c.includes('--project') && c.includes('p_study')),
        'live Quick Add dispatches lifeprintctl task add');
    assert(ctlCalls.some(c => c[0] === 'task' && c[1] === 'toggle' && c[2] === 't1' && c[4] === '1'),
        'live checkbox dispatches lifeprintctl task toggle');
    assert(ctlCalls.some(c => c[0] === 'task' && c[1] === 'move' && c[2] === 't1' && c[4] === 'INBOX_PROJECT'),
        'live project move dispatches lifeprintctl task move');
    assert(ctlCalls.some(c => c[0] === 'task' && c[1] === 'track' && c[2] === 't1'),
        'live timer start dispatches lifeprintctl task track');

    // Demo mode isolates live tasks and never calls _ctl
    const liveCtlCount = ctlCalls.length;
    options.demo = true;
    desk._render();
    assert(desk._tasksData('2026-12-02').mode === 'demo' && desk.tasksView.lastOpts?.tasksData?.mode === 'demo',
        'Demo tasks activate in demo mode');
    const demoFirst = desk._tasksData('2026-12-02').items[0];
    desk._handleTaskToggle(demoFirst);
    desk._handleTaskAdd('Local demo errand', 'INBOX_PROJECT', true);
    assert(ctlCalls.length === liveCtlCount, 'Demo task mutations stay in memory and never invoke _ctl');
    assert(desk.snap.tasks.items.every(t => t.title !== 'Local demo errand'), 'Demo additions never pollute live snap.tasks');

    desk._setDesktopTab('heatmaps');
    assert(!desk.tasksView.actor.visible && desk.gridBox.visible && desk.previousButton.visible,
        'switching back to Heatmaps restores gridBox and arrow buttons');
    desk.tasksView.dispose();
    assert(desk.tasksView.disposed === true, 'TasksView disposes cleanly on desklet removal');
});
group('Habits tab, Cairo heatmap engine across themes, and Demo isolation', () => {
    assert(habits.formatHabitValue('ClickCounter', 3) === '3' && habits.formatHabitValue('StopWatch', 900000) === '15m',
        'formatHabitValue formats counters and stopwatch durations');

    const sampleHabit = {
        id: 'h_read', title: 'Reading', type: 'ClickCounter', streakMinValue: 1,
        todayValue: 1, currentStreak: 3, totalDays: 3,
        days: {'2026-12-02': 1, '2026-12-01': 1, '2026-11-30': 1}
    };
    for (const [tid, mode] of [['seamless_dark', 'year'], ['bw_minimal', 'month'], ['brutalist', 'week']]) {
        const surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, 650, 110);
        const cr = new Cairo.Context(surf);
        const range = cal.rangeFor(mode, '2026-12-02');
        const grid = habits.paintHabitHeatmap(cr, 650, 110, {
            range,
            today: '2026-12-02',
            habit: sampleHabit,
            theme: themes.getTheme(tid),
            scale: 1
        });
        cr.$dispose();
        assert(grid.mode === mode && grid.width > 0 && grid.height > 0,
            'paintHabitHeatmap draws Calendar heatmap for ' + tid + ' in ' + mode + ' mode');
    }

    const demoHabits = demo.exampleHabits('2026-12-02');
    assert(demoHabits.mode === 'demo' && demoHabits.items.length >= 2 && demoHabits.summary.completedTodayCount === 1,
        'exampleHabits builds self-contained demo habits');

    // Exercise real HabitsView methods across all 4 modes cleanly without Mutter ScrollView/StButton
    const hv = Object.create(habits.HabitsView.prototype);
    const hvActions = [];
    const madeBtns = [];
    const makeViewBtn = opts => {
        const b = new St.BoxLayout();
        b._opts = opts;
        b._handlers = {};
        b.set_child = c => { if (c) b.add_actor(c); };
        b.connect = (sig, cb) => { b._handlers[sig] = cb; };
        b.emit = sig => b._handlers[sig]?.();
        madeBtns.push(b);
        return b;
    };
    Object.assign(hv, {
        _btn: makeViewBtn,
        callbacks: {
            onAction: (op,id,arg) => hvActions.push([op,id,arg]),
            onToggleHabit: (h, d) => hvActions.push(['toggle', h.id, d]),
            onStepHabit: (h, delta, d) => hvActions.push(['step', h.id, delta, d]),
            onAddHabit: (t, ty, g) => hvActions.push(['add', t, ty, g]),
            onSetHabitEnabled: (h, enabled) => hvActions.push(['enable', h.id, enabled])
        },
        composerOpen: false,
        composeType: 'ClickCounter',
        composeGoalIdx: 0,
        lastOpts: null,
        lastKey: '',
        canvases: [],
        actor: new St.BoxLayout({vertical: true}),
        summaryTitle: new St.Label({text: 'Habits'}),
        summaryCount: new St.Label({text: ''}),
        composer: new St.BoxLayout(),
        typeLbl: new St.Label({text: 'Counter'}),
        goalLbl: new St.Label({text: 'Goal: 1'}),
        entry: {text: '', get_text(){ return this.text; }, set_text(v){ this.text = v; }},
        scroll: {set_style(){}},
        sideList: new St.BoxLayout({vertical:true}),
        list: new St.BoxLayout({vertical: true})
    });
    const themeObj = themes.getTheme('seamless_dark');
    const yearRange = cal.rangeFor('year', '2026-12-02');
    const sampleData = {
        summary: {enabledCount: 2, completedTodayCount: 1},
        items: [
            sampleHabit,
            {
                id: 'h_stand', title: 'Standing Desk', type: 'StopWatch', source: 'local',
                streakMinValue: 1800000, todayValue: 900000, currentStreak: 0, longestStreak: 2, totalDays: 4,
                days: {'2026-12-02': 900000, '2026-11-30': 1800000}
            }
        ]
    };
    for (const hMode of ['checklist', 'week', 'streaks', 'heatmap']) {
        hv.update({mode: hMode, range: yearRange, today: '2026-12-02', habitsData: sampleData, theme: themeObj, width: 640, height: 420, uiScale: 1});
        const children = hv.list.get_children();
        if (hMode === 'checklist') {
            assert(children.length >= 4 && hv.sideList.get_children().length === 0,'narrow Today puts the calendar after the list in a single scroll view');
            assert(!madeBtns.some(b=>b._opts?.accessible_name?.startsWith('Increase Reading')), 'no steppers for binary habits');
            madeBtns.find(b=>b._opts?.accessible_name==='Inspect Standing Desk').emit('clicked');
            assert(hv.detail==='h_stand' && hv.list.get_children().length>=3,'inspection keeps the list visible');
        } else assert(children.length >= 2, 'HabitsView renders children cleanly in ' + hMode + ' mode');
    }
    const plusStandBtn = madeBtns.find(b => b._opts?.accessible_name?.startsWith('Increase Standing Desk'));
    assert(plusStandBtn, 'rendered Standing Desk +15m stepper button');
    plusStandBtn.emit('clicked');
    assert(hvActions.some(a => a[0] === 'step' && a[1] === 'h_stand' && a[2] === 900000),
        'clicking stepper fires onStepHabit with +15m delta');
    assert(Object.values(habits.HABITS_MODES).join(',')==='Today,Week,History,Insights,Rules','Habits mode labels');
    const findButton = name => madeBtns.find(b=>b._opts?.accessible_name===name);
    findButton('Undo Reading on 2026-12-02').emit('clicked');
    assert(hvActions.some(a=>a.join() === 'toggle,h_read,2026-12-02'), 'checkmark toggles today');
    const many = Array.from({length:15},(_,i)=>({...sampleHabit,id:'h'+i,title:'Habit '+i}));
    Object.assign(many[0],{auto:'readest',since:'2026-12-01',unit:'min'});
    Object.assign(many[1],{skips:['2026-12-02'],days:{}});
    hv.update({...hv.lastOpts,mode:'checklist',habitsData:{items:many},width:1200});
    assert(hv.wide && !findButton('Undo Habit 0 on 2026-12-02'),'automatic goals are read-only');
    findButton('Resume Habit 1').emit('clicked');
    assert(hvActions.some(a=>a.join()==='skip,h1,2026-12-02'),'resume restores skipped day');
    hv.update({...hv.lastOpts,inspect:'h0',sourceColors:{readest:'#aabbcc'}});
    assert(hv.items[0].tint==='#aabbcc' && hv.detail==='h0','linked habit uses source accent and opens in place');
    const firstTitle=hv.titleButtons.get('h0'),firstPanel=hv.sideList.get_first_child();
    hv.update({...hv.lastOpts,inspect:null});
    assert(firstTitle && firstPanel && firstTitle===hv.titleButtons.get('h0') && firstPanel===hv.sideList.get_first_child(),
        'resuming an inspected habit retains the list and month grid');
    assert(hv.closeDetail() && !hv.detail,'inspecting from Calendar does not lock detail open');
    assert(firstTitle===hv.titleButtons.get('h0'),'a wide inspector can close without rebuilding the list');
    hv.update({...hv.lastOpts,width:400});
    assert(hv.tiny && !hv.wide,'narrow desklet stacks calendar below habits');
    hv.entry.set_text('Stretch 10m');
    hv._submitHabit();
    assert(hvActions.some(a => a[0] === 'add' && a[1] === 'Stretch 10m'), 'HabitsView composer submits new habit');
    hv._clearCanvases();

    // Desklet Habits tab routing + interactive check-in/step/add/delete + Demo isolation
    const ctlCalls = [];
    const options = Object.fromEntries(Object.entries(schema).filter(([, e]) => 'default' in e).map(([k, e]) => [k, e.default]));
    const desk = Object.create(ui.Lifeprint.prototype);
    const makeMock = () => ({
        visible: true, reactive: true, opacity: 255, style: '', styleClass: '', text: '', accessible_name: '',
        show(){ this.visible = true; }, hide(){ this.visible = false; },
        set_style(s){ this.style = s; }, set_style_class_name(c){ this.styleClass = c; },
        remove_style_class_name(){}, add_style_class_name(){},
        set_width(){}, set_height(){}, set_size(){}, set_position(){},
        set_text(t){ this.text = t; }, get_text(){ return this.text; }, get_child(){ return this; },
        get_parent(){ return this.parent; }, set_opacity(v){ this.opacity = v; }, get_preferred_height(){ return [26, 26]; }
    });
    for (const field of ['root','frame','title','tip','body','scroll','header','periodButton','previousButton','nextButton','modeBar','scheduleModeBar','tasksModeBar','habitsModeBar','tabBar','refreshButton'])
        desk[field] = makeMock();
    desk.scroll = Object.assign(makeMock(), {vscroll: {adjustment: {value: 0}}});
    desk.tabButtons = {heatmaps: makeMock(), schedule: makeMock(), tasks: makeMock(), habits: makeMock()};
    desk.calendarButtons = {year: makeMock(), month: makeMock(), week: makeMock()};
    desk.scheduleModeButtons = {month: makeMock(), week: makeMock()};
    desk.tasksModeButtons = {today: makeMock(), open: makeMock(), done: makeMock()};
    desk.habitsModeButtons = {checklist: makeMock(), week: makeMock(), streaks: makeMock(), heatmap: makeMock()};
    desk.gridBox = Object.assign(makeMock(), {remove_all_children(){}});
    desk.gridLayout = {attach(child){ child.parent = desk.gridBox; }, set_column_spacing(){}, set_row_spacing(){}};
    desk.summaryCard = {actor: makeMock(), update(){}};
    desk.rows = Object.fromEntries(ui.resolveOrder(null).map(src => [src, {
        box: makeMock(), line: makeMock(), identity: makeMock(), dot: makeMock(), total: makeMock(),
        chart: Object.assign(Object.create(heat.Heatmap.prototype), {actor: makeMock(), hoverMark: makeMock(), pinMark: makeMock(), canvas: {queue_repaint(){}}})
    }]));
    desk.scheduleView = {actor: makeMock(), update(){}, dispose(){}};
    desk.tasksView = {actor: makeMock(), update(){}, dispose(){}};
    desk.habitsView = {actor: makeMock(), lastOpts: null, update(o){ this.lastOpts = o; }, dispose(){}};
    desk._layoutHeader = () => {};
    desk.timers = new Map();
    desk._timer = () => {};
    desk.p = key => options[key];
    desk._setSetting = (key, val) => { options[key] = val; };
    desk._setSettings = entries => { for (const [k, v] of entries) options[k] = v; };
    desk._closeDetails = () => {};
    desk._releaseDayFocus = () => {};
    desk._notice = () => {};
    desk._today = () => '2026-12-02';
    desk._ctl = (args, cb) => { ctlCalls.push(args); if (cb) cb({ok: true}); return Promise.resolve({ok: true}); };
    desk._checkSnapshot = () => {};
    Main.layoutManager = {primaryMonitor: {index: 0, x: 0, y: 0, width: 1366, height: 768}};
    desk.snap = {
        today: '2026-12-02', timezone: 'Asia/Ho_Chi_Minh', sources: {},
        habits: sampleData
    };

    desk._setDesktopTab('habits');
    assert(desk._activeTab() === 'habits' && desk.habitsModeBar.visible && desk.previousButton.visible && desk.periodButton.text === 'Dec 2, 2026',
        'Habits defaults to Today with shared date arrows');
    desk._setHabitsViewMode('heatmap');
    assert(desk._habitsViewMode() === 'heatmap' && desk.previousButton.visible && desk.habitsView.lastOpts?.mode === 'heatmap',
        'Switching Habits mode to Heatmap reveals period arrows and passes mode to HabitsView');
    const chosen='2026-11-30';
    desk.snap.tasks={projects:[],items:[],history:{[chosen]:[
        {id:'done',isDone:true,doneDay:chosen,dueDay:'2026-11-29',title:'Finish book'}
    ]}};
    desk._chooseDay(chosen);
    desk._setDesktopTab('schedule');
    assert(desk.scheduleSelectedDate===chosen && desk.scheduleDay===chosen,'calendar follows selected habit date');
    desk._setDesktopTab('tasks');
    const past=desk._tasksData().items;
    assert(tasks.filterTasks(past,'today','ALL',desk.today,chosen).length===1 &&
        tasks.filterTasks(past,'open','ALL',desk.today,chosen).length===0,'old completions use done day');
    desk._handleTaskAdd('Read',null,true);
    assert(ctlCalls.some(c=>c.join()==='task,add,Read,--due,'+chosen),'quick add uses shared date');
    desk._setDesktopTab('heatmaps');
    assert(desk.crossPin===chosen && desk._calendarAnchor(desk.today)===chosen,'heatmaps follow the workspace date');
    desk._setDesktopTab('habits');
    desk._setHabitsViewMode('week');
    desk._setDesktopTab('tasks');
    desk._setDesktopTab('heatmaps');
    desk._setDesktopTab('habits');
    assert(desk._habitsViewMode()==='week' && desk._workDay()===chosen,
        'ordinary tab changes retain Week and the shared date');
    desk._setDesktopTab('schedule');
    desk._chooseDay('2026-12-14');
    desk._setDesktopTab('heatmaps');
    assert(desk._calendarAnchor(desk.today)===desk.today && !desk.crossPin &&
        desk._workDay()==='2026-12-14','a report through today does not move a future planning date');
    desk._setDesktopTab('schedule');
    assert(desk.scheduleSelectedDate==='2026-12-14','calendar returns to the future date');
    desk._setDesktopTab('habits');
    desk._setHabitsViewMode('heatmap');
    let inspected;
    desk.tasksView.update=o=>{inspected=o;};
    desk._inspectTask('done',desk.today);
    assert(inspected.inspect==='done' && !inspected.tasksData.items.length &&
        inspected.tasksData.history[chosen][0].id==='done','direct task link resolves beyond the Done limit');
    desk._inspectHabit('h_stand',chosen);
    assert(desk.habitsView.lastOpts.selectedDate===chosen && desk.habitsView.lastOpts.inspect==='h_stand'
        && desk._habitsViewMode()==='checklist' && options['habits-default-view']==='heatmap',
        'open details at the selected date without changing the saved mode');
    desk._jumpScheduleToday();
    assert(!desk.crossPin && desk._workDay()===desk.today && desk._tasksData().items.length===0
        && desk._habitsViewMode()==='heatmap','Today clears temporary navigation and restores preference');
    desk._handleHabitToggle(sampleHabit, '2026-12-02');
    desk._handleHabitStep(sampleData.items[1], 900000, '2026-12-02');
    desk._handleHabitAdd('Meditation', 'ClickCounter', 1);
    desk._handleHabitEnabled(sampleData.items[1], false);
    assert(ctlCalls.some(c => c[0] === 'habit' && c[1] === 'toggle' && c[2] === 'h_read'), 'toggle invokes lifeprintctl habit toggle');
    assert(ctlCalls.some(c => c[0] === 'habit' && c[1] === 'step' && c[2] === 'h_stand' && c[4] === '900000'), 'step invokes lifeprintctl habit step');
    assert(ctlCalls.some(c => c[0] === 'habit' && c[1] === 'add' && c[2] === 'Meditation'), 'add invokes lifeprintctl habit add');
    assert(ctlCalls.some(c => c[0] === 'habit' && c[1] === 'enable' && c[2] === 'h_stand'), 'archiving only disables the local habit');

    // Render the same frame through each workspace, including planner-hosted subviews.
    desk.todayModeBar=makeMock();
    desk.todayButtons={overview:makeMock()};
    desk.tabButtons.today={...makeMock(),indicator:makeMock()};
    desk.habitsHost=makeMock();
    desk.gridBox.remove_child=child=>{child.parent=null;};
    desk.root.set_width=w=>desk.root.width=w;
    desk.root.set_height=h=>desk.root.height=h;
    desk.actor={...makeMock(),set_size(w,h){this.size=[w,h];}};
    desk.planner={actor:makeMock(),open(){},hide(){this.actor.hide();},update(o){this.lastOpts=o;}};
    desk.scheduleView.update=o=>desk.scheduleView.lastOpts=o;
    options['show-tab-habits']=false;
    desk._render();
    assert(!desk.tabButtons.habits.visible && desk.tabButtons.tasks.visible,'hide only the disabled tab');
    options['show-tab-habits']=true;
    desk._render();
    assert(desk.tabButtons.habits.visible,'restore the tab');
    for (const [fit,w,h] of [[true,1342,633],[true,776,400],[true,330,433],[true,1342,633],[false,850,510],[false,0,0]]) {
        Object.assign(options,{'fit-screen':fit,'custom-width':w,'custom-height':h,'grid-columns':2});
        desk._setDesktopTab('heatmaps');
        desk._render();
        const frame=[desk.root.width,desk.root.height];
        assert(desk.actor.size.join()===frame.join(),'Cinnamon host and inner frame must resize together');
        if (w) assert(frame.join()===[w,h].join(),'honor saved frame even when charts are short');
        desk._setDesktopTab('schedule');
        const panel=desk.scheduleView.lastOpts;
        desk._setDesktopTab('tasks');
        desk._setDesktopTab('habits');
        assert(desk.habitsHost.visible && desk.habitsView.lastOpts.height===panel.height,'Habits uses the shared viewport');
        desk.scroll.vscroll.adjustment.value=15;
        desk._openPlanner('today');
        assert(desk.todayModeBar.visible && desk.tabButtons.today.styleClass.includes('lp-active') &&
            !desk.habitsHost.visible && !desk.scroll.vscroll.adjustment.value,'home replaces previous content at the same origin');
        assert(desk.planner.lastOpts.height===panel.height && desk.planner.lastOpts.width===panel.width,
            'Today and Calendar have identical panel dimensions');
        for (const tab of ['schedule','tasks','habits','today','heatmaps']) {
            desk._setDesktopTab(tab);
            assert([desk.root.width,desk.root.height].join()===frame.join() &&
                [desk.lastRenderWidth,desk.lastRenderHeight].join()===frame.join(),'stable frame on '+tab);
        }
    }
    desk._setDesktopTab('habits');
    const beforeDemoCount = ctlCalls.length;
    options.demo = true;
    desk._setHabitsViewMode('week');
    const demoItem = desk._habitsData('2026-12-02').items[1];
    assert(!demoItem.days['2026-12-02'], 'second demo habit starts unchecked today');
    desk._handleHabitToggle(demoItem, '2026-12-02');
    desk._handleHabitAdd('Local Demo Habit', 'ClickCounter', 1);
    assert(ctlCalls.length === beforeDemoCount, 'Demo habit interactions stay strictly isolated in memory');
    assert(desk._habitsData('2026-12-02').items.some(h => h.title === 'Local Demo Habit') && demoItem.todayValue >= 1,
        'Demo habit check-in and creation update live demo state');
});
group('Resize safety guards, pointer-release recovery, and CSS null reset',() => {
    const options = {'allow-desktop-resize': true, 'fit-screen': false, 'custom-width': 0, 'custom-height': 0,
        'theme': 'seamless_dark', 'auto-hide-header': false};
    const fakeGrip = {connect: () => 1, disconnect: () => {}, visible: true, reactive: true, set_style_class_name() {}};
    const desk = Object.create(ui.Lifeprint.prototype);
    Object.assign(desk, {
        dead: false, added: true, ready: true, timers: new Map(), edits: new Set(),
        actor: {pos: [0, 0], get_position() { return this.pos; }, set_position(x, y) { this.pos = [x, y]; },
            set_style() {}, change_style_pseudo_class() {}},
        root: {get_size: () => [700, 500]}, header: {vertical: false, set_opacity() {}},
        frame: {set_style_class_name() {}, set_style() {}},
        rightGrip: fakeGrip, bottomGrip: fakeGrip, cornerGrip: fakeGrip,
        _draggable: {inhibit: false},
        p: k => options[k],
        _setSetting: (k, v) => { options[k] = v; },
        _setSettings: entries => { for (const [k, v] of entries) options[k] = v; },
        _render: () => { desk.renders = (desk.renders || 0) + 1; },
        _notice: () => {}
    });

    // 1. Missing BUTTON_RELEASE while moving mouse (BUTTON1_MASK === 0) must auto-exit resize
    desk._startResize(fakeGrip, 'xy', null, {get_button: () => 1, get_click_count: () => 1, get_coords: () => [700, 500], get_device: () => null});
    assert(desk.resizing && desk._draggable.inhibit, 'resize started cleanly');
    desk._onResizeEvent({type: () => Clutter.EventType.MOTION, get_coords: () => [840, 580], get_state: () => 256});
    assert(desk.resizing && desk.liveResize.width === 840, 'motion with button 1 held keeps resizing');
    const releasedRet = desk._onResizeEvent({type: () => Clutter.EventType.MOTION, get_coords: () => [900, 610], get_state: () => 0});
    assert(releasedRet === Clutter.EVENT_PROPAGATE && !desk.resizing && !desk._draggable.inhibit &&
        options['custom-width'] === 840 && options['custom-height'] === 580,
        'motion with BUTTON1_MASK=0 terminates stale resize grab and unlocks DND');

    // 2. Non-button-1 press during resize cancels resize
    desk._startResize(fakeGrip, 'xy', null, {get_button: () => 1, get_click_count: () => 1, get_coords: () => [840, 580], get_device: () => null});
    assert(desk.resizing, 're-entered resize');
    desk._onResizeEvent({type: () => Clutter.EventType.BUTTON_PRESS, get_button: () => 3});
    assert(!desk.resizing && !desk._draggable.inhibit, 'secondary click cancels active resize');

    // 3. Failed Main.pushModal must abort _startResize without sticking DND inhibit
    const origPushModal = Main.pushModal;
    Main.pushModal = () => false;
    try {
        const ret = desk._startResize(fakeGrip, 'xy', null, {get_button: () => 1, get_click_count: () => 1, get_coords: () => [840, 580], get_device: () => null});
        assert(ret === Clutter.EVENT_PROPAGATE && !desk.resizing && !desk._draggable.inhibit,
            'failed Main.pushModal does not leave stuck resize state');
    } finally {
        Main.pushModal = origPushModal;
    }

    // 4. Disabling allow-desktop-resize, updating frame classes, or removing desklet clears _customCursor
    desk._setCursor('RESIZE_BOTTOM_RIGHT');
    assert(desk._customCursor === 'RESIZE_BOTTOM_RIGHT', 'tracks active resize hover cursor');
    options['allow-desktop-resize'] = false;
    desk._changed('allow-desktop-resize');
    assert(desk._customCursor === null, 'disabling allow-desktop-resize clears pending hover cursor');
    desk._setCursor('RESIZE_BOTTOM');
    desk._updateFrameClasses();
    assert(desk._customCursor === null, '_updateFrameClasses clears stale cursor when resize is disabled');
    desk._setCursor('RESIZE_RIGHT');
    desk.on_desklet_removed = ui.Lifeprint.prototype.on_desklet_removed;
    desk.monitors = []; desk.childrenProc = new Set(); desk.cancellable = {cancel() {}}; desk.rows = {};
    desk.tip = {destroy() {}}; desk.settings = {finalize() {}};
    desk.on_desklet_removed();
    assert(desk._customCursor === null, 'desklet removal clears any active cursor');

    // 5. setStyle normalizes empty string to null so libcroco never logs cr_parser_new_from_buf criticals
    const tipMock = {calls: [], set_style(s) { this.last = s; this.calls.push(s); }};
    ui.setStyle(tipMock, 'font-family:sans;');
    assert(tipMock.last === 'font-family:sans;', 'applies non-empty CSS style');
    ui.setStyle(tipMock, '');
    assert(tipMock.last === null && tipMock._lpStyle === null, 'setStyle normalizes empty CSS string to null');
    ui.setStyle(tipMock, null);
    assert(tipMock.calls.length === 2, 'subsequent null reset hits _lpStyle cache without redundant set_style');
    assert(errors.length === 0, 'no Cinnamon/St errors during resize safety checks');
});
group('Desktop position lock, drag inhibit, and frame button-press guard',() => {
    assert(schema['lock-position'].default === true, 'lock-position defaults to true');
    const options = {
        'lock-position': true,
        'allow-desktop-resize': true,
        'fit-screen': true,
        'custom-width': 0,
        'custom-height': 0,
        'theme': 'seamless_dark',
        'auto-hide-header': false
    };
    const fakeGrip = {connect: () => 1, disconnect: () => {}, visible: true, reactive: true, set_style_class_name() {}};
    const scheduled = [];
    const desk = Object.create(ui.Lifeprint.prototype);
    Object.assign(desk, {
        dead: false, added: true, ready: true, timers: new Map(), edits: new Set(),
        actor: {pos: [0, 0], get_position() { return this.pos; }, set_position(x, y) { this.pos = [x, y]; },
            set_style() {}, change_style_pseudo_class() {}},
        root: {get_size: () => [700, 500]}, header: {vertical: false, set_opacity() {}},
        frame: {set_style_class_name() {}, set_style() {}},
        rightGrip: fakeGrip, bottomGrip: fakeGrip, cornerGrip: fakeGrip,
        _draggable: {inhibit: false},
        lockMenuItem: {state: false, setToggleState(v) { this.state = v; }},
        p: k => options[k],
        _setSetting: (k, v) => { options[k] = v; },
        _setSettings: entries => { for (const [k, v] of entries) options[k] = v; },
        _timer: (key, ms, cb) => scheduled.push([key, ms, cb]),
        _render: () => { desk.renders = (desk.renders || 0) + 1; },
        _notice: () => {}
    });

    desk._syncDragLock();
    assert(desk._draggable.inhibit === true && desk.lockMenuItem.state === true,
        'lock-position inhibits desklet dragging and syncs menu toggle');
    assert(desk._onFrameButtonPress({get_button: () => 1}) === Clutter.EVENT_STOP,
        'left click on frame is stopped when position is locked');
    assert(desk._onFrameButtonPress({get_button: () => 3}) === Clutter.EVENT_PROPAGATE,
        'right click on frame still propagates for context menu when locked');

    // Resizing commit/cancel must preserve lock-position inhibit
    desk._startResize(fakeGrip, 'xy', null, {get_button: () => 1, get_click_count: () => 1, get_coords: () => [700, 500], get_device: () => null});
    desk._endResize(false);
    assert(desk._draggable.inhibit === true, '_endResize preserves lock-position inhibit');

    // Toggling lock-position skips re-render and unlocks dragging cleanly
    scheduled.length = 0;
    options['lock-position'] = false;
    desk._changed('lock-position');
    assert(!scheduled.some(([key]) => key === 'render'), 'toggling lock-position skips re-render');
    assert(desk._draggable.inhibit === false && desk.lockMenuItem.state === false,
        'disabling lock-position allows dragging when Cinnamon lock-desklets is false');
    assert(desk._onFrameButtonPress({get_button: () => 1}) === Clutter.EVENT_PROPAGATE,
        'left click on frame propagates for dragging when unlocked');

    // Cinnamon global lock-desklets still locks dragging even if lock-position is false
    global.settings.set_boolean('lock-desklets', true);
    try {
        desk._syncDragLock();
        assert(desk._draggable.inhibit === true && desk._onFrameButtonPress({get_button: () => 1}) === Clutter.EVENT_STOP,
            'Cinnamon global lock-desklets continues to enforce drag lock');
    } finally {
        global.settings.set_boolean('lock-desklets', false);
    }

    // Reloading desklet must prefer saved GSettings enabled-desklets position over stale Cinnamon RAM position
    const prevDesklets = global.settings.get_strv('enabled-desklets');
    desk._uuid = 'lifeprint@phu';
    desk.instance_id = 3;
    desk.actor.pos = [0, 125];
    global.settings.set_strv('enabled-desklets', ['lifeprint@phu:3:0:25']);
    try {
        desk._syncSavedPosition();
        assert(desk.actor.pos[0] === 0 && desk.actor.pos[1] === 25,
            '_syncSavedPosition restores saved enabled-desklets coordinates over stale reload coordinates');
    } finally {
        global.settings.set_strv('enabled-desklets', prevDesklets);
    }
    assert(errors.length === 0, 'no Cinnamon/St errors during position lock checks');
});
group('Statistics launcher passes active desklet tab', () => {
    const launched = [];
    const origSpawn = GLib.spawn_async;
    const origWatch = GLib.child_watch_add;
    const desk = Object.create(ui.Lifeprint.prototype);
    const tabs = ['heatmaps', 'schedule', 'tasks', 'habits'];
    let curTab = 'heatmaps';
    Object.assign(desk, {
        cli: '/tmp/fake-lifeprintctl',
        today: '2026-12-12',
        workspaceDay: '2026-12-09',
        year: 2025,
        selected: {src:'readest'},
        _scheduleViewMode: () => 'week',
        tasksView: {selectedProject:'demo:study'},
        habitsView: {detail:'dh_read'},
        _activeTab: () => curTab,
        p: k => (k === 'demo' ? true : (k === 'display-year' ? 2026 : false)),
        _notice: msg => errors.push(msg)
    });
    GLib.spawn_async = (_wd, argv) => { launched.push(argv); return [true, 99999]; };
    GLib.child_watch_add = () => 1;
    try {
        for (const tab of tabs) {
            curTab = tab;
            desk._openStats();
        }
        desk._openStats('life');
        curTab='heatmaps';
        desk.selected={src:'languages',day:'2026-12-09'};
        desk._openStats();
    } finally {
        GLib.spawn_async = origSpawn;
        GLib.child_watch_add = origWatch;
    }
    assert(launched.length === 6, 'launched scoped reports, Life Overview and Languages');
    const arg = (i, flag) => launched[i][launched[i].indexOf(flag)+1];
    const ctx = i => JSON.parse(arg(i,'--context'));
    assert(ctx(0).source==='readest' && arg(0,'--year')==='2025', 'source and year');
    assert(ctx(1).start==='2026-12-07' && ctx(1).end==='2026-12-13', 'calendar week');
    assert(ctx(2).project==='proj_chinese' && ctx(2).end==='2026-12-09', 'project and day');
    assert(ctx(3).habit==='demo_read', 'selected habit');
    assert(arg(4,'--tab')==='life' && !ctx(4).habit && !ctx(4).project, 'independent Life Overview');
    assert(arg(5,'--tab')==='life' && ctx(5).languages && ctx(5).start==='2026-12-09' &&
        ctx(5).end===ctx(5).start && arg(5,'--preset')==='custom','open language results for one day');
    for (let i = 0; i < tabs.length; i++) {
        const argv = launched[i];
        const idx = argv.indexOf('--tab');
        assert(idx >= 0 && argv[idx + 1] === tabs[i], 'argv passes active tab ' + tabs[i]);
        assert(argv.includes('--demo'), 'argv forwards demo flag');
    }
});
if (GLib.getenv('LIFEPRINT_BENCHMARK') === '1') {
    const surface=new Cairo.ImageSurface(Cairo.Format.ARGB32,675,110);
    const cr=new Cairo.Context(surface);
    const grid=cal.geometry(2024,652,9,3,1);
    const cells=cal.calendarCells(grid);
    const data=demo.example(2024,'2024-11-26');
    const views=['chess','anki','github'].map(src=>({scale:1,accent:[.67,.70,.72],light:false,
        cuts:data[src].years[2024].cuts,days:data[src].days,radius:2,today:'2024-11-26',fontSize:12}));
    const times=[];
    for (let i=0;i<51;i++) {
        const start=GLib.get_monotonic_time();
        for(const v of views) cal.paint(cr,grid,cells,v);
        if(i>0) times.push((GLib.get_monotonic_time()-start)/1000);
    }
    cr.$dispose();
    times.sort((a,b)=>a-b);
    print(JSON.stringify({surfaces_per_sample:3,samples:times.length,
        median_ms:Number(((times[24]+times[25])/2).toFixed(2)),p95_ms:Number(times[47].toFixed(2))}));
}

group('Quiet Precision keyboard commands, day navigation, and overdue grouping', () => {
    const commands = mod('commands');
    const selected = [];
    const actions = [
        {label:'Open Tasks', keywords:'todo list', run:() => selected.push('tasks')},
        {label:'Open Calendar', keywords:'agenda schedule', run:() => selected.push('calendar')},
        {label:'Sync sources', keywords:'refresh', run:() => selected.push('sync')},
    ];
    assert(commands.findCommands(actions, ' OPEN  agenda ')[0] === actions[1], 'match title and keywords');
    assert(!commands.findCommands(actions, 'reading journal').length, 'unknown commands stay empty');
    const palette = Object.assign(Object.create(commands.CommandPalette.prototype), {
        close:() => selected.push('close'), results:commands.findCommands(actions,'refresh'),
    });
    palette.activate(0);
    assert(selected.join(',') === 'close,sync', 'close palette before running keyboard-selected command');

    const g = cal.rangeGeometry(cal.rangeFor('year','2026-12-09'),600,8,2,1,0,false,2);
    assert(heat.keyboardDay(g,'2026-12-09','2026-12-09',Clutter.KEY_Right) === '2026-12-16',
        'year navigation moves a column per week');
    assert(heat.keyboardDay(g,'2026-12-09','2026-12-09',Clutter.KEY_Down) === '2026-12-10',
        'year columns navigate one day vertically');
    assert(heat.keyboardDay(g,'2026-01-01','2026-12-09',Clutter.KEY_Left) === '2026-01-01',
        'keyboard navigation clamps to the current range');

    const schedule = Object.create(sched.ScheduleView.prototype);
    schedule.state = {mode:'week', range:sched.periodRange('week','2026-12-09'),
        selectedDate:'2026-12-09', showWeekends:false};
    schedule.hitInfo = {hitEvents:[{ev:{id:'e1', cal:'c', title:'Study'},date:'2026-12-09',x:1,y:2,w:30,h:12}]};
    schedule.canvas = {queue_repaint(){}};
    schedule.canvasWrap = {get_transformed_position(){return [0,0];}};
    schedule.callbacks = {onSelectDate: date => selected.push(date),
        onSelectEvent: event => selected.push(event.id)};
    assert(schedule._handleKey(Clutter.KEY_Down) && schedule._handleKey(Clutter.KEY_Return) &&
        selected[selected.length - 1] === 'e1', 'keyboard can open a timed calendar event');
    schedule._handleKey(Clutter.KEY_Left);
    assert(selected[selected.length - 1] === '2026-12-08','left arrow selects the previous calendar date');

    const repeated = [
        {id:'one', projectId:'A', title:'Review Anki'},
        {id:'two', projectId:'A', title:'review Anki'},
        {id:'three', projectId:'B', title:'Review Anki'},
    ];
    const groups = tasks.overdueGroups(repeated);
    assert(groups.length === 2 && groups[0].tasks.map(task => task.id).join() === 'one,two',
        'grouping preserves occurrence IDs and does not combine projects');
});

group('Shared day summaries respect visibility, interval overlap and missing data',()=>{
    const workspace=mod('workspace');
    const day='2026-12-12';
    const events=[['09:00','10:00'],['09:30','11:00'],['09:35','09:50'],['23:45','24:00'],
        ['12:00','15:00','hidden'],['12:00','13:00','disabled'],['00:00','24:00','all']].map(
        ([startTime,endTime,cal='work'])=>({startTime,endTime,cal,allDay:cal==='all',startDate:day,endDate:day}));
    const shown=sched.groupEventsByDay(events,day,day,{disabled:{enabled:false}},new Set(['hidden']))[day];
    assert(shown.length===5 && workspace.plannedMinutes(shown)===135,'count overlapping timed blocks once');
    assert(workspace.duration(0)==='0m' && workspace.duration(null)==='No recording' &&
        workspace.duration(135)==='2h 15m','zero, missing and measured time stay distinct');
    assert(workspace.sidebarWidth(815,1)===260 && workspace.sidebarWidth(1500,1)===350,'consistent sidebar bounds');
});
group('Multi-day timed events occupy each day without becoming all-day events',()=>{
    const grid=mod('timeGrid'), workspace=mod('workspace');
    const first='2026-12-27', middle='2026-12-28', last='2026-12-29';
    const event={id:'night',cal:'work',title:'Overnight',startDate:first,endDate:last,
        startTime:'22:00',endTime:'02:00',allDay:false};
    const holiday={...event,id:'holiday',title:'Holiday',allDay:true,startTime:'',endTime:''};
    const days=sched.groupEventsByDay([event,holiday],first,last);
    for (const [day,start,end,total] of [[first,'22:00','24:00',120],[middle,'00:00','24:00',1440],
        [last,'00:00','02:00',120]]) {
        const [allDay,timed]=days[day];
        assert(allDay.allDay && sched.eventKey(allDay)===sched.eventKey(holiday) &&
            sched.formatEventWhen(allDay).includes('All day'),'preserve all-day identity on '+day);
        assert(!timed.allDay && timed.startTime===start && timed.endTime===end &&
            sched.eventKey(timed)===sched.eventKey(event) && sched.formatEventWhen(timed)===sched.formatEventWhen(event),
            'clip timed coordinates without changing event details on '+day);
        assert(workspace.plannedMinutes(days[day])===total,'timed minutes on '+day);
    }
    const rows=sched.groupEventsByDay([event,holiday],middle,middle)[middle];
    const panes=sched.layoutDayTimedEvents(rows);
    assert(panes.length===1 && panes[0].startMin===0 && panes[0].endMin===1440,'full height in Week and Plan');
    assert(!grid.gaps(rows).length && grid.conflicts(rows,{at:'12:00',minutes:30}).length===1,
        'no false free time in a one-day query');
    assert(JSON.stringify(grid.gaps(days[first]))==='[[420,1320]]' &&
        JSON.stringify(grid.gaps(days[last],0,1440))==='[[120,1440]]','partial days leave real gaps');
    assert(!grid.conflicts(days[first],{at:'21:30',minutes:30}).length &&
        !grid.conflicts(days[last],{at:'02:00',minutes:30}).length,'touching endpoints do not overlap');
    const nested={startTime:'12:00',endTime:'13:00',block:{id:'self'}};
    assert(workspace.plannedMinutes([...rows,nested])===1440 &&
        grid.conflicts([...rows,nested],{at:'12:30',minutes:15,id:'self'})[0]===rows[1],
        'nested blocks count once and moving a block still conflicts with the provider');
    for (const end of [{endDate:middle,endTime:'24:00'},{endDate:last,endTime:'00:00'}]) {
        const map=sched.groupEventsByDay([{...event,...end}],first,last);
        assert(workspace.plannedMinutes(map[middle])===1440 && !map[last],
            'midnight ends the prior day without a phantom block');
    }
});

group('Large task lists reuse unchanged rows and drop obsolete deferred work',()=>{
    // Use non-interactive St rows. A real St.Button needs a running shell.
    const view=Object.create(tasks.TasksView.prototype);
    const box=()=>new St.BoxLayout({vertical:true});
    let created=0;
    Object.assign(view,{actor:box(),taskList:box(),sidebar:box(),mainRow:box(),pane:box(),
        listScroll:box(),details:box(),detailsList:box(),detailsScroll:box(),
        projectButton:{get_child:()=>new St.Label()},viewLabel:new St.Label(),statusText:new St.Label(),
        search:{visible:false},footer:box(),rows:new Map(),pendingRows:[],listButtons:new Map(),
        expandedGroups:new Set(),pageSize:80,query:'',selectedProject:'ALL',_syncComposerChrome(){},
        _buildTaskRow(){created++;const r=box();r.titleButton=new St.Label();r.add_actor(r.titleButton);return r;}});
    view.sidebar.hide();
    const items=Array.from({length:60},(_,i)=>({id:'t'+i,title:'Item '+i}));
    const opts={mode:'open',today:'2026-12-13',width:1220,height:500,uiScale:1,collapsed:true,
        theme:themes.getTheme('seamless_dark'),tasksData:{items}};
    view.update(opts);
    const first=view.rows.get('t0');
    assert(first && created<items.length && view.pendingRows.length && !view.rowTimer,
        'draw a viewport and defer offscreen work while unmapped');
    view.query='item 0';
    view.update(opts);
    assert(!view.pendingRows.length && view.rows.size===1 && view.rows.get('t0')===first,
        'search discards pending rows and retains matching controls');
    view.query='';
    view.update(opts);
    while (view.pendingRows.length) view.pendingRows.shift()();
    assert(view.taskList.get_children().map(a=>a.taskId).join()===items.map(t=>t.id).join(),
        'deferred rows preserve task order');
    const built=created;
    items[3].title='Renamed';
    view.update(opts);
    assert(created===built+1 && view.rows.get('t0')===first && view.listButtons.size===items.length,
        'only a changed task needs a new control');
    view.dispose();
    assert(view.rows.size===0 && view.pendingRows.length===0,'dispose releases cached rows and pending work');
});
group('Poll-only changes skip unrelated workspace redraws', () => {
    const state = Object.create(ui.Lifeprint.prototype);
    state.p = () => false;
    state._activeTab = () => 'heatmaps';
    state.snap = {today:'2026-12-11',sources:{anki:{days:{},last_success:'before'}},tasks:{pendingOps:0}};
    const next = JSON.parse(JSON.stringify(state.snap));
    next.sources.anki.last_success = 'after';
    assert(!state._workspaceChanged(next),'timestamps alone do not require redraw');
    next.practice={study4:{'2026-12-11':2}};
    assert(state._workspaceChanged(next),'new practice updates invalidate the heatmap');
    delete next.practice;
    next.sources.anki.days[next.today] = 1;
    assert(state._workspaceChanged(next),'fresh counts redraw heatmaps');
    state._activeTab = () => 'tasks';
    assert(!state._workspaceChanged(next),'heatmaps do not interrupt task entry');
    next.tasks.pendingOps++;
    assert(state._workspaceChanged(next),'queued change redraws tasks');
    state._activeTab=()=>'schedule';
    state.today=state.snap.today;
    state.snap.schedule={calendars:[{id:'demo',lastSynced:'before'}],events:[],
        sync:{status:'connected',last_sync_completed:'before'}};
    const fresh=JSON.parse(JSON.stringify(state.snap));
    fresh.schedule.calendars[0].lastSynced=fresh.schedule.sync.last_sync_completed='after';
    assert(!state._workspaceChanged(fresh),'calendar timestamps do not redraw the grid');
    state.schedulePopupMode='calendars';
    assert(state._workspaceChanged(fresh),'the calendar popover shows freshness');
    state.schedulePopupMode=null;
    fresh.schedule.events.push({title:'New event',startDate:state.today});
    assert(state._workspaceChanged(fresh),'new events refresh the calendar');
});
group('Today reuses unchanged content and refreshes at event boundaries',()=>{
    const page=Object.create(mod('planner').DesktopPlanner.prototype);
    let builds=0;
    Object.assign(page,{cb:{hover(){}},expanded:new Set(),overview(){builds++;},
        actor:{show(){this.visible=true;},hide(){this.visible=false;},destroy_all_children(){},set_width(){},set_height(){}}});
    const day='2026-12-13';
    const options={page:'overview',day,today:day,now:530,width:1300,height:550,theme:themes.getTheme('dark'),ui:1,
        tasks:{items:[{id:'due',dueDay:day,title:'Reading'},{id:'later',dueDay:'2026-12-14'}]},
        context:{habits:[],events:[{title:'Class',startTime:'09:00',endTime:'10:00'}],summary:{title:'Today',sources:[]}}};
    page.update(options);
    page.hide();
    options.tasks.items[1].title='Changed outside this view';
    page.update({...options,now:539});
    assert(builds===1 && page.actor.visible,'switching back to Today reuses the same controls');
    page.update({...options,now:540});
    page.update({...options,now:541});
    page.update({...options,now:600});
    assert(builds===3,'start and end of a timed event refresh the overview');
    options.tasks.items[0].isDone=true;
    options.tasks.items[0].doneDay=day;
    page.update({...options,now:600});
    assert(builds===4 && page.tasks[0].isDone,'completion updates Today');
});
group('Desktop navigation and local planning stay in the desklet',()=>{
    const planner=mod('planner');
    assert(Object.values(ui.PRIMARY_TABS).join()==='Lifeprint,Heatmaps,Calendar,Tasks,Habits' &&
        ui.PRIMARY_TABS.today==='Lifeprint','Lifeprint is the only home tab');
    assert(Object.values(schema['desktop-tab'].options).join()===Object.keys(ui.PRIMARY_TABS).join() &&
        schema['desktop-tab'].options['Lifeprint (Today)']==='today','saved Today setting still opens Lifeprint');
    assert(Object.keys(planner.MODES).join()==='overview,focus,goals,insights','Today view order');
    assert(sched.SCHEDULE_MODES.plan==='Plan' && habits.HABITS_MODES.rules==='Rules','contextual modes');
    const desk=Object.create(ui.Lifeprint.prototype);
    const chosen={},pages=[];
    desk.today='2026-12-31';
    desk.p=k=>chosen[k];
    desk._setSetting=(k,v)=>chosen[k]=v;
    desk._setDesktopTab=t=>chosen['desktop-tab']=t;
    desk._render=()=>{};
    desk._rememberDay=d=>desk.workspaceDay=d;
    desk.planner={open:(...args)=>pages.push(args)};
    desk._openPlanner('today');
    assert(desk._activeTab()==='today' && desk.todayMode==='overview','native Today');
    desk._openPlanner('plan','task','t');
    assert(desk._activeTab()==='schedule' && desk._scheduleViewMode()==='plan' &&
        desk.workspaceDay===desk.today && pages[1][2]==='t','deep link into Plan');
    assert(sched.movePeriod('plan',desk.today,1)==='2027-01-01' &&
        sched.periodRange('plan',desk.today).end===desk.today,'one-day planning');
    desk._openPlanner('rules','habit','h');
    assert(desk._activeTab()==='habits' && desk._habitsViewMode()==='rules','native rules');
    desk._openPlanner('goals');
    assert(desk._activeTab()==='today' && desk.todayMode==='goals','native goals');
    desk.snap={tasks:{focus:{id:'active'}}};
    desk._miniFocus();
    assert(desk.miniSession==='active','minimize');
    desk._openPlanner('focus');
    assert(!desk.miniSession,'restore');
});
group('Desktop tab visibility, shortcuts and fallback',()=>{
    const desk=Object.create(ui.Lifeprint.prototype);
    const prefs={'desktop-tab':'habits'};
    Object.assign(desk,{ready:true,p:k=>prefs[k],_setSetting:(k,v)=>prefs[k]=v,
        _render(){},_notice(message){this.notice=message;},_closeCalendarPanels(){}});
    const hide=tab=>{
        const key='show-tab-'+tab;
        prefs[key]=false;
        desk._changed(key);
    };
    hide('habits');
    assert(desk._activeTab()==='today' && prefs['desktop-tab']==='today','switch away from hidden Habits');
    desk._openPlanner('rules');
    hide('tasks');
    desk._setDesktopTab('tasks');
    assert(!desk.habitsModeOverride && desk._activeTab()==='today','block hidden destinations');
    assert(!desk._commands().some(c=>/habit|task/i.test(c.label)),'filter hidden shortcuts');
    hide('today');
    hide('heatmaps');
    hide('schedule');
    assert(prefs['show-tab-schedule'] && desk._visibleTabs().join()==='schedule','keep last visible tab');
    prefs['show-tab-habits']=true;
    desk._changed('show-tab-habits');
    desk._setDesktopTab('habits');
    assert(desk._activeTab()==='habits','restored tabs can be selected');
});

group('Desktop focus countdown, breaks, pauses and stopwatch',()=>{
    const {clockText}=mod('planner');
    const c={phase:'work',work:25,rest:5,started:20,elapsed:0};
    assert(clockText(c,false,36)==='24:44','wall clock countdown');
    assert(clockText(c,false,2000)==='00:00','clamped');
    assert(clockText({...c,phase:'rest'},true,24)==='Break · 04:56','break');
    assert(clockText({...c,paused:true,elapsed:72},true,500)==='Paused · 23:48','pause');
    assert(clockText({...c,work:0},false,90)==='01:10','count up');
});
group('Plan time gaps, collision checks and drag boundaries',()=>{
    const grid=mod('timeGrid');
    const events=[{startTime:'08:00',endTime:'10:00',block:{id:'a'}},
        {startTime:'09:45',endTime:'10:10'},{allDay:true},{startTime:'10:15',endTime:'11:00'}];
    assert(JSON.stringify(grid.gaps(events,420,720))==='[[420,480],[660,720]]','merge and discard short gaps');
    const b={id:'a',at:'09:00',minutes:45};
    assert(!grid.conflicts(events,b).length && grid.conflicts(events,{...b,id:'b'}).length===1,'omit self');
    assert(grid.adjust(b,1435,false).at==='23:15' && grid.adjust(b,-45,false).at==='00:00','bound move');
    assert(grid.adjust(b,603,true).minutes===60 && b.minutes===45,'resize copy');
});
group('Pulse opens only a matching single link',()=>{
    const model=FU.requireModule('./model',GLib.get_current_dir()+'/applet/lifeprint-pulse@phu');
    for (const source of ['youtube','github','drive','notion','web']) {
        const link={source};
        assert(model.openDirectly(source,[link]),'single link');
        assert(!model.openDirectly(null,[link]),'right click');
        assert(!model.openDirectly(source,[link,link]),'show chooser');
        assert(!model.openDirectly(source,[]),'no link');
    }
    assert(!model.openDirectly('youtube',[{source:'web'}]),'source changed');
});

group('Task Inbox filters projects, schedules and Vietnamese search',()=>{
    const model=FU.requireModule('./model',GLib.get_current_dir()+'/applet/lifeprint-pulse@phu');
    const day='2026-12-28';
    const m={day,t:{projects:[{id:'p',title:'Tiếng Trung'}],inboxExcluded:['alarm'],items:[
        {id:'a',title:'Đọc sách',projectId:'p'}, {id:'b',dueDay:day}, {id:'c',dueDay:'2026-12-27'},
        {id:'d',dueDay:'2027-01-01'}, {id:'e',isDone:true}, {id:'alarm'}, {id:'f'}, {id:'g',parentId:'f'}
    ]}};
    for (const [length,size] of [[0,5],[3,4],[5,3],[12,3]])
        assert(model.backlogPageSize({queue:Array(length)})===size,'fit backlog below Today');
    assert(model.backlogPageSize({queue:[],focus:{}})===3,'leave room for Focus');
    const ids=(tab,q='')=>model.inboxTasks(m,tab,q).map(r=>r.task.id).join(',');
    assert(ids(false)==='a' && ids(true)==='b,c','only movable standalone tasks');
    assert(ids(false,'trung DOC sach')==='a' && !ids(false,'other'),'accent-insensitive search');
});

group('Pulse P1 switches, drag, Smart Sync and confirmed Auto Next',()=>{
    const dir=GLib.get_current_dir()+'/applet/lifeprint-pulse@phu';
    const model=FU.requireModule('./model',dir);
    const prefs=JSON.parse(Bytes.toString(GLib.file_get_contents(dir+'/settings-schema.json')[1]));
    for (const key of ['quick','drag','smart','undo','advance','inbox'])
        assert(prefs[key].type==='switch' && prefs[key].default===(key!=='advance'),key);
    const day='2026-12-31';
    const tasks={sourceKey:'a',sampled:100,apiConnected:true,
        items:['a','b','c','d'].map(id=>({id,dueDay:day}))};
    const data={enabled:true,auto_sync:true,today:day,tasks};
    const priority=model.reorder(model.today(data),'d',-3);
    assert(model.today(data,null,priority).task.id==='d','drag across rows');
    assert(!model.syncDue(data,false,0,115) && model.syncDue(data,true,0,115),'smart intervals');
    assert(!model.syncDue(data,true,110,115) && !model.syncDue({...data,auto_sync:false},true,0,140),'throttle');
    const intent={day,source:'a',id:'a',next:'b',until:130,sampled:99};
    const ready=()=>model.confirmedNext(model.today(data),intent,105);
    assert(!ready(),'still active');
    Object.assign(tasks.items[0],{isDone:true,doneDay:day,pending:true});
    assert(!ready(),'unconfirmed local overlay');
    tasks.items[0].pending=false;
    assert(ready() && !model.confirmedNext(model.today(data),intent,140),'only after confirmation');
    tasks.currentTaskId='c';
    assert(!ready(),'respect external timer');
});

group('Pulse queue priority follows IDs and keeps active timers pinned',()=>{
    const model=FU.requireModule('./model',GLib.get_current_dir()+'/applet/lifeprint-pulse@phu');
    const day='2026-12-31';
    const tasks={sourceKey:'one',items:['a','b','c'].map(id=>({id,title:'Same',dueDay:day}))};
    const read=(order,when=day)=>model.today({today:when,tasks},null,order);
    const first=model.reorder(read(),'b',-1);
    assert(read(first).task.id==='b' && read(first).queue[0].id==='a','promote the second task');
    assert(read(first,'2027-01-01').task.id==='a','new day resets priority');
    tasks.sourceKey='two';
    assert(read(first).task.id==='a','source boundary');
    tasks.currentTaskId='a';
    const next=model.reorder(read(),'c',-1);
    assert(read(next).task.id==='a' && read(next).queue[0].id==='c','next respects custom order');
    assert(!model.reorder(read(next),'c',-1),'cannot reorder active task');
    Object.assign(tasks.items[1],{isDone:true,doneDay:day});
    assert(model.remaining(read(next))==='2/3 left','completed and remaining');
    assert(read(next).queue.length===1 && read(next).queue[0].id==='c','ignore stale IDs');
});

group('Lifeprint Pulse uses neutral colors in both themes',()=>{
    const dir = GLib.get_current_dir()+'/applet/lifeprint-pulse@phu';
    for (const name of ['applet.js','stylesheet.css']) {
        const source = Bytes.toString(GLib.file_get_contents(dir+'/'+name)[1]);
        for (const [,r,g,b] of source.matchAll(/#([a-f0-9]{2})([a-f0-9]{2})([a-f0-9]{2})/gi))
            assert(r===g && g===b, name+' contains a non-neutral color');
    }
});

group('Lifeprint Pulse popup themes, privacy and estimates',()=>{
    const dir = GLib.get_current_dir()+'/applet/lifeprint-pulse@phu';
    const model = FU.requireModule('./model',dir);
    const config = JSON.parse(Bytes.toString(GLib.file_get_contents(dir+'/settings-schema.json')[1]));
    assert(config.theme.default==='auto' && config.privacy.default===false && config.estimates.default,'defaults');
    for (const lightText of [true,false]) {
        assert(model.darkPopup('auto',lightText)===lightText,'match the panel');
        assert(!model.darkPopup('light',lightText) && model.darkPopup('dark',lightText),'explicit themes');
    }
    const task={id:'t'}, v={name:'Bài tập',time:'30m'};
    const hidden=model.panelText({task},v,true,false);
    assert(hidden.name==='Next task' && hidden.tooltip==='Lifeprint Pulse' && !hidden.time,'hide idle title and estimate');
    assert(model.panelText({task},v,false,true).time.includes('30m'),'show estimate');
    const active=model.panelText({task,active:'t'},{...v,time:'23:50'},true,false);
    assert(active.name==='Focus' && active.time.includes('23:50'),'never hide running timer');
});

group('Lifeprint Pulse uses root counts, live time and Focus phases',()=>{
    const dir = GLib.get_current_dir()+'/applet/lifeprint-pulse@phu';
    const model = FU.requireModule('./model',dir);
    const theme = new St.Theme();
    assert(theme.load_stylesheet(dir+'/stylesheet.css'),'Pulse stylesheet');
    assert(model.panelIcon('▷')==='checkbox-checked' && model.panelIcon('▶')==='media-playback-start','task and timer icons');
    const day='2026-12-31';
    const items=[{id:'root',dueDay:'2026-12-30'}, {id:'child',parentId:'root',title:'Ôn 漢字',timeSpent:40000},
        {id:'next',dueDay:day,timeEstimate:600000},{id:'later',dueDay:'2027-01-01'},
        {id:'done',isDone:true,doneDay:day}];
    const tasks={items,apiConnected:true,sampled:100};
    const today=()=>model.today({today:day,tasks});
    let m=today();
    assert(m.done===1 && m.total===3 && m.task.id==='child' && m.queue.length===1,'parent counted once');
    assert(model.estimate(m.task)==='' && model.estimate(m.queue[0])==='10m','optional estimates');
    tasks.currentTaskId='child';
    assert(model.state(today(),121,day,true).time==='01:01','extrapolate once');
    assert(model.state(today(),300,day,true).error && model.state(today(),121,'2027-01-01',true).error,'stale');
    tasks.focus={kind:'task',target:'child',phase:'work',elapsed:5,started:100,work:25};
    assert(model.state(today(),117,day,true).time==='24:38','Focus overrides tracking');
    tasks.focus.paused=true;
    assert(model.state(today(),120,day,true).time==='24:55','paused');
    assert(model.state(model.today({today:day,tasks:{items:[],sampled:100,apiConnected:true}}),101,day,true).name==='0/0 today','empty');
});
print(passed + ' CJS groups passed');
