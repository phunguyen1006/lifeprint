/* ==========================================================================
   Section 2: Trends & Progress Analytics
   - 8.1 Activity Trends (Daily values + 7d MA + 30d MA + Prior Period + Series toggles)
   - 8.2 Cumulative Progress (Unit-pure metric selector + Prior trajectory)
   - 8.3 Period Comparisons (Week vs Week, Month vs Month, Quarter vs Quarter, Year vs Year)
   - 8.4 Long-Term Presence & Consistency Matrix
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    trendSource: '',
    cumMetric: '',
    periodMode: 'month' // 'week' | 'month' | 'quarter' | 'year'
  };

  function buildActivityTrendOption(tokens, srcSeries, labels, showComp) {
    if (!srcSeries || !labels || !labels.length) return null;
    const series = [
      {
        name: 'Daily (' + srcSeries.unit + ')',
        type: labels.length <= 60 ? 'bar' : 'line',
        barMaxWidth: 10,
        showSymbol: false,
        itemStyle: { color: tokens.series[3], borderRadius: [2, 2, 0, 0] },
        lineStyle: { width: 1.1, color: tokens.series[3] },
        data: srcSeries.values
      },
      {
        name: '7-Day Moving Avg',
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 2.0, color: tokens.series[0], type: 'solid' },
        itemStyle: { color: tokens.series[0] },
        data: srcSeries.ma_short
      },
      {
        name: '30-Day Moving Avg',
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 1.6, color: tokens.series[1], type: 'dashed' },
        itemStyle: { color: tokens.series[1] },
        data: srcSeries.ma_long
      }
    ];

    if (showComp && Array.isArray(srcSeries.prev_values) && srcSeries.prev_values.length === labels.length) {
      series.push({
        name: 'Prior Period Daily',
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 1.2, color: tokens.series[2], type: 'dotted' },
        itemStyle: { color: tokens.series[2] },
        data: srcSeries.prev_values
      });
    }

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'cross', crossStyle: { color: tokens.crosshair } }
      }),
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: tokens.sub, fontSize: 11 },
        itemWidth: 16,
        itemHeight: 8
      },
      grid: { left: 48, right: 16, top: 38, bottom: labels.length > 45 ? 46 : 26 },
      dataZoom: labels.length > 45 ? global.LP_CHARTS.monochromeDataZoom(tokens) : [],
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: labels }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: srcSeries.plural_unit,
        nameGap: 10,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      series: series
    };
  }

  function buildCumulativeOption(tokens, cumEntry, showComp) {
    if (!cumEntry || !Array.isArray(cumEntry.cumulative) || !cumEntry.cumulative.length) return null;
    const series = [
      {
        name: 'Cumulative ' + cumEntry.label,
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 2.2, color: tokens.series[0], type: 'solid' },
        itemStyle: { color: tokens.series[0] },
        areaStyle: { color: tokens.areaFill },
        data: cumEntry.cumulative
      }
    ];
    if (showComp && Array.isArray(cumEntry.prev_cumulative) && cumEntry.prev_cumulative.length === cumEntry.cumulative.length) {
      series.push({
        name: 'Prior Equal Window',
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 1.5, color: tokens.series[2], type: 'dashed' },
        itemStyle: { color: tokens.series[2] },
        data: cumEntry.prev_cumulative
      });
    }
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: tokens.crosshair, type: 'dashed' } }
      }),
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: tokens.sub, fontSize: 11 },
        itemWidth: 16,
        itemHeight: 8
      },
      grid: { left: 54, right: 16, top: 38, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: cumEntry.dates }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: cumEntry.plural_unit,
        nameGap: 10,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      series: series
    };
  }

  function buildPeriodActiveChartOption(tokens, periodBlock) {
    if (!periodBlock || !Array.isArray(periodBlock.items) || !periodBlock.items.length) return null;
    const items = periodBlock.items;
    return {
      aria: { enabled: true, decal: { show: true } },
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          if (!params || !params.length) return '';
          const row = items[params[0].dataIndex];
          return (
            '<strong>' + global.LP_UI.esc(row.label) + '</strong><br/>' +
            'Current: <strong>' + global.LP_UI.fmtNum(row.current) + ' ' + global.LP_UI.esc(row.plural_unit) + '</strong> (' + row.current_active_days + ' active days)<br/>' +
            'Prior: ' + global.LP_UI.fmtNum(row.previous) + ' ' + global.LP_UI.esc(row.plural_unit) + ' (' + row.previous_active_days + ' active days)<br/>' +
            'Change: ' + global.LP_UI.esc(row.comparison.formatted)
          );
        }
      }),
      legend: {
        top: 0,
        right: 0,
        textStyle: { color: tokens.sub, fontSize: 11 },
        itemWidth: 12,
        itemHeight: 8
      },
      grid: { left: 42, right: 14, top: 38, bottom: 28 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: items.map((x) => x.short_label)
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: 'active days',
        nameGap: 10,
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      series: [
        {
          name: 'Prior Period (Active Days)',
          type: 'bar',
          barGap: '16%',
          barMaxWidth: 18,
          itemStyle: { color: tokens.series[3], decal: global.LP_CHARTS.DECALS[1], borderRadius: [2, 2, 0, 0] },
          data: items.map((x) => x.previous_active_days)
        },
        {
          name: 'Current Period (Active Days)',
          type: 'bar',
          barMaxWidth: 18,
          itemStyle: { color: tokens.series[0], borderRadius: [2, 2, 0, 0] },
          data: items.map((x) => x.current_active_days)
        }
      ]
    };
  }

  function buildLongTermMatrixOption(tokens, lt) {
    if (!lt || !Array.isArray(lt.month_labels) || !lt.month_labels.length || !lt.source_labels.length) return null;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const mLbl = lt.month_labels[p.value[0]];
          const sLbl = lt.source_labels[p.value[1]];
          const pct = p.value[2];
          const act = p.value[3];
          const tot = p.value[4];
          return '<strong>' + global.LP_UI.esc(sLbl) + ' · ' + global.LP_UI.esc(mLbl) + '</strong><br/>' +
            'Active days: <strong>' + act + '</strong> (' + pct + '% of month)<br/>' +
            'Recorded volume: ' + global.LP_UI.fmtNum(tot);
        }
      }),
      visualMap: {
        min: 0,
        max: 100,
        calculable: false,
        orient: 'horizontal',
        right: 8,
        top: 0,
        itemWidth: 10,
        itemHeight: 70,
        text: ['100% active', '0%'],
        textStyle: { color: tokens.sub, fontSize: 10 },
        inRange: { color: tokens.heat }
      },
      grid: { left: 96, right: 16, top: 34, bottom: lt.month_labels.length > 24 ? 48 : 28 },
      dataZoom: lt.month_labels.length > 24
        ? global.LP_CHARTS.monochromeDataZoom(tokens, undefined, Math.max(0, 100 - Math.round((24 / lt.month_labels.length) * 100)))
        : [],
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: lt.month_labels,
        splitArea: { show: false }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        data: lt.source_labels,
        axisLine: { show: false }
      }),
      series: [{
        type: 'heatmap',
        data: lt.presence_matrix,
        itemStyle: {
          borderColor: tokens.card,
          borderWidth: 2,
          borderRadius: 2
        }
      }]
    };
  }

  function render(payload, appActions) {
    const tr = payload.trends || {};
    const timeline = tr.timeline || {};
    const dailyGran = (timeline.granularities || {}).daily || {};
    const srcMap = dailyGran.sources || {};
    const srcKeys = Object.keys(srcMap);
    const showComp = appActions.getCompareEnabled();

    if (!state.trendSource || !srcMap[state.trendSource]) {
      state.trendSource = srcKeys[0] || '';
    }

    /* Populate Activity Trends source select */
    const trendSel = document.getElementById('select-trend-source');
    if (trendSel) {
      trendSel.innerHTML = srcKeys.map((k) => (
        '<option value="' + global.LP_UI.esc(k) + '"' + (k === state.trendSource ? ' selected' : '') + '>' +
        global.LP_UI.esc(srcMap[k].label) + ' (' + global.LP_UI.esc(srcMap[k].plural_unit) + ')' +
        '</option>'
      )).join('');
    }

    const trendEl = document.getElementById('chart-activity-trends');
    if (trendEl) {
      const curSeries = srcMap[state.trendSource];
      global.LP_CHARTS.registry.register(
        'activity-trends',
        trendEl,
        (tokens) => buildActivityTrendOption(tokens, curSeries, dailyGran.labels || [], showComp),
        (params) => {
          const d = (dailyGran.representative_dates || [])[params.dataIndex];
          if (d) appActions.openDayDetail(d);
        }
      );
    }

    /* Cumulative Progress */
    const cumMap = Object.assign({}, timeline.cumulative_metrics || {});
    if (payload.xp && Array.isArray(payload.xp.cumulative_xp)) {
      cumMap.total_xp = {
        id: 'total_xp',
        label: 'Earned XP',
        unit: 'XP',
        plural_unit: 'XP',
        dates: payload.xp.dates,
        cumulative: payload.xp.cumulative_xp,
        prev_cumulative: null
      };
    }
    const cumKeys = Object.keys(cumMap);
    if (!state.cumMetric || !cumMap[state.cumMetric]) {
      state.cumMetric = cumKeys[0] || '';
    }
    const cumSel = document.getElementById('select-cumulative-metric');
    if (cumSel) {
      cumSel.innerHTML = cumKeys.map((k) => (
        '<option value="' + global.LP_UI.esc(k) + '"' + (k === state.cumMetric ? ' selected' : '') + '>' +
        global.LP_UI.esc(cumMap[k].label) +
        '</option>'
      )).join('');
    }
    const cumEl = document.getElementById('chart-cumulative-progress');
    if (cumEl) {
      global.LP_CHARTS.registry.register(
        'cumulative-progress',
        cumEl,
        (tokens) => buildCumulativeOption(tokens, cumMap[state.cumMetric], showComp),
        (params) => {
          const entry = cumMap[state.cumMetric];
          const d = entry && entry.dates ? entry.dates[params.dataIndex] : null;
          if (d) appActions.openDayDetail(d);
        }
      );
    }

    /* Period Comparisons (WoW / MoM / QoQ / YoY) */
    const pComps = tr.period_comparisons || {};
    const curPeriod = pComps[state.periodMode] || pComps.month;
    const pSub = document.getElementById('period-comp-subtitle');
    if (pSub && curPeriod) {
      pSub.innerHTML = global.LP_UI.esc(curPeriod.title) +
        ' · Current: <span class="tnum" style="white-space:nowrap">' + global.LP_UI.esc(curPeriod.current_range) +
        '</span> · Prior: <span class="tnum" style="white-space:nowrap">' + global.LP_UI.esc(curPeriod.previous_range) + '</span>';
    }
    const pChartEl = document.getElementById('chart-period-comparison');
    if (pChartEl) {
      global.LP_CHARTS.registry.register(
        'period-comparison',
        pChartEl,
        (tokens) => buildPeriodActiveChartOption(tokens, curPeriod)
      );
    }
    const pTableBody = document.getElementById('period-comp-tbody');
    if (pTableBody && curPeriod) {
      pTableBody.innerHTML = (curPeriod.items || []).map((row) => (
        '<tr>' +
          '<td><strong>' + global.LP_UI.esc(row.label) + '</strong></td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(row.current) + ' ' + global.LP_UI.esc(row.plural_unit) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(row.previous) + ' ' + global.LP_UI.esc(row.plural_unit) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.esc(row.comparison.formatted) + '</td>' +
        '</tr>'
      )).join('');
    }

    /* Long-Term Presence Matrix */
    const ltEl = document.getElementById('chart-long-term-matrix');
    if (ltEl) {
      global.LP_CHARTS.registry.register(
        'long-term-matrix',
        ltEl,
        (tokens) => buildLongTermMatrixOption(tokens, tr.long_term)
      );
    }
  }

  function bindControls(getPayload, appActions) {
    const trendSel = document.getElementById('select-trend-source');
    if (trendSel) {
      trendSel.addEventListener('change', () => {
        state.trendSource = trendSel.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
    const cumSel = document.getElementById('select-cumulative-metric');
    if (cumSel) {
      cumSel.addEventListener('change', () => {
        state.cumMetric = cumSel.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
    document.querySelectorAll('.js-period-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.periodMode = btn.getAttribute('data-period') || 'month';
        document.querySelectorAll('.js-period-mode').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });
  }

  global.LP_SECTION_TRENDS = {
    render: render,
    bindControls: bindControls
  };
})(window);
