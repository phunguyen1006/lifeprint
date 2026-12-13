'use strict';

const Cairo = imports.cairo;
const {Clutter, GLib, Gtk, Pango, St} = imports.gi;
const UI=require('./workspace');
const Cal = require('./calendar');

const HABITS_MODES = {
    checklist: 'Today',
    week: 'Week',
    heatmap: 'History',
    streaks: 'Insights',
    rules: 'Rules'
};

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const COUNTER_GOALS = [1, 2, 3, 5, 8];
const TIMER_GOALS_MS = [900000, 1800000, 2700000, 3600000];

function addBoxChild(parent, child, props) {
    if (typeof parent.add === 'function') parent.add(child, props);
    else parent.add_actor(child);
}

function shiftIsoDay(dayStr, delta) {
    const [y, m, d] = String(dayStr || '2026-01-01').split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    return dt.toISOString().slice(0, 10);
}

function isoWeekdayShort(dayStr) {
    const [y, m, d] = String(dayStr || '2026-01-01').split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return WEEKDAY_SHORT[(dt.getUTCDay() + 6) % 7];
}

function isDurationHabit(habitOrType, threshold = 0, value = 0) {
    const type = typeof habitOrType === 'string' ? habitOrType : habitOrType?.type;
    if (type === 'StopWatch') return true;
    if (type === 'RepeatedCountdownReminder') {
        const minV = Number(typeof habitOrType === 'object' ? habitOrType?.streakMinValue : threshold) || 0;
        return minV >= 60000 || Number(value) >= 60000;
    }
    return false;
}

