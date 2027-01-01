'use strict';

const {St,Clutter} = imports.gi;
const UI = require('./workspace');
const Cal = require('./calendar');
const {drawPango} = require('./schedule');
const {amount,computerTime,hasHistory,sourceToday} = require('./summary');
const weekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const weekday = day => (new Date(day+'T00:00:00Z').getUTCDay()+6)%7;
const month = day => UI.dayLabel(day).slice(0,3);
const monthStart = day => day.slice(0,8)+'01';
const periodStart = (end,period) => period==='Year'?end.slice(0,4)+'-01-01':UI.shift(end,1-parseInt(period));
const dates = (start,end) => Cal.rangeDates({start,end});
const count = (n,unit) => amount(n)+' '+unit+(n===1?'':'s');

// A missing computer recording is unknown. A completed task or timed Anki
// session still counts when its primary quantity rounded down to zero.
function series(data,ids,today,snapshotToday,aggregate=false) {
    const entries=ids.filter(id=>hasHistory(id,data[id])).map(id=>({
        id,src:data[id],limit:sourceToday(id,data[id],today,snapshotToday)
    }));
    const cache=new Map();
    return day=>{
        if (cache.has(day)) return cache.get(day);
        const active=[];
        let recorded=false;
        for (const {id,src,limit} of entries) {
            if (day>limit) continue;
            if (id!=='activitywatch' || Object.hasOwn(src.days || {},day)) recorded=true;
            if (src.days?.[day]>0 || src.study_minutes?.[day]>0 || src.task_counts?.[day]>0) active.push(id);
        }
        const cell={day,active,value:!recorded?null:!aggregate && ids.length===1?(data[ids[0]].days?.[day] || 0):active.length};
        cache.set(day,cell);
        return cell;
    };
}

function metrics(cells,today) {
    let current=0,best=0,total=0,active=0,recorded=0,peak=null;
    const weekdays=Array(7).fill(0);
    for (const c of cells) {
        if (c.value!==null) recorded++;
        if (!c.active.length) {
            if (c.day!==today) current=0;
            continue;
        }
        active++;
        total+=c.value;
        weekdays[weekday(c.day)]++;
        best=Math.max(best,++current);
        if (!peak || c.value>peak.value) peak=c;
    }
    return {current,best,total,active,days:cells.length,recorded,peak,weekdays,
        consistency:recorded?amount(Math.round(1000*active/cells.length)/10)+'%':'—'};
}

function comparison(end,get) {
    const now=monthStart(end), last=UI.shift(now,-1), before=monthStart(last);
    const span=Math.min(+last.slice(8),+end.slice(8));
    const pair=[before,now].map(start=>dates(start,UI.shift(start,span-1)).map(get));
    const matched=pair[0].map((c,i)=>c.value!==null && pair[1][i].value!==null);
    return {months:[month(before),month(now)],span:matched.filter(Boolean).length,
        counts:pair.map(cells=>cells.filter((c,i)=>matched[i] && c.active.length).length)};
}

function box(parent,vertical=false,spacing=8) {
    const b=new St.BoxLayout({vertical,style:'spacing:'+spacing+'px;'});
    return parent?UI.add(parent,b):b;
}

function figures(parent,values,small=false) {
    const row=box(parent);
    for (const [key,value] of values) {
        const col=box(null,true,2);
        col.add_actor(UI.label(key,'lp-muted'));
        col.add_actor(UI.label(value,small?'lp-heading':'lp-activity-number'));
        UI.add(row,col,true);
    }
}

function headline(parent,m,end,today) {
    const n=value=>m.recorded?amount(value):'—';
    figures(parent,[['Active days',m.recorded?n(m.active)+' / '+m.days:'—'],
        [end===today?'Current streak':'End streak',n(m.current)],['Best streak',n(m.best)],['Consistency',m.consistency]]);
}

