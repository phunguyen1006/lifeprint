'use strict';

function clean(text) {
    return String(text || '').replace(/[\r\n\t]+/g,' ').trim() || 'Untitled task';
}

function darkPopup(theme, lightPanelText) {
    return theme==='dark' || (theme==='auto' && lightPanelText);
}

function panelText(m, view, privacy, estimates) {
    const privateTitle = privacy && (m?.task || m?.focus);
    const idle = !m?.active && !m?.focus && !m?.paused;
    return {
        name:privateTitle ? (idle ? 'Next task' : 'Focus') : view.name,
        tooltip:privateTitle ? 'Lifeprint Pulse' : view.name,
        time:view.time && (!idle || estimates) ? '·  '+view.time : '',
        idle
    };
}

function panelIcon(symbol) {
    return ({'Ⅱ':'media-playback-pause','!':'action-unavailable','✓':'object-select',
        '○':'checkbox-checked','▷':'checkbox-checked'})[symbol] || 'media-playback-start';
}

function duration(seconds) {
    const n = Math.max(0, Math.floor(seconds));
    const pad = v => String(v).padStart(2,'0');
    return (n>=3600 ? Math.floor(n/3600)+':' : '') + pad(Math.floor(n/60)%60)+':'+pad(n%60);
}

function estimate(task) {
    const m = Math.ceil((task?.timeEstimate || 0)/60000);
    return m ? m+'m' : '';
}

// The desktop owns the full calendar, history and heatmaps. Pulse only needs
// today's history in addition to the current task list.
function pulseSnapshot({today,enabled,auto_sync,tasks}) {
    const {history,workMinutes,...current} = tasks;
    if (history?.[today]) current.history = {[today]:history[today]};
    return {today,enabled,auto_sync,tasks:current};
}

// Keep the planner's root counts. A parent is a group, never a second timer.
function today(snapshot, preferred, priority='') {
    const day = snapshot.today, t = snapshot.tasks;
    const items = t.items.concat(t.history?.[day] || []);
    const index = new Map(items.map(item=>[item.id,item]));
    const children = new Map();
    for (const item of items) {
        if (item.isDone || !index.has(item.parentId)) continue;
        if (!children.has(item.parentId)) children.set(item.parentId,[]);
        children.get(item.parentId).push(item);
    }
    const roots = items.filter(x=>!x.parentId);
    const done = roots.filter(x=>x.isDone && x.doneDay===day).length;
    const due = x=>!x.isDone && x.dueDay && x.dueDay<=day;
    const open = roots.filter(due);
    const queue = [], seen = new Set();
    function visit(item, date) {
        if (seen.has(item.id)) return;
        seen.add(item.id);
        if (children.has(item.id)) {
            for (const sub of children.get(item.id))
                if (!sub.dueDay || sub.dueDay<=day) visit(sub,sub.dueDay || date);
        } else queue.push({...item, date, parent:index.get(item.parentId)?.title});
    }
    for (const x of items.filter(due).sort((a,b)=>a.dueDay.localeCompare(b.dueDay))) visit(x,x.dueDay);
    let saved;
    try { saved = JSON.parse(priority || 'null'); } catch (_) { saved = null; }
    if (saved?.day===day && saved.source===t.sourceKey && Array.isArray(saved.ids)) {
        const ranks = new Map(saved.ids.map((id,i)=>[id,i]));
        queue.sort((a,b)=>(ranks.get(a.id) ?? Infinity)-(ranks.get(b.id) ?? Infinity));
    }
    const focus = t.focus;
    const active = focus ? (focus.kind==='task' ? focus.target : null) : t.currentTaskId;
    const selected = index.get(preferred);
    const suggestion = selected && !selected.isDone && (!selected.dueDay || selected.dueDay<=day) &&
        !children.has(preferred) ? selected :
        queue.find(x=>!x.pending) || queue[0];
    const task = focus || active ? index.get(active) : suggestion;
    const rest = queue.filter(x=>x.id!==task?.id);
    const movable = !focus && !active && task && !task.pending ? [task,...rest] : rest;
    return {day, t, focus, task, active, done, total:done+open.length, movable,
        paused:!!preferred && task?.id===preferred && !focus && !active,
        grouped:children.has(task?.id), queue:rest};
}

