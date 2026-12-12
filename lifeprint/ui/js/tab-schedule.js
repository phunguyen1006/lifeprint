/* ==========================================================================
   Lifeprint — Calendar (Schedule) Tab Analytics
   Sub-views: Overview (KPIs, Daily Load, Calendar Mix, Upcoming)
              Patterns  (Hourly Starts, Weekday Load, Duration, Busiest Days)
              Calendars (Weekly Cadence & Per-Calendar Table)
   ========================================================================== */
(function (global) {
  'use strict';

  const localState = {
    timelineMetric: 'hours' // 'hours' | 'events'
  };

  function renderCalendarTable(cals, tokens) {
    const tbody = document.getElementById('sched-cal-tbody');
    if (!tbody) return;
    if (!cals.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--text-secondary)">No calendars in selected filter.</td></tr>';
      return;
    }
    tbody.innerHTML = cals.map((c, idx) => {
      const col = global.LP_CHARTS.resolveSeriesColor(tokens, c.color, idx);
      return (
        '<tr>' +
          '<td><div class="table-name-cell">' +
            global.LP_UI.swatchHtml(col) +
            '<span style="font-weight:500">' + global.LP_UI.esc(c.name) + '</span>' +
          '</div></td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(c.events) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(c.timed_events) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(c.all_day_events) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.esc(c.timed_formatted || '0m') + '</td>' +
          '<td class="num tnum">' + c.share_pct.toFixed(1) + '%</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderUpcomingList(items, tokens) {
    const el = document.getElementById('sched-upcoming-list');
    if (!el) return;
    if (!items.length) {
      el.innerHTML = global.LP_UI.emptyStateHtml('No upcoming events', 'Nothing scheduled over the next 14 days for the active calendars.');
      return;
    }
    el.innerHTML = '<div class="ledger-list">' + items.map((ev, idx) => {
      const col = global.LP_CHARTS.resolveSeriesColor(tokens, ev.calendar_color, idx);
      const timeLabel = ev.all_day
        ? 'All day'
        : ((ev.start_time || '') + (ev.end_time ? ' – ' + ev.end_time : ''));
      const subParts = [ev.calendar_name, ev.recurrence].filter(Boolean);
      return (
        '<div class="ledger-row">' +
          '<div class="ledger-main">' +
            global.LP_UI.swatchHtml(col) +
            '<div style="min-width:0">' +
              '<div class="ledger-title" title="' + global.LP_UI.esc(ev.summary) + '">' + global.LP_UI.esc(ev.summary) + '</div>' +
              '<div class="ledger-meta">' + global.LP_UI.esc(subParts.join(' · ')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="ledger-meta tnum" style="text-align:right">' +
            '<div style="color:var(--text-primary);font-weight:500">' + global.LP_UI.esc(ev.date) + '</div>' +
            '<div>' + global.LP_UI.esc(timeLabel) + '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('') + '</div>';
  }

  function renderBusiestDays(days, actions) {
    const el = document.getElementById('sched-busiest-list');
    if (!el) return;
    if (!days.length) {
      el.innerHTML = global.LP_UI.emptyStateHtml('No scheduled days in window', 'Expand your date preset or adjust calendar filters.');
      return;
    }
    el.innerHTML = '<div class="ledger-list">' + days.map((d) => (
      '<div class="ledger-row js-sched-day-row" data-date="' + global.LP_UI.esc(d.date) + '" style="cursor:pointer">' +
        '<div class="ledger-main">' +
          '<div style="min-width:0">' +
            '<div class="ledger-title tnum">' + global.LP_UI.esc(d.date) + '</div>' +
            '<div class="ledger-meta" style="overflow:hidden;text-overflow:ellipsis;max-width:340px">' +
              global.LP_UI.esc(d.preview || '') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="ledger-meta tnum" style="text-align:right">' +
          '<div style="color:var(--text-primary);font-weight:600">' + global.LP_UI.esc(d.timed_formatted || '0m') + '</div>' +
          '<div>' + global.LP_UI.fmtNum(d.events) + ' event' + (d.events === 1 ? '' : 's') + '</div>' +
        '</div>' +
      '</div>'
    )).join('') + '</div>';

    el.querySelectorAll('.js-sched-day-row').forEach((row) => {
      row.addEventListener('click', () => {
        const dt = row.getAttribute('data-date');
        if (dt && actions && actions.openDayDetail) actions.openDayDetail(dt);
      });
    });
  }

  function render(payload, actions) {
    const root = document.getElementById('workspace-schedule');
    if (!root) return;
    const sched = payload.schedule_analytics || {};
    const compareOn = actions ? actions.getCompareEnabled() : true;
    const tokens = global.LP_CHARTS.readTokens();

    const emptyEl = document.getElementById('sched-empty-banner');
    if (emptyEl) emptyEl.style.display = sched.has_data ? 'none' : 'block';

    // KPIs & Insights
    global.LP_UI.renderKpiStrip(document.getElementById('sched-kpi-strip'), sched.kpis || [], compareOn);
    global.LP_UI.renderInsights(document.getElementById('sched-insights'), sched.insights || []);

    const ds = sched.daily_series || { dates: [], events: [], timed_hours: [], all_day: [], rolling_hours: [] };
    const tlMode = localState.timelineMetric;

    // 1. Daily Scheduled Load / Volume Chart
    global.LP_CHARTS.registry.register('chart-sched-timeline', document.getElementById('chart-sched-timeline'), (tk) => {
      const dates = ds.dates || [];
      if (!dates.length) return null;
      const isHours = tlMode === 'hours';
      const vals = isHours ? (ds.timed_hours || []) : (ds.events || []);
      const zoom = global.LP_CHARTS.monochromeDataZoom(tk, 0, dates.length > 90 ? 60 : 0);
      const series = [
        {
          name: isHours ? 'Scheduled Hours' : 'Total Events',
          type: 'bar',
          data: vals,
          barMaxWidth: 16,
          itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
        }
      ];
      if (isHours && (ds.rolling_hours || []).length) {
        series.push({
          name: '7d Average',
          type: 'line',
          data: ds.rolling_hours,
          smooth: true,
          showSymbol: false,
          lineStyle: { color: tk.series[1], width: 2, type: 'dashed' },
          itemStyle: { color: tk.series[1] }
        });
      }
      return {
        animation: !tk.reducedMotion,
        animationDuration: 240,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          trigger: 'axis',
          axisPointer: { type: 'shadow' }
        }),
        legend: {
          top: 0,
          right: 4,
          textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font }
        },
        grid: { top: 30, left: 44, right: 16, bottom: dates.length > 90 ? 38 : 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: dates }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', {
          name: isHours ? 'Hours' : 'Events',
          nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font },
          minInterval: isHours ? undefined : 1
        }),
        dataZoom: dates.length > 45 ? zoom : [],
        series: series
      };
    }, (params) => {
      if (params && params.name && actions && actions.openDayDetail) {
        actions.openDayDetail(params.name);
      }
    });

    // 2. Calendar Mix Horizontal Bars
    const cals = sched.calendars_breakdown || [];
    global.LP_CHARTS.registry.register('chart-sched-cal-bars', document.getElementById('chart-sched-cal-bars'), (tk) => {
      if (!cals.length) return null;
      const top = cals.slice(0, 10).slice().reverse();
      return {
        animation: !tk.reducedMotion,
        animationDuration: 240,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: (list) => {
            const p = list && list[0];
            if (!p) return '';
            const item = top[p.dataIndex];
            return (
              '<div style="font-weight:600;margin-bottom:2px">' + global.LP_UI.esc(item.name) + '</div>' +
              '<div>' + global.LP_UI.esc(item.timed_formatted || '0m') + ' timed · ' +
              global.LP_UI.fmtNum(item.events) + ' events (' + item.share_pct + '%)</div>'
            );
          }
        }),
        grid: { top: 8, left: 116, right: 32, bottom: 20 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: top.map((c) => c.name),
          axisLabel: { color: tk.sub, fontSize: 11, fontFamily: tk.font, width: 106, overflow: 'truncate' }
        }),
        series: [{
          name: 'Events',
          type: 'bar',
          barMaxWidth: 16,
          data: top.map((c, idx) => ({
            value: c.events,
            itemStyle: {
              color: global.LP_CHARTS.resolveSeriesColor(tk, c.color, idx),
              borderRadius: [0, 2, 2, 0]
            }
          }))
        }]
      };
    });

    renderUpcomingList(sched.upcoming_events || [], tokens);
    renderBusiestDays(sched.busiest_days || [], actions);
    renderCalendarTable(cals, tokens);

    // 3. Hourly Distribution (0..23)
    const hours = sched.hourly_starts || [];
    global.LP_CHARTS.registry.register('chart-sched-hourly', document.getElementById('chart-sched-hourly'), (tk) => {
      if (!hours.some((v) => v > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        grid: { top: 18, left: 36, right: 14, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':00')
        }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        series: [{
          name: 'Event Starts',
          type: 'bar',
          data: hours,
          barMaxWidth: 14,
          itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
        }]
      };
    });

    // 4. Weekday Schedule Load
    const wdLoad = sched.weekday_load || [];
    global.LP_CHARTS.registry.register('chart-sched-weekday', document.getElementById('chart-sched-weekday'), (tk) => {
      if (!wdLoad.some((r) => r.events > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 28, left: 40, right: 40, bottom: 24 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: wdLoad.map((r) => r.name) }),
        yAxis: [
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Hours', nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Events', splitLine: { show: false }, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font }, minInterval: 1 })
        ],
        series: [
          {
            name: 'Avg Hours / Day',
            type: 'bar',
            barMaxWidth: 20,
            data: wdLoad.map((r) => r.avg_hours),
            itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
          },
          {
            name: 'Total Events',
            type: 'line',
            yAxisIndex: 1,
            data: wdLoad.map((r) => r.events),
            lineStyle: { color: tk.series[1], width: 2 },
            itemStyle: { color: tk.series[1] }
          }
        ]
      };
    });

    // 5. Duration Buckets
    const durs = sched.duration_buckets || [];
    global.LP_CHARTS.registry.register('chart-sched-duration', document.getElementById('chart-sched-duration'), (tk) => {
      if (!durs.some((r) => r.count > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        grid: { top: 18, left: 38, right: 16, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: durs.map((r) => r.name) }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        series: [{
          name: 'Events',
          type: 'bar',
          barMaxWidth: 28,
          data: durs.map((r, i) => ({
            value: r.count,
            itemStyle: { color: tk.series[i % tk.series.length], borderRadius: [2, 2, 0, 0] }
          }))
        }]
      };
    });

    // 6. Weekly Cadence
    const wk = sched.weekly_series || { labels: [], events: [], hours: [] };
    global.LP_CHARTS.registry.register('chart-sched-weekly', document.getElementById('chart-sched-weekly'), (tk) => {
      if (!(wk.labels || []).length) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 28, left: 42, right: 42, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: wk.labels }),
        yAxis: [
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Hours', nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Events', splitLine: { show: false }, minInterval: 1, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } })
        ],
        series: [
          {
            name: 'Timed Hours',
            type: 'bar',
            barMaxWidth: 20,
            data: wk.hours,
            itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
          },
          {
            name: 'Events',
            type: 'line',
            yAxisIndex: 1,
            data: wk.events,
            lineStyle: { color: tk.series[1], width: 2 },
            itemStyle: { color: tk.series[1] }
          }
        ]
      };
    });
  }

  function bindControls(getPayload, actions) {
    document.querySelectorAll('.js-sched-tl-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode') || 'hours';
        localState.timelineMetric = mode;
        document.querySelectorAll('.js-sched-tl-mode').forEach((b) => {
          const active = b.getAttribute('data-mode') === mode;
          b.setAttribute('aria-pressed', String(active));
          b.classList.toggle('is-active', active);
        });
        const p = getPayload();
        if (p) render(p, actions);
      });
    });
  }

  global.LP_TAB_SCHEDULE = {
    render: render,
    bindControls: bindControls
  };
})(window);
