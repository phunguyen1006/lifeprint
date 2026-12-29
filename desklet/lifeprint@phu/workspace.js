'use strict';

// Native components shared by the four workspaces. Measurements are logical pixels.
const {St, Clutter, Pango, Gtk} = imports.gi;
const CENTER = Clutter.ActorAlign.CENTER;
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const WEEK = ['Mo','Tu','We','Th','Fr','Sa','Su'];

function shift(day, n) {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
function monday(day) {
    return shift(day, -((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7));
}
function dayLabel(day) {
    return MONTHS[Number(day.slice(5,7))-1].slice(0,3) + ' ' + Number(day.slice(8)) + ', ' + day.slice(0,4);
}
function add(parent, child, expand=false) {
    if (parent.add) parent.add(child, {expand, x_fill:true, y_fill:parent.vertical && expand});
    else parent.add_actor(child);
    return child;
}
function label(text, cls='') {
    const l = new St.Label({text:String(text), style_class:cls, y_align:CENTER});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}
function control(text, name, run, cls='lp-button lp-task-due-chip', make=null) {
    const opts = {style_class:cls, accessible_name:name, can_focus:true, y_align:St.Align.MIDDLE};
    const b = make ? make(opts) : new St.Button(opts);
    b.set_child(label(text));
    b.connect('clicked', run);
    return b;
}
// Actions disclosed by a row stay in its inspector, including on a secondary click.
function detailAction(text, name, run, make=null) {
    const b=control(text,name,run,'lp-button lp-quiet-action',make);
    b.x_fill=true;
    b.x_align=St.Align.START;
    b.get_child().x_align=Clutter.ActorAlign.START;
    return b;
}
function tooltip(actor, body, show) {
    if (!show) return;
    actor.connect('enter-event', (_,event)=>{
        const [x,y] = event.get_coords();
        show(body,x,y,actor);
        return Clutter.EVENT_PROPAGATE;
    });
    actor.connect('leave-event', ()=>{show('');return Clutter.EVENT_PROPAGATE;});
    actor.connect('button-press-event', ()=>{show('');return Clutter.EVENT_PROPAGATE;});
}
function inspector(cls='lp-cal-inspector') {
    return new St.BoxLayout({vertical:true, style_class:cls, y_align:Clutter.ActorAlign.START});
}
function sidebarWidth(width, ui) {
    return Math.max(260*ui, Math.min(Math.round(width*0.27), 350*ui));
}
function scroll(list) {
    const view = new St.ScrollView({hscrollbar_policy:Gtk.PolicyType.NEVER,
        vscrollbar_policy:Gtk.PolicyType.AUTOMATIC,overlay_scrollbars:false,x_expand:true,y_expand:true});
    view.add_actor(list);
    return view;
}
function feedback(actor, enabled) {
    if (!enabled || !actor.ease) return;
    actor.opacity=90;
    actor.ease({opacity:255,duration:150,mode:Clutter.AnimationMode.EASE_OUT_QUAD});
}
function checkbox(checked, name, theme, run, make=null) {
    const b = control(checked?'✓':'', name, run || (()=>{}),
        'lp-task-check' + (checked?' lp-task-check-done':''), make);
    if (theme?.inkHex && checked)
        b.set_style('background-color:'+theme.inkHex+';border-color:'+theme.inkHex+';color:'+theme.bgHex+';');
    else if (theme?.mutedHex) b.set_style('border-color:'+theme.mutedHex+';');
    if (!run) b.reactive=b.can_focus=false;
    if (b.get_child) b.get_child().set_style_class_name('lp-task-check-glyph');
    return b;
}
function title(text, checked, run, make=null) {
    const opts={style_class:'lp-button lp-task-title-button',can_focus:true,accessible_name:'Inspect '+text,
        x_expand:true,x_fill:true,y_align:St.Align.MIDDLE};
    if (St.ButtonMask) opts.button_mask=St.ButtonMask.ONE | St.ButtonMask.THREE;
    const b=make?make(opts):new St.Button(opts);
    const l=label(text, 'lp-task-title'+(checked?' lp-task-title-done':''));
    l.x_align=Clutter.ActorAlign.START;
    l.clutter_text.line_wrap=true;
    l.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
    b.set_child(l);
    b.connect('clicked',run);
    return b;
}
function timer(running, run, make=null) {
    const b=control('',running?'Stop timer':'Start timer',run,
        'lp-button lp-task-track-btn'+(running?' lp-active':''), make);
    b.set_child(new St.Icon({icon_name:running?'media-playback-stop-symbolic':'media-playback-start-symbolic',
        icon_size:13,icon_type:St.IconType.SYMBOLIC}));
    return b;
}
function quickAdd(kind, callbacks, submit) {
    const composer=new St.BoxLayout({style_class:'lp-task-composer'});
    const entry=new St.Entry({hint_text:'Add a '+kind+'…', accessible_name:kind+' name. Press Enter to add.',
        can_focus:true,x_expand:true,style_class:'lp-task-entry'});
    const addBtn=control('+ Add','Add '+kind,submit,'lp-button lp-task-add-btn lp-active');
    const ct=entry.clutter_text;
    ct.set_single_line_mode(true);
    ct.connect('button-press-event',()=>{ callbacks.onAcquireFocus?.(ct); return Clutter.EVENT_PROPAGATE; });
    ct.connect('key-focus-in',()=>callbacks.onAcquireFocus?.(ct));
    ct.connect('key-focus-out',()=>callbacks.onReleaseFocus?.(entry));
    ct.connect('activate',submit);
    ct.connect('key-press-event',(_a,ev)=>{
        if (ev.get_key_symbol()!==Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
        addBtn.grab_key_focus();
        callbacks.onReleaseFocus?.(entry);
        return Clutter.EVENT_STOP;
    });
    add(composer,entry,true);
    return {composer,entry,addBtn};
}
function monthGrid({first, selected, today, min, max, onChange, onPick, onHover, describe, make, ui=1}) {
    const box=new St.BoxLayout({vertical:true,style_class:'lp-month-grid'});
    const row=()=>add(box,new St.BoxLayout({style_class:'lp-month-row'}));
    const head=row(), month=Number(first.slice(5,7))-1;
    const next=shift(first,32).slice(0,8)+'01';
    const previous=shift(first,-1).slice(0,8)+'01';
    add(head,label(MONTHS[month]+' '+first.slice(0,4),'lp-heading'),true);
    function nav(text,name,fn,enabled) {
        const b=add(head,control(text,name,fn,'lp-button lp-month-nav',make));
        b.reactive=b.can_focus=enabled;
        if (!enabled) b.opacity=65;
    }
    if (selected!==today || today.slice(0,7)!==first.slice(0,7))
        nav('Today','Return to today',()=>onPick(today),true);
    nav('‹','Previous month',()=>onChange(previous),first>min);
    nav('›','Next month',()=>onChange(next),next<=max);
    const days=row();
    for (const name of WEEK) {
        const l=label(name,'lp-muted lp-calendar-caption');
        add(days,new St.Bin({child:l,width:24*ui,x_fill:false,x_align:St.Align.MIDDLE}),true);
    }
    let line;
    const start=monday(first);
    for (let i=0;i<42;i++) {
        const day=shift(start,i);
        if (!(i%7)) {
            if (day>=next) break;
            line=row();
        }
        const inside=day>=first && day<next;
        const info=inside && describe ? describe(day) : {};
        const name=dayLabel(day)+(info.caption?' · '+info.caption:'');
        const b=control(inside?String(Number(day.slice(8))):'',name,()=>onPick(day),
            'lp-button lp-month-day'+(inside && day===selected?' lp-active':'')+
            (inside && day===today?' lp-month-today':''),make);
        if (info.style) b.set_style(info.style);
        b.reactive=b.can_focus=inside && day>=min && day<=max;
        if (!b.reactive) b.opacity=105;
        if (b.reactive) tooltip(b,name,onHover);
        add(line,b,true);
    }
    return box;
}

// Day summaries keep scheduled time separate from logged activity. Intersections
// of two visible calendar blocks count only once. All-day events have no duration.
function minutes(time) {
    if (!/^\d{2}:\d{2}$/.test(time || '')) return null;
    const [h,m]=time.split(':').map(Number);
    return m<60 && (h<24 || (h===24 && !m))?60*h+m:null;
}
// Use the same half-open intervals for totals, open time and conflict warnings.
// Keep the original event for warnings and exclude only the block being edited.
function timedIntervals(events,excludeBlockId) {
    return events.filter(e=>!e.allDay && (!excludeBlockId || e.block?.id!==excludeBlockId))
        .map(e=>[minutes(e.startTime),minutes(e.endTime),e])
        .filter(([a,b])=>a!==null && b!==null && a<b).sort((a,b)=>a[0]-b[0]);
}
function plannedMinutes(events) {
    let end=0,total=0;
    for (const [a,b] of timedIntervals(events)) {
        total+=Math.max(0,b-Math.max(a,end));
        end=Math.max(b,end);
    }
    return total;
}
function duration(value) {
    if (value==null) return 'No recording';
    const n=Math.round(value);
    if (!n && value>0) return '<1m';
    if (n<60) return n+'m';
    return Math.floor(n/60)+'h'+(n%60?' '+(n%60)+'m':'');
}
function dot(tint) {
    const marker=new St.Widget({style_class:'lp-cal-dot',y_align:CENTER});
    marker.set_style('background-color:'+tint+';');
    return marker;
}
function fact(parent,name,value,run=null,tint=null,make=null) {
    const row=new St.BoxLayout({style_class:'lp-fact'});
    if (tint) add(row,dot(tint));
    add(row,label(name,'lp-muted'),true);
    const valueLabel=add(row,label(value,'lp-heading'));
    let actor=row;
    if (run) {
        const opts={style_class:'lp-button lp-fact-action',can_focus:true,x_fill:true,accessible_name:name+' · '+value};
        actor=make?make(opts):new St.Button(opts);
        actor.set_child(row);
        actor.connect('clicked',run);
    }
    actor.updateValue=next=>{
        if (valueLabel.get_text()===next) return;
        valueLabel.set_text(next);
        if (run) actor.accessible_name=name+' · '+next;
    };
    return add(parent,actor);
}

// A pinned day can change while the panel stays open. Keep its four rows
// mounted while the available actions are the same, including keyboard focus.
function dayProgress(panel,ctx,route) {
    const key=[ctx.tab,!!ctx.future,ctx.tab!=='heatmaps' && ctx.focus!=null].join('/');
    panel.day=ctx.day;
    if (panel.progressKey!==key) {
        panel.destroy_all_children();
        const open=(id,source)=>ctx.tab===id?null:()=>route(id,panel.day,source);
        panel.tasks=fact(panel,'Tasks',ctx.tasks,open('tasks'));
        panel.habits=fact(panel,'Habits',ctx.habits,open('habits'));
        panel.planned=fact(panel,'Planned time',ctx.planned,open('schedule'));
        panel.recorded=ctx.future?null:fact(panel,'Recorded focus',duration(ctx.focus),
            ctx.focus==null?null:open('heatmaps','super_productivity'));
        panel.progressKey=key;
        return;
    }
    panel.tasks.updateValue(ctx.tasks);
    panel.habits.updateValue(ctx.habits);
    panel.planned.updateValue(ctx.planned);
    panel.recorded?.updateValue(duration(ctx.focus));
}
function daySummary(panel,ctx,route,{title=true,activity=true,agenda=true,progress=true}={}) {
    if (!ctx) return;
    const {day,tab}=ctx;
    const open=(id,source)=>tab===id?null:()=>route(id,day,source);
    if (title) add(panel,label(ctx.title,'lp-heading lp-cal-day-title'));
    if (progress) dayProgress(add(panel,new St.BoxLayout({vertical:true,style_class:'lp-facts'})),ctx,route);
    if (activity && ctx.sources.length) {
        add(panel,label('Activity','lp-heading lp-side-heading'));
        const group=add(panel,new St.BoxLayout({vertical:true,style_class:'lp-facts'}));
        for (const a of ctx.sources) fact(group,a.name,a.value,open('heatmaps',a.id),a.tint);
    }
    if (agenda && ctx.next.length) {
        add(panel,label(ctx.past?'Schedule':'Up next','lp-heading lp-side-heading'));
        const group=add(panel,new St.BoxLayout({vertical:true,style_class:'lp-facts'}));
        for (const event of ctx.next)
            fact(group,event.title,event.startTime,()=>route('event',day,event),event.calColor);
    }
}

module.exports={minutes,timedIntervals,plannedMinutes,duration,dot,fact,dayProgress,daySummary,shift,monday,dayLabel,add,label,control,detailAction,tooltip,inspector,sidebarWidth,scroll,feedback,checkbox,title,timer,quickAdd,monthGrid};