// Both charts use one drawing surface each. Pointer movement only changes
// the tooltip, never the model or the full grid of actors.
function chart(parent,cells,grid,height,opts,describe) {
    const {ui,font,theme,accent,hover,select}=opts;
    const palette=Cal.themeColors(theme,theme.light);
    const area=UI.add(parent,new St.DrawingArea({reactive:true,x_expand:true}));
    area.set_height(Math.round(height));
    const pad=grid?weekday(cells[0].day):0;
    const cols=grid?Math.ceil((cells.length+pad)/7):cells.length;
    const max=Math.max(1,...cells.map(c=>c.value || 0));
    let pick=()=>null;
    area.connect('repaint',a=>{
        const cr=a.get_context();
        try {
            const [w,h]=a.get_surface_size();
            const left=grid?Math.ceil(2.6*font*ui):0, label=Math.ceil(1.6*font*ui);
            const dx=(w-left)/cols,dy=(h-label)/(grid?7:1);
            if (dx<=0 || dy<=0) return;
            const gap=Math.max(1,Math.min(3*ui,Math.floor(dx/5)));
            const text=(str,x,y,width)=>drawPango(cr,str,x,y,width,'Sans '+Math.max(9,Math.round(font*ui*.9))+'px',palette.muted);
            if (grid) for (const i of [0,2,4]) text(weekdays[i],0,label+(i+.5)*dy-font*ui*.6,left);
            let lastLabel=-Infinity;
            cells.forEach((c,i)=>{
                const col=grid?Math.floor((i+pad)/7):i;
                const x=left+col*dx;
                if (grid && (c.day.endsWith('-01') || (!i && +c.day.slice(8)<12)) && x-lastLabel>font*ui*2.5 && w-x>=font*ui*2) {
                    text(month(c.day),x,0,w-x);
                    lastLabel=x;
                }
                const size=grid?dy-gap:Math.max(2*ui,dy*c.value/max);
                const y=grid?label+((i+pad)%7)*dy:dy-size;
                if (c.value===null) return;
                const rgb=c.active.length?accent:palette.ink;
                cr.setSourceRGBA(...rgb,c.active.length?(grid ? .24+.76*c.value/max : .86):.09);
                Cal.rounded(cr,Math.round(x),Math.round(y),Math.max(1,Math.round(dx)-gap),Math.max(1,Math.round(size)),
                    theme.binaryOnly?0:2*ui);
                cr.fill();
            });
            if (!grid) {
                text(UI.dayLabel(cells[0].day),0,dy+3*ui,w/2);
                drawPango(cr,UI.dayLabel(cells[cells.length-1].day),w/2,dy+3*ui,w/2,
                    'Sans '+Math.max(9,Math.round(font*ui*.9))+'px',palette.muted,{align:'right'});
            }
            pick=(x,y)=>{
                if (x<left || x>=w || y<(grid?label:0) || y>=(grid?h:dy)) return null;
                const col=Math.floor((x-left)/dx);
                return cells[grid?col*7+Math.floor((y-label)/dy)-pad:col];
            };
        } finally { cr.$dispose(); }
    });
    function hit(e) {
        const [x,y]=e.get_coords();
        const [ok,lx,ly]=area.transform_stage_point(x,y);
        return ok?pick(lx,ly):null;
    }
    area.connect('motion-event',(_,e)=>{
        const cell=hit(e);
        hover(cell?UI.dayLabel(cell.day)+'\n'+describe(cell):'',...e.get_coords(),area);
        return Clutter.EVENT_PROPAGATE;
    });
    area.connect('leave-event',()=>{hover('');return Clutter.EVENT_PROPAGATE;});
    area.connect('button-release-event',(_,e)=>{
        const cell=hit(e);
        if (cell && e.get_button()===1) select(cell.day,cell.active[0]);
        return Clutter.EVENT_STOP;
    });
}

function options(parent,values,current,run) {
    const bar=UI.add(parent,new St.BoxLayout({style_class:'lp-segmented',x_align:Clutter.ActorAlign.START}));
    for (const key of values)
        bar.add_actor(UI.control(key,key,()=>run(key),'lp-button lp-mode-button'+(key===current?' lp-active':'')));
    return bar;
}

class ActivityView {
    constructor() {
        this.actor=box(null,true,14);
        this.actor.x_align=Clutter.ActorAlign.CENTER;
        this.actor.hide();
        this.page='Overview';
        this.period='30d';
        this.reset();
    }

    reset() {
        this.actor.destroy_all_children();
        this.key=this.data=this.hourKey=this.hourLabel=null;
    }