function reorder(m,id,step) {
    const ids = m.movable.map(x=>x.id);
    const from = ids.indexOf(id);
    const to = from+step;
    if (from<0 || to<0 || to>=ids.length || !Number.isInteger(step) || !step) return null;
    ids.splice(from,1);
    ids.splice(to,0,id);
    return JSON.stringify({day:m.day,source:m.t.sourceKey,ids});
}

function remaining(m) {
    return (m.total-m.done)+'/'+m.total+' left';
}

function state(m, now, day, alive) {
    const {t,focus:f,task,active} = m;
    const age = now-t.sampled;
    const stale = day!==m.day || !alive || !(age>=-1 && age<=150);
    const error = !alive ? 'Lifeprint is offline' : day!==m.day ? 'Updating Today' :
        !t.apiConnected ? 'Open Super Productivity to sync' : stale ? 'Tasks need a refresh' :
        t.otherDevice ? 'Tracking on another device' : t.timerPending ? '' :
        f && (t.currentTaskId || '')!==(f.remote && !f.paused && f.phase==='work' ? f.target : '') ?
            'Focus and Super Productivity differ' :
        active && !task && !f ? 'Active task unavailable' : '';
    const running = active && !f && !error && !t.timerPending;
    const elapsed = f ? f.elapsed + (f.paused ? 0 : Math.max(0,now-f.started)) : 0;
    const limit = f ? f[f.phase]*60 : 0;
    const spent = (task?.timeSpent || 0)/1000 + (running ? Math.max(0,age) : 0);
    const time = f ? (f.phase==='ready' ? 'Ready' : duration(limit ? Math.ceil(limit-elapsed) : elapsed)) :
        running || m.paused ? duration(spent) : active ? '' : estimate(task);
    const ratio = limit ? elapsed/limit : task?.timeEstimate && (!f || f.phase==='work') ?
        (spent+(f && !f.remote ? Math.max(0,elapsed-f.elapsed) : 0))*1000/task.timeEstimate : null;
    const name = !f && !task && !active && error ? 'Lifeprint' : f ? (f.phase==='rest' ? 'Break' : clean(task?.title || f.title)) :
        task ? clean(task.title) : active ? 'Tracking' : m.total>m.done ? 'Check subtasks' : m.done+'/'+m.total+' today';
    const symbol = f ? (f.paused ? 'Ⅱ' : '▶') : error ? '!' : active ? '▶' : m.paused ? 'Ⅱ' : task ? '▷' : m.total>m.done ? '○' : '✓';
    return {error,time,name,symbol,ratio,updating:!!t.timerPending && !error};
}

// Start only after a fresh provider sample confirms the completion and stopped timer.
function confirmedNext(m,intent,now) {
    if (!intent || now>intent.until || m.day!==intent.day || m.t.sourceKey!==intent.source ||
        m.focus || !m.t.apiConnected || m.t.otherDevice || m.t.timerPending || m.active ||
        m.t.sampled<=intent.sampled || m.task?.id!==intent.next || m.task.pending) return false;
    return m.t.items.some(x=>x.id===intent.id && x.isDone && !x.pending && x.doneDay===m.day);
}

function syncDelay(data,open,last,now) {
    if (!data?.enabled || !data.auto_sync || !data.tasks.apiConnected) return Infinity;
    const gap = data.tasks.currentTaskId || data.tasks.focus || open ? 12 : 30;
    return gap-(now-Math.max(last || 0,data.tasks.sampled || 0));
}

function syncDue(data,open,last,now) {
    return syncDelay(data,open,last,now)<=0;
}

