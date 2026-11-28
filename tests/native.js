'use strict';

// Run in CJS with Cinnamon's own typelibs. All settings and the shell registry
// below belong to this temporary process. Cairo renders to an offscreen surface.
imports.gi.versions.Clutter = '0';
imports.gi.versions.Gtk = '3.0';
imports.gi.versions.Soup = '3.0';
const {Gio, GLib, GObject, St, Clutter} = imports.gi;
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
const cal=mod('calendar'), ui=mod('desklet'), heat=mod('heatmap'), demo=mod('demo'), summary=mod('summary');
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
    assert(!desk._gridItems().length,'no empty overview when all slots are off');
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
    assert(stretched.width === 1100 && gs.pitch > 15, 'dragging wider stretches cells proportionally');

    const desk = Object.create(ui.Lifeprint.prototype);
    for (const key of ['fit-screen','custom-width','custom-height','grid-columns','grid-rows','scale','show-summary',...summary.SLOT_KEYS,
        'section-gap','font-size','show-headings','show-stats','show-chess','show-anki','show-github','show-journal','show-readest',
        'show-super_productivity','show-activitywatch']) {
        newSettings.bind(key, 'option_' + key);
    }
    Object.assign(desk, {
        dead:false, added:true, settings:newSettings, timers:new Map(),
        actor:{pos:[25,50], get_position(){return this.pos;}, set_position(x,y){this.pos=[x,y];}},
        root:{get_size:()=>[650,700]}, header:{vertical:false}, _draggable:{inhibit:false},
        p:k=>newState['option_'+k], _render:()=>{desk.rendered=(desk.rendered||0)+1;}, _notice:()=>{}
    });
    Main.layoutManager = {findMonitorForActor:()=>({index:0,x:0,y:0,width:1366,height:768}), updateChrome:()=>{}};
    const fakeGrip = {connect:()=>1, disconnect:()=>{}};
    desk._startResize(fakeGrip, 'xy', null, {get_button:()=>1, get_click_count:()=>1, get_coords:()=>[650,700], get_device:()=>null});
    assert(desk.resizing && desk._draggable.inhibit, 'resize inhibits DND');
    desk._onResizeEvent({type:()=>Clutter.EventType.MOTION, get_coords:()=>[850,620]});
    assert(desk.liveResize.width === 850 && desk.liveResize.height === 620, 'live resize tracks cursor');
    desk._onResizeEvent({type:()=>Clutter.EventType.BUTTON_RELEASE});
    assert(!desk.resizing && !desk._draggable.inhibit && desk.p('custom-width') === 850 && desk.p('custom-height') === 620,
        'releasing mouse commits resized dimensions');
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
print('9 CJS groups passed');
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
