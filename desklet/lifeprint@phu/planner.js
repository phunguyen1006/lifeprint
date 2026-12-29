'use strict';

// Native planning surfaces share the desklet's date, snapshot, controls and focus owner.
const {St, Clutter, Pango} = imports.gi;
const UI = require('./workspace');
const Habits = require('./habits');
const Grid = require('./timeGrid');
const Tasks = require('./tasks');
const {add, label, control, duration} = UI;
const MODES = {overview:'Overview',focus:'Focus',goals:'Goals',insights:'Insights'};
const PERIODS = {week:'Week',month:'Month',quarter:'Quarter',year:'Year'};
const CENTER = Clutter.ActorAlign.CENTER;
const pad = n=>String(n).padStart(2,'0');
const num = n=>n==null?'—':String(Math.round(n*100)/100);
const fmt = v=>v==null?'—':duration(v);
const key = item=>item.kind+':'+item.id;
const copy = value=>JSON.parse(JSON.stringify(value));
const box = (vertical=false,gap=8)=>new St.BoxLayout({vertical,style:'spacing:'+gap+'px;'});
const row = (parent,cls='lp-task-row')=>add(parent,new St.BoxLayout({style_class:cls}));
const heading = (parent,text)=>add(parent,label(text,'lp-heading lp-pl-heading'));
const text = (parent,value,cls='lp-muted')=>{
    const l=add(parent,label(value,cls));
    l.clutter_text.line_wrap=true;
    l.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
    l.clutter_text.ellipsize=Pango.EllipsizeMode.NONE;
    return l;
};
function colored(theme,light,dark) {
    return theme.binaryOnly || theme.strictMono ? theme.inkHex : theme.light?light:dark;
}
function meter(parent,fraction,color,ui,height=5) {
    const a=add(parent,new St.DrawingArea({height:Math.round(height*ui),x_expand:true}));
    a.value=fraction;
    a.connect('repaint',area=>{
        const cr=area.get_context(), [w,h]=area.get_surface_size();
        const rgb=color.match(/[0-9a-f]{2}/gi).map(n=>parseInt(n,16)/255);
        for (const [v,alpha] of [[1,0.17],[Math.min(1,Math.max(0,area.value||0)),1]]) {
            if (v<=0) continue;
            cr.setSourceRGBA(...rgb,alpha);
            cr.rectangle(0,0,w*v,h);
            cr.fill();
        }
        cr.$dispose();
    });
    return a;
}
function action(parent,title,run,primary=false,name=title) {
    return add(parent,control(title,name,run,'lp-button lp-task-due-chip'+(primary?' lp-active lp-pl-primary':'')));
}
function clockSeconds(clock,stamp=Date.now()/1000) {
    const limit=clock[clock.phase]*60;
    const elapsed=clock.elapsed+(clock.paused?0:Math.max(0,stamp-clock.started));
    return Math.max(0,limit?Math.ceil(limit-elapsed):Math.floor(elapsed));
}
function clockText(clock,mini=false,stamp=Date.now()/1000) {
    if (clock.phase==='ready') return 'Ready';
    const seconds=clockSeconds(clock,stamp);
    return (mini?(clock.paused?'Paused · ':clock.phase==='rest'?'Break · ':'Focus · '):'')+
        pad(Math.floor(seconds/60))+':'+pad(seconds%60);
}