function inboxTasks(m, scheduled, query) {
    const fold = text=>text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d');
    const words = query.trim() ? fold(query).trim().split(/\s+/) : null;
    const projects = new Map((m.t.projects || []).map(p=>[p.id,clean(p.title)]));
    const blocked = new Set(m.t.inboxExcluded || []);
    for (const task of m.t.items) if (task.parentId) blocked.add(task.parentId);
    const rows = [];
    for (const task of m.t.items) {
        if (task.isDone || task.parentId || blocked.has(task.id) || !!task.dueDay!==scheduled ||
            task.dueDay>m.day) continue;
        const project = projects.get(task.projectId) || (task.projectId==='INBOX_PROJECT'?'Inbox':'');
        if (words) {
            const text = fold(clean(task.title)+' '+project);
            if (!words.every(word=>text.includes(word))) continue;
        }
        rows.push({task,project});
    }
    return rows;
}

// Leave room for Today, its pager and the panel on a 768px desktop.
function backlogPageSize(m) {
    if (m.queue.length>4 || m.focus) return 3;
    return m.queue.length>2 ? 4 : 5;
}

// A changed destination type or a right click always shows the live details first.
function openDirectly(source,links) {
    return !!source && links.length===1 && links[0].source===source;
}

// Use calendar days, independent of DST and the Cinnamon host time zone.
function shiftDay(day,delta) {
    const date=new Date(day+'T00:00:00Z');
    date.setUTCDate(date.getUTCDate()+delta);
    return date.toISOString().slice(0,10);
}

function nextMonday(day) {
    return shiftDay(day,7-(new Date(day+'T00:00:00Z').getUTCDay()+6)%7);
}

function overdueText(day,today) {
    if (!day || day>=today) return '';
    return Math.round((Date.parse(today)-Date.parse(day))/86400000)+'d overdue';
}

function calendarDays(month) {
    const first=month.slice(0,7)+'-01';
    const offset=(new Date(first+'T00:00:00Z').getUTCDay()+6)%7;
    return Array.from({length:42},(_,i)=>shiftDay(first,i-offset));
}

// Parse trailing tokens only. A leading backslash keeps a literal title.
function parseQuick(text,day) {
    let title=text.trim(), date=day, estimate=0, dated=false;
    if (title.startsWith('\\')) return {title:title.slice(1).trim(),date,estimate};
    for (let i=0;i<2;i++) {
        const length=title.match(/\s+(?:(\d{1,4})\s*(?:giờ|h)\s*)?(\d{1,5})\s*(?:phút|min|m)$/iu)
            || title.match(/\s+(\d{1,4})\s*(?:giờ|h)$/iu);
        if (length && !estimate) {
            const minutes=Number(length[1]||0)*60+Number(length[2]||0);
            if (!minutes || minutes>99999) break;
            estimate=minutes*60000;
            title=title.slice(0,length.index).trim();
            continue;
        }
        const match=title.match(/\s+(today|hôm nay|tomorrow|ngày mai|mai|ngày kia|next monday|thứ hai tới|\d{4}-\d\d-\d\d)$/iu);
        if (!match || dated) break;
        const key=match[1].toLowerCase();
        if (/^\d/.test(key)) {
            if (key<'1974-01-01' || key>'9998-12-31' || !Number.isFinite(Date.parse(key)) || shiftDay(key,0)!==key)
                return {error:'Invalid date. Use YYYY-MM-DD.'};
            date=key;
        } else if (key==='next monday' || key==='thứ hai tới') date=nextMonday(day);
        else if (key==='ngày kia') date=shiftDay(day,2);
        else if (!['today','hôm nay'].includes(key)) date=shiftDay(day,1);
        dated=true;
        title=title.slice(0,match.index).trim();
    }
    return {title,date,estimate};
}

function overdueTasks(m) {
    const blocked=new Set(m.t.inboxExcluded || []);
    for (const x of m.t.items) if (x.parentId) blocked.add(x.parentId);
    return m.t.items.filter(x=>x.dueDay && x.dueDay<m.day && !x.isDone && !x.pending &&
        !x.parentId && !blocked.has(x.id) && x.id!==m.t.currentTaskId)
        .sort((a,b)=>a.dueDay.localeCompare(b.dueDay));
}
