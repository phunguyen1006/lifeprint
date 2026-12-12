/* ==========================================================================
   Lifeprint — Tasks Tab Analytics
   Sub-views: Overview (KPIs, Velocity, Backlog Status & Age)
              Projects (Project Output, Weekday Profile, Table, Est vs Actual)
              Backlog  (Overdue / Due Today Attention Queue & Recent Done)
   ========================================================================== */
(function (global) {
  'use strict';

  const localState = {
    velocityMode: 'count' // 'count' | 'focus'
  };

  function renderProjectTable(projs, tokens) {
    const tbody = document.getElementById('tasks-proj-tbody');
    if (!tbody) return;
    if (!projs.length) {
      tbody.innerHTML = '<tr><td colspan="8" style="color:var(--text-secondary)">No projects in selected filter.</td></tr>';
      return;
    }
    tbody.innerHTML = projs.map((p, idx) => {
      const col = global.LP_CHARTS.resolveSeriesColor(tokens, p.color, idx);
      return (
        '<tr>' +
          '<td><div class="table-name-cell">' +
            global.LP_UI.swatchHtml(col) +
            '<span style="font-weight:500">' + global.LP_UI.esc(p.title) + '</span>' +
          '</div></td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(p.open_count) + '</td>' +
          '<td class="num tnum">' + (p.overdue_count > 0 ? '<span style="color:var(--negative);font-weight:600">' + global.LP_UI.fmtNum(p.overdue_count) + '</span>' : '0') + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(p.due_today_count) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(p.completed_count) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.esc(p.focus_formatted || '0m') + '</td>' +
          '<td class="num tnum">' + global.LP_UI.esc(p.estimate_pair) + '</td>' +
          '<td class="num tnum">' + p.completion_share_pct.toFixed(1) + '%</td>' +
        '</tr>'
      );
    }).join('');
  }

  function renderOverdueList(items, tokens) {
    const el = document.getElementById('tasks-overdue-list');
    if (!el) return;
    if (!items.length) {
      el.innerHTML = global.LP_UI.emptyStateHtml('Queue clear', 'No overdue or due-today tasks for the active projects.');
      return;
    }
    el.innerHTML = '<div class="ledger-list">' + items.map((t, idx) => {
      const col = global.LP_CHARTS.resolveSeriesColor(tokens, t.project_color, idx);
      const pill = t.is_overdue
        ? global.LP_UI.statusPillHtml('Overdue', 'overdue')
        : global.LP_UI.statusPillHtml('Today', 'neutral');
      const estTxt = t.time_estimate_min > 0 ? (' · Est ' + global.LP_UI.fmtMinutes(t.time_estimate_min)) : '';
      return (
        '<div class="ledger-row">' +
          '<div class="ledger-main">' +
            global.LP_UI.swatchHtml(col) +
            '<div style="min-width:0">' +
              '<div class="ledger-title" title="' + global.LP_UI.esc(t.title) + '">' + global.LP_UI.esc(t.title) + '</div>' +
              '<div class="ledger-meta">' + global.LP_UI.esc(t.project_title + estTxt) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="ledger-meta tnum" style="display:flex;align-items:center;gap:8px">' +
            '<span>' + global.LP_UI.esc(t.due_day) + '</span>' +
            pill +
          '</div>' +
        '</div>'
      );
    }).join('') + '</div>';
  }

  function renderRecentList(items, tokens) {
    const el = document.getElementById('tasks-recent-list');
    if (!el) return;
    if (!items.length) {
      el.innerHTML = global.LP_UI.emptyStateHtml('No completed tasks in window', 'Complete tasks in Super Productivity or widen your date range.');
      return;
    }
    el.innerHTML = '<div class="ledger-list">' + items.map((t, idx) => {
      const col = global.LP_CHARTS.resolveSeriesColor(tokens, t.project_color, idx);
      const focusTxt = t.time_spent_min > 0 ? global.LP_UI.fmtMinutes(t.time_spent_min) : 'Untimed';
      return (
        '<div class="ledger-row">' +
          '<div class="ledger-main">' +
            global.LP_UI.swatchHtml(col) +
            '<div style="min-width:0">' +
              '<div class="ledger-title" title="' + global.LP_UI.esc(t.title) + '">' + global.LP_UI.esc(t.title) + '</div>' +
              '<div class="ledger-meta">' + global.LP_UI.esc(t.project_title) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="ledger-meta tnum" style="text-align:right">' +
            '<div style="color:var(--text-primary);font-weight:500">' + global.LP_UI.esc(t.done_day) + '</div>' +
            '<div>' + global.LP_UI.esc(focusTxt) + '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('') + '</div>';
  }

  function render(payload, actions) {
    const root = document.getElementById('workspace-tasks');
    if (!root) return;
    const tkData = payload.tasks_analytics || {};
    const compareOn = actions ? actions.getCompareEnabled() : true;
    const tokens = global.LP_CHARTS.readTokens();

    const emptyEl = document.getElementById('tasks-empty-banner');
    if (emptyEl) emptyEl.style.display = tkData.has_data ? 'none' : 'block';

    global.LP_UI.renderKpiStrip(document.getElementById('tasks-kpi-strip'), tkData.kpis || [], compareOn);
    global.LP_UI.renderInsights(document.getElementById('tasks-insights'), tkData.insights || []);

    const ds = tkData.daily_series || { dates: [], completed: [], created: [], focus_minutes: [], cumulative_completed: [] };
    const mode = localState.velocityMode;

    // 1. Velocity Chart
    global.LP_CHARTS.registry.register('chart-tasks-velocity', document.getElementById('chart-tasks-velocity'), (tk) => {
      const dates = ds.dates || [];
      if (!dates.length) return null;
      const isFocus = mode === 'focus';
      const zoom = global.LP_CHARTS.monochromeDataZoom(tk, 0, dates.length > 90 ? 60 : 0);
      const series = isFocus
        ? [{
            name: 'Focus Minutes',
            type: 'bar',
            barMaxWidth: 16,
            data: ds.focus_minutes || [],
            itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
          }]
        : [
            {
              name: 'Completed',
              type: 'bar',
              barMaxWidth: 14,
              data: ds.completed || [],
              itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
            },
            {
              name: 'Created',
              type: 'bar',
              barMaxWidth: 14,
              data: ds.created || [],
              itemStyle: { color: tk.series[2], borderRadius: [2, 2, 0, 0] }
            },
            {
              name: 'Cumulative Done',
              type: 'line',
              yAxisIndex: 1,
              showSymbol: false,
              data: ds.cumulative_completed || [],
              lineStyle: { color: tk.series[1], width: 2 },
              itemStyle: { color: tk.series[1] }
            }
          ];
      return {
        animation: !tk.reducedMotion,
        animationDuration: 240,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 30, left: 42, right: isFocus ? 16 : 44, bottom: dates.length > 90 ? 38 : 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: dates }),
        yAxis: isFocus
          ? global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Minutes', nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } })
          : [
              global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Daily', minInterval: 1, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
              global.LP_CHARTS.baseAxis(tk, 'value', { splitLine: { show: false }, minInterval: 1, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } })
            ],
        dataZoom: dates.length > 45 ? zoom : [],
        series: series
      };
    }, (params) => {
      if (params && params.name && actions && actions.openDayDetail) {
        actions.openDayDetail(params.name);
      }
    });

    // 2. Open Backlog Status
    const statusList = tkData.backlog_status || [];
    global.LP_CHARTS.registry.register('chart-tasks-status', document.getElementById('chart-tasks-status'), (tk) => {
      if (!statusList.some((r) => r.count > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        grid: { top: 18, left: 38, right: 16, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: statusList.map((r) => r.name) }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        series: [{
          name: 'Open Tasks',
          type: 'bar',
          barMaxWidth: 32,
          data: statusList.map((r, i) => ({
            value: r.count,
            itemStyle: {
              color: r.name === 'Overdue' && !global.LP_CHARTS.isMonochromeStyle(tk)
                ? tk.negative
                : tk.series[i % tk.series.length],
              borderRadius: [2, 2, 0, 0]
            }
          }))
        }]
      };
    });

    // 3. Open Backlog Age
    const ageList = tkData.backlog_age || [];
    global.LP_CHARTS.registry.register('chart-tasks-age', document.getElementById('chart-tasks-age'), (tk) => {
      if (!ageList.some((r) => r.count > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        grid: { top: 18, left: 38, right: 16, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: ageList.map((r) => r.name) }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        series: [{
          name: 'Open Tasks',
          type: 'bar',
          barMaxWidth: 30,
          data: ageList.map((r, i) => ({
            value: r.count,
            itemStyle: { color: tk.series[i % tk.series.length], borderRadius: [2, 2, 0, 0] }
          }))
        }]
      };
    });

    // 4. Project Horizontal Output Bars
    const projs = tkData.projects_breakdown || [];
    global.LP_CHARTS.registry.register('chart-tasks-projects', document.getElementById('chart-tasks-projects'), (tk) => {
      if (!projs.length) return null;
      const rev = projs.slice(0, 10).slice().reverse();
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 28, left: 112, right: 20, bottom: 24 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1 }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: rev.map((p) => p.title),
          axisLabel: { color: tk.sub, fontSize: 11, fontFamily: tk.font, width: 102, overflow: 'truncate' }
        }),
        series: [
          {
            name: 'Completed',
            type: 'bar',
            barMaxWidth: 14,
            data: rev.map((p, idx) => ({
              value: p.completed_count,
              itemStyle: { color: global.LP_CHARTS.resolveSeriesColor(tk, p.color, idx), borderRadius: [0, 2, 2, 0] }
            }))
          },
          {
            name: 'Open',
            type: 'bar',
            barMaxWidth: 14,
            data: rev.map((p) => p.open_count),
            itemStyle: { color: tk.muted, borderRadius: [0, 2, 2, 0] }
          }
        ]
      };
    });

    // 5. Weekday Completion Rhythm
    const wdList = tkData.weekday_series || [];
    global.LP_CHARTS.registry.register('chart-tasks-weekday', document.getElementById('chart-tasks-weekday'), (tk) => {
      if (!wdList.some((r) => r.completed > 0 || r.focus_minutes > 0)) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 28, left: 38, right: 42, bottom: 24 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: wdList.map((r) => r.name) }),
        yAxis: [
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Tasks', minInterval: 1, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Min', splitLine: { show: false }, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } })
        ],
        series: [
          {
            name: 'Completed',
            type: 'bar',
            barMaxWidth: 20,
            data: wdList.map((r) => r.completed),
            itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
          },
          {
            name: 'Focus (min)',
            type: 'line',
            yAxisIndex: 1,
            data: wdList.map((r) => r.focus_minutes),
            lineStyle: { color: tk.series[1], width: 2 },
            itemStyle: { color: tk.series[1] }
          }
        ]
      };
    });

    // 6. Estimate vs Actual Scatter
    const estWrap = document.getElementById('tasks-est-scatter-wrap');
    const estEmpty = document.getElementById('tasks-est-empty');
    const pts = tkData.estimate_vs_actual || [];
    if (estWrap && estEmpty) {
      estWrap.style.display = pts.length ? 'block' : 'none';
      estEmpty.style.display = pts.length ? 'none' : 'block';
    }
    global.LP_CHARTS.registry.register('chart-tasks-est-scatter', document.getElementById('chart-tasks-est-scatter'), (tk) => {
      if (!pts.length) return null;
      const maxVal = Math.max(15, ...pts.map((p) => Math.max(p.estimated_min, p.actual_min)));
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          trigger: 'item',
          formatter: (p) => {
            const d = pts[p.dataIndex];
            if (!d) return '';
            return (
              '<div style="font-weight:600;margin-bottom:2px">' + global.LP_UI.esc(d.title) + '</div>' +
              '<div>Estimated: ' + global.LP_UI.fmtMinutes(d.estimated_min) + '</div>' +
              '<div>Actual: ' + global.LP_UI.fmtMinutes(d.actual_min) + '</div>'
            );
          }
        }),
        grid: { top: 18, left: 46, right: 20, bottom: 32 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Estimated (min)', nameLocation: 'middle', nameGap: 20, min: 0, max: Math.ceil(maxVal * 1.1) }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Actual (min)', min: 0, max: Math.ceil(maxVal * 1.1) }),
        series: [
          {
            type: 'line',
            data: [[0, 0], [maxVal, maxVal]],
            symbol: 'none',
            silent: true,
            lineStyle: { color: tk.muted, width: 1, type: 'dashed' }
          },
          {
            type: 'scatter',
            symbolSize: 10,
            data: pts.map((p, idx) => ({
              value: [p.estimated_min, p.actual_min],
              itemStyle: { color: global.LP_CHARTS.resolveSeriesColor(tk, p.color, idx), opacity: 0.9 }
            }))
          }
        ]
      };
    });

    renderProjectTable(projs, tokens);
    renderOverdueList(tkData.overdue_focus || [], tokens);
    renderRecentList(tkData.recent_completed || [], tokens);
  }

  function bindControls(getPayload, actions) {
    document.querySelectorAll('.js-tasks-vel-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode') || 'count';
        localState.velocityMode = mode;
        document.querySelectorAll('.js-tasks-vel-mode').forEach((b) => {
          const active = b.getAttribute('data-mode') === mode;
          b.setAttribute('aria-pressed', String(active));
          b.classList.toggle('is-active', active);
        });
        const p = getPayload();
        if (p) render(p, actions);
      });
    });
  }

  global.LP_TAB_TASKS = {
    render: render,
    bindControls: bindControls
  };
})(window);
