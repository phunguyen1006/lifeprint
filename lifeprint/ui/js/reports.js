/* Reports reuse the dashboard date window, filter selection and native day inspector. */
(function (global) {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => global.LP_UI.esc(String(value));
  const fmt = n => n == null ? '—' : global.LP_UI.fmtMinutes(n);
  const rate = (n,d) => d ? Math.round(n*100/d)+'%' : '—';
  const sum = (rows,key) => rows.reduce((n,r)=>n+(r[key] || 0),0);
  const total = (rows,key) => rows.some(r=>r[key]!=null) ? sum(rows,key) : null;
  const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const date = key => new Date(key+'T00:00:00Z');
  const label = key => date(key).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const peak = (rows,key) => rows.reduce((a,b)=>b[key]>(a?.[key] || 0)?b:a,null);
  const heading = (title,sub='') => '<h2 class="report-heading">'+esc(title)+'</h2>'+
    (sub?'<p class="report-note">'+esc(sub)+'</p>':'');
  const strip = cells => '<div class="report-strip">'+cells.map(([name,value,note])=>
    '<div><span>'+esc(name)+'</span><strong>'+esc(value)+'</strong><small>'+esc(note || '')+'</small></div>').join('')+'</div>';
  const row = (name,value) => '<div class="report-row"><span>'+esc(name)+'</span><b>'+esc(value)+'</b></div>';
  const grid = (a,b) => '<div class="report-grid"><div>'+a+'</div><div>'+b+'</div></div>';
  const panel = body => '<div class="report-panel">'+body+'</div>';
  const empty = msg => '<p class="report-note">'+esc(msg)+'</p>';
  const tint = color => !document.documentElement.dataset.style?.startsWith('bw_') && /^#[0-9a-f]{6}$/i.test(color)?color:'var(--chart-1)';
  function bar(name,value,percent,color) {
    return '<div class="report-bar"><span>'+esc(name)+'</span><meter min="0" max="100" value="'+
      Math.max(0,Math.min(100,percent || 0))+'" style="--tone:'+tint(color)+'"></meter><b>'+esc(value)+'</b></div>';
  }
  function aggregate(rows,group) {
    const buckets=new Map();
    for (const r of rows) {
      const k=group(r.day);
      if (!buckets.has(k)) buckets.set(k,[]);
      buckets.get(k).push(r);
    }
    return Array.from(buckets,([day,values])=>({day,done:sum(values,'done'),focus:total(values,'focus'),
      active:sum(values,'active'),met:sum(values,'met'),goals:sum(values,'goals'),reading:total(values,'reading')}));
  }
  function summarize(p) {
    const all=p.life.days;
    return strip([
      ['Active days',sum(all,'active'),all.length+' days in view'],
      ['Recorded focus',fmt(total(all,'focus')),all.filter(d=>d.focus!=null).length+' recorded days'],
      ['Tasks completed',p.tasks_analytics.has_data?sum(all,'done'):'—','By completion date'],
      ['Habit consistency',rate(sum(all,'met'),sum(all,'goals')),sum(all,'met')+' of '+sum(all,'goals')+' goals']
    ]);
  }
  function records(p) {
    const all=p.life.days.map(d=>({...d,reading:p.life.reading[d.day]}));
    const months=aggregate(all,k=>k.slice(0,7));
    const weeks=aggregate(all,k=>{
      const d=date(k);
      d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
      return d.toISOString().slice(0,10);
    });
    let run=0,best=0;
    for (const r of all) {run=r.active?run+1:0;best=Math.max(best,run);}
    const focus=peak(all,'focus'), month=peak(months,'done'), reading=peak(weeks,'reading');
    const regular=months.filter(m=>m.goals).sort((a,b)=>b.met/b.goals-a.met/a.goals || b.goals-a.goals)[0];
    return heading('Personal records','Within this range. Partial weeks and months include only visible days.')+
      grid(panel(row('Longest active streak',best+' days')+row('Most focus',focus?fmt(focus.focus)+' · '+focus.day:'—')+
        row('Most reading',reading?fmt(reading.reading)+' · week of '+reading.day:'—')),
        panel(row('Most tasks',month?month.done+' · '+month.day:'—')+
        row('Best consistency',regular?rate(regular.met,regular.goals)+' · '+regular.day:'—')+
        row('Goals met',sum(all,'met'))));
  }
  function milestones(habits) {
    return habits.map(h=>{
      const n=h.progress.total;
      return panel(heading('Milestones · '+h.title,'Through today · '+n+' completed days')+
        [1,30,100].map(v=>bar(v===1?'First check-in':v+' check-ins',n>=v?'✓ Reached':n+' / '+v,100*n/v,h.progress.color)).join('')+
        [7,30].map(v=>bar(v+(h.weekly?' week':' day')+' streak',h.longest_streak>=v?'✓ Reached':h.longest_streak+' / '+v,
          100*h.longest_streak/v,h.progress.color)).join(''));
    }).join('');
  }
  let selectedDay='';
  function overview(root,p,actions) {
    const all=p.life.days, habits=p.habits_analytics.habits_breakdown;
    const calendars=p.schedule_analytics.calendars_breakdown.filter(c=>c.timed_minutes>0);
    const timeline=all.length>90?aggregate(all,k=>k.slice(0,7)):all;
    const monthly=timeline!==all;
    const max=Math.max(...timeline.map(r=>r.focus||0),1);
    const chart=timeline.map((r,i)=>{
      const value=(monthly?r.day:label(r.day))+' · '+fmt(r.focus)+' focus · '+r.done+' tasks · '+rate(r.met,r.goals)+' habits';
      return '<button class="report-column" data-i="'+i+'" title="'+esc(value)+'" aria-label="'+esc(value)+'">'+
        '<i style="height:'+(r.focus==null?0:Math.max(1,r.focus/max*100))+'%"></i>'+
        '<em style="opacity:'+(r.goals?0.12+0.88*r.met/r.goals:0)+'"></em></button>';
    }).join('');
    const hours=sum(calendars,'timed_minutes');
    const peakFocus=peak(all,'focus'),best=peak(all,'done');
    root.innerHTML=summarize(p)+
      '<div class="report-split">'+panel(heading(monthly?'Monthly rhythm':'Daily rhythm','Bars show focus time. Stronger tiles show a higher share of goals met.')+
      '<div class="report-plot">'+chart+'</div><div class="report-axis"><span>'+all[0].day+'</span><span>'+all.at(-1).day+
      '</span></div>')+'<aside class="report-panel" id="report-day" aria-live="polite"></aside></div>'+
      grid(panel(heading('Planned time by calendar','Time per calendar can overlap.')+
        (calendars.map(c=>bar(c.name,fmt(c.timed_minutes),100*c.timed_minutes/hours,c.color)).join('')||empty('No timed events in this range.'))),
        panel(heading('Habit progress','Completed goals on scheduled days.')+
        (habits.map(h=>bar(h.title,rate(h.window_completed_days,h.opportunities),h.window_adherence_pct,
          p.preferences.colors[h.auto]||h.progress.color)).join('')||empty('No active habits.'))))+
      (p.life.recommendations?.length?heading('Recent insights','Based on recent activity and current goals.')+
        p.life.recommendations.map(([title,value])=>row(title,value)).join(''):'')+
      heading('Observations')+p.life.observations.map(([title,value])=>row(title,value)).join('')+
      (peakFocus?row('Highest recorded focus · '+peakFocus.day,fmt(peakFocus.focus)):'')+
      (best?row('Most tasks completed · '+best.day,best.done):'')+
      row('Days with full calendar coverage',all.filter(d=>d.covered).length+' / '+all.length);
    const buttons=root.querySelectorAll('.report-column');
    function select(i) {
      const item=timeline[i];
      selectedDay=item.day;
      const rows=monthly?all.filter(r=>r.day.startsWith(item.day)):[item];
      buttons.forEach((b,j)=>b.setAttribute('aria-pressed',i===j?'true':'false'));
      $('report-day').innerHTML=heading(item.day)+
        row(rows.every(d=>d.covered)?'Planned':'Visible plans',fmt(total(rows,'planned')))+
        row('Focus',fmt(item.focus))+row('Completed tasks',p.tasks_analytics.has_data?item.done:'—')+
        row('Habits',rate(item.met,item.goals))+
        (monthly?row('Active days',item.active):'<button class="ctrl-btn" type="button">Activity details</button>');
      if (!monthly) $('report-day').querySelector('button').onclick=()=>actions.openDayDetail(item.day);
    }
    buttons.forEach((b,i)=>b.onclick=()=>select(i));
    const idx=timeline.findIndex(r=>r.day===selectedDay);
    select(idx<0?timeline.length-1:idx);
  }
  function connections(p) {
    let root=$('life-pairs');
    if (!root) {
      root=document.createElement('div');
      root.id='life-pairs';
      $('sec-correlations').prepend(root);
    }
    const pairs=p.life.comparisons;
    root.innerHTML=heading('Across your day','Daily averages through yesterday. At least three observations per group. Associations do not establish cause.')+
      (pairs.length?'<div class="report-grid">'+pairs.map(pair=>panel(heading(pair.label)+pair.split.map((title,i)=>
        bar(title+' · n = '+pair.samples[i],pair.unit==='min'?fmt(pair.means[i]):pair.means[i]+' '+pair.unit,
          100*pair.means[i]/Math.max(...pair.means,1))).join(''))).join('')+'</div>':empty('More observations are needed for a comparison.'));
  }
  function yearReport(root,p) {
    const months=aggregate(p.life.days,k=>k.slice(0,7));
    const max=Math.max(1,...months.map(m=>m.focus||0));
    root.innerHTML='<div class="year-heading"><h2>'+p.window.start.slice(0,4)+' in review</h2>'+
      '<button class="ctrl-btn" type="button">Print or save PDF</button></div>'+summarize(p)+
      panel(heading('Month by month')+'<div class="month-list">'+months.map(m=>
        '<div>'+bar(m.day,fmt(m.focus),100*m.focus/max)+row(p.tasks_analytics.has_data?m.done+' tasks':'— tasks',rate(m.met,m.goals)+' habits')+'</div>').join('')+'</div>')+
      records(p);
    root.querySelector('button').onclick=()=>window.print();
  }
  let startHour=7,endHour=23;
  function schedule(root,p) {
    const load=p.schedule_analytics.load;
    root.innerHTML=panel('<div class="load-hours">'+heading('Time available')+
      '<label>From <select class="ctrl-date" id="wake-hour"></select></label>'+
      '<label>To <select class="ctrl-date" id="rest-hour"></select></label></div><div id="load-results"></div>');
    const choose=(id,lo,hi,value)=>{
      const select=$(id);
      for(let i=lo;i<=hi;i++) select.add(new Option(String(i).padStart(2,'0')+':00',i));
      select.value=value;
      select.onchange=()=>{
        startHour=Number($('wake-hour').value);
        endHour=Number($('rest-hour').value);
        redraw();
      };
    };
    function redraw() {
      if (endHour<=startHour) {
        $('load-results').innerHTML=empty('Choose an end time after the start.');
        return;
      }
      const covered=load.filter(d=>d.covered);
      const capacity=covered.length*(endHour-startHour)*60;
      let occupied=0;
      for (const day of covered) {
        let tail=startHour*60;
        for (const [a,b] of day.intervals) {
          occupied+=Math.max(0,Math.min(endHour*60,b)-Math.max(tail,a));
          tail=Math.max(tail,b);
        }
      }
      const match=covered.filter(d=>d.focus!=null);
      const overlap=load.filter(d=>d.overlap>0);
      $('load-results').innerHTML=strip([
        ['Planned',fmt(total(load,'busy')),'Overlaps merged'],
        ['Free time',fmt(capacity?capacity-occupied:null),covered.length+' fully covered days'],
        ['Schedule density',rate(occupied,capacity),'Within selected hours'],
        ['Overlapping time',fmt(total(load,'busy')==null?null:sum(load,'overlap')),overlap.length+' days']
      ])+row('Planned vs recorded focus · '+match.length+' matched days',fmt(total(match,'busy'))+' / '+fmt(total(match,'focus')))+
      (overlap.length?'<details><summary>Days with overlapping events</summary>'+overlap.map(d=>row(d.date,fmt(d.overlap))).join('')+'</details>':'');
    }
    choose('wake-hour',0,23,startHour);
    choose('rest-hour',1,24,endHour);
    redraw();
  }
  function languages(node, data) {
    const hsk = data.filter(r=>r.source==='study4' && r.kind==='test');
    const ielts = data.filter(r=>r.source==='metroielts' && r.kind==='test');
    const daily = data.filter(r=>r.source==='metroielts' && r.kind==='day');
    const elapsed = seconds => Math.floor(seconds/60)+'m '+String(seconds%60).padStart(2,'0')+'s';
    const stamp = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    function score(r) {
      if (r.kind==='day') return [r.minutes+' / '+r.goal+' min'];
      if (r.band != null) return ['Band '+r.band.toFixed(1)];
      const marks = r.correct+'/'+r.total;
      // STUDY4 reports accuracy over attempted questions. History alone lacks skips.
      const study = r.source==='study4';
      if (study && r.skipped == null) return [marks];
      const answered = study ? r.total - r.skipped : r.total;
      if (!answered) return [marks];
      return [marks,Number((100*r.correct/answered).toFixed(1))+'%'+(study ? ' accuracy' : '')];
    }
    function entry(r) {
      const progress = r.kind==='day';
      const title = r.test || r.skill;
      const note = r.observed ? 'Date seen' : r.estimatedYear ? 'Year inferred' : '';
      const when = '<time datetime="'+esc(r.day)+'">'+esc(stamp.format(date(r.day)))+'</time>';
      const context = [r.test && r.skill, r.duration != null && elapsed(r.duration), note].filter(Boolean);
      const subtitle = progress ? '' : '<small>'+when+esc(context.map(s=>' · '+s).join(''))+'</small>';
      const [result, accuracy] = score(r);
      const extra = r.streak != null ? r.streak+'-day streak' : accuracy;
      const key = r.source+':'+r.id;
      return '<details class="language-record" data-record="'+esc(key)+'"><summary>'+
        '<span>'+(progress ? when : esc(title))+subtitle+'</span>'+
        '<span class="language-score"><b>'+esc(result)+'</b>'+(extra ? '<small>'+esc(extra)+'</small>' : '')+'</span></summary>'+
        '<div class="language-breakdown">'+
        (r.target != null ? row('Target band',r.target.toFixed(1)) : '')+
        (r.skipped != null ? row('Questions answered',(r.total-r.skipped)+' / '+r.total) : '')+
        (r.wrong != null ? row('Incorrect / skipped',r.wrong+' / '+r.skipped) : '')+
        (r.sections || []).map(s=>bar(s.name,s.correct+'/'+(s.correct+s.wrong+s.skipped),
          100*s.correct/(s.correct+s.wrong+s.skipped || 1),'var(--focus-ring)')).join('')+
        row(progress ? 'Daily record ID' : 'Result ID',key)+'</div></details>';
    }
    function group(name, source, tests, duration, hint, progress='') {
      const count = tests.length+' attempt'+(tests.length===1 ? '' : 's');
      const summary = [tests.length ? count : '',duration].filter(Boolean).join(' · ');
      return '<section class="language-group"><header><h2>'+name+' <small>'+source+'</small></h2>'+
        '<span>'+esc(summary)+'</span></header>'+
        (tests.length ? tests.map(entry).join('') : empty(hint))+progress+'</section>';
    }
    const expanded = new Set(Array.from(node.querySelectorAll('details[open]'),d=>d.dataset.record));
    const progress = daily.length ? '<h3>Daily practice</h3>'+daily.map(entry).join('') : '';
    node.innerHTML = '<div class="language-grid">'+
      group('HSK','STUDY4',hsk,hsk.length>1 ? elapsed(sum(hsk,'duration'))+' total' : '',
        'No results in this period. Open an HSK result on STUDY4 to sync it.')+
      group('IELTS','Metro IELTS',ielts,daily.length ? fmt(sum(daily,'minutes'))+' recorded' : '',
        'No test results in this period. Open Progress → Test history on Metro IELTS to sync them.',progress)+'</div>';
    node.querySelectorAll('details').forEach(d=>{ d.open=expanded.has(d.dataset.record); });
  }
  function render(p,section,actions) {
    const h=p.habits_analytics;
    if (section==='sec-life') overview($(section),p,actions);
    if (section==='sec-languages') languages($(section),p.languages || []);
    if (section==='sec-correlations') connections(p);
    if (section==='sec-year') yearReport($(section),p);
    if (section==='sec-best') $(section).innerHTML=records(p)+heading('Milestones')+
      '<div class="report-grid">'+(milestones(h.habits_breakdown)||empty('Add a habit to track milestones.'))+'</div>';
    if (section==='sec-sched-overview') schedule($('sched-extra'),p);
    if (section==='sec-tasks-overview') {
      const f=p.tasks_analytics.flow;
      $('tasks-extra').innerHTML=strip([
        ['Completion rate',rate(f.due_done,f.due),f.due+' tasks due in range'],
        ['Overdue rate',rate(f.overdue,f.open),f.open+' open now'],
        ['On time',rate(f.on_time,f.dated),f.dated+' completions with a due date'],
        ['Daily focus',fmt(f.daily_focus),'Average on recorded days']
      ]);
    }
    if (section==='sec-habits-overview') {
      const items=h.habits_breakdown;
      $('habits-extra').innerHTML=items.length===1?items.map(item=>{
        const data=item.progress;
        if (!data) return '';
        const most=Math.max(...data.missed);
        return grid(panel(heading(item.title,'Completion on recorded or manual goal days through '+p.window.end)+
          row('7 / 30 / 90 days',data.rates.map(n=>n==null?'—':n+'%').join('  /  '))+
          row('Recovery on next scheduled day',rate(data.recovered,data.attempts)+' · '+data.attempts+' chances')+
          row('Perfect weeks',data.perfect)+row('Most missed',most?days.filter((_,i)=>data.missed[i]===most).join(', '):'—')+
          row('Total logged',item.window_total_formatted+' '+item.unit)),milestones([item]));
      }).join(''):empty('Select one habit above for recovery, weekday patterns and milestones. Shift-click to compare several.');
    }
  }
  global.LP_REPORTS={render};
})(window);
