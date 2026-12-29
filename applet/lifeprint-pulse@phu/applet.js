'use strict';
const Applet = imports.ui.applet;
const Popup = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const Tooltips = imports.ui.tooltips;
const Mainloop = imports.mainloop;
const {St, Gio, GLib, Clutter, Pango, Atk} = imports.gi;
const Model = require('./model');
const LINK_ACTIONS = {
    youtube:['Open YouTube','lp-video'], github:['Open GitHub','lp-github'],
    drive:['Open Google Drive','lp-drive'], notion:['Open Notion','lp-notion'],
    web:['Open link','lp-web'], multiple:['Choose a link','lp-multiple'], info:['Task details','lp-info']
};
const WIDTH = 364, PAGE = 5;
const FEATURES = [['drag','Drag and drop'],['quick','Quick Add'],['inbox','Backlog'],['undo','Undo completion (5s)'],
    ['smart','Smart Sync'],['advance','Auto Next']];
const center = Clutter.ActorAlign.CENTER;
const cli = GLib.get_user_data_dir()+'/lifeprint/app/lifeprintctl';
const label = (text,style='') => {
    const l = new St.Label({text,y_align:center});
    if (style) l.set_style(style);
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
};
const icon = (name,size=16)=>new St.Icon({icon_name:name+'-symbolic',icon_size:size,
    icon_type:St.IconType.SYMBOLIC,y_align:center});
const expand = (box,actor) => box.add(actor,{expand:true,x_fill:true});
const line = () => new St.BoxLayout({style:'spacing:8px;',y_align:center});
const seconds = () => Date.now()/1000;