class FocusFace {
    constructor(c,width,height,ui,theme,snap,send,mini,animations) {
        const rest=c.phase==='rest',ready=c.phase==='ready';
        const accent=rest?colored(theme,'#266749','#89C5A2'):colored(theme,'#315F91','#90B9E5');
        const size=Math.floor(Math.max(42,Math.min(180,width/ui/4.4,height/ui*0.235)));
        const face=this.actor=box(true,Math.max(6,Math.min(16,Math.floor(height/ui/45))));
        face.set_width(Math.min(Math.round(width*0.84),Math.round(Math.max(450,size*4.2)*ui)));
        const center=(s,cls,css)=>{
            const l=add(face,label(s,cls));
            l.clutter_text.set_line_alignment(Pango.Alignment.CENTER);
            l.x_align=CENTER;
            if (css) l.set_style(css);
            return l;
        };
        center(c.title,'lp-heading','font-size:'+Math.min(24,Math.max(14,Math.round(size/8)))+'px;');
        center((ready?'Ready for the next round':rest?'Break':c.work?'Focus':'Stopwatch')+
            '   ·   Round '+c.round+(c.paused && !ready?'   ·   Paused':'')+(c.remote?'   ·   Super Productivity':''),
            'lp-muted');
        this.clock=center(clockText(c),'lp-pl-digits','font-size:'+(ready?Math.round(size*0.68):size)+
            'px;'+(rest?'color:'+accent+';':''));
        if (c[c.phase]) this.bar=meter(face,0,accent,ui,4);
        const controls=add(face,box(false,10));
        controls.x_align=CENTER;
        controls.set_style('spacing:10px; padding-top:12px;');
        const primary=ready?'Next round':c.paused?'Resume':'Pause';
        action(controls,primary,()=>send(ready?'next':c.paused?'resume':'pause'),true);
        if (rest) action(controls,'Skip break',()=>send('skip'));
        action(controls,'Stop',()=>send('stop'));
        action(controls,'Mini',mini);
        const n=snap.planner?.sessions||0;
        center('Today   '+duration(snap.tasks.workMinutes?.[snap.today]||0)+'   ·   '+n+
            (n===1?' session':' sessions'),'lp-muted','padding-top:6px;');
        this.controls=controls;
        this.dim=animations && !ready && !c.paused;
        this.wake();
        this.tick(c);
        UI.feedback(face,animations);
    }
    wake() {
        this.lastMotion=Date.now();
        this.controls.opacity=255;
    }
    tick(c) {
        if (this.dim && Date.now()-this.lastMotion>4000 &&
            !this.controls.get_children().some(b=>b.hover || b.has_key_focus())) this.controls.opacity=165;
        const digits=clockText(c);
        if (digits!==this.clock.get_text()) this.clock.set_text(digits);
        if (this.bar) {
            this.bar.value=1-clockSeconds(c)/(c[c.phase]*60);
            this.bar.queue_repaint();
        }
    }
}

