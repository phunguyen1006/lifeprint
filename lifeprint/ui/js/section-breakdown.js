/* ==========================================================================
   Section 3: Activity Breakdown
   - 9.1 Time Distribution (Strictly duration-tracked sources: Bar / Donut / Treemap)
   - 9.2 Activity Frequency & Consistency Distribution (No unit-mixing pies!)
   - 9.3 Compact Sortable Activity Comparison Table with Sparklines
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    timeChartType: 'bar', // 'bar' | 'donut' | 'treemap'
    sortKey: 'active_days',
    sortDir: 'desc'
  };

  function buildTimeDistOption(tokens, td) {
    const entries = ((td && td.entries) || []).filter((e) => e.minutes > 0);
    if (!entries.length) return null;

    if (state.timeChartType === 'donut') {
      return {
        aria: { enabled: true, decal: { show: true } },
        tooltip: global.LP_CHARTS.baseTooltip(tokens, {
          formatter: function (p) {
            const row = entries[p.dataIndex];
            return '<strong>' + global.LP_UI.esc(row.label) + '</strong><br/>' +
              global.LP_UI.esc(row.formatted) + ' (' + row.share_pct + '%)<br/>' +
              row.active_days + ' active day(s)';
          }
        }),
        legend: {
          orient: 'vertical',
          right: 8,
          top: 'middle',
          textStyle: { color: tokens.text, fontSize: 11.5 },
          formatter: function (name) {
            const found = entries.find((e) => e.label === name);
            return found ? name + '  ' + found.formatted + ' (' + found.share_pct + '%)' : name;
          }
        },
        series: [{
          type: 'pie',
          radius: ['52%', '78%'],
          center: ['30%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: {
            borderColor: tokens.card,
            borderWidth: 2
          },
          label: { show: false },
          data: entries.map((e, idx) => ({
            name: e.label,
            value: e.minutes,
            itemStyle: {
              color: tokens.series[idx % tokens.series.length],
              decal: global.LP_CHARTS.DECALS[idx % global.LP_CHARTS.DECALS.length]
            }
          }))
        }]
      };
    }

    if (state.timeChartType === 'treemap') {
      const treeData = entries.map((e, idx) => ({
        name: e.label,
        value: e.minutes,
        itemStyle: {
          color: tokens.series[idx % tokens.series.length],
          borderColor: tokens.card,
          borderWidth: 2
        }
      }));
      return {
        tooltip: global.LP_CHARTS.baseTooltip(tokens, {
          formatter: function (p) {
            return '<strong>' + global.LP_UI.esc(p.name) + '</strong><br/>' +
              global.LP_UI.fmtMinutes(p.value) + ' (' + global.LP_UI.fmtNum(p.value) + ' min)';
          }
        }),
        series: [{
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          left: 4,
          right: 4,
          top: 4,
          bottom: 4,
          label: {
            show: true,
            color: tokens.dark ? '#0A0A0A' : '#FFFFFF',
            fontSize: 12,
            fontWeight: 600,
            overflow: 'truncate',
            formatter: function (p) {
              return p.name + '\n' + global.LP_UI.fmtMinutes(p.value);
            }
          },
          data: treeData
        }]
      };
    }

    /* Default: Clean Horizontal Bar Chart */
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const row = entries[params[0].dataIndex];
          return '<strong>' + global.LP_UI.esc(row.label) + '</strong><br/>' +
            'Recorded duration: <strong>' + global.LP_UI.esc(row.formatted) + '</strong> (' + row.share_pct + '%)<br/>' +
            'Active timed days: ' + row.active_days;
        }
      }),
      grid: { left: 130, right: 64, top: 12, bottom: 24 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: 'min',
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: entries.map((e) => e.label),
        axisLine: { show: false }
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 18,
        data: entries.map((e, idx) => ({
          value: e.minutes,
          itemStyle: {
            color: tokens.series[idx % tokens.series.length],
            borderRadius: [0, 3, 3, 0]
          }
        })),
        label: {
          show: true,
          position: 'right',
          color: tokens.sub,
          fontSize: 11,
          formatter: function (p) {
            const row = entries[p.dataIndex];
            return row.formatted + ' (' + row.share_pct + '%)';
          }
        }
      }]
    };
  }

  function buildFrequencyDistOption(tokens, rows) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const sorted = rows.slice().sort((a, b) => b.active_days - a.active_days);
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const r = sorted[params[0].dataIndex];
          return '<strong>' + global.LP_UI.esc(r.label) + '</strong><br/>' +
            'Active days: <strong>' + r.active_days + '</strong> / ' + r.period_days + ' (' + r.consistency_pct + '%)<br/>' +
            'Total: ' + global.LP_UI.esc(r.total_display);
        }
      }),
      grid: { left: 130, right: 56, top: 12, bottom: 24 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        max: sorted[0] ? sorted[0].period_days : undefined,
        name: 'days',
        nameTextStyle: { color: tokens.muted, fontSize: 10 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: sorted.map((r) => r.label),
        axisLine: { show: false }
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 16,
        data: sorted.map((r) => ({
          value: r.active_days,
          itemStyle: { color: tokens.series[0], borderRadius: [0, 3, 3, 0] }
        })),
        label: {
          show: true,
          position: 'right',
          color: tokens.sub,
          fontSize: 11,
          formatter: function (p) {
            return sorted[p.dataIndex].consistency_pct + '%';
          }
        }
      }]
    };
  }

  function renderComparisonTable(rows, showComp) {
    const tbody = document.getElementById('breakdown-table-tbody');
    if (!tbody) return;
    if (!Array.isArray(rows) || !rows.length) {
      tbody.innerHTML = '<tr><td colspan="7">' + global.LP_UI.emptyStateHtml('No activity rows.', '') + '</td></tr>';
      return;
    }

    const sorted = rows.slice().sort((a, b) => {
      let va = a[state.sortKey];
      let vb = b[state.sortKey];
      if (state.sortKey === 'change') {
        va = a.comparison && a.comparison.delta !== null ? a.comparison.delta : -1e12;
        vb = b.comparison && b.comparison.delta !== null ? b.comparison.delta : -1e12;
      } else if (state.sortKey === 'label') {
        return state.sortDir === 'asc'
          ? String(va).localeCompare(String(vb))
          : String(vb).localeCompare(String(va));
      }
      va = Number(va || 0);
      vb = Number(vb || 0);
      return state.sortDir === 'asc' ? va - vb : vb - va;
    });

    tbody.innerHTML = sorted.map((r) => {
      const prevTxt = !showComp || r.prev_total === null || r.prev_total === undefined
        ? '—'
        : global.LP_UI.fmtNum(r.prev_total) + ' ' + global.LP_UI.esc(r.prev_total === 1 ? r.unit : r.plural_unit);
      const changeTxt = !showComp || !r.comparison ? '—' : global.LP_UI.esc(r.comparison.formatted);
      return (
        '<tr>' +
          '<td><strong>' + global.LP_UI.esc(r.label) + '</strong>' +
            (r.extra_meta ? '<div style="font-size:11px;color:var(--text-secondary)">' + global.LP_UI.esc(r.extra_meta) + '</div>' : '') +
          '</td>' +
          '<td class="num tnum">' + global.LP_UI.esc(r.total_display) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(r.daily_avg) + ' ' + global.LP_UI.esc(r.plural_unit) + '/d</td>' +
          '<td class="num tnum">' + r.active_days + ' <span style="color:var(--text-secondary)">(' + r.consistency_pct + '%)</span></td>' +
          '<td class="num tnum">' + prevTxt + '</td>' +
          '<td class="num tnum">' + changeTxt + '</td>' +
          '<td class="num"><span class="table-spark">' + global.LP_UI.sparklineSvg(r.sparkline, 76, 22) + '</span></td>' +
        '</tr>'
      );
    }).join('');
  }

  function render(payload, appActions) {
    const bd = payload.breakdown || {};
    const td = bd.time_distribution || {};
    const rows = bd.comparison_table || [];
    const showComp = appActions.getCompareEnabled();

    const timeNote = document.getElementById('time-dist-note');
    if (timeNote) timeNote.textContent = td.note || '';

    const timeWrap = document.getElementById('time-dist-wrap');
    const timeEl = document.getElementById('chart-time-distribution');
    if (timeWrap && timeEl) {
      const hasTimedMinutes = (td.total_minutes || 0) > 0;
      if (!td.has_duration_sources) {
        global.LP_CHARTS.registry.dispose('time-distribution');
        timeEl.style.display = 'none';
        let emptyBox = timeWrap.querySelector('.empty-state');
        if (!emptyBox) {
          timeWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
            'No activity timers selected.',
            'Select Super Productivity, Anki, or Readest for this breakdown. Computer time is available in the ActivityWatch tab.'
          ));
        }
      } else if (!hasTimedMinutes) {
        global.LP_CHARTS.registry.dispose('time-distribution');
        timeEl.style.display = 'none';
        if (!timeWrap.querySelector('.empty-state')) {
          timeWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
            'No data available.',
            'No recorded minutes were logged by duration-capable sources during this date range.'
          ));
        }
      } else {
        const oldEmpty = timeWrap.querySelector('.empty-state');
        if (oldEmpty) oldEmpty.remove();
        timeEl.style.display = 'block';
        global.LP_CHARTS.registry.register(
          'time-distribution',
          timeEl,
          (tokens) => buildTimeDistOption(tokens, td)
        );
      }
    }

    const freqEl = document.getElementById('chart-activity-frequency');
    if (freqEl) {
      global.LP_CHARTS.registry.register(
        'activity-frequency',
        freqEl,
        (tokens) => buildFrequencyDistOption(tokens, rows)
      );
    }

    renderComparisonTable(rows, showComp);
  }

  function bindControls(getPayload, appActions) {
    document.querySelectorAll('.js-time-chart-type').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.timeChartType = btn.getAttribute('data-type') || 'bar';
        document.querySelectorAll('.js-time-chart-type').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });

    document.querySelectorAll('.js-sort-breakdown').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.getAttribute('data-sort') || 'active_days';
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortKey = key;
          state.sortDir = key === 'label' ? 'asc' : 'desc';
        }
        const p = getPayload();
        if (p) renderComparisonTable((p.breakdown || {}).comparison_table || [], appActions.getCompareEnabled());
      });
    });
  }

  global.LP_SECTION_BREAKDOWN = {
    render: render,
    bindControls: bindControls
  };
})(window);
