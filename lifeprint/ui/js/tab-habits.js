/* ==========================================================================
   Lifeprint — Habits Tab Analytics & Interactive Check-in
   Sub-views:
     Overview          (KPIs, Interactive Check-in + 14d Strip, Daily Adherence)
     Trends            (Per-Habit Rolling 7d Lines, Weekly Volume, Weekday Profile)
     Streaks           (Active vs Longest Streak Bars & Compliance Table)
     Matrix & Heatmap  (Habit x Day 35d Matrix + Adherence Calendar Heatmap)
   ========================================================================== */
(function (global) {
  'use strict';

  const localState = {
    adherenceMode: 'pct', // 'pct' | 'count'
    newHabitType: 'ClickCounter',
    addBarOpen: false
  };

  function runHabitAction(actions, body) {
    if (!actions || !actions.habitAction) return;
    actions.habitAction(body).catch(() => {});
  }

  function renderHabitCards(habits, actions, todayStr) {
    const el = document.getElementById('habits-breakdown-list');
    if (!el) return;
    if (!habits.length) {
      el.innerHTML = global.LP_UI.emptyStateHtml('No habits matching filter', 'Click "+ New Habit" above or enable "Show inactive" to display paused habits.');
      return;
    }
    el.innerHTML = '<div class="habit-card-list">' + habits.map((h) => {
      const doneCls = h.today_done ? ' is-done' : '';
      const mark = h.today_done ? '✓' : '○';
      const inactiveNote = h.is_enabled ? '' : ' · Inactive';
      const customNote = h.today_status ? ' · ' + h.today_status : (h.source === 'local' ? ' · Custom' : '');
      const editable = !h.today_status && h.is_enabled;
      const stepDelta = Number(h.step_delta || 1);
      const minusDisabled = (h.today_value || 0) <= 0 ? ' disabled' : '';
      const plusLabel = h.unit_kind === 'duration_ms' ? '+' + stepDelta / 60000 + 'm' : '+1';
      const archive = h.source === 'local' && h.today_status !== 'Timer running'
        ? '<button type="button" class="ctrl-btn habit-step-btn js-habit-archive" data-habit="' +
            global.LP_UI.esc(h.id) + '" data-enable="' + !h.is_enabled + '">' +
            (h.is_enabled ? 'Archive' : 'Restore') + '</button>'
        : '';

      return (
        '<div class="habit-card-row">' +
          '<div class="habit-row-title">' +
            '<button type="button" ' + (editable ? '' : 'disabled ') + 'class="habit-mark habit-mark-btn js-habit-toggle' + doneCls +
              '" data-habit="' + global.LP_UI.esc(h.id) + '" data-day="' + global.LP_UI.esc(todayStr) +
              '" aria-pressed="' + (h.today_done ? 'true' : 'false') +
              '" title="' + (h.today_done ? 'Uncheck today' : 'Mark goal completed today') +
              '" aria-label="Toggle ' + global.LP_UI.esc(h.title) + '">' + mark + '</button>' +
            '<div style="min-width:0">' +
              '<div class="ledger-title" title="' + global.LP_UI.esc(h.title) + '">' + global.LP_UI.esc(h.title) + '</div>' +
              '<div class="ledger-meta">Goal: ' + global.LP_UI.esc(h.goal_formatted + (h.unit ? ' ' + h.unit : '') + inactiveNote + customNote) + '</div>' +
              (h.activity?.length ? '<details class="ledger-meta"><summary>Activity on goal days</summary>' +
                h.activity.map(a => '<div>' + global.LP_UI.esc(a.label) + ' · ' + a.met + ' vs ' + a.other +
                  ' ' + global.LP_UI.esc(a.unit) + ' per day (' + a.met_days + ' vs ' + a.other_days + ' recorded days)</div>').join('') +
                '<div>Goal met vs unmet. Only dates with recorded activity are compared.</div></details>' : '') +
            '</div>' +
          '</div>' +
          '<div title="Last 14 days">' +
            global.LP_UI.habitStripHtml(h.recent_14d, h.id, h.title) +
          '</div>' +
          '<div class="habit-stats-inline tnum">' +
            '<span>Today <strong>' + global.LP_UI.esc(h.today_formatted) + '</strong></span>' +
            '<span>Streak <strong>' + h.current_streak + (h.weekly ? 'w' : 'd') + '</strong></span>' +
            '<span>Best <strong>' + h.longest_streak + (h.weekly ? 'w' : 'd') + '</strong></span>' +
            '<span>Period <strong>' + h.window_adherence_pct.toFixed(0) + '%</strong></span>' +
            '<div class="habit-stepper-group">' +
              (editable && h.streak_min_value > 1 ? '<button type="button" class="ctrl-btn habit-step-btn js-habit-step" data-habit="' + global.LP_UI.esc(h.id) +
                '" data-delta="' + (-stepDelta) + '" data-day="' + global.LP_UI.esc(todayStr) + '"' + minusDisabled +
                ' title="Decrease today" aria-label="Decrease ' + global.LP_UI.esc(h.title) + '">−</button>' +
              '<button type="button" class="ctrl-btn habit-step-btn js-habit-step" data-habit="' + global.LP_UI.esc(h.id) +
                '" data-delta="' + stepDelta + '" data-day="' + global.LP_UI.esc(todayStr) +
                '" title="Add ' + plusLabel + ' today" aria-label="Add ' + plusLabel + ' to ' + global.LP_UI.esc(h.title) + '">' + plusLabel + '</button>' : '') + archive +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }).join('') + '</div>';

    el.querySelectorAll('.js-habit-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        runHabitAction(actions, {
          action: 'toggle',
          habit_id: btn.getAttribute('data-habit'),
          day: btn.getAttribute('data-day')
        });
      });
    });
    el.querySelectorAll('.js-habit-step').forEach((btn) => {
      btn.addEventListener('click', () => {
        runHabitAction(actions, {
          action: 'step',
          habit_id: btn.getAttribute('data-habit'),
          delta: Number(btn.getAttribute('data-delta')),
          day: btn.getAttribute('data-day')
        });
      });
    });
    el.querySelectorAll('.js-habit-dot-cell').forEach((btn) => {
      btn.addEventListener('click', () => {
        runHabitAction(actions, {
          action: 'toggle',
          habit_id: btn.getAttribute('data-habit'),
          day: btn.getAttribute('data-day')
        });
      });
    });
    el.querySelectorAll('.js-habit-archive').forEach((btn) => {
      btn.addEventListener('click', () => {
        runHabitAction(actions, {
          action: 'enable', enabled: btn.getAttribute('data-enable') === 'true',
          habit_id: btn.getAttribute('data-habit')
        });
      });
    });
  }

  function renderHabitTable(habits) {
    const tbody = document.getElementById('habits-table-tbody');
    if (!tbody) return;
    if (!habits.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="color:var(--text-secondary)">No habits in current filter.</td></tr>';
      return;
    }
    tbody.innerHTML = habits.map((h) => (
      '<tr>' +
        '<td><div style="font-weight:500">' + global.LP_UI.esc(h.title) +
          (h.is_enabled ? '' : ' <span style="color:var(--text-muted);font-size:11.5px">(Inactive)</span>') +
          (h.source === 'local' ? ' <span style="color:var(--text-muted);font-size:11.5px">(Custom)</span>' : '') +
        '</div></td>' +
        '<td class="num tnum">' + global.LP_UI.esc(h.goal_formatted) + '</td>' +
        '<td class="num tnum">' + global.LP_UI.esc(h.today_formatted) + '</td>' +
        '<td class="num tnum">' + h.current_streak + (h.weekly ? 'w' : 'd') + '</td>' +
        '<td class="num tnum">' + h.longest_streak + (h.weekly ? 'w' : 'd') + '</td>' +
        '<td class="num tnum">' + global.LP_UI.fmtNum(h.window_completed_days) + 'd</td>' +
        '<td class="num tnum">' + h.window_adherence_pct.toFixed(1) + '%</td>' +
      '</tr>'
    )).join('');
  }

  function render(payload, actions) {
    const root = document.getElementById('workspace-habits');
    if (!root) return;
    const hb = payload.habits_analytics || {};
    const compareOn = actions ? actions.getCompareEnabled() : true;
    const todayStr = payload.today || '';

    const emptyEl = document.getElementById('habits-empty-banner');
    if (emptyEl) emptyEl.style.display = hb.has_data ? 'none' : 'block';

    global.LP_UI.renderKpiStrip(document.getElementById('habits-kpi-strip'), hb.kpis || [], compareOn);
    global.LP_UI.renderInsights(document.getElementById('habits-insights'), hb.insights || []);

    renderHabitCards(hb.habits_breakdown || [], actions, todayStr);
    renderHabitTable(hb.habits_breakdown || []);

    const ds = hb.daily_series || { dates: [], completed: [], adherence_pct: [], adherence_ma7: [] };
    const mode = localState.adherenceMode;

    // 1. Daily Adherence % / Check-in Count Chart
    global.LP_CHARTS.registry.register('chart-habits-adherence', document.getElementById('chart-habits-adherence'), (tk) => {
      const dates = ds.dates || [];
      if (!dates.length) return null;
      const isPct = mode === 'pct';
      const zoom = global.LP_CHARTS.monochromeDataZoom(tk, 0, dates.length > 90 ? 60 : 0);
      const series = isPct
        ? [
            {
              name: 'Daily Adherence %',
              type: 'bar',
              barMaxWidth: 14,
              data: ds.adherence_pct || [],
              itemStyle: { color: tk.series[0], opacity: 0.85, borderRadius: [2, 2, 0, 0] }
            },
            {
              name: '7d Moving Avg',
              type: 'line',
              smooth: true,
              showSymbol: false,
              data: ds.adherence_ma7 || [],
              lineStyle: { color: tk.series[1], width: 2 },
              itemStyle: { color: tk.series[1] }
            }
          ]
        : [
            {
              name: 'Completed Check-ins',
              type: 'bar',
              barMaxWidth: 16,
              data: ds.completed || [],
              itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
            }
          ];
      return {
        animation: !tk.reducedMotion,
        animationDuration: 240,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 30, left: 40, right: 16, bottom: dates.length > 90 ? 38 : 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: dates }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', isPct ? { min: 0, max: 100, axisLabel: { formatter: '{value}%', color: tk.sub, fontSize: 11, fontFamily: tk.font } } : { minInterval: 1 }),
        dataZoom: dates.length > 45 ? zoom : [],
        series: series
      };
    }, (params) => {
      if (params && params.name && actions && actions.openDayDetail) {
        actions.openDayDetail(params.name);
      }
    });

    // 2. Per-Habit 7d Rolling Trajectory Lines (Trends sub-view)
    const rolling = hb.per_habit_rolling || [];
    global.LP_CHARTS.registry.register('chart-habits-lines', document.getElementById('chart-habits-lines'), (tk) => {
      const dates = ds.dates || [];
      if (!dates.length || !rolling.length) return null;
      const zoom = global.LP_CHARTS.monochromeDataZoom(tk, 0, dates.length > 90 ? 60 : 0);
      const useDashes = global.LP_CHARTS.isMonochromeStyle(tk);
      return {
        animation: !tk.reducedMotion,
        animationDuration: 240,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis' }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 32, left: 40, right: 16, bottom: dates.length > 90 ? 38 : 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: dates }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', {
          min: 0,
          max: 100,
          axisLabel: { formatter: '{value}%', color: tk.sub, fontSize: 11, fontFamily: tk.font }
        }),
        dataZoom: dates.length > 45 ? zoom : [],
        series: rolling.map((item, idx) => ({
          name: item.title,
          type: 'line',
          smooth: true,
          showSymbol: dates.length <= 20,
          symbol: global.LP_CHARTS.SYMBOLS[idx % global.LP_CHARTS.SYMBOLS.length],
          symbolSize: 5,
          data: item.ma7 || [],
          lineStyle: {
            color: tk.series[idx % tk.series.length],
            width: 2,
            type: useDashes ? global.LP_CHARTS.LINE_STYLES[idx % global.LP_CHARTS.LINE_STYLES.length] : 'solid'
          },
          itemStyle: { color: tk.series[idx % tk.series.length] }
        }))
      };
    });

    // 3. Weekly Adherence Volume (Trends sub-view)
    const wk = hb.weekly_series || { labels: [], done: [], missed: [], adherence_pct: [] };
    global.LP_CHARTS.registry.register('chart-habits-weekly', document.getElementById('chart-habits-weekly'), (tk) => {
      if (!(wk.labels || []).length) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 30, left: 38, right: 42, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: wk.labels }),
        yAxis: [
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Count', minInterval: 1, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
          global.LP_CHARTS.baseAxis(tk, 'value', { name: 'Rate', min: 0, max: 100, splitLine: { show: false }, axisLabel: { formatter: '{value}%', color: tk.sub, fontSize: 11, fontFamily: tk.font }, nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } })
        ],
        series: [
          {
            name: 'Completed',
            type: 'bar',
            stack: 'wk',
            barMaxWidth: 20,
            data: wk.done || [],
            itemStyle: { color: tk.series[0] }
          },
          {
            name: 'Missed',
            type: 'bar',
            stack: 'wk',
            barMaxWidth: 20,
            data: wk.missed || [],
            itemStyle: { color: tk.emptyCell }
          },
          {
            name: 'Adherence %',
            type: 'line',
            yAxisIndex: 1,
            data: wk.adherence_pct || [],
            lineStyle: { color: tk.series[1], width: 2 },
            itemStyle: { color: tk.series[1] }
          }
        ]
      };
    });

    // 4. Weekday Adherence Bars (Trends sub-view)
    const wdList = hb.weekday_adherence || [];
    global.LP_CHARTS.registry.register('chart-habits-weekday', document.getElementById('chart-habits-weekday'), (tk) => {
      if (!wdList.length) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: (list) => {
            const p = list && list[0];
            if (!p) return '';
            const row = wdList[p.dataIndex];
            return (
              '<div style="font-weight:600">' + global.LP_UI.esc(row.full_name) + '</div>' +
              '<div>Adherence: ' + row.adherence_pct.toFixed(1) + '% (' + row.done + '/' + row.possible + ')</div>'
            );
          }
        }),
        grid: { top: 18, left: 40, right: 14, bottom: 24 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', { data: wdList.map((r) => r.name) }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'value', { min: 0, max: 100, axisLabel: { formatter: '{value}%', color: tk.sub, fontSize: 11, fontFamily: tk.font } }),
        series: [{
          name: 'Adherence %',
          type: 'bar',
          barMaxWidth: 24,
          data: wdList.map((r) => r.adherence_pct),
          itemStyle: { color: tk.series[0], borderRadius: [2, 2, 0, 0] }
        }]
      };
    });

    // 5. Streaks Leaderboard Bars (Streaks sub-view)
    const rows = hb.habits_breakdown || [];
    global.LP_CHARTS.registry.register('chart-habits-streak-bars', document.getElementById('chart-habits-streak-bars'), (tk) => {
      if (!rows.length) return null;
      const rev = rows.slice().sort((a, b) => (a.current_streak - b.current_streak) || (a.longest_streak - b.longest_streak));
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
        legend: { top: 0, right: 4, textStyle: { color: tk.sub, fontSize: 11, fontFamily: tk.font } },
        grid: { top: 28, left: 130, right: 24, bottom: 24 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'value', { minInterval: 1, name: 'Days', nameTextStyle: { color: tk.muted, fontSize: 10, fontFamily: tk.font } }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: rev.map((h) => h.title),
          axisLabel: { color: tk.sub, fontSize: 11, fontFamily: tk.font, width: 118, overflow: 'truncate' }
        }),
        series: [
          {
            name: 'Current Streak',
            type: 'bar',
            barMaxWidth: 14,
            data: rev.map((h) => h.current_streak),
            itemStyle: { color: tk.series[0], borderRadius: [0, 2, 2, 0] }
          },
          {
            name: 'Longest Streak',
            type: 'bar',
            barMaxWidth: 14,
            data: rev.map((h) => h.longest_streak),
            itemStyle: { color: tk.series[2], borderRadius: [0, 2, 2, 0] }
          }
        ]
      };
    });

    // 6. Habit x Day 35d Matrix Heatmap (Matrix & Heatmap sub-view)
    const mx = hb.matrix_series || { dates: [], habits: [], habit_ids: [], cells: [] };
    global.LP_CHARTS.registry.register('chart-habits-matrix', document.getElementById('chart-habits-matrix'), (tk) => {
      if (!(mx.dates || []).length || !(mx.habits || []).length) return null;
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          formatter: (p) => {
            const c = p.data;
            if (!c) return '';
            const hName = mx.habits[c[1]] || '';
            const dStr = c[5] || '';
            const st = c[6] || (c[2] === 2 ? 'Goal met' : (c[2] === 1 ? 'Partial' : 'Missed'));
            return (
              '<div style="font-weight:600">' + global.LP_UI.esc(hName) + '</div>' +
              '<div>' + global.LP_UI.esc(dStr) + ' · ' + st + ' (' + global.LP_UI.esc(c[4]) + ')</div>' +
              (c[6] ? '' : '<div style="color:' + tk.muted + ';font-size:11px;margin-top:2px">Click to toggle check-in</div>')
            );
          }
        }),
        visualMap: {
          type: 'piecewise',
          orient: 'horizontal',
          right: 8,
          top: 0,
          dimension: 2,
          itemWidth: 11,
          itemHeight: 11,
          textStyle: { color: tk.sub, fontSize: 10, fontFamily: tk.font },
          pieces: [
            { value: 0, color: tk.heat[0], label: 'Missed' },
            { value: 1, color: tk.heat[2], label: 'Partial' },
            { value: 2, color: tk.heat[4], label: 'Goal Met' }
          ]
        },
        grid: { top: 34, left: 132, right: 16, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: mx.dates.map((d) => d.slice(5)),
          splitArea: { show: false }
        }),
        yAxis: global.LP_CHARTS.baseAxis(tk, 'category', {
          data: mx.habits,
          axisLabel: { color: tk.sub, fontSize: 11, fontFamily: tk.font, width: 120, overflow: 'truncate' }
        }),
        series: [{
          type: 'heatmap',
          data: mx.cells,
          itemStyle: { borderColor: tk.bg, borderWidth: 2, borderRadius: 2 }
        }]
      };
    }, (params) => {
      const c = params && params.data;
      if (Array.isArray(c) && mx.habit_ids && mx.habit_ids[c[1]] && c[5] && !c[6]) {
        runHabitAction(actions, {
          action: 'toggle',
          habit_id: mx.habit_ids[c[1]],
          day: c[5]
        });
      }
    });

    // 7. Adherence Calendar Heatmap
    const calPts = hb.calendar_heatmap || [];
    global.LP_CHARTS.registry.register('chart-habits-calendar', document.getElementById('chart-habits-calendar'), (tk) => {
      if (!calPts.length) return null;
      const sliced = calPts.length > 366 ? calPts.slice(-366) : calPts;
      const range = [sliced[0][0], sliced[sliced.length - 1][0]];
      return {
        animation: !tk.reducedMotion,
        tooltip: global.LP_CHARTS.baseTooltip(tk, {
          formatter: (p) => {
            const v = p.data;
            if (!v) return '';
            return (
              '<div style="font-weight:600">' + global.LP_UI.esc(v[0]) + '</div>' +
              '<div>Adherence: ' + Number(v[1]).toFixed(0) + '% (' + v[2] + ' completed)</div>'
            );
          }
        }),
        visualMap: {
          min: 0,
          max: 100,
          type: 'piecewise',
          orient: 'horizontal',
          right: 8,
          top: 0,
          itemWidth: 11,
          itemHeight: 11,
          textStyle: { color: tk.sub, fontSize: 10, fontFamily: tk.font },
          pieces: [
            { value: 0, color: tk.heat[0], label: '0%' },
            { gt: 0, lte: 49, color: tk.heat[1], label: '<50%' },
            { gt: 49, lte: 99, color: tk.heat[2], label: '50-99%' },
            { gte: 100, color: tk.heat[4], label: '100%' }
          ]
        },
        calendar: {
          top: 38,
          left: 34,
          right: 12,
          bottom: 10,
          range: range,
          cellSize: ['auto', 14],
          splitLine: { show: true, lineStyle: { color: tk.border, width: 1 } },
          itemStyle: { borderColor: tk.bg, borderWidth: 2, color: tk.heat[0] },
          dayLabel: { color: tk.muted, fontSize: 10, fontFamily: tk.font, firstDay: 1 },
          monthLabel: { color: tk.sub, fontSize: 10, fontFamily: tk.font },
          yearLabel: { show: false }
        },
        series: [{
          type: 'heatmap',
          coordinateSystem: 'calendar',
          data: sliced
        }]
      };
    }, (params) => {
      if (params && Array.isArray(params.data) && params.data[0] && actions && actions.openDayDetail) {
        actions.openDayDetail(params.data[0]);
      }
    });
  }

  function bindControls(getPayload, actions) {
    document.querySelectorAll('.js-habits-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode') || 'pct';
        localState.adherenceMode = mode;
        document.querySelectorAll('.js-habits-mode').forEach((b) => {
          const active = b.getAttribute('data-mode') === mode;
          b.setAttribute('aria-pressed', String(active));
          b.classList.toggle('is-active', active);
        });
        const p = getPayload();
        if (p) render(p, actions);
      });
    });

    const addToggle = document.getElementById('btn-habits-add-toggle');
    const addBar = document.getElementById('habits-add-bar');
    const titleIn = document.getElementById('input-habit-title');
    const goalIn = document.getElementById('input-habit-goal');
    const createBtn = document.getElementById('btn-habit-create');

    if (addToggle && addBar) {
      addToggle.addEventListener('click', () => {
        localState.addBarOpen = !localState.addBarOpen;
        addBar.hidden = !localState.addBarOpen;
        addToggle.setAttribute('aria-expanded', String(localState.addBarOpen));
        if (localState.addBarOpen && titleIn) titleIn.focus();
      });
    }

    document.querySelectorAll('.js-habit-new-type').forEach((btn) => {
      btn.addEventListener('click', () => {
        localState.newHabitType = btn.getAttribute('data-type') || 'ClickCounter';
        document.querySelectorAll('.js-habit-new-type').forEach((b) => {
          const active = b.getAttribute('data-type') === localState.newHabitType;
          b.setAttribute('aria-pressed', String(active));
          b.classList.toggle('is-active', active);
        });
        if (goalIn) {
          goalIn.value = localState.newHabitType === 'StopWatch' ? '30' : '1';
        }
      });
    });

    function submitCreate() {
      if (!titleIn) return;
      const title = (titleIn.value || '').trim();
      if (!title) return;
      const rawGoal = Math.max(1, Number((goalIn && goalIn.value) || 1));
      const goalVal = localState.newHabitType === 'StopWatch' ? Math.round(rawGoal * 60000) : Math.round(rawGoal);
      titleIn.value = '';
      localState.addBarOpen = false;
      if (addBar) addBar.hidden = true;
      if (addToggle) addToggle.setAttribute('aria-expanded', 'false');
      runHabitAction(actions, {
        action: 'add',
        title: title,
        type: localState.newHabitType,
        goal: goalVal
      });
    }

    if (createBtn) createBtn.addEventListener('click', submitCreate);
    if (titleIn) {
      titleIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          submitCreate();
        }
      });
    }
  }

  global.LP_TAB_HABITS = {
    render: render,
    bindControls: bindControls
  };
})(window);