class DesktopPlanner {
    constructor(cb) {
        this.cb=cb;
        this.actor=box(true,10);
        this.actor.set_style_class_name('lp-planner');
        this.resetSource();
    }
    // A mode change invalidates every page, including drafts and the hidden
    // Today controls that normally survive a tab switch or snapshot refresh.
    resetSource() {
        this.actor.hide();
        this.actor.destroy_all_children();
        this.o=this.data=this.overviewKey=null;
        this.items=[];
        this.tasks=[];
        this.habits=[];
        this.edit=this.picked=this.gridOffset=this.menu=null;
        this.focusSetup=this.ruleId=this.goalId=this.dailyLog=null;
        this.dragging=false;
        this.positions={};
        this.drafts=Object.create(null);
        this.expanded=new Set();
    }
    hide() {
        if (!this.actor.visible) return;
        this.actor.hide();
        if (this.o?.page!=='overview') this.actor.destroy_all_children();
        this.menu=null;
    }
    open(page,kind,id,block) {
        this.menu=null;
        if (page==='plan') {
            this.edit=block?copy(block):null;
            this.picked=id?kind+':'+id:null;
            this.gridOffset=null;
        }
        if (page==='focus' && id) this.focusSetup={target:kind+':'+id,work:'25',rest:'5'};
        if (page==='rules') this.ruleId=id || null;
        if (page==='goals') this.goalId=id || null;
    }
    cancel() {
        if (this.menu) this.menu=null;
        else if (this.o.page==='plan' && this.edit) this.edit=null;
        else if (this.o.page==='rules' && this.ruleId) this.ruleId=null;
        else if (this.o.page==='goals' && this.goalId) this.goalId=null;
        else return false;
        this.redraw();
        return true;
    }
    redraw() { this.update(this.o); }
    update(options) {
        if (this.o && !!this.o.demo!==!!options.demo) this.resetSource();
        const {page,day,ui,width,height,theme,tasks,context}=options;
        const same=this.o?.page===page && this.o.day===day && this.actor.visible;
        if (!same) {
            this.menu=null;
            this.gridOffset=null;
            if (page==='plan' && this.edit && this.edit.day!==day) this.edit=null;
        }
        this.cb.hover('');
        this.o=options;
        this.sideWidth=UI.sidebarWidth(width,ui);
        this.wide=width>=815*ui;
        this.accent=colored(theme,'#315F91','#90B9E5');
        this.green=colored(theme,'#266749','#89C5A2');
        this.data=options.data||{goals:[],insights:[],metrics:{},daily:{},logs:{},actuals:{}};
        // Keep controls and scroll positions on return and between event boundaries.
        const visibleTasks=tasks.items.filter(t=>!t.id.startsWith('pending:') && (page!=='overview' ||
            t.id===tasks.currentTaskId || (!t.parentId && (t.isDone?t.doneDay===day:t.dueDay && t.dueDay<=day))));
        const habits=page==='overview'?context.habits.filter(h=>Habits.due(h,day)):context.habits;
        const overviewKey=page==='overview' ? JSON.stringify([
            day,width,height,ui,theme.id,options.collapsed,options.demo,[...this.expanded],
            tasks.focus,tasks.currentTaskId,context.summary.title,context.summary.focus,
            context.summary.sources,this.data.goals,this.data.daily.super_productivity,
            visibleTasks,habits,
            context.events.map(e=>[e,!e.allDay && UI.minutes(e.startTime)<=options.now,
                !e.allDay && UI.minutes(e.endTime)<=options.now])
        ]) : null;
        if (overviewKey && overviewKey===this.overviewKey) {
            this.actor.show();
            return;
        }
        this.tasks=visibleTasks.map(t=>({...t,kind:'task'}));
        this.habits=habits.map(h=>({...h,kind:'habit'}));
        this.items=[...this.tasks.filter(t=>!t.isDone),...this.habits];
        this.overviewKey=overviewKey;
        this.actor.hide();
        this.actor.destroy_all_children();
        this.actor.set_width(width);
        this.actor.set_height(height);
        if (!options.data && !['overview','plan','focus'].includes(page)) {
            text(this.actor,options.demo?'Turn off Demo to use your local goals, rules and observations.':'Waiting for planner data…');
        } else if (page==='plan') Grid.render(this,{box,action,heading,text});
        else if (page==='overview') this.overview();
        else if (page==='focus') this.focus();
        else this[page]();
        this.actor.show();
    }
    // Keep forms in the desklet. Preserve typed text and scroll positions across sync.
    pane(parent,width,slot,style='') {
        const list=box(true,8);
        if (style) list.set_style_class_name(style);
        const view=UI.scroll(list);
        if (width) {view.x_expand=false; view.set_width(width);}
        add(parent,view,!width);
        const id=this.o.page+':'+slot;
        const adj=view.vscroll.adjustment;
        const restore=this.positions[id]||0;
        let initial=true;
        view.connect('notify::allocation',()=>{
            if (initial && adj.upper>0) {
                initial=false;
                adj.value=Math.min(restore,Math.max(0,adj.upper-adj.page_size));
            }
        });
        adj.connect('notify::value',()=>{ if (!initial) this.positions[id]=adj.value; });
        return list;
    }
    split(side=true,editor=false) {
        const line=add(this.actor,box(false,18),true);
        const main=this.pane(line,0,'main');
        if (!side) return [main,null];
        if (!this.wide) {
            if (editor) return [null,main];
            return [main,main];
        }
        return [main,this.pane(line,this.sideWidth,'detail','lp-cal-inspector')];
    }
    input(parent,name,object,prop,placeholder='',onChange=null) {
        if (name) add(parent,label(name,'lp-muted'));
        const e=add(parent,new St.Entry({hint_text:placeholder,accessible_name:name||placeholder,
            can_focus:true,x_expand:true,style_class:'lp-task-entry lp-pl-entry'}));
        e.set_text(String(object[prop]??''));
        const t=e.clutter_text;
        t.connect('text-changed',()=>{object[prop]=e.get_text(); onChange?.();});
        t.connect('key-focus-in',()=>this.cb.focus(t));
        t.connect('key-focus-out',()=>this.cb.focus(null));
        t.connect('activate',()=>this.cb.focus(null));
        return e;
    }
    pick(parent,name,options,current,choose,id=name) {
        add(parent,label(name,'lp-muted'));
        const selected=options.find(([k])=>k===current);
        const trigger=add(parent,control((selected?.[1]||'Choose…')+'   ▾',name,()=>{
            this.menu=this.menu===id?null:id;
            this.redraw();
        },'lp-button lp-task-due-chip lp-pl-select'));
        trigger.get_child().x_align=Clutter.ActorAlign.START;
        UI.tooltip(trigger,selected?.[1]||name,this.cb.hover);
        if (this.menu!==id) return;
        const list=box(true,3);
        const choices=add(parent,UI.scroll(list));
        choices.set_height(Math.round(Math.min(190,Math.max(46,options.length*32))*this.o.ui));
        if (!options.length) text(list,'No matching items. Sync this source first.');
        for(const [k,title] of options) {
            const b=add(list,UI.detailAction((k===current?'✓  ':'')+title,title,()=>{
                this.menu=null;
                choose(k);
                this.redraw();
            }));
            UI.tooltip(b,title,this.cb.hover);
        }
    }
    bar(parent,name,value,amount,total,tint) {
        const part=add(parent,box(true,7),true);
        const pair=add(part,box());
        add(pair,label(name,'lp-heading'),true);
        add(pair,label(value,'lp-muted'));
        meter(part,total?amount/total:0,tint,this.o.ui);
        return part;
    }
    itemRow(parent,t) {
        const {today,theme}=this.o,habit=t.kind==='habit';
        const done=habit?Habits.done(t,today):t.isDone;
        const line=row(parent);
        const inspect=()=>this.cb.inspect(t.kind,t.id,today);
        if (!habit) add(line,UI.checkbox(done,(done?'Reopen ':'Complete ')+t.title,theme,
            ()=>this.cb.send({op:done?'reopen':'done',id:t.id})));
        else if (t.auto || t.type!=='ClickCounter' || t.linked?.[today]>=t.streakMinValue) {
            if (done) add(line,UI.checkbox(true,'Completed '+t.title,theme,null));
            else add(line,control(t.auto?'↻':'◷','Inspect '+t.title,inspect,'lp-button lp-quiet-action'));
        } else if (!done && t.streakMinValue>1)
            action(line,'+',()=>this.cb.send({op:'increment',id:t.id}),false,'Add one to '+t.title);
        else add(line,UI.checkbox(done,'Check '+t.title,theme,()=>this.cb.send({op:'check',id:t.id})));
        if (habit) add(line,UI.dot(t.tint));
        const title=add(line,UI.title(t.title,done,inspect),true);
        UI.tooltip(title,t.title,this.cb.hover);
        const info=habit?(t.auto && t.days[today]==null?'No data':
            Habits.formatHabitValue(t.type,t.days[today]||0,t.streakMinValue)+' / '+
            Habits.formatHabitValue(t.type,t.streakMinValue,t.streakMinValue)):
            (!done && t.dueDay<today?'Overdue · '+t.dueDay:t.timeEstimate?duration(t.timeEstimate/60000):'');
        if (info) add(line,label(info,info.startsWith('Overdue')?'lp-task-overdue':'lp-muted'));
        if (!done) {
            const start=add(line,UI.timer(false,()=>this.cb.open('focus',t.kind,t.id)));
            UI.tooltip(start,'Focus on '+t.title,this.cb.hover);
            action(line,'Plan',()=>this.cb.open('plan',t.kind,t.id),false,'Schedule '+t.title);
        }
    }
    overview() {
        const {context,today,tasks,now,collapsed}=this.o;
        const top=add(this.actor,box());
        add(top,label(context.summary.title,'lp-pl-today'),true);
        action(top,tasks.focus?'Return to focus':'Start focus',()=>{this.focusSetup=null;this.cb.open('focus');},true);
        const work=this.tasks.filter(t=>!t.parentId && (t.isDone?t.doneDay===today:t.dueDay && t.dueDay<=today))
            .sort((a,b)=>Number(a.isDone)-Number(b.isDone)||String(a.dueDay).localeCompare(String(b.dueDay)));
        const routines=this.habits.sort((a,b)=>Number(Habits.done(a,today))-Number(Habits.done(b,today)));
        const completed=work.filter(t=>t.isDone).length;
        const met=routines.filter(h=>Habits.done(h,today)).length;
        const total=context.summary.focus, target=this.data.daily.super_productivity;
        const strip=add(this.actor,new St.BoxLayout({style_class:'lp-pl-strip'}));
        this.bar(strip,'Tasks',completed+' / '+work.length,completed,work.length,this.accent);
        this.bar(strip,'Habits',met+' / '+routines.length,met,routines.length,this.green);
        this.bar(strip,target?.direction==='max'?'Focus limit':'Focus',fmt(total)+(target?' / '+fmt(target.target):''),
            total,target?.target,colored(this.o.theme,'#775297','#B8A1E0'));
        const [main,side]=this.split(!collapsed);
        for(const [name,items,tab] of [['Tasks',work,'tasks'],['Habits',routines,'habits']]) {
            const r=add(main,box());
            add(r,label(name,'lp-heading lp-pl-heading'),true);
            action(r,'View all',()=>this.cb.workspace(tab,today));
            if (!items.length) text(main,'Nothing due today.');
            if (tab==='tasks') {
                const overdue=items.filter(t=>!t.isDone && t.dueDay<today);
                for (const group of Tasks.overdueGroups(overdue)) {
                    if (group.tasks.length===1) {this.itemRow(main,group.tasks[0]);continue;}
                    const k='today:'+group.key, expanded=this.expanded.has(k);
                    add(main,UI.detailAction((expanded?'▾  ':'▸  ')+group.tasks.length+' overdue · '+group.tasks[0].title,
                        'Toggle overdue tasks',()=>{if (expanded) this.expanded.delete(k); else this.expanded.add(k); this.redraw();}));
                    if (expanded) for (const t of group.tasks) this.itemRow(main,t);
                }
                for (const t of items) if (t.isDone || t.dueDay>=today) this.itemRow(main,t);
            } else for(const item of items) this.itemRow(main,item);
        }
        if (!side) return;
        const active=tasks.focus||this.tasks.find(t=>t.id===tasks.currentTaskId);
        if (active) {
            heading(side,'Now');
            UI.fact(side,active.title,tasks.focus?'Focus':'Tracking',()=>this.cb.open('focus','task',active.id));
        }
        heading(side,'Up next');
        const events=context.events.filter(e=>!e.completed && (e.allDay || UI.minutes(e.endTime)>now));
        if (!events.length) text(side,'No more events today.');
        for(const e of events) UI.fact(side,e.title,e.allDay?'All day':UI.minutes(e.startTime)<=now?'Now':e.startTime,
            ()=>this.cb.event(today,e),e.calColor);
        action(side,'Plan time',()=>this.cb.open('plan'));
        heading(side,'Goals');
        for(const g of this.data.goals) UI.fact(side,g.title,num(g.value)+' / '+g.target,()=>this.cb.open('goals','',g.id));
        if (!this.data.goals.length) action(side,'Set a goal',()=>this.cb.open('goals'));
        if (context.summary.sources.length) heading(side,'Activity');
        for(const a of context.summary.sources) UI.fact(side,a.name,a.value,()=>this.cb.workspace('heatmaps',today,a.id),a.tint);
    }
    focus() {
        const {tasks,ui,width}=this.o;
        if (tasks.focus) {action(this.actor,'Return to focus',()=>this.cb.open('focus'));return;}
        const f=this.focusSetup ||= {work:'25',rest:'5',target:''};
        const line=add(this.actor,box(),true);
        const w=Math.min(width-14*ui,500*ui);
        add(line,new St.Widget(),true);
        const form=this.pane(line,w,'setup');
        add(line,new St.Widget(),true);
        add(form,label('Focus session','lp-pl-title'));
        this.pick(form,'Focus on',[['','Open focus'],...this.items.map(t=>[key(t),(t.kind==='habit'?'Habit':'Task')+' · '+t.title])],
            f.target,k=>{f.target=k;delete f.remote;f.credit=false;});
        const presets=add(form,box());
        const choices=[[25,5,'25 / 5'],[50,10,'50 / 10'],[0,5,'Stopwatch']];
        const buttons=choices.map(([work,rest,name])=>action(presets,name,()=>{
            f.work=String(work); f.rest=String(rest); this.redraw();
        }));
        const inputs=add(form,new St.BoxLayout({style:'spacing:12px;'}));
        const sync=()=>buttons.forEach((b,i)=>{
            const [work,rest]=choices[i];
            if (Number(f.work)===work && (!work||Number(f.rest)===rest)) b.add_style_class_name('lp-active');
            else b.remove_style_class_name('lp-active');
        });
        this.input(add(inputs,box(true,4),true),'Work · min',f,'work','25',sync);
        this.input(add(inputs,box(true,4),true),'Break · min',f,'rest','5',sync);
        sync();
        text(form,'Use 0 for a stopwatch. Timed rounds start a break automatically.');
        const item=this.items.find(t=>key(t)===f.target);
        const remote=item?.kind==='task' && tasks.apiConnected;
        const counter=item?.kind==='habit' && !item.auto && item.type==='ClickCounter';
        if (remote || counter) {
            const prop=remote?'remote':'credit';
            if (f[prop]==null) f[prop]=!!remote;
            const toggle=add(form,box());
            const title=remote?'Track in Super Productivity':'Count each full timed round as one check-in';
            add(toggle,UI.checkbox(f[prop],title,this.o.theme,()=>{f[prop]=!f[prop];this.redraw();}));
            text(toggle,title,'');
        }
        if (item?.type==='StopWatch') text(form,'Elapsed time counts toward this habit.');
        else if (item?.auto) text(form,'Automatic check-ins follow the habit rule.');
        else if (!remote || !f.remote) text(form,'Time is recorded locally in Lifeprint.');
        action(form,'Start session',()=>{
            if (f.target && !item) return this.cb.notice('Choose an available task or habit.');
            if (!/^\d+$/.test(f.work) || (+f.work && !/^\d+$/.test(f.rest))) return this.cb.notice('Use whole minutes.');
            this.cb.send({op:'start',kind:item?.kind||'free',target:item?.id||'',work:+f.work,rest:+f.work?+f.rest:5,
                remote:!!(remote && f.remote),credit:!!(counter && f.credit)},()=>{this.focusSetup=null;});
        },true);
    }

