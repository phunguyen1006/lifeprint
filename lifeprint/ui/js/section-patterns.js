/* ==========================================================================
   Section 4: Activity Patterns
   - 10.1 7x24 Hourly Activity Heatmap (Strictly timestamped sources)
   - 10.2 Day-of-Week Analysis (Average, Median, Weekday vs Weekend, Tracked Time)
   - 10.3 Calendar Patterns (Monthly, Quarterly, Yearly modes)
   - 10.4 Variability Analysis (Box Plot + Frequency Histogram + Percentiles)
   ========================================================================== */
(function (global) {
  'use strict';

  const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0') + ':00');
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  const state = {
    hourlySource: 'all_timestamped',
    weekdaySource: 'combined',
    weekdayStat: 'avg_calendar', // 'avg_calendar' | 'median_active' | 'tracked_minutes'
    calendarMode: 'quarter',     // 'month' | 'quarter' | 'year'
    varMetric: ''
  };

  function buildHourlyHeatmapOption(tokens, hBlock) {
    if (!hBlock || !hBlock.supports_hourly || !hBlock.has_events) return null;
    const mat = hBlock.matrix_7x24 || [];
    const cells = [];
    let maxVal = 1;
    for (let wd = 0; wd < 7; wd++) {
      for (let h = 0; h < 24; h++) {
        const v = (mat[wd] && mat[wd][h]) || 0;
        if (v > maxVal) maxVal = v;
        cells.push([h, wd, v]);
      }
    }

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const h = p.value[0];
          const wd = p.value[1];
          const v = p.value[2];
          return (
            '<strong>' + WEEKDAYS[wd] + ' · ' + String(h).padStart(2, '0') + ':00–' + String(h).padStart(2, '0') + ':59</strong><br/>' +
            global.LP_UI.fmtNum(v) + ' ' + global.LP_UI.esc(v === 1 ? hBlock.unit : hBlock.unit + 's')
          );
        }
      }),
      visualMap: {
        min: 0,
        max: maxVal,
        calculable: false,
        orient: 'horizontal',
        right: 8,
        top: 0,
        itemWidth: 10,
        itemHeight: 80,
        text: [global.LP_UI.fmtNum(maxVal), '0'],
        textStyle: { color: tokens.sub, fontSize: 10 },
        inRange: { color: tokens.heat }
      },
      grid: { left: 48, right: 12, top: 32, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: HOURS.map((s) => s.slice(0, 2)),
        axisLabel: {
          color: tokens.sub,
          fontSize: 10,
          interval: 1
        }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: WEEKDAYS_SHORT,
        axisLine: { show: false }
      }),
      series: [{
        type: 'heatmap',
        data: cells,
        itemStyle: {
          borderColor: tokens.card,
          borderWidth: 2,
          borderRadius: 2
        },
        emphasis: {
          itemStyle: {
            borderColor: tokens.text,
            borderWidth: 1.5
          }
        }
      }]
    };
  }

  function buildWeekdayOption(tokens, wdBlock, trackedByWd) {
    if (state.weekdayStat === 'tracked_minutes') {
      if (!Array.isArray(trackedByWd) || !trackedByWd.some((x) => x.minutes > 0)) return null;
      return {
        tooltip: global.LP_CHARTS.baseTooltip(tokens, {
          trigger: 'axis',
          axisPointer: { type: 'shadow' },
          formatter: function (params) {
            const r = trackedByWd[params[0].dataIndex];
            return '<strong>' + WEEKDAYS[r.weekday] + '</strong><br/>Total tracked time: <strong>' + global.LP_UI.esc(r.formatted) + '</strong>';
          }
        }),
        grid: { left: 48, right: 16, top: 18, bottom: 26 },
        xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: WEEKDAYS_SHORT }),
        yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', { name: 'min', nameTextStyle: { color: tokens.muted, fontSize: 10 } }),
        series: [{
          type: 'bar',
          barMaxWidth: 24,
          data: trackedByWd.map((r) => ({
            value: r.minutes,
            itemStyle: {
              color: r.weekday >= 5 ? tokens.series[2] : tokens.series[0],
              decal: r.weekday >= 5 ? global.LP_CHARTS.DECALS[1] : global.LP_CHARTS.DECALS[0],
              borderRadius: [3, 3, 0, 0]
            }
          }))
        }]
      };
    }

    if (!wdBlock || !Array.isArray(wdBlock.days)) return null;
    const rows = wdBlock.days;
    const metricKey = state.weekdayStat === 'median_active' ? 'median_active' : 'avg_calendar';
    if (!rows.some((r) => r.total > 0)) return null;

    return {
      aria: { enabled: true, decal: { show: true } },
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const r = rows[params[0].dataIndex];
          return (
            '<strong>' + WEEKDAYS[r.weekday] + '</strong><br/>' +
            'Daily average: <strong>' + r.avg_calendar + ' ' + global.LP_UI.esc(wdBlock.plural_unit) + '</strong><br/>' +
            'Active-day median: <strong>' + r.median_active + ' ' + global.LP_UI.esc(wdBlock.plural_unit) + '</strong><br/>' +
            'Active frequency: ' + r.active_days + '/' + r.elapsed + ' (' + r.consistency_pct + '%)'
          );
        }
      }),
      grid: { left: 48, right: 16, top: 20, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: WEEKDAYS_SHORT }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: wdBlock.plural_unit,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 24,
        data: rows.map((r) => ({
          value: r[metricKey],
          itemStyle: {
            color: r.weekday >= 5 ? tokens.series[2] : tokens.series[0],
            decal: r.weekday >= 5 ? global.LP_CHARTS.DECALS[1] : global.LP_CHARTS.DECALS[0],
            borderRadius: [3, 3, 0, 0]
          }
        }))
      }]
    };
  }

  function buildCalendarModeOption(tokens, contrib, todayStr) {
    if (!contrib || !Array.isArray(contrib.cells) || !contrib.cells.length) return null;
    const anchor = new Date((todayStr || contrib.calendar_range[1]) + 'T00:00:00Z');
    const y = contrib.calendar_year;
    let rangeSpec = contrib.calendar_range;
    let orient = 'horizontal';
    let cellSize = ['auto', 13];

    if (state.calendarMode === 'month') {
      const m = (y === anchor.getUTCFullYear()) ? (anchor.getUTCMonth() + 1) : 12;
      rangeSpec = String(y) + '-' + String(m).padStart(2, '0');
      orient = 'vertical';
      cellSize = [32, 26];
    } else if (state.calendarMode === 'quarter') {
      const endM = (y === anchor.getUTCFullYear()) ? (anchor.getUTCMonth() + 1) : 12;
      const qIdx = Math.floor((endM - 1) / 3);
      const sm = qIdx * 3 + 1;
      const em = sm + 2;
      const lastDay = new Date(Date.UTC(y, em, 0)).getUTCDate();
      rangeSpec = [
        y + '-' + String(sm).padStart(2, '0') + '-01',
        y + '-' + String(em).padStart(2, '0') + '-' + String(lastDay).padStart(2, '0')
      ];
      cellSize = ['auto', 18];
    }

    const maxK = Math.max(1, contrib.max_sources || 4);
    const pieces = [{ value: 0, color: tokens.heat[0] }];
    if (maxK === 1) {
      pieces.push({ min: 1, color: tokens.heat[4] });
    } else {
      const step = Math.max(1, maxK / 4);
      for (let i = 1; i <= 4; i++) {
        const lo = i === 1 ? 1 : Math.ceil((i - 1) * step + 0.001);
        const hi = i === 4 ? maxK + 5 : Math.max(lo, Math.floor(i * step));
        if (lo <= maxK) pieces.push({ min: lo, max: hi, color: tokens.heat[i] });
      }
    }
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          return '<strong>' + global.LP_UI.esc(p.value[0]) + '</strong><br/>' +
            (p.value[1] > 0 ? p.value[1] + ' active: ' + global.LP_UI.esc(p.value[2]) : 'Inactive') +
            '<br/><span style="opacity:0.7">Click to inspect</span>';
        }
      }),
      visualMap: {
        show: false,
        type: 'piecewise',
        dimension: 1,
        pieces: pieces
      },
      calendar: {
        top: 26,
        left: state.calendarMode === 'month' ? 'center' : 36,
        right: state.calendarMode === 'month' ? undefined : 14,
        orient: orient,
        cellSize: cellSize,
        range: rangeSpec,
        itemStyle: {
          color: tokens.heat[0],
          borderWidth: 2,
          borderColor: tokens.card
        },
        splitLine: { show: false },
        yearLabel: { show: false },
        monthLabel: { color: tokens.sub, fontSize: 11, nameMap: 'en' },
        dayLabel: { firstDay: 1, color: tokens.muted, fontSize: 10, nameMap: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] }
      },
      series: [{
        type: 'heatmap',
        coordinateSystem: 'calendar',
        data: contrib.cells,
        label: state.calendarMode === 'month' ? {
          show: true,
          fontSize: 9.5,
          color: tokens.sub,
          formatter: function (p) {
            return Number(p.value[0].slice(8, 10));
          }
        } : { show: false }
      }]
    };
  }

  function buildBoxplotOption(tokens, vBlock) {
    if (!vBlock || !vBlock.sufficient) return null;
    const s = vBlock.stats;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function () {
          return (
            '<strong>' + global.LP_UI.esc(vBlock.label) + ' (n = ' + vBlock.n_active + ' active days)</strong><br/>' +
            'Max: ' + global.LP_UI.fmtNum(s.max) + ' ' + vBlock.plural_unit + '<br/>' +
            'P90: ' + global.LP_UI.fmtNum(s.p90) + '<br/>' +
            'Q3 (P75): ' + global.LP_UI.fmtNum(s.q3) + '<br/>' +
            '<strong>Median (P50): ' + global.LP_UI.fmtNum(s.median) + '</strong><br/>' +
            'Q1 (P25): ' + global.LP_UI.fmtNum(s.q1) + '<br/>' +
            'P10: ' + global.LP_UI.fmtNum(s.p10) + '<br/>' +
            'Min: ' + global.LP_UI.fmtNum(s.min)
          );
        }
      }),
      grid: { left: 68, right: 24, top: 20, bottom: 30 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: vBlock.plural_unit,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: [vBlock.label],
        axisLine: { show: false }
      }),
      series: [
        {
          name: 'Spread',
          type: 'boxplot',
          boxWidth: [24, 42],
          itemStyle: {
            color: tokens.areaFill,
            borderColor: tokens.series[0],
            borderWidth: 1.8
          },
          data: [vBlock.boxplot]
        },
        {
          name: 'Outliers',
          type: 'scatter',
          symbolSize: 6,
          itemStyle: { color: tokens.series[1] },
          data: (vBlock.outliers || []).map((v) => [v, 0])
        }
      ]
    };
  }

  function buildHistogramOption(tokens, vBlock) {
    if (!vBlock || !vBlock.sufficient || !Array.isArray(vBlock.histogram)) return null;
    const bins = vBlock.histogram;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const b = bins[params[0].dataIndex];
          return '<strong>' + global.LP_UI.esc(b.label) + ' ' + global.LP_UI.esc(vBlock.plural_unit) + '</strong><br/>' +
            b.count + ' active day(s)';
        }
      }),
      grid: { left: 42, right: 16, top: 18, bottom: 38 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: bins.map((b) => b.label),
        axisLabel: { color: tokens.sub, fontSize: 10, rotate: bins.length > 6 ? 20 : 0 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: 'days',
        minInterval: 1,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      series: [{
        type: 'bar',
        barCategoryGap: '12%',
        itemStyle: { color: tokens.series[0], borderRadius: [2, 2, 0, 0] },
        data: bins.map((b) => b.count)
      }]
    };
  }

  function render(payload, appActions) {
    const pat = payload.patterns || {};
    const hourlySources = pat.hourly_sources || {};
    const hKeys = Object.keys(hourlySources);
    if (!hourlySources[state.hourlySource]) {
      state.hourlySource = hKeys[0] || 'all_timestamped';
    }

    /* 10.1 Hourly Heatmap */
    const hSel = document.getElementById('select-hourly-source');
    if (hSel) {
      hSel.innerHTML = hKeys.map((k) => (
        '<option value="' + global.LP_UI.esc(k) + '"' + (k === state.hourlySource ? ' selected' : '') + '>' +
        global.LP_UI.esc(hourlySources[k].label) +
        '</option>'
      )).join('');
    }
    const hBlock = hourlySources[state.hourlySource];
    const hWrap = document.getElementById('hourly-heatmap-wrap');
    const hEl = document.getElementById('chart-hourly-heatmap');
    const hNote = document.getElementById('hourly-source-note');
    if (hNote && hBlock) hNote.textContent = hBlock.note || '';

    if (hWrap && hEl && hBlock) {
      const prevEmpty = hWrap.querySelector('.empty-state');
      if (prevEmpty) prevEmpty.remove();
      if (!hBlock.supports_hourly) {
        global.LP_CHARTS.registry.dispose('hourly-heatmap');
        hEl.style.display = 'none';
        hWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          hBlock.empty_title || 'This source does not provide time-based data.',
          hBlock.note || ''
        ));
      } else if (!hBlock.has_events) {
        global.LP_CHARTS.registry.dispose('hourly-heatmap');
        hEl.style.display = 'none';
        hWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          'No data available.',
          'No timestamped events were recorded for this source in the selected range.'
        ));
      } else {
        hEl.style.display = 'block';
        global.LP_CHARTS.registry.register(
          'hourly-heatmap',
          hEl,
          (tokens) => buildHourlyHeatmapOption(tokens, hBlock)
        );
      }
    }

    /* 10.2 Day of Week Analysis */
    const wdMap = pat.weekday || {};
    const wdKeys = Object.keys(wdMap);
    if (!wdMap[state.weekdaySource]) state.weekdaySource = wdKeys[0] || 'combined';
    const wdSel = document.getElementById('select-weekday-source');
    if (wdSel) {
      wdSel.innerHTML = wdKeys.map((k) => (
        '<option value="' + global.LP_UI.esc(k) + '"' + (k === state.weekdaySource ? ' selected' : '') + '>' +
        global.LP_UI.esc(wdMap[k].label) +
        '</option>'
      )).join('');
    }
    const curWd = wdMap[state.weekdaySource];
    const wdNote = document.getElementById('weekday-weekend-summary');
    if (wdNote && curWd && curWd.weekday_vs_weekend) {
      const wvw = curWd.weekday_vs_weekend;
      wdNote.textContent =
        'Weekdays (Mon–Fri): ' + wvw.weekday_mean + ' mean / ' + wvw.weekday_median + ' median ' + curWd.plural_unit +
        '  ·  Weekends (Sat–Sun): ' + wvw.weekend_mean + ' mean / ' + wvw.weekend_median + ' median ' + curWd.plural_unit +
        '  (Solid = Mon–Fri, Hatched = Sat–Sun)';
    }
    const wdEl = document.getElementById('chart-weekday-analysis');
    if (wdEl) {
      global.LP_CHARTS.registry.register(
        'weekday-analysis',
        wdEl,
        (tokens) => buildWeekdayOption(tokens, curWd, pat.tracked_minutes_by_weekday || [])
      );
    }

    /* 10.3 Calendar Patterns */
    const contrib = (payload.overview || {}).contribution;
    const calModeEl = document.getElementById('chart-calendar-patterns');
    if (calModeEl) {
      calModeEl.style.height = state.calendarMode === 'month' ? '235px' : '185px';
      global.LP_CHARTS.registry.register(
        'calendar-patterns',
        calModeEl,
        (tokens) => buildCalendarModeOption(tokens, contrib, payload.today),
        (params) => {
          const d = params && params.value ? params.value[0] : null;
          if (d) appActions.openDayDetail(d);
        }
      );
    }

    /* 10.4 Variability Analysis (Box Plot + Histogram) */
    const varMap = pat.variability || {};
    const varKeys = Object.keys(varMap);
    if (!state.varMetric || !varMap[state.varMetric]) {
      const firstSuff = varKeys.find((k) => varMap[k].sufficient);
      state.varMetric = firstSuff || varKeys[0] || '';
    }
    const varSel = document.getElementById('select-variability-metric');
    if (varSel) {
      varSel.innerHTML = varKeys.map((k) => (
        '<option value="' + global.LP_UI.esc(k) + '"' + (k === state.varMetric ? ' selected' : '') + '>' +
        global.LP_UI.esc(varMap[k].label) +
        '</option>'
      )).join('');
    }
    const vBlock = varMap[state.varMetric];
    const varSummary = document.getElementById('variability-stats-strip');
    const varWrap = document.getElementById('variability-charts-wrap');
    const boxEl = document.getElementById('chart-variability-boxplot');
    const histEl = document.getElementById('chart-variability-histogram');

    if (varWrap && boxEl && histEl) {
      const oldEmpty = varWrap.querySelector('.empty-state');
      if (oldEmpty) oldEmpty.remove();
      if (!vBlock || !vBlock.sufficient) {
        global.LP_CHARTS.registry.dispose('variability-boxplot');
        global.LP_CHARTS.registry.dispose('variability-histogram');
        boxEl.parentElement.style.display = 'none';
        histEl.parentElement.style.display = 'none';
        if (varSummary) varSummary.innerHTML = '';
        varWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          'Not enough data to calculate this metric.',
          (vBlock && vBlock.reason) || 'Requires at least 5 active days in the selected period.'
        ));
      } else {
        boxEl.parentElement.style.display = 'block';
        histEl.parentElement.style.display = 'block';
        const s = vBlock.stats;
        if (varSummary) {
          const pills = [
            ['Active Sample', 'n = ' + vBlock.n_active + 'd'],
            ['Median (P50)', global.LP_UI.fmtNum(s.median) + ' ' + (s.median === 1 ? vBlock.unit : vBlock.plural_unit)],
            ['IQR (Q3 − Q1)', global.LP_UI.fmtNum(s.iqr)],
            ['P10 – P90', global.LP_UI.fmtNum(s.p10) + ' – ' + global.LP_UI.fmtNum(s.p90)],
            ['Range (Min–Max)', global.LP_UI.fmtNum(s.min) + ' – ' + global.LP_UI.fmtNum(s.max)],
            ['Std. Dev.', global.LP_UI.fmtNum(s.stdev)]
          ];
          varSummary.innerHTML = pills.map((pair) => (
            '<div class="stat-pill"><div class="stat-pill-key">' + global.LP_UI.esc(pair[0]) +
            '</div><div class="stat-pill-val tnum">' + global.LP_UI.esc(pair[1]) + '</div></div>'
          )).join('');
        }
        global.LP_CHARTS.registry.register('variability-boxplot', boxEl, (tokens) => buildBoxplotOption(tokens, vBlock));
        global.LP_CHARTS.registry.register('variability-histogram', histEl, (tokens) => buildHistogramOption(tokens, vBlock));
      }
    }
  }

  function bindControls(getPayload, appActions) {
    const hSel = document.getElementById('select-hourly-source');
    if (hSel) {
      hSel.addEventListener('change', () => {
        state.hourlySource = hSel.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
    const wdSel = document.getElementById('select-weekday-source');
    if (wdSel) {
      wdSel.addEventListener('change', () => {
        state.weekdaySource = wdSel.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
    document.querySelectorAll('.js-wd-stat').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.weekdayStat = btn.getAttribute('data-stat') || 'avg_calendar';
        document.querySelectorAll('.js-wd-stat').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });
    document.querySelectorAll('.js-cal-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.calendarMode = btn.getAttribute('data-cal') || 'quarter';
        document.querySelectorAll('.js-cal-mode').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });
    const varSel = document.getElementById('select-variability-metric');
    if (varSel) {
      varSel.addEventListener('change', () => {
        state.varMetric = varSel.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
  }

  global.LP_SECTION_PATTERNS = {
    render: render,
    bindControls: bindControls
  };
})(window);
