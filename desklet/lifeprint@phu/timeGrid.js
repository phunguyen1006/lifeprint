'use strict';

// Local blocks are editable. Synced entries only constrain the suggested times.
const {St,Clutter}=imports.gi;
const UI=require('./workspace');
const Schedule=require('./schedule');
const {add,minutes,timedIntervals,duration,label}=UI;

function overdueGroups(items) {
    const groups = new Map();
    for (const task of items) {
        const key = JSON.stringify([task.projectId, task.title.trim().toLocaleLowerCase()]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(task);
    }
    return [...groups].map(([key,tasks]) => ({key,tasks}));
}

const fit=(v,min,max)=>Math.min(max,Math.max(min,v));
const snap=v=>Math.round(v/15)*15;
const pad=n=>String(n).padStart(2,'0');
const time=m=>pad(Math.floor(m/60))+':'+pad(m%60);
const key=b=>b.kind+':'+b.target;

function gaps(events,start=420,end=1380) {
    const free=[];
    for (const [a,b] of timedIntervals(events)) {
        if (a>=end) break;
        if (a>start) free.push([start,a]);
        start=Math.max(start,b);
    }
    if (start<end) free.push([start,end]);
    return free.filter(([a,b])=>b-a>=15);
}
function conflicts(events,block) {
    const at=minutes(block.at);
    if (at==null) return [];
    return timedIntervals(events,block.id).filter(([a,b])=>at<b && at+Number(block.minutes)>a).map(r=>r[2]);
}
function adjust(block,minute,resize) {
    const start=minutes(block.at), n=Number(block.minutes);
    return resize?{...block,minutes:fit(snap(minute)-start,1,1440-start)}:
        {...block,at:time(fit(snap(minute),0,1440-n))};
}

function render(p,{box,action,heading,text}) {
    const {day,today,context,ui,theme,now,width,height}=p.o;
    const events=context.events,summary=context.summary;
    const free=gaps(events,day===today?Math.max(420,Math.ceil(now/15)*15):420);
    const ordered=p.items.slice().sort((a,b)=>String(a.dueDay||'z').localeCompare(b.dueDay||'z'));
    const lookup=id=>ordered.find(t=>t.kind+':'+t.id===id);
    const draft=(t,at=free[0]?.[0]??420)=>({
        kind:t.kind,target:t.id,title:t.title,day,at:time(at),
        minutes:Math.min(1440-at,fit(Math.round((t.timeEstimate||1800000)/60000),1,1440))
    });
    if (p.picked && lookup(p.picked) && !p.edit) p.edit=draft(lookup(p.picked));
    p.picked=null;
    const span=fit(Math.floor(height/ui/76),4,12)*60;
    const offset=at=>fit(Math.floor(at/60)*60-60,0,1440-span);
    if (p.gridOffset==null) p.gridOffset=offset(minutes(p.edit?.at)??(day===today?now:480));
    p.gridOffset=fit(p.gridOffset,0,1440-span);
    const top=add(p.actor,box());
    add(top,label(summary.planned+' planned   ·   '+duration(summary.focus)+' focus','lp-heading'),true);
    let grid=null;
    const scroll=n=>{p.gridOffset=fit(p.gridOffset+n*60,0,1440-span); grid?.queue_repaint();};
    action(top,'↑',()=>scroll(-2),false,'Two hours earlier');
    action(top,'↓',()=>scroll(2),false,'Two hours later');
    action(top,day===today?'Now':'Morning',()=>{p.gridOffset=offset(day===today?now:480);grid?.queue_repaint();});
    const line=add(p.actor,box(false,16),true);
    if (context.schedule.window && (day<context.schedule.window[0] || day>context.schedule.window[1])) {
        text(line,'Choose a day within the calendar window to plan time.');
        return;
    }
    const poolWidth=Math.round(fit(width*.21,184*ui,288*ui));
    const pool=p.wide || !p.edit?p.pane(line,poolWidth,'pool'):null;
    grid=add(line,new St.DrawingArea({reactive:true,can_focus:true,y_expand:true,x_expand:true,
        accessible_name:'Schedule. Select an item or use the start and duration fields.'}),true);
    const side=p.wide || p.edit?p.pane(line,p.sideWidth,'blocks','lp-cal-inspector'):pool;
    let rects=[],preview=null;
    const open=b=>{p.edit=b; p.menu=null; p.gridOffset=offset(minutes(b.at)); p.redraw();};
    const close=()=>{p.edit=null;p.menu=null;};
    const save=(b,confirmed=false)=>{
        if (minutes(b.at)==null || !/^\d+$/.test(String(b.minutes)) || !+b.minutes || minutes(b.at)+ +b.minutes>1440)
            return p.cb.notice('Use HH:MM and whole minutes ending by midnight.');
        if (!confirmed && conflicts(events,b).length) return open(b);
        p.cb.send({...b,minutes:+b.minutes,op:'block'},close);
    };
    const panes=Schedule.layoutDayTimedEvents(events);
    const ink=Schedule.parseHexRgb(theme.inkHex || (theme.light?'#16181c':'#eceef1'));
    const accent=Schedule.parseHexRgb(p.accent);
    const gutter=53*ui, edge=12*ui;
    const step=h=>(h-2*edge)/span;
    grid.connect('repaint',area=>{
        const cr=area.get_context(), [w,h]=area.get_surface_size();
        const pos=m=>edge+(m-p.gridOffset)*step(h);
        const rect=(x,y,a,b,c,alpha)=>{
            cr.setSourceRGBA(...c,alpha); cr.rectangle(x,y,a,b); cr.fill();
        };
        const title=(s,x,y,max,rgb,alpha=1)=>Schedule.drawPango(cr,s,x,y,Math.max(1,max),
            'Sans '+Math.round(12*ui)+'px',[...rgb,alpha]);
        for (let m=p.gridOffset;m<=p.gridOffset+span;m+=30) {
            const y=pos(m);
            rect(gutter,Math.round(y),w-gutter,1,ink,m%60?0.07:0.2);
            if (!(m%60)) title(time(m),0,y-8*ui,gutter-3,ink,.76);
        }
        rects=[];
        const paint=(ev,a,b,col,cols,ghost=false)=>{
            if (b<=p.gridOffset || a>=p.gridOffset+span) return;
            const cw=(w-gutter)/cols, x=gutter+cw*col;
            const y=Math.max(0,pos(a)+1), bottom=Math.min(h,pos(b)-1);
            const color=ghost?accent:Schedule.parseHexRgb(theme.strictMono||theme.binaryOnly?theme.inkHex:
                ev.habitColor||(ev.block?(ev.block.kind==='habit'?p.green:p.accent):ev.calColor));
            rect(x,y,cw-3,bottom-y,color,ghost?.42:ev.block?.19:.1);
            rect(x,y,3*ui,bottom-y,color,1);
            cr.save();cr.rectangle(x,y,cw-3,bottom-y);cr.clip();
            const name=ev.startTime+' – '+ev.endTime+'    '+ev.title.replace(/\s+/g,' ');
            title(name,x+9*ui,y+Math.max(0,Math.min(6*ui,(bottom-y-16*ui)/2)),cw-18*ui,ink);
            if (ev.block && cw>32*ui) rect(x+cw/2-12*ui,bottom-5*ui,24*ui,2*ui,color,.9);
            cr.restore();
            if (!ghost) rects.push({ev,x,y,bottom,right:x+cw-3});
        };
        for (const a of panes) paint(a.ev,a.startMin,a.endMin,a.col,a.cols);
        if (day===today && now>=p.gridOffset && now<=p.gridOffset+span) {
            const color=theme.binaryOnly||theme.strictMono?ink:theme.light?[.74,.18,.15]:[1,.42,.38];
            const y=pos(now);
            rect(gutter-7*ui,y-2*ui,7*ui,4*ui,color,1);
            let start=gutter;
            for (const r of rects.filter(r=>r.y<=y && y<=r.bottom).sort((a,b)=>a.x-b.x)) {
                if (r.x>start) rect(start,y-1,r.x-start,1.5*ui,color,.95);
                start=Math.max(start,r.right);
            }
            if (w>start) rect(start,y-1,w-start,1.5*ui,color,.95);
        }
        if (preview) {
            const a=minutes(preview.at), b=a+Number(preview.minutes);
            paint({title:preview.title,startTime:preview.at,endTime:time(b),block:preview},a,Math.max(b,a+22),0,1,true);
        }
        cr.$dispose();
    });
    grid.connect('key-press-event',(_,e)=>{
        const k=e.get_key_symbol();
        if (k!==Clutter.KEY_Up && k!==Clutter.KEY_Down) return Clutter.EVENT_PROPAGATE;
        scroll(k===Clutter.KEY_Up?-1:1);
        return Clutter.EVENT_STOP;
    });
    grid.connect('scroll-event',(_,e)=>{
        const dir=e.get_scroll_direction();
        scroll(dir===Clutter.ScrollDirection.SMOOTH?Math.sign(e.get_scroll_delta()[1]):dir===Clutter.ScrollDirection.UP?-1:1);
        return Clutter.EVENT_STOP;
    });
    const point=e=>{
        const [sx,sy]=e.get_coords(),[left,top]=grid.get_transformed_position(),[w,h]=grid.get_transformed_size();
        const x=sx-left,y=sy-top;
        return {x,y,inGrid:x>=gutter && x<w && y>=0 && y<h,
            at:p.gridOffset+(y-edge)/step(h),hit:rects.find(r=>r.x<=x && x<r.right && r.y<=y && y<r.bottom)};
    };
    function draggable(actor,item) {
        let gesture=null;
        const reset=()=>{
            if (!gesture) return;
            gesture.device.ungrab(); gesture=null;
            p.dragging=false; preview=null;
        };
        actor.connect('destroy',reset);
        actor.connect('button-press-event',(_,e)=>{
            if (e.get_button()!==1) return Clutter.EVENT_PROPAGATE;
            const pt=point(e), ev=pt.hit?.ev;
            const b=item?draft(item):ev?.block?{...ev.block,title:ev.title}:null;
            const device=e.get_device();
            p.cb.hover('');
            device.grab(actor);
            p.dragging=true;
            gesture={pt,b,device,resize:!item && ev?.block && pt.hit.bottom-pt.y<9*ui};
            return Clutter.EVENT_STOP;
        });
        actor.connect('motion-event',(_,e)=>{
            if (!gesture) return Clutter.EVENT_PROPAGATE;
            const m=point(e),{pt,b,resize}=gesture;
            if (Math.hypot(m.x-pt.x,m.y-pt.y)>4*ui) gesture.moved=true;
            if (!gesture.moved || !b) return Clutter.EVENT_STOP;
            const dest=item || resize?m.at:minutes(b.at)+m.at-pt.at;
            preview=m.inGrid?adjust(b,dest,resize):null;
            grid.queue_repaint();
            return Clutter.EVENT_STOP;
        });
        actor.connect('button-release-event',()=>{
            if (!gesture) return Clutter.EVENT_PROPAGATE;
            const {pt,b,moved}=gesture, drop=preview;
            reset(); p.cb.hover(''); grid.queue_repaint();
            if (moved) { if (drop) save(drop); }
            else if (b) open(b);
            else if (pt.hit) p.cb.event(day,pt.hit.ev);
            else if (pt.inGrid) {
                const at=fit(snap(pt.at),0,1425);
                if (p.edit) open({...p.edit,at:time(at)});
                else if (ordered.length) open(draft(ordered[0],at));
                else p.cb.notice('Create a task or habit first.');
            }
            return Clutter.EVENT_STOP;
        });
    }
    draggable(grid,null);
    if (pool) {
        heading(pool,'Tasks & habits');
        text(pool,'Drag to schedule or select to set a time.');
        const itemRow=(t,detail='')=>{
            const selected=p.edit && key(p.edit)===t.kind+':'+t.id;
            const r=add(pool,new St.BoxLayout({reactive:true,can_focus:true,track_hover:true,
                accessible_name:t.title,style_class:'lp-button lp-pl-item'+(selected?' lp-active':'')}));
            add(r,label('⠿','lp-muted'));
            const lines=add(r,box(true,2),true);
            const limit=Math.max(12,Math.floor((poolWidth/ui-60)/8));
            const title=Array.from(t.title.replace(/\s+/g,' '));
            let cut=title.length>limit?title.slice(0,limit+1).lastIndexOf(' '):title.length;
            if (cut<limit*.6) cut=Math.min(title.length,limit);
            add(lines,label(title.slice(0,cut).join(''),'lp-heading'));
            if (cut<title.length) add(lines,label(title.slice(cut).join('').trimStart()));
            if (detail) add(lines,label(detail,'lp-muted'));
            UI.tooltip(r,t.title+(detail?' · '+detail:''),p.cb.hover);
            draggable(r,t);
            r.connect('key-press-event',(_,e)=>{
                if (![Clutter.KEY_Return,Clutter.KEY_space].includes(e.get_key_symbol())) return Clutter.EVENT_PROPAGATE;
                open(draft(t)); return Clutter.EVENT_STOP;
            });
        };
        for (const group of overdueGroups(ordered.filter(t=>t.kind==='task'))) {
            const first=group.tasks[0], repeated=group.tasks.length>1;
            if (repeated) {
                const expanded=p.expanded.has(group.key);
                const b=add(pool,UI.detailAction((expanded?'▾  ':'▸  ')+group.tasks.length+' × '+first.title,first.title,()=>{
                    if (expanded) p.expanded.delete(group.key);
                    else p.expanded.add(group.key);
                    p.redraw();
                }));
                UI.tooltip(b,first.title,p.cb.hover);
                if (!expanded) continue;
            }
            group.tasks.forEach((t,i)=>itemRow(t,repeated?(t.dueDay||'Undated')+' · '+(i+1):''));
        }
        heading(pool,'Habits');
        for (const h of p.habits) itemRow(h);
        if (!ordered.length) text(pool,'No available tasks or habits.');
    }
    if (p.edit) {
        const b=p.edit;
        heading(side,b.id?'Edit block':'New block');
        if (!b.id) p.pick(side,'Item',ordered.map(t=>[t.kind+':'+t.id,t.title]),key(b),k=>{
            const t=lookup(k);
            Object.assign(b,{kind:t.kind,target:t.id,title:t.title});
        });
        text(side,b.title,'lp-heading');
        const fields=add(side,box());
        const update=()=>{
            const matches=conflicts(events,b);
            warn.set_text(matches.length?'Overlaps '+matches.map(e=>e.title).join(', ')+'.':'');
            warn.visible=matches.length>0;
            commit.get_child().set_text(matches.length?'Save anyway':b.id?'Save changes':'Add block');
        };
        p.input(add(fields,box(true,4),true),'Starts',b,'at','HH:MM',update);
        p.input(add(fields,box(true,4),true),'Minutes',b,'minutes','30',update);
        const warn=text(side,'','lp-item-overdue');
        const controls=add(side,box());
        const commit=action(controls,'Add block',()=>save(b,true),true);
        action(controls,'Cancel',()=>{close();p.redraw();});
        update();
        if (b.id) {
            const remove=action(side,'Remove block',()=>{
                if (remove.confirming) p.cb.send({op:'unblock',id:b.id,rev:b.rev},close);
                else {remove.confirming=true;remove.get_child().set_text('Confirm removal');}
            });
            action(side,'Focus',()=>p.cb.open('focus',b.kind,b.target));
        }
    } else {
        heading(side,'Open time');
        text(side,'07:00 – 23:00 · Visible calendars');
        if (!free.length) text(side,'No open time left.');
        for (const [a,b] of free) UI.fact(side,time(a)+' – '+time(b),duration(b-a),()=>{
            if (ordered.length) open({...draft(ordered[0],a),minutes:Math.min(b-a,30)});
            else p.cb.notice('Create a task or habit first.');
        });
        heading(side,'Planned / recorded');
        const totals=new Map();
        for (const e of events.filter(e=>e.block)) {
            const b=e.block,k=key(b);
            if (!totals.has(k)) totals.set(k,{...b,minutes:0,title:e.title});
            totals.get(k).minutes+=b.minutes;
        }
        if (!totals.size) text(side,'Schedule an item to compare time.');
        for (const b of totals.values()) {
            const t=lookup(key(b));
            const actual=b.kind==='task'?p.data.actuals[b.target]?.[day]:
                t?.type==='StopWatch' && t.days[day]!=null?t.days[day]/60000:null;
            UI.fact(side,b.title,duration(b.minutes)+' / '+(actual==null?'—':duration(actual)),b.kind==='habit'?()=>p.cb.inspectHabit(b.target,day):null);
        }
        text(side,'Drag a block to move it. Drag its bottom edge to resize.');
        if (events.length) heading(side,'Agenda');
        for (const e of events) UI.fact(side,e.title,e.allDay?'All day':e.startTime,()=>e.block?open({...e.block}):p.cb.event(day,e));
    }
}
module.exports={overdueGroups,render,gaps,conflicts,adjust};
