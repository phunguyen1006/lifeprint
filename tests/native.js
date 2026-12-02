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
function group(name,fn) { fn(); print('OK  ' + name); }
const cal=mod('calendar'), themes=mod('themes'), ui=mod('desklet'), heat=mod('heatmap'), demo=mod('demo'), summary=mod('summary');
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
    Object.assign(options,{'grid-columns':2,'custom-width':1328,'custom-height':620,'click-behavior':'select'});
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
    desk.gridBox = {remove_all_children(){}};
    desk.gridLayout = {attach(child){ child.parent=desk.gridBox; },set_column_spacing(){},set_row_spacing(){}};
    desk.summaryCard = {actor:actor(),update(values,w,h,uiScale,font,view){ this.values=values; this.width=w; this.height=h; this.view=view; }};
    desk.rows = Object.fromEntries(ui.resolveOrder(null).map(src => [src,{
        box:actor(),line:actor(),identity:actor(),dot:actor(),total:actor(),
        chart:Object.assign(Object.create(heat.Heatmap.prototype),{actor:actor(),hoverMark:actor(),pinMark:actor(),canvas:{queue_repaint(){}}})
    }]));
    desk._layoutHeader = () => {};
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
    const width = desk.root.width, plot = watch.chart.grid.width;
    const summaryW = desk.summaryCard.width, summaryH = desk.summaryCard.height;
    assert(desk.periodButton.text==='2025' && !desk.nextButton.reactive && desk.summaryCard.view.mode==='year','year overview on launch');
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
group('Save chess settings from Cinnamon before syncing',() => {
    const state=Object.create(ui.Lifeprint.prototype);
    const native=new Settings.DeskletSettings(state,meta.uuid,1);
    const settingsPath=native.file.get_path();
    const configPath=GLib.build_filenamev([GLib.get_user_config_dir(),'lifeprint','config.json']);
    const queue=Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(),'lifeprint','requests']));
    const readJson=p=>JSON.parse(Bytes.toString(GLib.file_get_contents(p)[1]));
    const update=name=>{
        const edited=readJson(settingsPath);
        edited['chesscom-user'].value=name;
        GLib.file_set_contents(settingsPath,JSON.stringify(edited));
        native.remoteUpdate('chesscom-user',JSON.stringify(name));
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
    Object.assign(state,{ready:true,dead:false,settingsWrites:Promise.resolve(),edits:new Set(),
        timers:new Map(),childrenProc:new Set(),cancellable:new Gio.Cancellable(),
        cli:GLib.build_filenamev([GLib.get_current_dir(),'scripts','lifeprintctl']),
        _notice:text=>state.notice=text});
    for (const key of ['enabled','chess-provider','chesscom-user','lichess-user'])
        native.bind(key,'option_'+key,() => state._changed(key));
    const loop=new GLib.MainLoop(null,false);
    let failure=null;
    const deadline=GLib.timeout_add(GLib.PRIORITY_DEFAULT,7000,() => {
        failure=new Error('Chess settings did not finish');
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    const yieldLoop=ms=>new Promise(resolve=>{
        GLib.timeout_add(GLib.PRIORITY_DEFAULT,ms,() => {resolve(); return GLib.SOURCE_REMOVE;});
    });
    (async () => {
        update('test-old');
        update(' Test-Player ');
        assert(await state._refresh('chess'),'manual refresh');
        assert(readJson(configPath)['chesscom-user']==='test-player','saved before refresh');
        assert(queued().join()==='chess','refresh enqueued');
        update('next-player');
        await yieldLoop(1400);
        await state.settingsWrites;
        assert(readJson(configPath)['chesscom-user']==='next-player','autosaved');
        assert(queued().length===1,'autosave did not request a redundant manual sync');
        update('invalid player');
        await state._refresh('chess');
        assert(queued().length===1 && readJson(configPath)['chesscom-user']==='next-player','invalid edit');
        assert(state.notice.includes('Invalid username'),'invalid edit feedback');
    })().then(() => loop.quit(),err => {failure=err;loop.quit();});
    loop.run();
    if (GLib.MainContext.default().find_source_by_id(deadline)) GLib.source_remove(deadline);
    state.dead=true;
    state.cancellable.cancel();
    for (const id of state.timers.values()) GLib.source_remove(id);
    native.finalize();
    if (failure) throw failure;
});
group('Header, multi-column grid layout, year floor 2023, and spinning sync',() => {
    assert(JSON.stringify(ui.resolveGrid(5,1,0)) === JSON.stringify({cols:1,totalRows:5,visibleRows:0}),'1 col default');
    assert(JSON.stringify(ui.resolveGrid(5,2,0)) === JSON.stringify({cols:2,totalRows:3,visibleRows:0}),'2 cols');
    assert(JSON.stringify(ui.resolveGrid(5,0,2)) === JSON.stringify({cols:3,totalRows:2,visibleRows:2}),'auto cols for 2 rows');
    assert(JSON.stringify(ui.resolveGrid(5,2,2)) === JSON.stringify({cols:2,totalRows:3,visibleRows:2}),'2x2 viewport');
    assert(JSON.stringify(ui.resolveGrid(1,3,2)) === JSON.stringify({cols:1,totalRows:1,visibleRows:1}),'single source');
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

    // Hovering frame skips grip CSS work while desktop resize is disabled, and updates only cornerGrip when enabled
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
    assert(desk.cornerGrip.classCalls >= lockedCornerCalls + 2, 'hover updates cornerGrip directly when resize enabled');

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
print('17 CJS groups passed');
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