    metricForm(parent,c,index=null) {
        const rule=index!=null;
        const options=Object.entries(this.data.metrics).filter(([k])=>!rule || k!=='habit');
        this.pick(parent,'Measurement',options.map(([k,v])=>[k,v[0]]),c.metric,k=>{
            if (c.metric!==k) Object.assign(c,{metric:k,query:''});
        },'metric'+index);
        const ids=list=>(list||[]).map(t=>[t.id,t.title]);
        const filters={project:ids(this.o.tasks.projects),habit:ids(this.habits),repeat:Object.entries(this.data.repeat)};
        if (filters[c.metric]) this.pick(parent,'Filter',filters[c.metric],c.query,k=>c.query=k,'filter'+index);
        const hints={deck:'Deck name',site:'example.org',app:'App name',tag:'Tag name',book:'Book title',title:'Task title'};
        if (hints[c.metric]) {
            this.input(parent,'Filter',c,'query',hints[c.metric]);
            const known=c.metric==='deck'?this.data.decks.map(d=>[d,d]):c.metric==='tag'?Object.entries(this.data.tags):[];
            if (known.length) this.pick(parent,'From source',known,c.query,k=>c.query=k,'source'+index);
        }
        this.input(parent,'Target · '+this.data.metrics[c.metric][1],c,'target','Whole number');
    }
    valid(c) {
        if (!/^\d+$/.test(String(c.target)) || +c.target<1 || +c.target>10000000) {
            this.cb.notice('Enter a positive whole target up to 10,000,000.');
            return false;
        }
        if (['project','habit','repeat','deck','site','app','tag','book','title'].includes(c.metric) && !c.query?.trim()) {
            this.cb.notice('Select or enter a filter.');
            return false;
        }
        return true;
    }
    description(c) {
        const [label,unit]=this.data.metrics[c.metric];
        const q=c.query;
        const name=({project:this.o.tasks.projects?.find(t=>t.id===q)?.title,
            habit:this.habits.find(t=>t.id===q)?.title,tag:this.data.tags[q],repeat:this.data.repeat[q]})[c.metric]||q;
        return label+(name?' · '+name:'')+' ≥ '+c.target+' '+unit;
    }
    rules() {
        const available=this.habits.filter(h=>h.type==='ClickCounter' && !Object.keys(h.tasks||{}).length);
        const active=available.filter(h=>h.rules);
        const h=available.find(h=>h.id===this.ruleId);
        const [main,editor]=this.split(!!h,true);
        const select=id=>{this.ruleId=id;this.menu=null;this.redraw();};
        if (main) {
            const top=add(main,box());
            add(top,label('Smart Habits','lp-pl-title'),true);
            if (available.length) action(top,'Add rule',()=>select((available.find(h=>!h.rules)||available[0]).id),true);
            text(main,'Automatic check-ins use recorded activity. Missing data stays unrecorded.');
            if (active.length) heading(main,'Active rules');
            for (const t of active) {
                const line=row(main);
                add(line,UI.dot(t.tint));
                add(line,UI.title(t.title,false,()=>select(t.id)),true);
                add(line,label(t.days[this.o.today]==null?'No data':Habits.done(t,this.o.today)?'Met today':'In progress','lp-muted'));
                action(line,'Edit',()=>select(t.id));
                text(main,t.rules.checks.map(c=>this.description(c)).join(t.rules.mode==='all'?'  and  ':'  or  '));
            }
            if (available.length>active.length) heading(main,'Available counters');
            for (const t of available.filter(t=>!t.rules)) {
                const line=row(main);
                add(line,UI.dot(t.tint));
                add(line,UI.title(t.title,false,()=>this.cb.inspect('habit',t.id,this.o.today)),true);
                action(line,'Set rule',()=>select(t.id));
            }
            if (!available.length) text(main,'Create an active counter without linked tasks in Habits to use rules.');
        }
        if (!h) return;
        const id='rule:'+h.id;
        const initial=()=>({metric:'readest',target:15,query:''});
        const draft=this.drafts[id] ||= copy(h.rules || {checks:[initial()],mode:'all'});
        heading(editor,h.rules?'Edit rule':'New rule');
        this.pick(editor,'Habit',available.map(t=>[t.id,t.title]),h.id,k=>this.ruleId=k);
        if (h.auto && !h.rules) text(editor,'This rule takes priority over the current automatic source.');
        this.pick(editor,'Check in when',[['all','All conditions match'],['any','Any condition matches']],
            draft.mode,k=>draft.mode=k);
        draft.checks.forEach((c,i)=>{
            const line=add(editor,box());
            add(line,label('Condition '+(i+1),'lp-heading'),true);
            if (draft.checks.length>1) action(line,'Remove',()=>{draft.checks.splice(i,1);this.redraw();});
            this.metricForm(editor,c,i);
        });
        if (draft.checks.length<8) action(editor,'+ Condition',()=>{draft.checks.push(initial());this.redraw();});
        const close=()=>{delete this.drafts[id];this.ruleId=null;this.menu=null;};
        const send=checks=>this.cb.send({op:'rule',id:h.id,mode:draft.mode,conditions:checks},close);
        const line=add(editor,box());
        action(line,'Save rule',()=>{if (draft.checks.every(c=>this.valid(c))) send(draft.checks);},true);
        action(line,'Cancel',()=>{close();this.redraw();});
        if (h.rules) action(editor,'Turn off rule',()=>send([]));
    }
    goalHistory(parent,g) {
        const values=g.values,peak=Math.max(1,...values.filter(v=>v!=null));
        const area=add(parent,new St.DrawingArea({height:Math.round(18*this.o.ui),x_expand:true,
            accessible_name:'Daily progress since '+g.start}));
        const tint=g.value>=g.target?this.green:this.accent;
        area.connect('repaint',a=>{
            const cr=a.get_context(),[w,h]=a.get_surface_size(), size=Math.min(23*this.o.ui,w/values.length);
            const rgb=tint.match(/[0-9a-f]{2}/gi).map(s=>parseInt(s,16)/255);
            values.forEach((v,i)=>{
                cr.rectangle(i*size+.5,.5,Math.max(1,size-Math.min(3,size*.2)),h-1);
                cr.setSourceRGBA(...rgb,v==null?.25:.18+.82*v/peak);
                if (v==null) {cr.setLineWidth(1); cr.stroke();}
                else cr.fill();
            });
            cr.$dispose();
        });
        area.reactive=true;
        area.connect('motion-event',(_,e)=>{
            const [x,y]=e.get_coords(),[left]=area.get_transformed_position();
            const i=Math.floor((x-left)/Math.min(23*this.o.ui,area.width/values.length));
            this.cb.hover(i<0 || i>=values.length?'':UI.shift(g.start,i)+' · '+
                (values[i]==null?'No recording':num(values[i])+' '+this.data.metrics[g.metric][1]),x,y,area);
            return Clutter.EVENT_PROPAGATE;
        });
        area.connect('leave-event',()=>{this.cb.hover('');return Clutter.EVENT_PROPAGATE;});
    }
    goals() {
        const goals=this.data.goals, g=goals.find(t=>t.id===this.goalId);
        const editing=g || this.goalId==='new';
        const [main,side]=this.split(true,!!editing);
        const select=id=>{this.goalId=id;this.menu=null;this.redraw();};
        if (main) {
            const top=add(main,box());
            add(top,label('Goals','lp-pl-title'),true);
            action(top,'Add goal',()=>select('new'),true);
            if (!goals.length) text(main,'Choose a measurement and a weekly, monthly, quarterly or annual target.');
            for (const t of goals) {
                const section=add(main,box(true,9));
                const line=row(section);
                const unit=this.data.metrics[t.metric][1], observed=t.values.some(v=>v!=null);
                add(line,UI.title(t.title,false,()=>select(t.id)),true);
                add(line,label(PERIODS[t.period]+' · '+t.start+' – '+t.end,'lp-muted'));
                action(line,'Edit',()=>select(t.id));
                this.bar(section,this.data.metrics[t.metric][0],(observed?num(t.value):'—')+' / '+t.target+' '+unit,
                    t.value,t.target,t.value>=t.target?this.green:this.accent);
                this.goalHistory(section,t);
                const info=t.value>=t.target?'Target reached':!observed?'No recordings yet':t.metric==='rating'?
                    'Latest recorded rating':'Pace '+num(t.pace)+' / day   ·   Needed '+num(t.needed)+' / day'+
                    (t.eta?'   ·   Projected '+t.eta:'');
                text(section,info);
            }
        }
        if (editing) {
            const id='goal:'+this.goalId;
            const d=this.drafts[id] ||= g?{title:g.title,period:g.period,metric:g.metric,target:g.target,query:g.query}:
                {title:'',metric:'focus',target:120,period:'week',query:''};
            const close=()=>{delete this.drafts[id];this.goalId=null;this.menu=null;};
            heading(side,g?'Edit goal':'New goal');
            this.input(side,'Name',d,'title','Goal name');
            this.pick(side,'Period',Object.entries(PERIODS),d.period,k=>d.period=k);
            this.metricForm(side,d);
            const line=add(side,box());
            action(line,'Save goal',()=>{
                if (!d.title.trim()) return this.cb.notice('Enter a goal name.');
                if (this.valid(d)) this.cb.send({...d,op:'goal',id:g?.id},close);
            },true);
            action(line,'Cancel',()=>{close();this.redraw();});
            if (g) action(side,d.confirm?'Confirm removal':'Remove goal',()=>{
                if (d.confirm) this.cb.send({op:'remove',id:g.id},close);
                else {d.confirm=true;this.redraw();}
            });
            return;
        }
        heading(side,'Daily log');
        const d=this.dailyLog ||= {day:this.o.today,metric:'books'};
        const fill=()=>{d.value=this.data.logs[d.metric]?.[d.day]??'';};
        if (d.value==null) fill();
        this.pick(side,'Measurement',['books','puzzles','rating'].map(k=>[k,this.data.metrics[k][0]]),d.metric,
            k=>{d.metric=k;fill();});
        let entry;
        this.input(side,'Day',d,'day','YYYY-MM-DD',()=>{fill();entry.set_text(String(d.value));});
        entry=this.input(side,'Daily total',d,'value','0');
        action(side,'Save total',()=>{
            if (!/^\d+$/.test(String(d.value))) return this.cb.notice('Enter a whole number.');
            this.cb.send({op:'log',...d},()=>this.cb.notice('Daily total saved.'));
        },true);
        text(side,'Saving replaces the total for the selected day.');
    }
    insights() {
        const [main,side]=this.split(!this.o.collapsed);
        add(main,label('Insights','lp-pl-title'));
        if (!this.data.insights.length) text(main,'Observations will appear as you record more days of activity.');
        for (const [name,body] of this.data.insights) {
            const r=add(main,box());
            add(r,label(name,'lp-heading lp-pl-heading'),true);
            const g=this.data.goals.find(t=>t.title===name), h=this.habits.find(t=>t.title===name);
            if (g) action(r,'View goal',()=>this.cb.open('goals','',g.id));
            else if (h) action(r,'View habit',()=>this.cb.inspect('habit',h.id,this.o.today));
            else if (name==='Reading') action(r,'Heatmaps',()=>this.cb.workspace('heatmaps',this.o.today,'readest'));
            else if (name==='Focus') action(r,'Focus',()=>this.cb.open('focus'));
            else action(r,'Plan',()=>this.cb.open('plan'));
            text(main,body,'');
        }
        if (side) {
            heading(side,'Today');
            UI.fact(side,'Focus',fmt(this.o.context.summary.focus),()=>this.cb.open('focus'));
            UI.fact(side,'Tasks',this.o.context.summary.tasks,()=>this.cb.workspace('tasks',this.o.today));
            UI.fact(side,'Habits',this.o.context.summary.habits,()=>this.cb.workspace('habits',this.o.today));
            UI.fact(side,'Calendar',this.o.context.summary.planned,()=>this.cb.open('plan'));
        }
    }
}
module.exports={DesktopPlanner,FocusFace,clockText,MODES};
