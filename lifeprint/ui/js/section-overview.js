(function (global) {
  'use strict';
  const byId=id=>document.getElementById(id);
  const esc=value=>global.LP_UI.esc(String(value));
  const cell=(name,value,note='')=>'<div class="kpi-cell"><span>'+esc(name)+'</span><strong>'+
    esc(value)+'</strong><small>'+esc(note)+'</small></div>';

  function buildContributionCalendarOption(tokens, contrib) {
    if (!contrib || !Array.isArray(contrib.cells) || !contrib.cells.length) return null;
    const maxK = Math.max(1, contrib.max_sources || 4);
    const pieces = [{ value: 0, label: '0', color: tokens.heat[0] }];
    if (maxK === 1) {
      pieces.push({ min: 1, label: 'Active', color: tokens.heat[4] });
    } else {
      const step = Math.max(1, maxK / 4);
      for (let i = 1; i <= 4; i++) {
        const lo = i === 1 ? 1 : Math.ceil((i - 1) * step + 0.001);
        const hi = i === 4 ? maxK : Math.max(lo, Math.floor(i * step));
        if (lo <= maxK) {
          pieces.push({
            min: lo,
            max: hi,
            label: lo === hi ? String(lo) : lo + '–' + hi,
            color: tokens.heat[i]
          });
        }
      }
    }

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const d = p.value[0];
          const k = p.value[1];
          const names = p.value[2];
          return (
            '<strong>' + global.LP_UI.esc(d) + '</strong><br/>' +
            (k > 0
              ? k + ' active source' + (k === 1 ? '' : 's') + ': ' + global.LP_UI.esc(names)
              : 'No recorded activity') +
            '<br/><span style="opacity:0.7">Click to inspect day</span>'
          );
        }
      }),
      visualMap: {
        type: 'piecewise',
        dimension: 1,
        orient: 'horizontal',
        right: 8,
        bottom: 0,
        itemWidth: 11,
        itemHeight: 11,
        textStyle: { color: tokens.sub, fontSize: 10.5 },
        pieces: pieces
      },
      calendar: {
        top: 24,
        left: 34,
        right: 12,
        cellSize: ['auto', 18],
        range: contrib.calendar_range,
        itemStyle: {
          color: tokens.heat[0],
          borderWidth: 2,
          borderColor: tokens.card
        },
        splitLine: { show: false },
        yearLabel: { show: false },
        monthLabel: { color: tokens.sub, fontSize: 10.5, nameMap: 'en' },
        dayLabel: { firstDay: 1, color: tokens.muted, fontSize: 10, nameMap: ['Sun', 'Mon', '', 'Wed', '', 'Fri', ''] }
      },
      series: [{
        type: 'heatmap',
        coordinateSystem: 'calendar',
        data: contrib.cells,
        emphasis: {
          itemStyle: {
            borderColor: tokens.text,
            borderWidth: 1.5
          }
        }
      }]
    };
  }

  const dateLabel=d=>new Date(d+'T00:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const weekdays=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
  function insights(p) {
    const s=p.overview.summary;
    const hours=p.patterns.hourly_sources?.all_timestamped?.hourly||[];
    const peak=Math.max(0,...hours),hour=hours.indexOf(peak);
    const daily=Math.max(...s.weekdays);
    const month=i=>dateLabel(s.months[i]).split(' ')[0];
    const delta=s.counts[1]-s.counts[0];
    byId('activity-insights').innerHTML=[
      cell('Most active hour',peak?String(hour).padStart(2,'0')+':00':'—',peak?peak+' timestamped events':'No timed events'),
      cell('Most active weekday',daily?weekdays[s.weekdays.indexOf(daily)]:'—',daily+' active days'),
      cell(month(1)+' vs '+month(0),s.counts[1]+' vs '+s.counts[0],s.span===1?'Active days · day 1':'Active days · first '+s.span+' days'),
      cell('Monthly change',delta>0?'+'+delta:delta, 'Active days')
    ].join('');
  }

  function render(p,actions) {
    const {summary:s,contribution:c}=p.overview;
    const recent=s.recent;
    const n=recent.filter(row=>row[1]>0).length;
    const count=rows=>rows.filter(row=>row[1]>0).length;
    const latest=count(recent.slice(-7)), prior=count(recent.slice(-14,-7));
    byId('kpi-strip').innerHTML=[
      cell('Active days',s.active,'of '+s.days+' days'),
      cell(p.window.end===p.today?'Current streak':'Ending streak',s.current,'days'),
      cell('Best streak',s.best,'days'),
      cell('Consistency',(100*s.active/s.days).toLocaleString('en-US',{maximumFractionDigits:1})+'%','of selected days')
    ].join('');
    byId('contrib-year-label').textContent=c.rolling?'Activity over the last 365 days':'Activity in '+c.calendar_year;
    byId('activity-note').textContent=dateLabel(recent[0][0])+' – '+dateLabel(recent[29][0])+
      '  ·  Active sources per day. Activity on '+n+' of 30 days. '+latest+' active days in the last week, compared with '+prior+' the week before.';
    const registry=global.LP_CHARTS.registry;
    registry.register('contribution-calendar',byId('chart-contribution-calendar'),
      tokens=>buildContributionCalendarOption(tokens,c),params=>actions.openDayDetail(params.value[0]));
    registry.register('activity-trend',byId('activity-trend'),tokens=>({
      animation:false,
      grid:{top:10,left:30,right:22,bottom:28},
      tooltip:global.LP_CHARTS.baseTooltip(tokens,{trigger:'axis',axisPointer:{type:'shadow'}}),
      xAxis:{type:'category',data:recent.map(row=>row[0]),axisLabel:{formatter:dateLabel,color:tokens.sub,hideOverlap:true}},
      yAxis:{type:'value',splitNumber:3,splitLine:{lineStyle:{color:tokens.grid}},minInterval:1,max:Math.max(1,...recent.map(r=>r[1])),axisLabel:{color:tokens.sub}},
      series:[{name:'Active sources',type:'bar',data:recent.map(row=>row[1]),barMaxWidth:24,
        itemStyle:{color:tokens.heat[3],borderRadius:[3,3,0,0]}}]
    }),params=>actions.openDayDetail(recent[params.dataIndex][0]));
  }

  global.LP_SECTION_OVERVIEW={render,insights};
})(window);
