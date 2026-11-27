/* ==========================================================================
   Lifeprint — Reusable Dashboard UI Primitives
   MetricCard, SparklineSVG, EmptyState, SegmentedToggle, SortableTable
   ========================================================================== */
(function (global) {
  'use strict';

  function esc(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
    const num = Number(n);
    if (Number.isInteger(num)) return num.toLocaleString('en-US');
    return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function fmtMinutes(mins) {
    if (mins === null || mins === undefined) return 'Unavailable';
    const m = Math.max(0, Math.round(Number(mins) || 0));
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem > 0 ? h.toLocaleString('en-US') + 'h ' + String(rem).padStart(2, '0') + 'm' : h.toLocaleString('en-US') + 'h';
  }

  /* Crisp inline monochrome SVG sparkline — zero canvas instance overhead for tiny KPIs & table cells */
  function sparklineSvg(values, width, height) {
    const w = width || 68;
    const h = height || 24;
    if (!Array.isArray(values) || values.length < 2) {
      return '<svg class="spark-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
        '<line x1="2" y1="' + (h - 4) + '" x2="' + (w - 2) + '" y2="' + (h - 4) + '" stroke="var(--border-primary)" stroke-width="1"/></svg>';
    }
    const maxV = Math.max.apply(null, values);
    const minV = Math.min.apply(null, values);
    const span = maxV - minV;
    const padX = 2;
    const padY = 3;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;

    if (maxV <= 0) {
      return '<svg class="spark-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
        '<line x1="2" y1="' + (h - 3) + '" x2="' + (w - 2) + '" y2="' + (h - 3) + '" stroke="var(--text-disabled)" stroke-dasharray="2 2" stroke-width="1.2"/></svg>';
    }

    const pts = values.map((v, idx) => {
      const x = padX + (idx / Math.max(1, values.length - 1)) * plotW;
      const ratio = span > 0 ? (v - minV) / span : 0.5;
      const y = padY + plotH * (1 - ratio);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    const lastPt = pts[pts.length - 1].split(',');
    const areaPts = padX + ',' + (h - padY) + ' ' + pts.join(' ') + ' ' + (w - padX) + ',' + (h - padY);

    return (
      '<svg class="spark-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' +
      '<polygon points="' + areaPts + '" fill="var(--chart-area-fill)"/>' +
      '<polyline points="' + pts.join(' ') + '" fill="none" stroke="var(--chart-1)" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + lastPt[0] + '" cy="' + lastPt[1] + '" r="1.8" fill="var(--chart-1)"/>' +
      '</svg>'
    );
  }

  function emptyStateHtml(title, description) {
    return (
      '<div class="empty-state" role="status">' +
      '<p class="empty-state-title">' + esc(title || 'No data available.') + '</p>' +
      (description ? '<p class="empty-state-desc">' + esc(description) + '</p>' : '') +
      '</div>'
    );
  }

  function chooseEvenCols(n) {
    if (n <= 4) return Math.max(1, n);
    if (n === 5) return 5;
    if (n === 6 || n === 9) return 3;
    if (n === 7 || n === 8) return 4;
    if (n % 4 === 0) return 4;
    if (n % 3 === 0) return 3;
    return 4;
  }

  function renderKpiStrip(container, kpis, showComparison) {
    if (!container) return;
    if (!Array.isArray(kpis) || !kpis.length) {
      container.innerHTML = emptyStateHtml('No KPI metrics available.', 'Select at least one activity source to view metrics.');
      return;
    }
    container.style.setProperty('--kpi-cols', String(chooseEvenCols(kpis.length)));
    container.innerHTML = kpis.map((kpi) => {
      const comp = kpi.comparison || {};
      let deltaBadge = '';
      if (showComparison && comp.status && comp.status !== 'unavailable') {
        deltaBadge = '<span class="kpi-delta tnum" title="Compared with preceding equal-length period">' + esc(comp.formatted) + '</span>';
      }
      return (
        '<article class="kpi-cell" title="' + esc(kpi.tooltip || '') + '">' +
          '<div class="kpi-top">' +
            '<span class="kpi-label">' + esc(kpi.label) + '</span>' +
          '</div>' +
          '<div class="kpi-mid">' +
            '<span class="kpi-value tnum">' + esc(kpi.formatted) + '</span>' +
            '<span class="kpi-spark">' + sparklineSvg(kpi.sparkline, 72, 26) + '</span>' +
          '</div>' +
          '<div class="kpi-foot">' +
            '<span class="tnum" style="white-space:nowrap">' + esc(kpi.unit || '') + '</span>' +
            deltaBadge +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function renderInsights(container, insights) {
    if (!container) return;
    if (!Array.isArray(insights) || !insights.length) {
      container.innerHTML = '';
      container.style.display = 'none';
      return;
    }
    container.style.display = 'grid';
    container.innerHTML = insights.map((item) => (
      '<div class="insight-item">' +
        '<span class="insight-icon">' + global.LP_ICONS.icon(item.icon || 'insight', 15) + '</span>' +
        '<p class="insight-text">' +
          esc(item.text) +
          (item.meta ? '<span class="insight-meta">' + esc(item.meta) + '</span>' : '') +
        '</p>' +
      '</div>'
    )).join('');
  }

  function expandButtonHtml(chartKey, title) {
    return (
      '<button type="button" class="ctrl-btn ctrl-icon-only js-expand-chart" ' +
      'data-chart-key="' + esc(chartKey) + '" data-chart-title="' + esc(title) + '" ' +
      'title="Expand chart" aria-label="Expand ' + esc(title) + '">' +
      global.LP_ICONS.icon('expand', 13) +
      '</button>'
    );
  }

  global.LP_UI = {
    esc: esc,
    fmtNum: fmtNum,
    fmtMinutes: fmtMinutes,
    chooseEvenCols: chooseEvenCols,
    sparklineSvg: sparklineSvg,
    emptyStateHtml: emptyStateHtml,
    renderKpiStrip: renderKpiStrip,
    renderInsights: renderInsights,
    expandButtonHtml: expandButtonHtml
  };
})(window);
