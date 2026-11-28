/* ==========================================================================
   Section 1: Overview Dashboard
   - KPI Metrics Strip + Sparklines + Neutral Comparisons
   - Deterministic Descriptive Insights
   - Unified Activity Timeline (Synchronized Small Multiples / Normalized / Minutes)
   - Contribution Overview (Calendar + Breadth Distribution + YoY Monthly)
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    granularity: 'daily',     // 'daily' | 'weekly' | 'monthly'
    viewMode: 'multiples',    // 'multiples' | 'normalized' | 'duration'
    showMA: true,
    hiddenSources: new Set()
  };

  function buildTimelineOption(tokens, timelineData, showComparison) {
    const granBlock = (timelineData.granularities || {})[state.granularity];
    if (!granBlock || !granBlock.labels || !granBlock.labels.length) return null;

    const labels = granBlock.labels;
    const repDates = granBlock.representative_dates || labels;
    const srcEntries = Object.values(granBlock.sources || {}).filter(
      (s) => !state.hiddenSources.has(s.source)
    );
    if (!srcEntries.length) return null;

    if (state.viewMode === 'duration') {
      const durEntries = srcEntries.filter((s) => s.unit === 'minute');
      if (!durEntries.length) return null;
      const series = durEntries.map((s, idx) => ({
        name: s.label,
        type: 'bar',
        stack: s.source === 'activitywatch' ? 'computer-time' : 'minutes',
        data: s.values,
        itemStyle: {
          color: tokens.series[idx % tokens.series.length],
          decal: global.LP_CHARTS.DECALS[idx % global.LP_CHARTS.DECALS.length]
        },
        emphasis: { focus: 'series' }
      }));
      return {
        aria: { enabled: true, decal: { show: true } },
        tooltip: global.LP_CHARTS.baseTooltip(tokens, {
          trigger: 'axis',
          axisPointer: { type: 'shadow' }
        }),
        legend: {
          top: 0,
          right: 0,
          textStyle: { color: tokens.sub, fontSize: 11 },
          itemWidth: 12,
          itemHeight: 8
        },
        grid: { left: 48, right: 16, top: 38, bottom: labels.length > 45 ? 48 : 28 },
        dataZoom: labels.length > 45 ? global.LP_CHARTS.monochromeDataZoom(tokens) : [],
        xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: labels }),
        yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', { name: 'min', nameGap: 10, nameTextStyle: { color: tokens.muted, fontSize: 10 } }),
        series: series,
        _repDates: repDates
      };
    }

    if (state.viewMode === 'normalized') {
      const series = srcEntries.map((s, idx) => ({
        name: s.label + ' (' + s.plural_unit + ')',
        type: 'line',
        smooth: false,
        showSymbol: labels.length <= 36,
        symbol: global.LP_CHARTS.SYMBOLS[idx % global.LP_CHARTS.SYMBOLS.length],
        symbolSize: 5,
        lineStyle: {
          width: idx === 0 ? 2 : 1.6,
          color: tokens.series[idx % tokens.series.length],
          type: global.LP_CHARTS.LINE_STYLES[idx % global.LP_CHARTS.LINE_STYLES.length]
        },
        itemStyle: { color: tokens.series[idx % tokens.series.length] },
        data: state.showMA && labels.length > 14 ? s.ma_short.map((v) =>
          v == null ? null : Math.min(100, Math.round((v / Math.max(1, s.p95_reference)) * 1000) / 10)) : s.normalized_pct,
        _rawValues: s.values,
        _unit: s.plural_unit
      }));
      return {
        tooltip: global.LP_CHARTS.baseTooltip(tokens, {
          trigger: 'axis',
          axisPointer: { type: 'line', lineStyle: { color: tokens.crosshair, type: 'dashed' } },
          formatter: function (params) {
            if (!params || !params.length) return '';
            const idx = params[0].dataIndex;
            const lines = ['<strong>' + global.LP_UI.esc(labels[idx]) + '</strong>'];
            for (const p of params) {
              const sObj = srcEntries[p.seriesIndex];
              const raw = sObj ? sObj.values[idx] : p.value;
              if (sObj && raw == null) {
                lines.push(global.LP_UI.esc(sObj.label) + ' · No recording');
                continue;
              }
              lines.push(
                global.LP_UI.esc(sObj ? sObj.label : p.seriesName) + ': <strong>' +
                global.LP_UI.fmtNum(raw) + ' ' + global.LP_UI.esc(sObj ? sObj.plural_unit : '') +
                '</strong> (' + p.value + '% of P95)'
              );
            }
            return lines.join('<br/>');
          }
        }),
        legend: {
          top: 0,
          left: 0,
          textStyle: { color: tokens.sub, fontSize: 11 },
          itemWidth: 16,
          itemHeight: 8
        },
        grid: { left: 44, right: 16, top: 38, bottom: labels.length > 45 ? 48 : 28 },
        dataZoom: labels.length > 45 ? global.LP_CHARTS.monochromeDataZoom(tokens) : [],
        xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: labels }),
        yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
          max: 100,
          axisLabel: { color: tokens.sub, fontSize: 10, formatter: '{value}%' }
        }),
        series: series,
        _repDates: repDates
      };
    }

    /* Default: Synchronized Small Multiples — each source gets its own pure-unit lane! */
    const lanes = srcEntries;
    const n = lanes.length;
    const topPad = 14;
    const botPad = labels.length > 45 ? 48 : 28;
    const gapPct = Math.min(6.2, 36 / n);
    const availPct = 100 - 7 - (labels.length > 45 ? 12 : 7);
    const laneH = (availPct - gapPct * (n - 1)) / n;

    const grids = [];
    const xAxes = [];
    const yAxes = [];
    const series = [];

    lanes.forEach((s, idx) => {
      const topVal = 3.5 + idx * (laneH + gapPct);
      grids.push({
        left: 118,
        right: 16,
        top: topVal.toFixed(1) + '%',
        height: laneH.toFixed(1) + '%'
      });
      xAxes.push(global.LP_CHARTS.baseAxis(tokens, 'category', {
        gridIndex: idx,
        data: labels,
        axisLabel: {
          show: idx === n - 1,
          color: tokens.sub,
          fontSize: 10.5
        },
        axisLine: { show: idx === n - 1, lineStyle: { color: tokens.axis } }
      }));
      yAxes.push(global.LP_CHARTS.baseAxis(tokens, 'value', {
        gridIndex: idx,
        splitNumber: 2,
        name: s.short_label + '\n(' + s.plural_unit + ')',
        nameLocation: 'middle',
        nameRotate: 0,
        nameGap: 68,
        nameTextStyle: {
          color: tokens.text,
          fontSize: 11,
          fontWeight: 600,
          lineHeight: 14,
          align: 'center'
        },
        axisLabel: {
          color: tokens.muted,
          fontSize: 10
        }
      }));

      series.push({
        name: s.label,
        type: labels.length <= 45 ? 'bar' : 'line',
        xAxisIndex: idx,
        yAxisIndex: idx,
        showSymbol: false,
        barMaxWidth: 14,
        itemStyle: { color: labels.length <= 45 ? tokens.series[1] : tokens.series[0], borderRadius: [2, 2, 0, 0] },
        lineStyle: { width: 1.3, color: tokens.series[1] },
        areaStyle: labels.length > 45 ? { color: tokens.areaFill } : undefined,
        data: s.values
      });

      if (state.showMA && labels.length >= 5) {
        series.push({
          name: s.label + ' ' + s.ma_short_label,
          type: 'line',
          xAxisIndex: idx,
          yAxisIndex: idx,
          smooth: false,
          showSymbol: false,
          lineStyle: { width: 1.8, color: tokens.series[0], type: 'solid' },
          itemStyle: { color: tokens.series[0] },
          data: s.ma_short
        });
      }

      if (showComparison && state.granularity === 'daily' && Array.isArray(s.prev_values) && s.prev_values.length === labels.length) {
        series.push({
          name: s.label + ' (Prior)',
          type: 'line',
          xAxisIndex: idx,
          yAxisIndex: idx,
          showSymbol: false,
          lineStyle: { width: 1.1, color: tokens.series[3], type: 'dashed' },
          itemStyle: { color: tokens.series[3] },
          data: s.prev_values
        });
      }
    });

    const allAxisIdx = lanes.map((_, idx) => idx);
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: {
          type: 'line',
          link: [{ xAxisIndex: 'all' }],
          lineStyle: { color: tokens.crosshair, width: 1, type: 'dashed' }
        }
      }),
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      dataZoom: labels.length > 45 ? global.LP_CHARTS.monochromeDataZoom(tokens, allAxisIdx) : [],
      series: series,
      _repDates: repDates,
      _laneCount: n,
      _topPad: topPad,
      _botPad: botPad
    };
  }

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
        const hi = i === 4 ? maxK + 5 : Math.max(lo, Math.floor(i * step));
        if (lo <= maxK) {
          pieces.push({
            min: lo,
            max: hi,
            label: lo === hi ? String(lo) : (i === 4 ? lo + '+' : lo + '–' + hi),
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
        cellSize: ['auto', 13],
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

  function buildBreadthOption(tokens, contrib) {
    const dist = (contrib && contrib.breadth_distribution) || [];
    if (!dist.length) return null;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const p = params[0];
          const row = dist[p.dataIndex];
          return '<strong>' + global.LP_UI.esc(row.label) + '</strong><br/>' +
            global.LP_UI.fmtNum(row.days) + ' days (' + row.pct + '% of period)';
        }
      }),
      grid: { left: 108, right: 44, top: 8, bottom: 20 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        axisLabel: { color: tokens.muted, fontSize: 10 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: dist.map((d) => d.label),
        axisLine: { show: false }
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 14,
        data: dist.map((d, idx) => ({
          value: d.days,
          itemStyle: {
            color: idx === 0 ? tokens.series[4] : tokens.series[0],
            borderRadius: [0, 3, 3, 0]
          }
        })),
        label: {
          show: true,
          position: 'right',
          color: tokens.sub,
          fontSize: 10.5,
          formatter: function (p) {
            return dist[p.dataIndex].pct + '%';
          }
        }
      }]
    };
  }

  function render(payload, appActions) {
    const ov = payload.overview || {};
    const showComp = appActions.getCompareEnabled();

    global.LP_UI.renderKpiStrip(document.getElementById('kpi-strip'), ov.kpis || [], showComp);
    global.LP_UI.renderInsights(document.getElementById('overview-insights'), ov.insights || []);

    /* Source toggles inside Unified Activity Timeline */
    const toggleContainer = document.getElementById('timeline-source-toggles');
    const selectedCatalog = (payload.sources_catalog || []).filter((s) => s.selected);
    if (toggleContainer) {
      toggleContainer.innerHTML = selectedCatalog.map((s) => {
        const active = !state.hiddenSources.has(s.key);
        return (
          '<button type="button" class="source-chip js-tl-src" data-src="' + global.LP_UI.esc(s.key) +
          '" aria-pressed="' + (active ? 'true' : 'false') + '">' +
          global.LP_UI.esc(s.short_label) +
          '</button>'
        );
      }).join('');
      toggleContainer.querySelectorAll('.js-tl-src').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = btn.getAttribute('data-src');
          if (state.hiddenSources.has(k)) {
            state.hiddenSources.delete(k);
          } else if (selectedCatalog.length - state.hiddenSources.size > 1) {
            state.hiddenSources.add(k);
          }
          render(payload, appActions);
        });
      });
    }

    const tlEl = document.getElementById('chart-unified-timeline');
    const tlNoteEl = document.getElementById('timeline-mode-note');
    const activeLanesCount = Math.max(1, selectedCatalog.filter((s) => !state.hiddenSources.has(s.key)).length);
    if (tlEl) {
      if (state.viewMode === 'multiples') {
        tlEl.style.height = Math.max(250, activeLanesCount * 88 + 46) + 'px';
        if (tlNoteEl) {
          tlNoteEl.textContent = 'Synchronized small multiples preserve each source\'s native unit while linking time crosshairs and zoom. Click any date bar/point to inspect.';
        }
      } else if (state.viewMode === 'normalized') {
        tlEl.style.height = '310px';
        if (tlNoteEl) tlNoteEl.textContent = (ov.timeline && ov.timeline.normalization_note) || '';
      } else {
        tlEl.style.height = '300px';
        if (tlNoteEl) tlNoteEl.textContent = 'Activity timers are stacked in minutes. ActivityWatch shows computer time in its own bar.';
      }

      global.LP_CHARTS.registry.register(
        'unified-timeline',
        tlEl,
        (tokens) => buildTimelineOption(tokens, ov.timeline || {}, showComp),
        (params) => {
          const gran = (ov.timeline.granularities || {})[state.granularity];
          const d = gran && gran.representative_dates ? gran.representative_dates[params.dataIndex] : null;
          if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) appActions.openDayDetail(d);
        }
      );
    }

    /* Contribution Calendar & Breadth Distribution */
    const calEl = document.getElementById('chart-contribution-calendar');
    const calTitle = document.getElementById('contrib-year-label');
    if (calTitle && ov.contribution) {
      calTitle.textContent = 'Unified Contribution Calendar · ' + ov.contribution.calendar_year;
    }
    if (calEl) {
      global.LP_CHARTS.registry.register(
        'contribution-calendar',
        calEl,
        (tokens) => buildContributionCalendarOption(tokens, ov.contribution),
        (params) => {
          const d = params && params.value ? params.value[0] : null;
          if (d) appActions.openDayDetail(d);
        }
      );
    }

    const breadthEl = document.getElementById('chart-breadth-dist');
    if (breadthEl) {
      global.LP_CHARTS.registry.register(
        'breadth-dist',
        breadthEl,
        (tokens) => buildBreadthOption(tokens, ov.contribution)
      );
    }
  }

  function bindControls(getPayload, appActions) {
    document.querySelectorAll('.js-tl-gran').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.granularity = btn.getAttribute('data-gran') || 'daily';
        document.querySelectorAll('.js-tl-gran').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });

    document.querySelectorAll('.js-tl-mode').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.viewMode = btn.getAttribute('data-mode') || 'multiples';
        document.querySelectorAll('.js-tl-mode').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });

    const maBtn = document.getElementById('btn-tl-ma');
    if (maBtn) {
      maBtn.addEventListener('click', () => {
        state.showMA = !state.showMA;
        maBtn.setAttribute('aria-pressed', state.showMA ? 'true' : 'false');
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
  }

  global.LP_SECTION_OVERVIEW = {
    render: render,
    bindControls: bindControls
  };
})(window);