function formatHabitValue(type, val, minVal = 0) {
    const n = Number(val) || 0;
    if (isDurationHabit(type, minVal, n)) {
        if (n <= 0) return '0m';
        if (n < 60000) return Math.floor(n / 1000) + 's';
        const mins = Math.floor(n / 60000);
        if (mins < 60) return `${mins}m`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return String(n);
}

function stepSizeForHabit(h) {
    return isDurationHabit(h) ? (h.streakMinValue % 900000 ? 60000 : 900000) : 1;
}

function hexToRgb(raw) {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(String(raw || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255];
}

// A user-selected source color can be light or dark in either theme.
function markColor(tint) {
    const [r,g,b]=hexToRgb(tint).map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
    return 0.2126*r+0.7152*g+0.0722*b>0.19?'#101419':'#FFFFFF';
}

function paintHabitHeatmap(cr, width, height, opts) {
    const {range, today, habit, theme, cellSize = 9, cellGap = 3, scale = 1,
        radius = 2, showAxes = true, fontSize = 11, stretch = false, maxHeight = 0} = opts;
    const minVal = Math.max(1, habit?.streakMinValue || 1);
    const days = habit?.days || {};
    const cuts = [0, Math.max(0, minVal - 1), minVal, minVal * 2];
    const tc = Cal.themeColors(theme, Boolean(theme?.light));
    const accent = theme?.monoAccent || hexToRgb(habit.tint) || tc.ink;
    const grid = Cal.rangeGeometry(range, width, cellSize, cellGap, scale, maxHeight, stretch, radius, showAxes);
    const cells = Cal.calendarCells(grid);

    const cutsByYear = {};
    for (const d of Object.keys(days)) cutsByYear[d.slice(0, 4)] = cuts;
    if (range?.start) cutsByYear[range.start.slice(0, 4)] = cuts;
    if (range?.end) cutsByYear[range.end.slice(0, 4)] = cuts;

    let values = null;
    if (range.mode !== 'year') {
        values = {};
        for (const d of Cal.rangeDates(range)) {
            if (d > today) continue;
            const v = Number(days[d] || 0);
            values[d] = {
                text: v > 0 ? formatHabitValue(habit?.type, v, minVal) : '—',
                dim: !(v > 0)
            };
        }
    }

    Cal.paint(cr, grid, cells, {
        range,
        accent,
        light: Boolean(theme?.light),
        theme,
        cuts,
        cutsByYear,
        days,
        values,
        radius,
        today,
        fontSize,
        scale,
        darkerLevels: false
    });
    return grid;
}

const CENTER = Clutter.ActorAlign.CENTER;
const SOURCES = {rules:'Smart Habits',anki:'Anki', journal:'Journal', readest:'Readest', github:'GitHub', chess:'Chess', super_productivity:'Super Productivity'};
const TONES = ['#8FB8E8','#89C5A2','#83C9D9','#B5A1DD','#DBC588','#969FDE','#E5AF78','#D99CA8'];

function weekday(key) { return (new Date(key + 'T00:00:00Z').getUTCDay()+6)%7; }
function monday(key) { return shiftIsoDay(key,-weekday(key)); }
function dates(start,n) { return Array.from({length:n},(_,i)=>shiftIsoDay(start,i)); }
function done(h,d) { return (h.days[d] || 0) >= h.streakMinValue; }
function skipped(h,d) { return h.skips?.includes(d); }
function allowed(h,d) { return (!h.created || d>=h.created) && !skipped(h,d) && (!h.weekdays || h.weekdays.includes(weekday(d))); }
function due(h,d) {
    if (!allowed(h,d)) return false;
    return !h.weekly || dates(monday(d),weekday(d)).filter(k=>allowed(h,k) && done(h,k)).length < h.weekly;
}
function adherence(h,days) {
    const groups=new Map();
    for (const d of days) {
        if (!due(h,d)) continue;
        const key=monday(d);
        if (!groups.has(key)) {
            const prior=dates(key,weekday(d)).filter(k=>allowed(h,k) && done(h,k)).length;
            groups.set(key,{hits:0,slots:0,cap:h.weekly?h.weekly-prior:7});
        }
        const week=groups.get(key);
        week.slots++;
        if (done(h,d)) week.hits++;
    }
    let hits=0, slots=0;
    for (const week of groups.values()) {
        hits+=week.hits;
        slots+=Math.min(week.cap,week.slots);
    }
    return percent(hits,slots);
}
function percent(n,total) { return total ? Math.round(n*100/total) + '%' : '—'; }

function box(vertical=false, spacing=0, style='') {
    return new St.BoxLayout({vertical,style:'spacing:'+spacing+'px;'+style});
}
function put(parent,child,expand=false) {
    if (!parent.vertical) addBoxChild(parent,child,{expand,x_fill:true,y_fill:false});
    else if (expand) addBoxChild(parent,child,{expand:true,x_fill:true});
    else parent.add_actor(child);
    return child;
}
function text(str,size=13,color=null,weight=400) {
    const label = new St.Label({text:String(str),y_align:CENTER,
        style:'font-size:'+size+'px;font-weight:'+weight+';'+(color?'color:'+color+';':'')});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return label;
}

function glyph(name,color,size,ui) {
    const area = new St.DrawingArea({width:size*ui,height:size*ui,y_align:CENTER});
    area.connect('repaint', a=>{
        const c=a.get_context();
        try {
            const [w,h]=a.get_surface_size();
            c.translate((w-size*ui)/2,(h-size*ui)/2);
            c.scale(size*ui/24,size*ui/24);
            c.setSourceRGB(...hexToRgb(color));
            c.setLineWidth(1.7);
            c.setLineCap(Cairo.LineCap.ROUND);
            c.setLineJoin(Cairo.LineJoin.ROUND);
            const line=(x,y,...points)=>{
                c.moveTo(x,y);
                for(let i=0;i<points.length;i+=2) c.lineTo(points[i],points[i+1]);
                c.stroke();
            };
            const circle=(x,y,r)=>{c.arc(x,y,r,0,Math.PI*2);c.stroke();};
            switch(name) {
            case 'book':
                for(const side of [-1,1]){
                    const x=12+side*10;
                    c.moveTo(12,6); c.curveTo(12+side*3,4,x-side*3,4,x,5);
                    c.lineTo(x,19); c.curveTo(x-side*4,18,12+side*3,18,12,20);c.closePath();c.stroke();
                } break;
            case 'run':
                circle(16,4,1.8); line(5,10,9,7,14,9,17,13,21,12);
                line(13,9,10,14,15,16,14,22);line(9,17,6,20,2,19);break;
            case 'water':
                c.moveTo(12,2);c.curveTo(9,7,5,10,5,15);c.curveTo(5,24,19,24,19,15);c.curveTo(19,10,15,7,12,2);c.stroke();break;
            case 'mind':
                circle(12,6,3);line(4,15,9,10,15,10,20,15);line(7,14,17,20,7,20,17,14);break;
            case 'pen':line(3,21,5,15,17,3,21,7,9,19,3,21);line(14,6,18,10);break;
            case 'moon':c.moveTo(11,3);c.curveTo(1,4,0,21,13,21);c.curveTo(17,21,20,18,21,14);c.curveTo(13,17,8,10,11,3);c.stroke();break;
            case 'code':line(7,6,2,12,7,18);line(17,6,22,12,17,18);line(14,4,10,20);break;
            case 'heart':c.moveTo(12,21);c.curveTo(-8,7,8,0,12,7);c.curveTo(16,0,32,7,12,21);c.stroke();break;
            case 'clock':circle(12,12,9);line(12,7,12,12,16,14);break;
            case 'tick': c.setLineWidth(2.5);line(5,12,10,17,19,7);break;
            default:line(12,2,15,9,22,10,17,15,18,22,12,18,6,22,7,15,2,10,9,9,12,2);
            }
        } finally { c.$dispose(); }
    });
    return area;
}

function decorate(h,i,theme,sourceColors) {
    const kind=/read|book/i.test(h.title)?0:/run|walk/i.test(h.title)?1:/water/i.test(h.title)?2:
        /meditat/i.test(h.title)?3:/writ/i.test(h.title)?4:/sleep/i.test(h.title)?5:/cod/i.test(h.title)?6:-1;
    const icon=h.icon || ['book','run','water','mind','pen','moon','code'][kind] || (isDurationHabit(h)?'clock':'star');
    let tint=h.color || TONES[(kind<0?i:kind)%TONES.length];
    if (theme.light) tint='#'+hexToRgb(tint).map(v=>Math.round(v*140).toString(16).padStart(2,'0')).join('');
    if (h.auto && sourceColors?.[h.auto]) tint=sourceColors[h.auto];
    if (theme.strictMono || theme.binaryOnly) tint=theme.inkHex;
    return {...h,icon,tint};
}

class HabitsView {
    constructor(callbacks={}) {
        this.callbacks=callbacks;
        this.composeType='ClickCounter';
        this.composeGoalIdx=0;
        this.actor=box(true,8);
        this.summaryRow=put(this.actor,new St.BoxLayout({style_class:'lp-list-head'}));
        this.summaryTitle=put(this.summaryRow,UI.label('Today','lp-heading'),true);
        this.hideBtn=put(this.summaryRow,this._control('Hide completed','Toggle completed habits',()=>{
            this.hideDone=!this.hideDone;
            this._refresh();
        },'lp-button lp-quiet-action'));
        this.archiveBtn=put(this.summaryRow,this._control('Archived','Show archived habits',()=>{
            this.archivedOpen=!this.archivedOpen;
            this._refresh();
        },'lp-button lp-quiet-action'));
        Object.assign(this,UI.quickAdd('habit',callbacks,()=>this._submitHabit()));
        this.typeBtn=put(this.composer,this._control('Counter','Change habit type',()=>{
            this.composeType=this.composeType==='ClickCounter'?'StopWatch':'ClickCounter';
            this.composeGoalIdx=0;
            this._syncComposerChrome();
        }));
        this.typeLbl=this.typeBtn.get_child();
        this.goalBtn=put(this.composer,this._control('Goal: 1','Change daily goal',()=>{
            this.composeGoalIdx=(this.composeGoalIdx+1)%this._goals().length;
            this._syncComposerChrome();
        }));
        this.goalLbl=this.goalBtn.get_child();
        this.moreBtn=put(this.composer,this._control('Options…','Open full habit editor',()=>{
            const options=['--goal',String(this._composeGoalValue())];
            if (this.composeType==='StopWatch') options.push('--timer');
            const draft=this.entry.get_text();
            this.callbacks.onReleaseFocus?.(this.entry);
            this.callbacks.onAction?.('edit','',draft,options,()=>{
                if (this.entry && this.entry.get_text()===draft) this.entry.set_text('');
            });
        }));
        this.composer.add_actor(this.addBtn);
        this.list=box(true);
        this.scroll=UI.scroll(this.list);
        this.layout=put(this.actor,new St.BoxLayout({style_class:'lp-cal-content'}),true);
        this.pane=new St.BoxLayout({vertical:true,style_class:'lp-tasks-pane',y_align:Clutter.ActorAlign.START});
        addBoxChild(this.layout,this.pane,{expand:true,x_fill:true,y_fill:true});
        this.pane.add_actor(this.composer);
        put(this.pane,this.scroll,true);
        this.side=UI.inspector();
        this.sideList=new St.BoxLayout({vertical:true,style_class:'lp-side-body'});
        this.sideScroll=UI.scroll(this.sideList);
        put(this.side,this.sideScroll,true);
        this.layout.add_actor(this.side);
        this.canvases=[];
    }

    _btn(opts) { return new St.Button(opts); }
    _control(label,name,fn,cls) {
        return UI.control(label,name,fn,cls,o=>this._btn(o));
    }
    _goals() { return this.composeType==='StopWatch'?TIMER_GOALS_MS:COUNTER_GOALS; }
    _composeGoalValue() { return this._goals()[this.composeGoalIdx]; }
    _syncComposerChrome() {
        this.typeLbl.set_text(this.composeType==='StopWatch'?'Timer':'Counter');
        const g=this._composeGoalValue();
        this.goalLbl.set_text('Goal: '+formatHabitValue(this.composeType,g,g));
    }

    _submitHabit() {
        const draft=this.entry.get_text();
        if (this.submitting || !draft.trim()) return;
        const request=this.callbacks.onAddHabit?.(draft.trim(),this.composeType,this._composeGoalValue());
        const clear=()=>{
            if (this.entry && this.entry.get_text()===draft) this.entry.set_text('');
        };
        if (!request?.then) { if (request!==false) clear(); return; }
        this.submitting=true;
        this.addBtn.reactive=false;
        request.then(ok=>{if (ok) clear();}).finally(()=>{
            this.submitting=false;
            if (this.addBtn) this.addBtn.reactive=true;
        });
    }

    _clearCanvases(clearSide=true) {
        this.canvases=[];
        this.list.destroy_all_children();
        if (clearSide) this.sideList?.destroy_all_children();
        this.dragRows=[];
    }
    _refresh() {
        this.lastKey='';
        this.update(this.lastOpts);
    }
    _act(op,h,arg='') { this.callbacks.onAction?.(op,h.id,arg); }
    _wash(tint,alpha) {
        return 'rgba('+hexToRgb(tint).map(v=>Math.round(255*v)).join(',')+','+alpha+')';
    }
    _icon(h) { return glyph(h.icon,h.tint,16,this.ui); }
    _select(h) {
        this.manageLinks=false;
        this.detail=this.lastOpts.collapsed || this.detail!==h.id?h.id:null;
        if (this.detail && this.lastOpts.collapsed) {
            this.lastOpts={...this.lastOpts,collapsed:false};
            this.callbacks.onExpand?.();
        }
        this._refresh();
        this.titleButtons.get(h.id)?.grab_key_focus?.();
    }
    closeDetail() {
        if (this.manageLinks) {this.manageLinks=false; this._refresh(); return true;}
        if (!this.detail && !this.archivedOpen) return false;
        this.detail=null;
        this.archivedOpen=false;
        this._refresh();
        return true;
    }
    _pick(day) { this.callbacks.onDay?.(day); }

    _status(h,d) {
        if (d>this.day) return due(h,d)?'Planned':'Rest day';
        if (skipped(h,d)) return 'Skipped';
        const value=h.days[d] || 0;
        const target=h.streakMinValue;
        const unit=h.unit?' '+h.unit:'';
        const amount=formatHabitValue(h.type,value,target)+' / '+formatHabitValue(h.type,target,target)+unit;
        if (h.auto && d>=h.since)
            return (Object.hasOwn(h.days,d)?amount:'No data')+' · '+SOURCES[h.auto];
        if (h.linked?.[d]>=target) return 'Linked task · '+amount;
        if (!due(h,d) && !done(h,d)) return allowed(h,d)?'Weekly goal met':'Rest day';
        if (target>1 || unit || isDurationHabit(h)) return amount;
        if (h.weekly) {
            const n=dates(monday(d),7).filter(k=>allowed(h,k) && done(h,k)).length;
            return n+'/'+h.weekly+' days';
        }
        if (h.currentStreak && d===this.day) return h.currentStreak+'d streak';
        return done(h,d)?'Completed':h.weekdays?.length<7?h.weekdays.map(i=>WEEKDAY_SHORT[i]).join(' · '):'Daily';
    }
    _toggle(h,d) {
        this.recent=h.id;
        this.callbacks.onToggleHabit?.(h,d);
    }
    _stepper(h,d) {
        const actions=box(false,4);
        const step=stepSizeForHabit(h);
        const amount=isDurationHabit(h)?step/60000+'m':'1';
        for (const delta of [-1,1]) {
            const name=(delta>0?'Increase ':'Decrease ')+h.title+' by '+amount;
            const btn=put(actions,this._control(delta>0?'+':'−',name,
                ()=>this.callbacks.onStepHabit?.(h,delta*step,d),'lp-button lp-habit-step-btn'));
            if (delta<0 && (h.days[d]||0)<=(h.linked?.[d]||0)) {
                btn.can_focus=btn.reactive=false;
                btn.opacity=90;
            }
            UI.tooltip(btn,name,this.callbacks.onHover);
        }
        return actions;
    }

    _strip(h,d,full=false) {
        const days=dates(monday(d),7);
        const strip=box(false,full?5:4);
        const width=full?this.weekCell:this.cell;
        for (const key of days) {
            if (!h) {
                const title=width>50?isoWeekdayShort(key)+' '+Number(key.slice(8)):width>=30?isoWeekdayShort(key).slice(0,2):isoWeekdayShort(key)[0];
                const text=UI.label(title,key===d?'lp-heading lp-calendar-caption':'lp-muted lp-calendar-caption');
                put(strip,new St.Bin({child:text,width:width*this.ui,x_fill:false,x_align:St.Align.MIDDLE}));
                continue;
            }
            const yes=done(h,key), skip=skipped(h,key), future=key>this.day;
            const partial=h.days[key]>0 && !yes;
            const auto=h.auto && key>=h.since;
            const editable=!future && !h.timer && !auto && !(h.linked?.[key]>=h.streakMinValue);
            const mark=skip?'–':yes?'✓':partial?'◐':!due(h,key)?'·':'';
            const fill=yes?h.tint:future?'transparent':this._wash(h.tint,partial?0.25:0.09);
            const ink=yes?markColor(h.tint):partial?this.ink:this.muted;
            const write=editable && !skip && h.streakMinValue===1 && allowed(h,key);
            const action=write?(yes?'Undo check-in':'Check in'):'View details';
            const name=h.title+' · '+UI.dayLabel(key)+' · '+this._status(h,key)+(future?'':'\n'+action);
            const value=full && width>=50 && !skip && !future && h.streakMinValue>1 && h.days[key]>0?
                formatHabitValue(h.type,h.days[key],h.streakMinValue):mark;
            const button=this._control(value,name,()=>{
                if (write) this._toggle(h,key);
                else if (this.callbacks.onInspect) this.callbacks.onInspect(h.id,key);
                else { this.detail=h.id; this._pick(key); this._refresh(); }
            },'lp-button lp-week-cell'+(write?' lp-cell-edit':' lp-cell-view'));
            if (write) this.callbacks.onEditable?.(button);
            button.set_style('background-color:'+fill+';color:'+ink+';border-color:'+
                (key===d?h.tint:this.track)+';border-radius:'+this.radius+'px;');
            button.set_size(width*this.ui,(full?32:Math.min(28,this.cell))*this.ui);
            button.reactive=button.can_focus=!future;
            UI.tooltip(button,name,this.callbacks.onHover);
            put(strip,button);
        }
        return strip;
    }

    _heading(parent,name,d,full=false) {
        const row=put(parent,new St.BoxLayout({style_class:'lp-habit-heading'}));
        put(row,UI.label(name,'lp-heading'),true);
        if (full || this.inlineWeek) put(row,this._strip(null,d,full));
        if (!full) put(row,new St.Bin({width:this.actionsWidth*this.ui}));
    }
    _row(h,d,canMove) {
        const checked=done(h,d), skip=skipped(h,d), future=d>this.day;
        const auto=h.auto && d>=h.since;
        const locked=skip || auto || future || h.timer || h.linked?.[d]>=h.streakMinValue;
        const row=new St.BoxLayout({style_class:'lp-task-row lp-routine'+(this.detail===h.id?' lp-task-tracking':'')});
        const name=locked?h.title+' · '+this._status(h,d):(checked?'Undo ':'Complete ')+h.title+' on '+d;
        const check=put(row,UI.checkbox(checked,name,this.lastOpts.theme,locked?null:()=>this._toggle(h,d),o=>this._btn(o)));
        if (locked && !checked) check.opacity=95;
        if (this.recent===h.id) UI.feedback(check,this.lastOpts.animations);
        if (!this.tiny) put(row,this._icon(h));
        const title=put(row,UI.title(h.title,false,()=>this._select(h),o=>this._btn(o)),true);
        this.titleButtons.set(h.id,title);
        const status=this._status(h,d);
        UI.tooltip(title,h.title+' · '+status+'\nOpen details',this.callbacks.onHover);
        if (!this.tiny) {
            const meta=put(row,h.timer?this._timerLabel(h):UI.label(status,'lp-muted lp-task-time'));
            meta.set_style('max-width:'+(this.narrow?103:210)+'px;');
        }
        if (this.inlineWeek) put(row,this._strip(h,d));
        const actions=box(false,4);
        if (skip && !future) {
            put(actions,this._control('Resume','Resume '+h.title,()=>this._act('skip',h,d)));
        } else if (!future && !auto) {
            if (h.type==='StopWatch' && d===this.day && !this.demo) {
                const timer=put(actions,UI.timer(h.timer,()=>this._act('timer',h),o=>this._btn(o)));
                UI.tooltip(timer,h.timer?'Stop timer':'Start timer',this.callbacks.onHover);
            } else if (h.streakMinValue>1 && !h.timer) put(actions,this._stepper(h,d));
        }
        if (!this.tiny) put(actions,this._control('⋯','Options for '+h.title,()=>this._select(h),'lp-button lp-task-track-btn'));
        if (canMove && !this.tiny) this._dragHandle(actions,h,row);
        else if (!this.tiny) put(actions,new St.Widget({width:12*this.ui}));
        put(row,new St.Bin({child:actions,width:this.actionsWidth*this.ui,x_fill:false,x_align:St.Align.END}));
        return row;
    }

    _month(panel,d,items) {
        const first=this.month || d.slice(0,8)+'01';
        const grid=UI.monthGrid({first,selected:d,today:this.day,min:'2023-01-01',
            max:(Number(this.day.slice(0,4))+1)+'-12-31',ui:this.ui,make:o=>this._btn(o),
            onPick:k=>{this.month=null; this._pick(k);},onHover:this.callbacks.onHover,
            onChange:k=>{this.month=k;this._refresh();},describe:k=>{
                const dueItems=items.filter(h=>due(h,k));
                const n=dueItems.filter(h=>done(h,k)).length;
                const tint=items.length===1?items[0].tint:this.accent;
                const bg=n && n===dueItems.length?tint:n?this._wash(tint,0.27):'transparent';
                const ink=bg===tint?markColor(tint):k>this.day?this.muted:this.ink;
                return {caption:k>this.day?'Upcoming':n+' of '+dueItems.length+' complete',
                    style:'background-color:'+bg+';border-color:'+(d===k?tint:'transparent')+';color:'+ink+';'};
            }});
        put(panel,grid);
    }

    _stat(panel,label,value) {
        const row=put(panel,box(false,6));
        put(row,UI.label(label,'lp-muted'),true);
        put(row,UI.label(value,'lp-heading'));
    }
    _sidebar(d,h) {
        // A narrow view has one scroll surface. Put details immediately after the selected row.
        const panel=this.wide?this.sideList:put(this.list,UI.inspector());
        if (!this.wide) panel.set_style('spacing:8px;');
        if (h) {
            const head=put(panel,box(false,6));
            put(head,this._icon(h));
            const title=put(head,UI.label(h.title,'lp-heading lp-cal-day-title'),true);
            title.clutter_text.line_wrap=true;
            title.clutter_text.line_wrap_mode=Pango.WrapMode.WORD_CHAR;
            put(head,this._control('×','Close details',()=>this._select(h),'lp-button lp-task-track-btn'));
            put(panel,UI.label(this._status(h,d),'lp-muted'));
            const actions=put(panel,box(false,5));
            if (!this.demo && !h.timer) put(actions,this._control('Edit','Edit '+h.title,()=>this._act('edit',h)));
            if (!h.timer && d<=this.day) put(actions,this._control(skipped(h,d)?'Resume':'Skip day',
                (skipped(h,d)?'Resume ':'Skip day ')+h.title,()=>this._act('skip',h,d)));
            if (!h.timer && d<=this.day && !skipped(h,d) && !h.auto && (isDurationHabit(h) || h.streakMinValue>1))
                put(actions,this._stepper(h,d));
            if (h.timer && d===this.day) put(actions,UI.timer(true,()=>this._act('timer',h),o=>this._btn(o)));
            const unit=h.weekly?'w':'d';
            this._stat(panel,'Current streak',h.currentStreak+unit);
            this._stat(panel,'Best streak',(h.longestStreak||0)+unit);
            this._stat(panel,'Last 28 days',adherence(h,dates(shiftIsoDay(this.day,-27),28)));
        }
        if (!h) UI.daySummary(panel,this.lastOpts.summary,this.callbacks.onWorkspace,{activity:false,agenda:false});
        this._month(panel,d,h?[h]:this.items);
        if (!h) {
            const keys=dates(monday(d),7).filter(k=>k<=this.day);
            const count=this.items.reduce((n,item)=>n+keys.filter(k=>allowed(item,k) && done(item,k)).length,0);
            const best=Math.max(0,...this.items.filter(item=>!item.weekly).map(item=>item.longestStreak||0));
            put(panel,UI.label(monday(d)===monday(this.day)?'This week':'Week of '+UI.dayLabel(monday(d)),'lp-heading lp-list-section'));
            this._stat(panel,'Check-ins',count);
            this._stat(panel,'Best daily streak',best+'d');
            this._stat(panel,'All-time check-ins',this.items.reduce((n,item)=>n+item.totalDays,0));
            UI.daySummary(panel,this.lastOpts.summary,this.callbacks.onWorkspace,{title:false,progress:false});
        } else {
            const links=put(panel,box(false,6));
            if (!this.demo && !h.timer) put(links,this._control(h.block?h.block.at+' · Edit time':'Schedule',
                'Schedule in Lifeprint Calendar',()=>this._act('edit',h)));
            if (h.block) put(links,this._control('Calendar','Show scheduled habit',()=>this.callbacks.onWorkspace?.('schedule',d)));
            if (this.callbacks.onPlanner) {
                const planner=put(panel,box(false,5));
                const pages=isDurationHabit(h)||Object.keys(h.tasks||{}).length?['Plan','Focus']:['Plan','Focus','Rules'];
                for (const page of pages) put(planner,this._control(page,page+' · '+h.title,
                    ()=>this.callbacks.onPlanner(page.toLowerCase(),'habit',h.id)));
            }
            const tasks=Object.entries(h.tasks || {});
            if (h.auto && d<=this.day) UI.fact(panel,SOURCES[h.auto],Object.hasOwn(h.days,d)?
                h.days[d]+' '+h.unit:'No data',()=>h.rules?this.callbacks.onPlanner?.('rules','habit',h.id):this.callbacks.onWorkspace?.('heatmaps',d,h.auto),h.tint,o=>this._btn(o));
            else if (!h.auto && !tasks.length) put(links,this._control('Tasks','Link from a task’s details',
                ()=>this.callbacks.onWorkspace?.('tasks',d)));
            if (tasks.length) {
                const header=put(panel,box(false,5));
                put(header,UI.label('Linked tasks','lp-heading'),true);
                put(header,this._control(this.manageLinks?'Done':'Manage','Manage task links',()=>{
                    this.manageLinks=!this.manageLinks;
                    this._refresh();
                },'lp-button lp-quiet-action'));
                for (const [id,link] of tasks) {
                    if (this.manageLinks) put(panel,UI.detailAction('Unlink · '+link.title,'Unlink '+link.title,
                        ()=>this._act('unlink',h,id),o=>this._btn(o)));
                    else UI.fact(panel,link.title,'Open task',()=>this.callbacks.onTask?.(id,d),h.tint,o=>this._btn(o));
                }
            }
            const actions=put(panel,box(false,5));
            const peers=this.items.filter(other=>this._group(other,d)===this._group(h,d));
            const i=peers.indexOf(h);
            if (i>0) put(actions,this._control('↑','Move up',()=>this._act('move',h,peers[i-1].id)));
            if (i+1<peers.length) put(actions,this._control('↓','Move down',()=>this._act('move',h,peers[i+1].id)));
            if (!h.timer) put(actions,this._control('Archive','Archive '+h.title,()=>{
                this.detail=null;
                this.callbacks.onSetHabitEnabled?.(h,false);
            }));
        }
        const bottom=put(panel,box(false,5));
        put(bottom,this._control('Statistics','Habit statistics',()=>this.callbacks.onStats?.('habits')));
        if (d<=this.day) put(bottom,this._control('Weekly review','Review this week',()=>this.callbacks.onStats?.('review',d)));
    }

    _group(h,d) {
        return !due(h,d)?'Other days':h.auto?'Automatic':'Daily habits';
    }

    _today(d,detail) {
        const eligible=this.items.filter(h=>due(h,d));
        const completed=eligible.filter(h=>done(h,d)).length;
        const day=d===this.day?'Today':UI.dayLabel(d);
        this.summaryTitle.set_text(!this.items.length?day:day+' · '+(d>this.day?eligible.length+' planned':!eligible.length?'Rest day':
            completed===eligible.length?'All done · '+completed+'/'+eligible.length:completed+' of '+eligible.length+' complete'));
        const visible=this.items.filter(h=>!this.hideDone || !done(h,d) || h.timer || h===detail);
        for (const title of ['Daily habits','Automatic','Other days']) {
            const group=visible.filter(h=>this._group(h,d)===title);
            if (!group.length) continue;
            this._heading(this.list,title,d);
            for (const h of group) {
                put(this.list,this._row(h,d,group.length>1));
                if (!this.wide && h===detail && !this.lastOpts.collapsed) this._sidebar(d,h);
            }
        }
        if (!visible.length) put(this.list,UI.label('All completed habits are hidden.','lp-muted'));
        if (!this.wide && !detail && !this.lastOpts.collapsed) this._sidebar(d,null);
    }

    _week(d) {
        this._heading(this.list,'Habit',d,true);
        for (const h of this.items) {
            const row=put(this.list,new St.BoxLayout({style_class:'lp-task-row'}));
            if (!this.tiny) put(row,this._icon(h));
            put(row,UI.title(h.title,false,()=>this.callbacks.onInspect?.(h.id,d),o=>this._btn(o)),true);
            put(row,this._strip(h,d,true));
        }
        const foot=put(this.list,new St.BoxLayout({style_class:'lp-habit-heading'}));
        put(foot,UI.label('Completed','lp-heading'),true);
        const scores=put(foot,box(false,5));
        for (const key of dates(monday(d),7)) {
            const goals=this.items.filter(h=>due(h,key));
            const n=goals.filter(h=>done(h,key)).length;
            const count=key>this.day || !goals.length?'–':n+'/'+goals.length;
            put(scores,new St.Bin({child:UI.label(count,'lp-muted lp-calendar-caption'),
                width:this.weekCell*this.ui,x_fill:false,x_align:St.Align.MIDDLE}));
        }
        if (!this.tiny) put(this.list,UI.label('Click a daily check to update it. Select a counter or timer to see details.','lp-muted lp-list-section'));
    }

    _insights() {
        const days=dates(shiftIsoDay(this.day,-27),28);
        const columns=['Current','Best','Check-ins','Last 28 days'];
        if (this.tiny) columns.pop();
        const addColumn=(row,value,i,header=false)=>{
            const cell=UI.label(value,header?'lp-muted lp-calendar-caption':'lp-heading');
            cell.set_width((this.tiny?55:i===3?100:76)*this.ui);
            put(row,cell);
        };
        const header=put(this.list,new St.BoxLayout({style_class:'lp-habit-heading'}));
        put(header,UI.label('Habit','lp-heading'),true);
        if (this.wideTrend) put(header,this._control('Statistics','Compare goals and recorded activity',
            ()=>this.callbacks.onStats?.('habits'),'lp-button lp-quiet-action'));
        if (this.wideTrend) put(header,new St.Bin({width:153*this.ui,child:UI.label('Daily progress','lp-muted lp-calendar-caption')}));
        columns.forEach((key,i)=>addColumn(header,key,i,true));
        for (const h of this.items) {
            const row=put(this.list,new St.BoxLayout({style_class:'lp-task-row lp-routine'}));
            const suffix=h.weekly?'w':'d';
            if (!this.tiny) put(row,this._icon(h));
            put(row,UI.title(h.title,false,()=>this.callbacks.onInspect?.(h.id,this.selected),o=>this._btn(o)),true);
            if (this.wideTrend) {
                const trend=put(row,new St.DrawingArea({width:153*this.ui,height:20*this.ui,y_align:CENTER}));
                trend.connect('repaint',area=>{
                    const cr=area.get_context();
                    try {
                        const [w,height]=area.get_surface_size();
                        const step=w/days.length;
                        days.forEach((day,i)=>{
                            if (!allowed(h,day)) return;
                            const amount=Math.min(1,(h.days[day]||0)/h.streakMinValue);
                            const bar=Math.max(2*this.ui,Math.round(amount*height));
                            cr.setSourceRGB(...hexToRgb(amount?h.tint:this.track));
                            cr.rectangle(Math.round(i*step),height-bar,Math.max(1,Math.floor(step)-this.ui),bar);
                            cr.fill();
                        });
                    } finally { cr.$dispose(); }
                });
                UI.tooltip(trend,'Daily progress toward the goal · Last 28 days',this.callbacks.onHover);
                trend.reactive=true;
            }
            const values=[h.currentStreak+suffix,(h.longestStreak||0)+suffix,h.totalDays,adherence(h,days)];
            columns.forEach((_,i)=>addColumn(row,values[i],i));
        }
        if (!this.wideTrend) put(this.list,this._control('Open Statistics','Compare goals and recorded activity',
            ()=>this.callbacks.onStats?.('habits')));
    }

    _dragHandle(actions,h,row) {
        const grip=put(actions,UI.label('⠿','lp-muted lp-drag'));
        grip.reactive=true;
        grip.accessible_name='Drag to reorder '+h.title;
        UI.tooltip(grip,grip.accessible_name,this.callbacks.onHover);
        this.dragRows.push({row,h});
        if (!global.stage) return;
        // Keep the gesture inside the desklet, away from Cinnamon's desktop drop targets.
        let device=null, target=null;
        const reset=()=>{
            if (!device) return;
            device.ungrab();
            device=null;
            row.opacity=255;
            if (target) target.row.opacity=255;
            target=null;
        };
        grip.connect('destroy',reset);
        grip.connect('button-press-event',(_actor,event)=>{
            if (event.get_button()!==1) return Clutter.EVENT_PROPAGATE;
            device=event.get_device();
            device.grab(grip);
            row.opacity=140;
            return Clutter.EVENT_STOP;
        });
        grip.connect('motion-event',(_actor,event)=>{
            if (!device) return Clutter.EVENT_PROPAGATE;
            const [x,y]=event.get_coords();
            if (target) target.row.opacity=255;
            target=this.dragRows.find(({row:candidate,h:other})=>{
                if (this._group(h,this.selected)!==this._group(other,this.selected)) return false;
                const [left,top]=candidate.get_transformed_position();
                const [w,height]=candidate.get_transformed_size();
                return candidate!==row && x>=left && x<left+w && y>=top && y<top+height;
            });
            if (target) target.row.opacity=185;
            return Clutter.EVENT_STOP;
        });
        grip.connect('button-release-event',()=>{
            const dest=target?.h.id;
            reset();
            if (dest) this._act('move',h,dest);
            return Clutter.EVENT_STOP;
        });
    }

    _timerLabel(h) {
        const label=text('',13,h.tint,600);
        const tick=()=>{
            const elapsed=Math.max(0,Math.floor((Date.now()-Date.parse(h.timer))/1000));
            const m=Math.floor(elapsed/60), s=String(elapsed%60).padStart(2,'0');
            label.set_text(m+':'+s+' elapsed');
            return true;
        };
        tick();
        let id=0;
        label.connect('notify::mapped',()=>{
            if (label.mapped && !id) {
                tick();
                id=GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,1,tick);
            } else if (!label.mapped && id) {
                GLib.source_remove(id);
                id=0;
            }
        });
        label.connect('destroy',()=>{if (id) GLib.source_remove(id);});
        return label;
    }

    _renderHeatmaps(items, opts) {
        const {
            range, today, theme, cellSize = 9, cellGap = 3, scale = 1,
            radius = 2, showAxes = true, fontSize = 11, stretch = false, width = 620, uiScale = 1
        } = opts;
        const ui = uiScale || 1;
        const activeRange = range || Cal.rangeFor('year', today);
        const plotW = Math.max(180, width - Math.ceil(44 * ui));
        const maxH = activeRange.mode === 'year' ? 0 : Math.round(92 * scale);

        for (const h of items) {
            const minVal = Math.max(1, h.streakMinValue || 1);
            const days = h.days || {};
            const activeDay = this.selected || today;
            const todayVal = Number(days[activeDay] ?? 0);
            const doneToday = todayVal >= minVal;
            const section = new St.BoxLayout({vertical: true, style_class: 'lp-section lp-habit-section', x_expand: true});

            const head = new St.BoxLayout({style_class: 'lp-section-head'});
            const left = new St.BoxLayout({style_class: 'lp-source', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
            left.add_actor(this._icon(h));
            const titleLbl = new St.Label({text: h.title, style_class: 'lp-heading', y_align: Clutter.ActorAlign.CENTER});
            titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            left.add_actor(titleLbl);
            addBoxChild(head, left, {expand: true, x_fill: true});

            const todayPart = doneToday
                ? formatHabitValue(h.type, todayVal, minVal)
                : `${formatHabitValue(h.type, todayVal, minVal)}/${formatHabitValue(h.type, minVal, minVal)}`;
            const caption = activeDay===today?'today':UI.dayLabel(activeDay);
            const status = skipped(h,activeDay) || h.auto || activeDay>today ? this._status(h,activeDay) : todayPart;
            const rightText = status + ' · ' + caption + (this.narrow ? '' :
                '  ·  ' + h.currentStreak + (h.weekly?'w':'d') + ' current streak  ·  ' + h.totalDays + ' active');
            head.add_actor(new St.Label({text: rightText, style_class: 'lp-total', y_align: Clutter.ActorAlign.CENTER}));

            section.add_actor(head);

            const grid = Cal.rangeGeometry(activeRange, plotW, cellSize, cellGap, scale, maxH, stretch, radius, showAxes);
            const canvas = new St.DrawingArea({width: grid.width, height: grid.height, style_class: 'lp-habit-canvas'});
            canvas.connect('repaint', area => {
                const cr = area.get_context();
                paintHabitHeatmap(cr, grid.width, grid.height, {
                    range: activeRange,
                    today,
                    habit: h,
                    theme,
                    cellSize,
                    cellGap,
                    scale,
                    radius,
                    showAxes,
                    fontSize,
                    stretch,
                    maxHeight: maxH
                });
                cr.$dispose();
            });
            canvas.reactive=true;
            const hit=event=>{
                const [x,y]=event.get_coords();
                const [ok,lx,ly]=canvas.transform_stage_point(x,y);
                return ok?Cal.hit(grid,lx,ly):null;
            };
            canvas.connect('motion-event',(_,event)=>{
                const day=hit(event);
                this.callbacks.onHover?.(day?h.title+' · '+UI.dayLabel(day)+' · '+this._status(h,day):'',
                    ...event.get_coords(),canvas);
                return Clutter.EVENT_PROPAGATE;
            });
            canvas.connect('leave-event',()=>{this.callbacks.onHover?.('');return Clutter.EVENT_PROPAGATE;});
            canvas.connect('button-release-event',(_,event)=>{
                const day=hit(event);
                if (day && day<=this.day && event.get_button()===1) this.callbacks.onInspect?.(h.id,day);
                return Clutter.EVENT_STOP;
            });
            this.canvases.push(canvas);
            section.add_actor(canvas);
            this.list.add_actor(section);
        }
    }

    update(opts) {
        const {mode,today,habitsData:data,theme,width,height,uiScale:ui=1}=opts;
        const d=opts.selectedDate || today;
        const changed=this.lastOpts && (mode!==this.lastOpts.mode || this.lastOpts.habitsData.mode!==data.mode);
        if (changed) {
            this.manageLinks=false;
            this.detail=null;
            this.archivedOpen=false;
            if (this.lastOpts.habitsData.mode!==data.mode) this.entry.set_text('');
        }
        if (changed || this.selected!==d) this.month=null;
        this.lastOpts=opts.inspect?{...opts,inspect:null}:opts;
        this.selected=d;
        this.day=today;
        if (opts.inspect || changed || this.sideDetail!==this.detail) {
            if (this.sideScroll?.vscroll?.adjustment) this.sideScroll.vscroll.adjustment.value=0;
        }
        if (opts.inspect) {
            this.detail=opts.inspect;
            this.archivedOpen=this.manageLinks=false;
        }
        // Normalize transient inspection requests before comparing views.
        // The first visit otherwise compares undefined with null/false.
        if (!data.items.some(h=>h.id===this.detail)) this.detail=null;
        if (!data.archived?.length) this.archivedOpen=false;
        this.sideDetail=this.detail;
        const key=JSON.stringify([{...opts,inspect:null},this.detail,!!this.archivedOpen,!!this.manageLinks,
            !!this.hideDone,this.month]);
        if (key===this.lastKey) return;
        this.lastKey=key;
        this.demo=data.mode==='demo';
        this.ui=ui;
        this.width=width/ui;
        this.wide=this.width>=815;
        this.narrow=this.width<680;
        this.tiny=this.width<460;
        this.light=theme.light;
        this.track=this.light?'#CCD3D9':'#343B42';
        this.ink=theme.inkHex;
        this.muted=theme.mutedHex;
        this.radius=theme.maxRadius===0?0:4;
        this.accent=theme.strictMono?this.ink:this.light?'#315F91':'#90B9E5';
        this.items=data.items.map((h,i)=>decorate(h,i,theme,opts.sourceColors));
        const detail=this.items.find(h=>h.id===this.detail);
        const archived=data.archived || [];
        const daily=mode==='checklist' && !this.archivedOpen;
        const sidebar=!opts.collapsed && !this.archivedOpen;
        // A wide inspector has its own scroll area. Today and Week share the
        // same month grid, and inspecting a habit need not rebuild the list.
        const monthView=this.items.length && (daily || mode==='week');
        const sideKey=this.wide && sidebar ? JSON.stringify([d,today,ui,theme.id,opts.summary,
            monthView?this.items:null,daily?this.detail:null,this.month,!!this.manageLinks,this.demo]) : null;
        const refreshSide=sideKey!==this.sideKey;
        const listKey=this.wide && daily && this.items.length
            ? JSON.stringify([d,today,ui,width,theme.id,this.items,!!this.hideDone,sidebar,this.demo,
                this.hideDone?this.detail:null]) : null;
        const refreshList=!listKey || listKey!==this.listKey;
        if (refreshSide) {
            this.sideList.hide();
            this.sideList.destroy_all_children();
        }
        if (refreshList) {
            this.list.hide();
            this._clearCanvases(false);
            this.titleButtons=new Map();
        }
        this.listKey=listKey;
        this.sideKey=sideKey;
        const sideW=UI.sidebarWidth(width,ui);
        const mainWidth=(sidebar && this.wide?width-sideW-12*ui:width)/ui;
        this.inlineWeek=mainWidth>=540;
        this.cell=Math.max(20,Math.min(56,Math.floor((mainWidth-398)/10)));
        this.weekCell=Math.max(21,Math.floor((mainWidth-Math.max(158,Math.min(320,mainWidth*0.36))-56)/7));
        this.narrow=mainWidth<680;
        this.tiny=mainWidth<460;
        if (mode==='streaks') this.wideTrend=mainWidth>=795;
        this.actionsWidth=this.tiny?72:123;
        if (refreshList) this.summaryTitle.set_text(this.archivedOpen?'Archived':HABITS_MODES[mode]);
        if (mode==='week') this.summaryTitle.set_text('Week of '+UI.dayLabel(monday(d)));
        if (this.layout) {
            this.side.visible=sidebar && this.wide;
            this.side.set_width(this.wide?sideW:width);
            this.pane.set_width(Math.floor(mainWidth*ui));
            const heightCss=Math.floor(height/ui);
            if (heightCss!==this.bodyHeight) {
                this.bodyHeight=heightCss;
                this.sideScroll.set_style('max-height:'+Math.max(150,heightCss-50)+'px;');
            }
            this.summaryRow.visible=daily || mode==='week' || !!archived.length;
            this.hideBtn.visible=daily && !!this.items.length && !this.tiny;
            this.hideBtn.get_child().set_text(this.hideDone?'Show completed':'Hide completed');
            this.archiveBtn.visible=!!archived.length;
            this.archiveBtn.get_child().set_text(this.archivedOpen?'Back':'Archived');
            this.composer.visible=daily;
            this.moreBtn.visible=!this.demo;
            this.typeBtn.visible=this.goalBtn.visible=mainWidth>=440;
            this._syncComposerChrome();
        }
        if (this.tiny) this.hideDone=false;
        const listHeight=Math.max(100,Math.floor(height/ui)-(daily?95:40));
        if (this.listHeight!==listHeight) this.scroll.set_style('max-height:'+listHeight+'px;');
        this.listHeight=listHeight;
        if (!refreshList) {
            for (const [id,button] of this.titleButtons) {
                const row=button.get_parent();
                if (id===this.detail) row.add_style_class_name('lp-task-tracking');
                else row.remove_style_class_name('lp-task-tracking');
            }
        } else if (this.archivedOpen) {
            for(const h of archived) put(this.list,this._control('Restore '+h.title,'Restore '+h.title,
                ()=>this.callbacks.onSetHabitEnabled?.(h,true)));
        } else if (!this.items.length) {
            put(this.list,UI.label('Add a habit in Today to get started.','lp-muted'));
        } else if (mode==='week') this._week(d);
        else if (mode==='heatmap') this._renderHeatmaps(this.items,{...opts,width:mainWidth*ui});
        else if (mode==='streaks') this._insights();
        else this._today(d,detail);
        if (sidebar && (!this.wide || refreshSide)) {
            if (monthView && (this.wide || !daily)) this._sidebar(d,daily?detail:null);
            else if (!monthView && opts.summary)
                UI.daySummary(this.wide?this.sideList:put(this.list,UI.inspector()),opts.summary,this.callbacks.onWorkspace);
        }
        if (refreshSide) this.sideList.show();
        if (refreshList) this.list.show();
        this.recent=null;
    }

    dispose() {
        this.entry=this.addBtn=null;
        this._clearCanvases();
        this.actor.destroy();
    }
}
module.exports={decorate,HABITS_MODES,formatHabitValue,paintHabitHeatmap,HabitsView,due,done,adherence};