class LifeprintPulse extends Applet.Applet {
    constructor(meta,orientation,height,id) {
        super(orientation,height,id);
        this.detailIcons={};
        for (const [,name] of Object.values(LINK_ACTIONS))
            this.detailIcons[name]=new Gio.FileIcon({file:Gio.File.new_for_path(meta.path+'/'+name+'-symbolic.svg')});
        this.menu = new Applet.AppletPopupMenu(this,orientation);
        this._menuManager.addMenu(this.menu);
        this.menu.actor.add_style_class_name('lp-pulse');
        this.menu.box.set_style('padding:5px 8px; spacing:0;');
        this.group = line();
        this.actor.add_child(this.group);
        this.title = label('Lifeprint','font-weight:bold;');
        this.clock = label('');
        this.indicator = icon('media-playback-start',14);
        this.group.add_child(this.indicator);
        this.group.add_child(this.title);
        this.group.add_child(this.clock);
        this.count = label('');
        this.count.opacity = 210;
        this.group.add_child(this.count);
        this.settings = new Settings.AppletSettings(this,meta.uuid,id);
        for (const [key] of FEATURES) this.settings.bind(key,key,()=>this.update(true));
        this.menu.connect('open-state-changed',(_menu,open)=>{
            if (this.releaseTimer) {
                Mainloop.source_remove(this.releaseTimer);
                this.releaseTimer=0;
            }
            if (open) this.armWatch();
            if (!open) {
                this.endDrag();
                if (this.detail) {
                    this.detail=null;
                    this.clearRows();
                } else if (!this.dead) {
                    // Let Cinnamon finish closing before releasing hidden actors.
                    this.releaseTimer=Mainloop.timeout_add(400,()=>{
                        this.releaseTimer=0;
                        if (!this.dead && !this.menu.isOpen) this.clearRows();
                        return false;
                    });
                }
                this.editing=false;
            }
        });
        this.settings.bind('estimates','estimates',()=>this.update(true));
        this.settings.bind('privacy','privacy',()=>this.update(true));
        this.settings.bind('theme','theme',()=>this.update(true));
        this.page = 0;
        this.seq = {};
        const dir = Gio.File.new_for_path(GLib.get_user_cache_dir()+'/lifeprint');
        this.files = {snapshot:dir.get_child('snapshot.json'),service:dir.get_child('service.json')};
        this.pendingReads = new Set();
        this.monitor = dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES,null);
        this.monitor.connect('changed',(_m,file,other)=>{
            for (const key in this.files)
                if (file.equal(this.files[key]) || other?.equal(this.files[key])) this.pendingReads.add(key);
            if (!this.pendingReads.size || this.readTimer) return;
            this.readTimer=Mainloop.timeout_add(40,()=>{
                this.readTimer=0;
                for (const key of this.pendingReads) this.read(key);
                this.pendingReads.clear();
                return false;
            });
        });
        this.read('snapshot');
        this.read('service');
        this.sizeSignals=[this.panel?.actor,this.panel?._leftBox,this.panel?._rightBox].filter(Boolean)
            .map(box=>[box,box.connect('notify::width',()=>{
                if (this.dead || this.resizeTimer) return;
                this.resizeTimer=Mainloop.idle_add(()=>{
                    this.resizeTimer=0;
                    this.update();
                    return false;
                });
            })]);
        this.armWatch();
    }

    armWatch() {
        if (this.dead) return;
        const clock = this.menu.isOpen || this.m?.active || this.m?.focus || this.nextIntent;
        const due = this.smart && this.live ? Model.syncDelay(this.snapshot,false,this.lastSync,seconds()) : Infinity;
        const delay = clock ? 1000 : Math.max(1000,Math.min(5000,Math.ceil(due*1000)));
        const deadline = GLib.get_monotonic_time()/1000+delay;
        if (this.watch) {
            if (this.deadline<=deadline) return;
            Mainloop.source_remove(this.watch);
        }
        this.deadline=deadline;
        this.watch = Mainloop.timeout_add(delay,()=>{
            this.watch=0;
            this.update();
            this.smartRefresh();
            this.armWatch();
            return false;
        });
    }

    read(key) {
        const seq = this.seq[key] = (this.seq[key] || 0)+1;
        this.files[key].load_contents_async(null,(file,result)=>{
            if (this.dead || this.seq[key]!==seq) return;
            try {
                const data = JSON.parse(new TextDecoder().decode(file.load_contents_finish(result)[1]));
                if (key==='service') this.heartbeat = data.running ? Date.parse(data.at)/1000 : 0;
                else {
                    if (!Array.isArray(data.tasks?.items)) throw Error('Missing tasks');
                    if (data.today!==this.m?.day || (data.tasks.currentTaskId &&
                        data.tasks.currentTaskId!==this.preferred) || data.tasks.focus ||
                        this.source!==data.tasks.sourceKey) this.preferred = null;
                    if (data.today!==this.m?.day || data.tasks.sourceKey!==this.source) {
                        this.editing=false;
                        this.draft='';
                        this.detail=null;
                        this.inboxOpen=false;
                    }
                    this.source = data.tasks.sourceKey;
                    this.zone = data.timezone;
                    this.enabled = data.enabled;
                    this.snapshot = Model.pulseSnapshot(data);
                    this.m = Model.today(this.snapshot,this.preferred,this.settings.getValue('priority'));
                    this.backlogKey = null;
                    this.readError = false;
                }
            } catch (_) {
                if (key==='service') this.heartbeat = 0;
                else this.readError = true;
            }
            this.update();
            this.armWatch();
        });
    }

    // Re-evaluate wall time after sleep. Only the displayed digits advance locally.
    update(force=false,opening=false) {
        if (this.dead) return;
        const now = seconds();
        const date = GLib.DateTime.new_from_unix_utc(Math.floor(now));
        if (!this.tz || this.zone!==this.zoneName) {
            this.zoneName = this.zone;
            this.tz = (this.zone && GLib.TimeZone.new_identifier(this.zone)) || GLib.TimeZone.new_local();
        }
        const day = date.to_timezone(this.tz).format('%F');
        this.live = this.enabled && !this.readError && Math.abs(now-this.heartbeat)<100;
        const m = this.m;
        const v = this.view = m ? Model.state(m,now,day,this.live) :
            {symbol:'○',name:'Lifeprint',time:'',error:'Waiting for Lifeprint'};
        const lightText = !this.actor.mapped || this.actor.get_theme_node().get_foreground_color().red>150;
        this.dark = Model.darkPopup(this.theme,lightText);
        this.ink = this.dark ? '#fafafa' : '#111111';
        const {name,tooltip,time,idle} = Model.panelText(m,v,this.privacy,this.estimates);
        const panel = this.panel;
        const side = panel ? Math.max(panel._leftBox.get_preferred_width(-1)[1],
            panel._rightBox.get_preferred_width(-1)[1]) : 0;
        const width = Math.max(24,Math.min(300,(panel?.actor.width || global.screen_width)-2*side-38));
        const remaining = m && (m.task || m.focus || m.active || m.total>m.done) ? Model.remaining(m) : '';
        const key = [width,remaining,name,time.length,lightText,v.symbol,idle,tooltip].join('|');
        if (force || key!==this.panelKey) {
            this.panelKey = key;
            this.clock.set_style(idle?'font-weight:normal;':'font-weight:bold;');
            this.indicator.icon_name = Model.panelIcon(v.symbol)+'-symbolic';
            this.indicator.visible = width>64;
            this.indicator.opacity = idle ? 175 : 255;
            this.count.text = remaining ? '·  '+remaining : '';
            this.count.visible = !!remaining && width>130;
            const countWidth = this.count.visible ? this.count.get_preferred_width(-1)[1]+8 : 0;
            this.clock.visible = !!time && width-countWidth>96;
            const reserve = countWidth+(this.clock.visible ? time.length*10+12 : 0);
            this.title.set_style('font-weight:bold;max-width:'+Math.max(16,width-reserve-24)+'px;');
            this.title.text = name;
            this.set_applet_tooltip(m ? tooltip+' · '+m.done+' done · '+Model.remaining(m) : tooltip);
        }
        if (this.clock.text!==time) this.clock.text = time;
        if (this.nextIntent && this.checkNext()) return;
        if (!this.menu.isOpen && !opening) return;
        if (!force && this.detail) return;
        if (!force && (this.dragSignal || (this.editing && this.entry))) return;
        if (this.undoTask && this.undoLabel)
            this.undoLabel.text='Undo '+Math.max(0,Math.ceil(this.undoTask.until-now))+'s';
        // A new sample alone must not destroy rows, keyboard focus or search results.
        if (this.inbox && m && this.backlogKey==null)
            this.backlogKey=JSON.stringify(Model.inboxTasks(m,false,'').map(({task,project})=>
                [task.id,task.title,task.linkSource,task.pending,project]));
        const popupKey = JSON.stringify([m?.day,m?.t.sourceKey,this.inboxOpen && m?.t.inboxExcluded,
            m?.task,m?.focus,m?.queue.slice(this.page*PAGE,(this.page+1)*PAGE),
            m?.queue.length,m?.active,m?.paused,m?.grouped,m?.done,m?.total,m?.t.currentTaskId,m?.t.attention.length,v.error,v.updating,this.busy,this.message,this.dark]);
        if (force || popupKey!==this.popupKey || this.backlogKey!==this.drawnBacklogKey) {
            this.popupKey = popupKey;
            this.drawnBacklogKey = this.backlogKey;
            this.draw();
        }
        if (this.face) this.face.text = v.time;
        if (this.progress) this.progress(v.ratio);
    }

    row(type='', name=null, run=null) {
        const item = new Popup.PopupBaseMenuItem({reactive:!!run});
        item.actor.set_style_class_name('lp-pulse-row '+type);
        const box = line();
        box.set_style('width:'+WIDTH+'px;spacing:8px;');
        box.owner = item.actor;
        item.addActor(box,{span:-1});
        if (run) {
            item.actor.accessible_name = name;
            this.controls.push(item.actor);
            item.activate = event=>item.emit('activate',event,true);
            item.connect('activate',()=>this.defer(run));
        }
        this.menu.addMenuItem(item);
        return box;
    }

    defer(run) {
        Mainloop.idle_add(()=>{
            if (!this.dead && this.menu.isOpen) run();
            return false;
        });
    }

    linkIcon(glyph) {
        return new St.Icon({gicon:this.detailIcons[glyph],icon_size:17,icon_type:St.IconType.SYMBOLIC,y_align:center});
    }

    button(box,name,glyph,run,style='') {
        const content = this.detailIcons[glyph] ?
            this.linkIcon(glyph) :
            glyph ? icon(glyph,16) : label(name);
        const b = new St.Button({style_class:'lp-pulse-button '+style,can_focus:true,reactive:true,
            track_hover:true,accessible_name:name,y_align:St.Align.MIDDLE,child:content});
        if (!glyph) b.set_width(66);
        b.connect('clicked',()=>this.defer(run));
        if (glyph) new Tooltips.Tooltip(b,name);
        this.controls.push(b);
        box.add_child(b);
        return b;
    }

    meter(box,width,value) {
        const rail = new St.BoxLayout({y_align:center,style:'height:4px;width:'+width+
            'px;border-radius:3px;background-color:'+(this.dark?'#424242':'#e4e4e4')+';'});
        const fill = new St.Widget({style:'border-radius:3px;background-color:'+this.ink+';'});
        rail.add_child(fill);
        box.add_child(rail);
        const paint = ratio=>{
            fill.visible = ratio>0;
            fill.width = Math.round(width*Math.max(0,Math.min(1,ratio || 0)));
        };
        paint(value);
        return paint;
    }

    divider() {
        this.row('lp-detail').add_child(new St.Widget({style:'height:1px;width:'+WIDTH+
            'px;background-color:'+(this.dark?'#363636':'#e5e5e5')+';'}));
    }

    clearRows() {
        this.endDrag();
        this.dropRows=[];
        this.undoLabel=null;
        this.entry=null;
        this.controls = [];
        this.menu.removeAll();
        this.face = this.progress = null;
        this.returnable=null;
    }

    draw() {
        const focus = global.stage.get_key_focus();
        const restore = focus && this.menu.actor.contains(focus) ? focus.accessible_name : null;
        // Cinnamon dismisses the popup if destroying a focused row drops the grab.
        if (focus && this.menu.actor.contains(focus)) this.menu.actor.grab_key_focus();
        this.clearRows();
        if (this.dark) this.menu.actor.add_style_class_name('lp-night');
        else this.menu.actor.remove_style_class_name('lp-night');
        this.muted = 'font-size:13px;color:'+(this.dark?'#b8b8b8':'#606060')+';';
        this.warning = 'font-size:13px;font-weight:bold;';
        if (this.detail) this.drawDetails();
        else if (this.preferences) this.drawSettings();
        else this.drawToday();
        if (this.entry && !this.busy) {
            const entry=this.entry;
            Mainloop.idle_add(()=>{
                if (!this.dead && this.menu.isOpen && this.entry===entry) entry.clutter_text.grab_key_focus();
                return false;
            });
        } else if (restore) {
            const target = this.controls.find(b=>b.accessible_name===restore);
            target?.grab_key_focus();
        }
    }

    showSettings(open) {
        this.preferences = open;
        this.update(true);
    }

    drawSettings() {
        const header = this.row('lp-heading','Back to Today',()=>this.showSettings(false));
        header.add_child(icon('go-previous'));
        header.add_child(label('Settings','font-weight:bold;font-size:16px;'));
        this.divider();
        const choices = this.row('lp-queue');
        expand(choices,label('Theme'));
        for (const [key,name] of [['auto','Auto'],['light','Light'],['dark','Dark']]) {
            const selected = this.theme===key;
            const b = this.button(choices,name,null,()=>{
                this.theme = key;
                this.update(true);
            },selected?'lp-primary':'');
            if (key==='auto') new Tooltips.Tooltip(b,'Match the Cinnamon panel');
            b.accessible_role = Atk.Role.RADIO_BUTTON;
            if (selected) b.add_accessible_state(Atk.StateType.CHECKED);
        }
        for (const [key,name] of [['privacy','Hide task names'],['estimates','Show estimates'],...FEATURES]) {
            const row = this.row('lp-queue',name,()=>{
                this[key] = !this[key];
                this.update(true);
            });
            row.owner.accessible_role = Atk.Role.CHECK_MENU_ITEM;
            if (this[key]) row.owner.add_accessible_state(Atk.StateType.CHECKED);
            expand(row,label(name));
            // Keep the switch monochrome even with a colored Cinnamon theme.
            const on = this[key];
            const track = new St.BoxLayout({y_align:center, style:'width:28px;padding:2px;border-radius:9px;'+
                'background-color:'+(on ? this.ink : this.dark?'#686868':'#858585')+';'});
            if (on) expand(track,new St.Widget());
            track.add_child(new St.Widget({style:'width:14px;height:14px;border-radius:7px;background-color:'+
                (on && this.dark ? '#111111' : '#ffffff')+';'}));
            row.add_child(track);
        }
        this.divider();
        const source = this.row();
        expand(source,label('Super Productivity'));
        const notice = this.message || this.view.error;
        if (!notice) source.add_child(label(this.busy?'Updating…':'Connected',this.muted));
        this.button(source,'Refresh tasks','view-refresh',()=>this.send(['task','sync']));
        if (notice) this.row('lp-detail').add_child(label(notice,this.warning));
        const count = this.m?.t.attention.length || 0;
        if (count) this.row().add_child(label(count+' pending '+(count===1?'change':'changes')+' · lifeprintctl task queue',this.muted));
    }

    detailButton(box,task) {
        if (!task || task.id.startsWith('pending:')) return;
        const source=task.linkSource || 'info';
        const [name,glyph]=LINK_ACTIONS[source] || LINK_ACTIONS.info;
        const button=this.button(box,name,glyph,()=>this.readDetails(task,source));
        button.connect('button-release-event',(_actor,event)=>{
            if (event.get_button()!==3) return Clutter.EVENT_PROPAGATE;
            this.defer(()=>this.readDetails(task,null));
            return Clutter.EVENT_STOP;
        });
    }

    readDetails(task,source) {
        const request=this.detail={title:task.title,source:this.source};
        this.editing=false;
        this.update(true);
        const fail=()=>{
            if (this.dead || this.detail!==request) return;
            request.error='Unable to load details. Check Super Productivity.';
            this.update(true);
        };
        try {
            const proc=Gio.Subprocess.new([cli,'task','details','--',request.source,task.id],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null,null,(p,res)=>{
                try {
                    const [,raw]=p.communicate_utf8_finish(res);
                    if (this.dead || this.detail!==request || !this.menu.isOpen || this.source!==request.source) return;
                    if (!p.get_successful()) return fail();
                    const data=request.data=JSON.parse(raw);
                    if (Model.openDirectly(source,data.links)) this.openLink(data.links[0].url);
                    else this.update(true);
                } catch (_) { fail(); }
            });
        } catch (_) { fail(); }
    }

    openLink(url) {
        try {
            if (!/^https?:\/\//i.test(url)) throw Error();
            if (!Gio.AppInfo.launch_default_for_uri(url,global.create_app_launch_context())) throw Error();
            this.menu.close();
        } catch (_) {
            this.detail.error='Could not open the browser.';
            this.update(true);
        }
    }

    drawDetails() {
        const {title,data,error}=this.detail;
        const header=this.row('lp-heading','Back to Today',()=>{
            this.detail=null;
            this.update(true);
        });
        header.add_child(icon('go-previous'));
        expand(header,label(Model.clean(data?.title || title),'font-weight:bold;font-size:16px;'));
        this.divider();
        if (error) expand(this.row(),label(error,this.muted));
        if (!data) {
            if (!error) expand(this.row(),label('Loading details…',this.muted));
            return;
        }
        const scroll=new St.ScrollView({style:'max-height:380px;',overlay_scrollbars:false});
        scroll.set_policy(St.PolicyType.NEVER,St.PolicyType.AUTOMATIC);
        const content=new St.BoxLayout({vertical:true,style:'spacing:10px;width:'+(WIDTH-12)+'px;'});
        scroll.add_actor(content);
        expand(this.row(),scroll);
        for (const {url,host,source} of data.links) {
            const row=line();
            row.add_child(this.linkIcon((LINK_ACTIONS[source] || LINK_ACTIONS.web)[1]));
            const column=new St.BoxLayout({vertical:true});
            expand(row,column);
            column.add_child(label(host,'font-weight:bold;'));
            column.add_child(label(url,this.muted));
            row.add_child(icon('go-next',14));
            const b=new St.Button({child:row,style_class:'lp-link',can_focus:true,track_hover:true,
                accessible_name:'Open '+host,x_fill:true});
            b.connect('clicked',()=>this.openLink(url));
            new Tooltips.Tooltip(b,url);
            content.add_child(b);
        }
        if (data.notes || !data.links.length) {
            const notes=label(data.notes || 'No notes or links',data.notes?'':this.muted);
            notes.clutter_text.ellipsize=Pango.EllipsizeMode.NONE;
            notes.clutter_text.line_wrap=true;
            notes.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
            notes.clutter_text.single_line_mode=false;
            content.add_child(notes);
        }
    }

    drawToday() {
        const m = this.m, v = this.view;
        const head = this.row('lp-heading');
        head.add_child(label('Today','font-size:16px;font-weight:bold;'));
        if (this.busy || v.updating) head.add_child(label('Updating…',this.muted));
        else if (m?.total) {
            const count = label(Model.remaining(m),this.muted);
            count.reactive = true;
            new Tooltips.Tooltip(count,m.done+' of '+m.total+' tasks completed');
            head.add_child(count);
        }
        if (m && !this.busy && !v.updating) {
            const {focus:f,task} = m;
            if (f) head.add_child(label(f.phase==='rest'?'Break':'Focus',this.muted));
            if (m.paused || (f?.paused && f.phase!=='ready')) head.add_child(label('Paused',this.muted));
            if (!f && !m.active && task?.date && task.date<m.day) head.add_child(label('Overdue',this.warning));
        }
        expand(head,new St.Widget());
        if (this.quick && m && this.live && !this.undoTask) this.button(head,'Quick Add','list-add',()=>{
            this.inboxOpen=false;
            this.editing=!this.editing;
            if (this.draftSource!==this.source || this.draftDay!==this.m.day) this.draft='';
            this.draftSource=this.source;
            this.draftDay=this.m.day;
            this.update(true);
        });
        this.button(head,'Refresh tasks','view-refresh',()=>this.send(['task','sync']));
        this.button(head,'Settings','emblem-system',()=>this.showSettings(true));
        this.divider();
        if (this.undoTask) {
            const row=this.row();
            expand(row,label(Model.clean(this.undoTask.title)));
            const b=this.button(row,'Undo completion',null,()=>{
                if (!this.undoTask) return;
                Mainloop.source_remove(this.undoTimer);
                this.undoTimer=0;
                this.undoTask=null;
                this.update(true);
            },'lp-primary','Undo 5s');
            b.set_width(84);
            this.undoLabel=b.get_child();
        } else if (this.quick && this.editing && m) this.drawEditor();
        const notice = this.message || v.error;
        if (notice) this.row().add_child(label(notice,this.warning));
        if (m) {
            this.returnable=new Set();
            if (this.inbox && this.inboxOpen && !notice && !this.busy && !v.updating && !m.focus && !this.undoTask)
                for (const {task} of Model.inboxTasks(m,true,''))
                    if (!task.pending && task.id!==m.t.currentTaskId) this.returnable.add(task.id);
            if (m.task || m.focus || m.active) this.drawTask(m,v);
            else if (!v.error && !m.queue.length) {
                const empty = this.row('lp-queue');
                empty.add_child(icon('object-select'));
                empty.add_child(label(m.total>m.done?'Check subtasks in Lifeprint':m.done?'All done for today':'No tasks due today'));
            }
            if (m.queue.length) this.drawQueue(m);
            if (this.inbox) this.drawInbox(m);
            else this.inboxOpen=false;
        }
    }

    drawTask(m,v) {
        const {focus:f,task,t,queue} = m;
        const paused = f?.paused || m.paused;
        const actions = [];
        if (f && this.live) {
            const play = paused || f.phase==='ready';
            const op = f.phase==='ready'?'next':play?'resume':'pause';
            if (!play || (!t.otherDevice && !t.timerPending && (!f.remote || !v.error) && !t.currentTaskId))
                actions.push([play?'Resume':'Pause',play?'media-playback-start':'media-playback-pause',
                    ()=>this.planner({op,id:f.id})]);
            actions.push(['Stop focus','media-playback-stop',()=>this.planner({op:'stop',id:f.id},task?.id)]);
        } else if (!v.error && !f && task && (!task.pending || v.updating)) {
            if (m.active || !m.grouped) actions.push([m.active?'Pause':paused?'Resume':'Start',
                m.active?'media-playback-pause':'media-playback-start',()=>this.action(m.active?'stop':'track',task,m)]);
            if (!m.grouped) actions.push(['Complete','object-select',()=>this.action('toggle',task,m)]);
            const next = queue.find(x=>!x.pending);
            if (this.returnable.has(task.id))
                actions.push(['Return to backlog','list-remove',()=>this.schedule(m,task)]);
            if (next) actions.push(['Next','media-skip-forward',()=>this.action('track',next,m)]);
        }
        const bar = this.row('lp-current');
        if (m.movable[0]?.id===task?.id && task) this.dropRows.push({actor:bar.owner,index:0});
        const column = new St.BoxLayout({vertical:true,y_align:center,style:'spacing:7px;'});
        expand(bar,column);
        const row = line();
        column.add_child(row);
        const title = label(v.name,'font-size:16px;font-weight:bold;');
        title.reactive = true;
        new Tooltips.Tooltip(title,v.name);
        expand(row,title);
        this.face = label(v.time,(f || paused || m.active) ? 'font-size:16px;font-weight:bold;' : this.muted);
        row.add_child(this.face);
        this.detailButton(bar,task);
        const size = 32; // 30px icon button plus its two 1px borders.
        if (v.ratio!==null && (m.active || f || paused || v.ratio>0))
            this.progress = this.meter(column,WIDTH-(actions.length+(task?1:0))*(size+8),v.ratio);
        for (const [name,glyph,run] of actions) {
            const primary = glyph==='media-playback-start' || glyph==='media-playback-pause';
            const b = this.button(bar,name,glyph,run,primary?'lp-primary lp-play':'');
            if (this.busy || v.updating || this.undoTask) {
                b.reactive = b.can_focus = false;
                b.opacity = 145;
            }
        }
        if (task?.pending && !v.updating) this.row().add_child(label('Waiting for task sync',this.muted));
        if (f && task) this.row().add_child(label('Stop Focus to switch or complete tasks.',this.muted));
    }

    move(m,id,step) {
        if (this.busy || this.undoTask || this.m.day!==m.day || this.m.t.sourceKey!==m.t.sourceKey) return;
        if (this.m.movable.length!==m.movable.length ||
            this.m.movable.some((x,i)=>x.id!==m.movable[i].id)) return;
        m = this.m;
        const priority = Model.reorder(m,id,step);
        if (!priority) return;
        this.settings.setValue('priority',priority);
        this.preferred = null;
        this.m = Model.today(this.snapshot,null,priority);
        const pos = this.m.queue.findIndex(x=>x.id===id);
        this.page = Math.floor(Math.max(0,pos)/PAGE);
        this.update(true);
    }

    drawQueue(m) {
        const {queue} = m;
        this.divider();
        this.page = Math.min(this.page,Math.ceil(queue.length/PAGE)-1);
        for (const x of queue.slice(this.page*PAGE,(this.page+1)*PAGE)) {
            const name = (x.parent ? Model.clean(x.parent)+' › ' : '')+Model.clean(x.title);
            const enabled = !this.view.error && !this.view.updating && !this.busy && !this.undoTask && !m.focus && !x.pending;
            const box = this.row('lp-task');
            box.set_style('width:'+WIDTH+'px;spacing:4px;');
            const tick = this.button(box,'Complete '+name,'object-select',()=>this.action('toggle',x,m));
            const text = label(name);
            const start = new St.Button({style_class:'lp-pulse-start',child:text,accessible_name:'Start '+name,
                reactive:enabled,can_focus:enabled,track_hover:true,x_align:St.Align.START,y_align:St.Align.MIDDLE});
            start.connect('clicked',()=>this.defer(()=>this.action('track',x,m)));
            this.controls.push(start);
            expand(box,start);
            if (enabled) new Tooltips.Tooltip(start,'Start '+name);
            else {
                tick.reactive = tick.can_focus = false;
                tick.opacity = 85;
            }
            const overdue = x.date<m.day;
            box.add_child(label(x.pending?'Pending':[overdue?'Overdue':'',Model.estimate(x)].filter(Boolean).join(' · '),
                overdue?this.warning:this.muted));
            this.detailButton(box,x);
            if (this.returnable.has(x.id))
                this.button(box,'Return to backlog','list-remove',()=>this.schedule(m,x));
            const index = m.movable.findIndex(item=>item.id===x.id);
            this.dropRows.push({actor:box.owner,index});
            if (m.movable.length<2) continue;
            if (this.drag) {
                this.dragHandle(box,m,x);
                continue;
            }
            for (const step of [-1,1]) {
                const direction = step<0?'up':'down';
                const arrow = this.button(box,'Move '+direction+' · '+name,'go-'+direction,
                    ()=>this.move(m,x.id,step));
                if (!m.movable[index+step] || this.busy) {
                    arrow.reactive = arrow.can_focus = false;
                    arrow.opacity = 55;
                }
            }
        }
        if (queue.length>PAGE) {
            const pages = this.row();
            if (this.page) this.button(pages,'Previous page','go-previous',()=>{ this.page--; this.update(true); });
            expand(pages,label((1+this.page)+' / '+Math.ceil(queue.length/PAGE),'text-align:center;'));
            if ((this.page+1)*PAGE<queue.length)
                this.button(pages,'Next page','go-next',()=>{ this.page++; this.update(true); });
        }
    }

    schedule(displayed,task) {
        if (this.view.error || this.busy || this.undoTask || !this.inboxOpen) return;
        const m=this.m;
        if (displayed.day!==m.day || displayed.t.sourceKey!==m.t.sourceKey ||
            displayed.t.currentTaskId!==m.t.currentTaskId) return;
        this.planner({op:'pulse',action:task.dueDay?'backlog':'schedule',id:task.id,
            expected:task.dueDay || '',source:m.t.sourceKey,day:m.day,
            current:m.t.currentTaskId,sampled:m.t.sampled},this.preferred);
    }

    drawInbox(m) {
        this.divider();
        const header=this.row('lp-queue','Backlog',()=>{
            this.editing=false;
            this.inboxOpen=!this.inboxOpen;
            this.query='';
            this.inboxPage=0;
            this.update(true);
        });
        header.add_child(icon(this.inboxOpen?'go-down':'go-next',14));
        expand(header,label('Backlog','font-weight:bold;'));
        const count=label(String(Model.inboxTasks(m,false,'').length),this.muted);
        header.add_child(count);
        if (!this.inboxOpen) return;
        header.owner.add_accessible_state(Atk.StateType.EXPANDED);
        const size=Model.backlogPageSize(m);
        const search=this.row('lp-task');
        const entry=this.entry=new St.Entry({hint_text:'Search tasks or projects',can_focus:true,
            style_class:'lp-quick',accessible_name:'Search tasks or projects'});
        // Restore text only after Clutter has attached the input method.
        if (this.query) Mainloop.idle_add(()=>{
            if (!this.dead && this.entry===entry && this.menu.isOpen) {
                entry.clutter_text.grab_key_focus();
                entry.set_text(this.query);
            }
            return false;
        });
        expand(search,entry);
        this.button(search,'Clear search','edit-clear',()=>{
            entry.set_text('');
            entry.clutter_text.grab_key_focus();
        });
        const list=new St.BoxLayout({vertical:true,style:'spacing:9px;'});
        expand(this.row(),list);
        const fixed=this.controls.length;
        const render=()=>{
            this.controls.length=fixed;
            if (list.contains(global.stage.get_key_focus() || entry)) entry.clutter_text.grab_key_focus();
            list.destroy_all_children();
            const blocked=this.view.error || m.focus || this.busy || this.view.updating || this.undoTask;
            if (m.t.attention.length) list.add_child(label('Review with lifeprintctl task queue',this.muted));
            const rows=Model.inboxTasks(m,false,this.query);
            const pages=Math.max(1,Math.ceil(rows.length/size));
            this.inboxPage=Math.min(this.inboxPage,pages-1);
            const start=this.inboxPage*size;
            count.text=String(rows.length);
            if (!rows.length) list.add_child(label(this.query.trim()?'No matching tasks':'Backlog is empty',this.muted));
            for (const {task,project} of rows.slice(start,start+size)) {
                const row=line(), text=new St.BoxLayout({vertical:true});
                text.add_child(label(Model.clean(task.title)));
                if (project) text.add_child(label(project,this.muted));
                expand(row,text);
                this.detailButton(row,task);
                if (task.pending || task.id===m.t.currentTaskId)
                    row.add_child(label(task.pending?'Pending':'Active',this.muted));
                else if (!blocked) this.button(row,'Add to Today','list-add',()=>this.schedule(m,task));
                list.add_child(row);
            }
            if (pages>1) {
                const page=line();
                if (start) this.button(page,'Previous backlog page','go-previous',()=>{ this.inboxPage--; render(); });
                expand(page,label((this.inboxPage+1)+' / '+pages,'text-align:center;'));
                if (this.inboxPage+1<pages)
                    this.button(page,'Next backlog page','go-next',()=>{ this.inboxPage++; render(); });
                list.add_child(page);
            }
        };
        entry.clutter_text.connect('text-changed',()=>{
            if (this.entry!==entry || entry.get_text()===this.query) return;
            this.query=entry.get_text();
            this.inboxPage=0;
            render();
        });
        render();
    }

    drawEditor() {
        const box = this.row('lp-task');
        const entry = new St.Entry({hint_text:'Task for today',can_focus:true,
            style_class:'lp-quick',accessible_name:'New task'});
        this.entry = entry;
        entry.clutter_text.set_max_length(400);
        entry.set_text(this.draft || '');
        entry.clutter_text.connect('text-changed',()=>this.draft=entry.get_text());
        const submit = ()=>{
            const title = entry.get_text().trim();
            if (!title || this.busy || !this.live || this.draftSource!==this.source || this.draftDay!==this.m.day) return;
            this.editing=false;
            this.send(['planner','-'],this.preferred,JSON.stringify({op:'pulse',action:'add',
                title,source:this.source,day:this.m.day}));
        };
        entry.clutter_text.connect('activate',()=>this.defer(submit));
        expand(box,entry);
        this.button(box,'Add to Today','object-select',submit);
        this.button(box,'Cancel','window-close',()=>{
            this.editing=false;
            this.draft='';
            this.update(true);
        });
    }

    dragHandle(box,m,item) {
        const handle = new St.Button({child:icon('open-menu',15),reactive:true,can_focus:true,
            style_class:'lp-pulse-button',accessible_name:'Move '+item.title});
        new Tooltips.Tooltip(handle,'Drag to reorder or press Up / Down');
        this.controls.push(handle);
        box.add_child(handle);
        handle.connect('key-press-event',(_a,e)=>{
            const key=e.get_key_symbol();
            if (key!==Clutter.KEY_Up && key!==Clutter.KEY_Down) return false;
            this.defer(()=>this.move(m,item.id,key===Clutter.KEY_Up?-1:1));
            return true;
        });
        handle.connect('button-press-event',(_a,e)=>{
            if (e.get_button()!==1 || this.busy || this.undoTask || this.dragSignal) return false;
            const rows=this.dropRows;
            const from=m.movable.findIndex(x=>x.id===item.id);
            const targetAt=event=>{
                const [x,y]=event.get_coords();
                return rows.find(({actor})=>{
                    const [left,top]=actor.get_transformed_position();
                    return x>=left && x<=left+actor.width && y>=top && y<=top+actor.height;
                });
            };
            this.dragSignal=global.stage.connect('captured-event',(_stage,event)=>{
                const type=event.type();
                if (type===Clutter.EventType.KEY_PRESS && event.get_key_symbol()===Clutter.KEY_Escape) {
                    this.endDrag();
                    return true;
                }
                if (type!==Clutter.EventType.MOTION && type!==Clutter.EventType.BUTTON_RELEASE) return false;
                const hit=targetAt(event);
                if (type===Clutter.EventType.MOTION) {
                    for (const r of rows) r.actor.change_style_pseudo_class('active',r===hit);
                } else {
                    this.endDrag();
                    if (hit && hit.index!==from)
                        this.defer(()=>this.move(m,item.id,hit.index-from));
                }
                return true;
            });
            return true;
        });
    }

    endDrag() {
        if (!this.dragSignal) return;
        global.stage.disconnect(this.dragSignal);
        this.dragSignal=0;
        for (const r of this.dropRows) r.actor.remove_style_pseudo_class('active');
    }

    // Delay the write itself. Undo never has to reopen a task or restart its timer.
    finishLater(m,task) {
        this.undoTask={id:task.id,title:task.title,day:m.day,source:this.source,
            active:m.t.currentTaskId,until:seconds()+5};
        this.undoTimer=Mainloop.timeout_add(5000,()=>{
            const pending=this.undoTask;
            this.undoTask=null;
            this.undoTimer=0;
            const current=this.m;
            const found=current.t.items.find(x=>x.id===pending.id && !x.pending && !x.isDone);
            if (found && seconds()<pending.until+5 && current.day===pending.day &&
                this.source===pending.source && current.t.currentTaskId===pending.active &&
                !current.focus && !this.view.error && !this.view.updating && !this.busy) {
                this.action('toggle',found,current,true);
            } else {
                this.message='Task changed. Check Today before completing.';
                this.update(true);
            }
            return false;
        });
        this.update(true);
    }

    checkNext() {
        const next=this.nextIntent;
        if (!next || this.busy) return;
        const m=this.m;
        if (!this.advance || seconds()>next.until || this.view.error || m.focus ||
            m.day!==next.day || this.source!==next.source || (m.active && m.active!==next.id)) {
            this.nextIntent=null;
            return;
        }
        if (!Model.confirmedNext(m,next,seconds())) return;
        this.nextIntent=null;
        this.action('track',m.task);
        return true;
    }

    smartRefresh() {
        const now=seconds();
        if (!this.smart || !this.live || this.busy || !Model.syncDue(this.snapshot,this.menu.isOpen,this.lastSync,now)) return;
        this.lastSync=now;
        if (this.requestPath && GLib.file_test(this.requestPath,GLib.FileTest.EXISTS)) return;
        // The existing daemon coalesces request files and owns all provider I/O.
        const path=GLib.get_user_cache_dir()+'/lifeprint/requests/'+GLib.uuid_string_random().replace(/-/g,'')+'.json';
        try {
            GLib.file_set_contents(path,JSON.stringify({source:'sp_tasks'}));
            this.requestPath=path;
        }
        catch (_) { this.message='Refresh unavailable. Check Lifeprint.'; }
    }

    action(action,task,displayed=this.m,confirmed=false) {
        const m = this.m;
        if (displayed.day!==m.day || displayed.t.sourceKey!==m.t.sourceKey ||
            displayed.t.currentTaskId!==m.t.currentTaskId) return;
        if (this.busy || this.view.updating || this.view.error || m.focus || this.undoTask) return;
        if (action==='toggle' && !confirmed && this.editing) this.editing=false;
        this.nextIntent=null;
        if (action==='toggle') {
            if (this.undo && !confirmed) return this.finishLater(m,task);
            const next=m.queue.find(x=>!x.pending);
            if (this.advance && next && m.task?.id===task.id) {
                this.nextIntent={id:task.id,next:next.id,day:m.day,source:this.source,
                    sampled:m.t.sampled,until:seconds()+35};
            }
        }
        this.planner({op:'pulse',action,id:task.id,current:m.t.currentTaskId,sampled:m.t.sampled,day:m.day},
            action==='stop' ? task.id : action==='toggle' && task.id!==m.task?.id ? this.preferred : null);
    }

    planner(body,preferred) {
        this.send(['planner',JSON.stringify(body)],preferred);
    }

    send(args,preferred,input=null) {
        if (this.busy || this.undoTask) return;
        this.busy = true;
        this.message = '';
        this.update(true);
        const finish = ok=>{
            if (this.dead) return;
            this.busy = false;
            if (!ok) {
                if (input && this.menu.isOpen) this.editing=true;
                this.nextIntent=null;
                this.message='Change failed. Refresh and check Super Productivity.';
            } else {
                if (input) { this.editing=false; this.draft=''; }
                this.preferred=preferred;
            }
            this.read('snapshot');
            this.update(true);
        };
        try {
            const proc = Gio.Subprocess.new([cli,...args],(input?Gio.SubprocessFlags.STDIN_PIPE:0) |
                Gio.SubprocessFlags.STDOUT_SILENCE |
                Gio.SubprocessFlags.STDERR_SILENCE);
            if (input) {
                proc.communicate_utf8_async(input,null,(p,res)=>{
                    try { p.communicate_utf8_finish(res); } catch (_) { finish(false); return; }
                    finish(p.get_successful());
                });
                return;
            }
            proc.wait_check_async(null,(p,res)=>{
                try { p.wait_check_finish(res); } catch (_) { finish(false); return; }
                finish(true);
            });
        } catch (_) { finish(false); }
    }

    on_applet_clicked() {
        if (!this.menu.isOpen) {
            this.preferences = false;
            this.inboxOpen=false;
            this.page = 0;
            this.message = '';
            this.update(true,true);
        }
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this.dead = true;
        this.endDrag();
        if (this.undoTimer) Mainloop.source_remove(this.undoTimer);
        if (this.watch) Mainloop.source_remove(this.watch);
        if (this.readTimer) Mainloop.source_remove(this.readTimer);
        if (this.releaseTimer) Mainloop.source_remove(this.releaseTimer);
        if (this.resizeTimer) Mainloop.source_remove(this.resizeTimer);
        for (const [box,signal] of this.sizeSignals) box.disconnect(signal);
        this.monitor?.cancel();
        this.settings?.finalize();
        this.menu?.destroy();
    }
}

function main(metadata,orientation,height,id) {
    return new LifeprintPulse(metadata,orientation,height,id);
}