    update(opts) {
        const {year,today,data,ids,width,height,ui,font,labels,units,change,theme}=opts;
        if (!ids.includes(this.src)) this.src=ids[0];
        const key=JSON.stringify([year,today,width,height,ui,font,ids,theme.id,this.page,this.period,this.src,opts.accent]);
        if (key===this.key && data===this.data) return;
        this.key=key;
        this.data=data;
        this.hourLabel=null;
        const body=this.actor;
        body.set_style('spacing:'+(this.page==='Sources'?8:14)+'px;');
        body.hide();
        body.destroy_all_children();
        body.set_width(Math.min(width,1060*ui));
        if (!ids.length) {
            body.add_actor(UI.label('Enable a heatmap source to see statistics.','lp-muted'));
            return;
        }
        const source=this.page==='Sources'?this.src:null;
        const selected=source?[source]:ids;
        const cutoff=source?sourceToday(source,data[source],today,opts.snapshotToday):today;
        const end=cutoff<year+'-12-31'?cutoff:year+'-12-31';
        const start=periodStart(end,this.period);
        const controls=box(body,width<ui*font*36);
        options(controls,['Overview','Sources','Insights'],this.page,page=>change({page}));
        if (!controls.vertical) UI.add(controls,new St.Widget(),true);
        options(controls,['7d','30d','90d','Year'],this.period,period=>change({period}));
        if (source) {
            const picker=box(body);
            const step=by=>change({src:ids[(ids.indexOf(source)+by+ids.length)%ids.length]});
            picker.add_actor(UI.control('‹','Previous source',()=>step(-1),'lp-button lp-year-arrow'));
            picker.add_actor(UI.label(labels[source],'lp-heading'));
            picker.add_actor(UI.control('›','Next source',()=>step(1),'lp-button lp-year-arrow'));
            UI.add(picker,UI.label((ids.indexOf(source)+1)+' / '+ids.length,'lp-muted'),true);
            if (start<=end) picker.add_actor(UI.label(Cal.dateRange(start,end,true),'lp-heading'));
        }
        if (end<year+'-01-01') {
            body.add_actor(UI.label('No recordings for '+year,'lp-muted'));
            return;
        }
        const get=series(data,selected,today,opts.snapshotToday,!source);
        const m=metrics(dates(start,end).map(get),cutoff);
        if (!source) UI.fact(body,count(ids.length,'visible source'),Cal.dateRange(start,end,true));
        if (!m.recorded) {
            body.add_actor(UI.label('No recordings in this period.','lp-muted'));
            return;
        }
        headline(body,m,end,cutoff);
        if (this.page==='Insights') {
            this.insights(body,opts,m,start,end,get);
            return;
        }
        const fmt=n=>units[source]==='minute'?computerTime(Math.round(n)):count(n,units[source]);
        const describe=c=>c.value===null?'No recording':source?fmt(c.value):
            c.active.length?c.active.map(id=>labels[id]).join(', '):'No activity';
        if (source) {
            const details=[['Total',fmt(m.total)],['Per active day',m.active?fmt(Math.round(m.total/m.active*10)/10):'—']];
            const extra=source==='anki'?'study_minutes':source==='super_productivity'?'task_counts':null;
            if (extra && data[source]?.[extra]) {
                const values=dates(start,end).map(d=>data[source][extra][d]).filter(Number.isFinite);
                const sum=values.reduce((n,value)=>n+value,0);
                if (values.length) details.push(source==='anki'?['Study time',computerTime(sum)]:['Daily tasks',count(sum,'task')]);
            }
            figures(body,details,true);
            if (m.peak) UI.fact(body,'Best day',UI.dayLabel(m.peak.day)+'  ·  '+fmt(m.peak.value));
        }
        const rolling=end===cutoff;
        const first=rolling?UI.shift(end,-364):year+'-01-01';
        UI.fact(body,rolling?'Last 365 days':String(year),source?units[source][0].toUpperCase()+units[source].slice(1)+'s per day':'Active sources per day');
        chart(body,dates(first,end).map(get),true,Math.max(105*ui,Math.min(height*.29,body.width*.14+22*ui)),opts,describe);
        const recent=dates(UI.shift(end,-29),end).map(get);
        const week=i=>metrics(recent.slice(i,i+7),cutoff);
        const prev=week(16),now=week(23);
        const weekly=now.recorded && prev.recorded?
            'Last 7 days  '+now.active+'/7   ·   Previous 7 days  '+prev.active+'/7':'—';
        UI.fact(body,'Last 30 days',weekly);
        chart(body,recent,false,Math.max(76*ui,Math.min(145*ui,height*.18)),opts,describe);
    }

    insights(body,opts,m,start,end,get) {
        const {data,ids,demo,hours}=opts;
        const peak=Math.max(...m.weekdays);
        UI.fact(body,'Most active weekday',peak?weekdays.filter((_,i)=>m.weekdays[i]===peak).join(', ')+'  ·  '+count(peak,'day'):'—');
        const hour=UI.fact(body,'Peak hour · timed events only','—');
        const pair=comparison(end,get);
        UI.fact(body,'Active days · '+count(pair.span,'matched day'),pair.span?
            pair.months.map((name,i)=>name+'  '+pair.counts[i]+'/'+pair.span).join('     '):'—');
        UI.fact(body,'Busiest day',m.peak?UI.dayLabel(m.peak.day)+'  ·  '+count(m.peak.active.length,'source'):'—');
        const all=new Set();
        for (const id of ids) for (const day of Object.keys(data[id]?.days || {}))
            if (get(day).active.length) all.add(day);
        let best=0,run=0,prev=null;
        for (const day of [...all].sort()) {
            run=prev && UI.shift(prev,1)===day?run+1:1;
            best=Math.max(best,run);
            prev=day;
        }
        UI.fact(body,'Best streak · all history',count(best,'day'));
        if (demo || !m.active) return;
        const key=JSON.stringify([start,end,ids.map(id=>[id,data[id]?.last_success]),opts.timezone]);
        this.hourLabel=hour;
        if (this.hourKey===key) { hour.updateValue(this.hourText); return; }
        this.hourKey=key;
        hour.updateValue(this.hourText='Loading…');
        hours(start,end,ids,result=>{
            if (this.hourKey!==key) return;
            this.hourText=result?.hour!=null?String(result.hour).padStart(2,'0')+':00  ·  '+count(result.events,'event'):'—';
            this.hourLabel?.updateValue(this.hourText);
            if (!result) this.hourKey=null;
        });
    }
}

module.exports = {ActivityView,series,metrics,comparison,periodStart};
