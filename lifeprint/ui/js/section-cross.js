/* ==========================================================================
   Section 5: Cross-Activity Analytics
   - 11.1 Correlation Matrix (Spearman / Pearson + sample size n + grayscale signs)
   - 11.2 Scatter Plot Explorer (Interactive X vs Y daily explorer + OLS line)
   - 11.3 Activity Overlap (Co-occurrence P(B|A) + UpSet multi-habit combinations)
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    method: 'spearman', // 'spearman' | 'pearson'
    scatterX: '',
    scatterY: '',
    activeEitherOnly: false
  };

  function buildCorrelationMatrixOption(tokens, corr) {
    if (!corr || !corr.sufficient || !Array.isArray(corr.metrics) || corr.metrics.length < 2) return null;
    const metrics = corr.metrics;
    const rawCells = state.method === 'pearson' ? corr.pearson : corr.spearman;
    const labels = metrics.map((m) => m.short_label);

    const data = rawCells.map((c) => {
      const val = c.r;
      let bg = tokens.emptyCell;
      let txtCol = tokens.muted;
      let decal = { symbol: 'none' };

      if (c.direction === 'identity') {
        bg = tokens.dark ? '#1F1F1F' : '#EFEFEF';
        txtCol = tokens.sub;
      } else if (val !== null && val !== undefined) {
        const mag = Math.min(1, Math.abs(val));
        if (val >= 0.15) {
          bg = mag >= 0.5 ? tokens.heat[4] : (mag >= 0.3 ? tokens.heat[3] : tokens.heat[2]);
          txtCol = global.LP_CHARTS.contrastTextForHex(bg);
        } else if (val <= -0.15) {
          bg = mag >= 0.4 ? tokens.heat[2] : tokens.heat[1];
          txtCol = global.LP_CHARTS.contrastTextForHex(bg);
          decal = global.LP_CHARTS.DECALS[1];
        } else {
          bg = tokens.heat[0];
          txtCol = tokens.sub;
        }
      }

      const sign = val > 0 ? '+' : (val < 0 ? '−' : '');
      const text = c.direction === 'identity'
        ? '1.00'
        : (val === null || val === undefined ? '—' : sign + Math.abs(val).toFixed(2));

      return {
        value: [c.x, c.y, val === null ? 0 : val],
        _cell: c,
        _display: text,
        itemStyle: {
          color: bg,
          borderColor: tokens.card,
          borderWidth: 2,
          borderRadius: 3,
          decal: decal
        },
        label: {
          show: true,
          color: txtCol,
          fontSize: 10.5,
          fontWeight: (c.direction !== 'identity' && val !== null && Math.abs(val) >= 0.3) ? 600 : 400,
          formatter: function () { return text; }
        }
      };
    });

    return {
      aria: { enabled: true, decal: { show: true } },
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const c = p.data._cell;
          const xm = metrics[c.x];
          const ym = metrics[c.y];
          const coeff = c.r === null ? 'Insufficient variance/sample' : ((c.r > 0 ? '+' : '') + c.r.toFixed(3));
          return (
            '<strong>' + global.LP_UI.esc(ym.label) + ' × ' + global.LP_UI.esc(xm.label) + '</strong><br/>' +
            (state.method === 'pearson' ? 'Pearson r' : 'Spearman ρ') + ': <strong>' + coeff + '</strong><br/>' +
            'Sample size: <strong>n = ' + c.n + ' days</strong> (' + c.both_active + ' both active)<br/>' +
            global.LP_UI.esc(c.interpretation) + '<br/>' +
            '<span style="opacity:0.72">Click cell to plot in Scatter Explorer · Correlation ≠ causation</span>'
          );
        }
      }),
      grid: { left: 92, right: 16, top: 12, bottom: 56 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        position: 'bottom',
        data: labels,
        axisLine: { show: false },
        axisLabel: {
          interval: 0,
          rotate: 28,
          color: tokens.sub,
          fontSize: 10.5
        }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: labels,
        axisLine: { show: false }
      }),
      series: [{
        type: 'heatmap',
        data: data
      }]
    };
  }

  function buildScatterOption(tokens, corr) {
    if (!corr || !Array.isArray(corr.metrics) || corr.metrics.length < 2) return null;
    const xm = corr.metrics.find((m) => m.id === state.scatterX) || corr.metrics[0];
    const ym = corr.metrics.find((m) => m.id === state.scatterY) || corr.metrics[1] || corr.metrics[0];
    const vx = (corr.scatter_vectors || {})[xm.id] || [];
    const vy = (corr.scatter_vectors || {})[ym.id] || [];
    const dates = corr.dates || [];

    const pts = [];
    for (let i = 0; i < dates.length; i++) {
      const x = vx[i];
      const y = vy[i];
      if (x === null || x === undefined || y === null || y === undefined) continue;
      if (state.activeEitherOnly && x === 0 && y === 0) continue;
      pts.push({ value: [x, y], date: dates[i] });
    }
    if (!pts.length) return null;

    /* Simple OLS reference trendline when n >= 7 and variance > 0 */
    let lineSeries = [];
    if (pts.length >= 7 && xm.id !== ym.id) {
      const n = pts.length;
      const mx = pts.reduce((s, p) => s + p.value[0], 0) / n;
      const my = pts.reduce((s, p) => s + p.value[1], 0) / n;
      let num = 0;
      let den = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      for (const p of pts) {
        const dx = p.value[0] - mx;
        num += dx * (p.value[1] - my);
        den += dx * dx;
        if (p.value[0] < minX) minX = p.value[0];
        if (p.value[0] > maxX) maxX = p.value[0];
      }
      if (den > 1e-9 && maxX > minX) {
        const slope = num / den;
        const intercept = my - slope * mx;
        lineSeries = [{
          name: 'Linear Reference',
          type: 'line',
          showSymbol: false,
          silent: true,
          lineStyle: { width: 1.3, color: tokens.series[2], type: 'dashed' },
          data: [
            [minX, Math.max(0, intercept + slope * minX)],
            [maxX, Math.max(0, intercept + slope * maxX)]
          ]
        }];
      }
    }

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          if (!p.data || !p.data.date) return '';
          return (
            '<strong>' + global.LP_UI.esc(p.data.date) + '</strong><br/>' +
            global.LP_UI.esc(xm.label) + ': <strong>' + global.LP_UI.fmtNum(p.value[0]) + ' ' + xm.plural_unit + '</strong><br/>' +
            global.LP_UI.esc(ym.label) + ': <strong>' + global.LP_UI.fmtNum(p.value[1]) + ' ' + ym.plural_unit + '</strong><br/>' +
            '<span style="opacity:0.72">Click point to inspect day</span>'
          );
        }
      }),
      grid: { left: 54, right: 20, top: 20, bottom: 40 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: xm.label + ' (' + xm.unit + ')',
        nameLocation: 'middle',
        nameGap: 25,
        nameTextStyle: { color: tokens.sub, fontSize: 11 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        name: ym.label + ' (' + ym.unit + ')',
        nameTextStyle: { color: tokens.sub, fontSize: 11 }
      }),
      series: [
        {
          name: 'Daily Observation',
          type: 'scatter',
          symbolSize: 7.5,
          itemStyle: {
            color: tokens.series[0],
            opacity: 0.72
          },
          emphasis: {
            itemStyle: { opacity: 1, borderColor: tokens.text, borderWidth: 1.5 }
          },
          data: pts
        }
      ].concat(lineSeries)
    };
  }

  function buildCooccurrenceOption(tokens, ov) {
    if (!ov || !Array.isArray(ov.labels) || ov.labels.length < 2) return null;
    const data = (ov.matrix || []).map((c) => {
      const diag = c.x === c.y;
      const pct = c.pct || 0;
      const bg = diag
        ? (tokens.dark ? '#1F1F1F' : '#EFEFEF')
        : (pct >= 75 ? tokens.heat[4] : pct >= 50 ? tokens.heat[3] : pct >= 25 ? tokens.heat[2] : pct > 0 ? tokens.heat[1] : tokens.heat[0]);
      const txtCol = diag ? tokens.sub : global.LP_CHARTS.contrastTextForHex(bg);
      return {
        value: [c.x, c.y, pct],
        _cell: c,
        itemStyle: { color: bg, borderColor: tokens.card, borderWidth: 2, borderRadius: 3 },
        label: {
          show: true,
          color: diag ? tokens.sub : txtCol,
          fontSize: 10.5,
          formatter: function () { return diag ? c.row_days + 'd' : Math.round(pct) + '%'; }
        }
      };
    });

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const c = p.data._cell;
          const rLbl = ov.full_labels[c.y];
          const cLbl = ov.full_labels[c.x];
          if (c.x === c.y) {
            return '<strong>' + global.LP_UI.esc(rLbl) + '</strong>: ' + c.row_days + ' active day(s)';
          }
          return (
            'When <strong>' + global.LP_UI.esc(rLbl) + '</strong> is active (' + c.row_days + 'd):<br/>' +
            '<strong>' + global.LP_UI.esc(cLbl) + '</strong> is also active <strong>' + c.pct + '%</strong> of days (' + c.shared + ' shared days)'
          );
        }
      }),
      grid: { left: 88, right: 14, top: 12, bottom: 52 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        position: 'bottom',
        data: ov.labels,
        axisLine: { show: false },
        axisLabel: { interval: 0, rotate: ov.labels.length > 4 ? 26 : 0, color: tokens.sub, fontSize: 10.5 }
      }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { inverse: true, data: ov.labels, axisLine: { show: false } }),
      series: [{ type: 'heatmap', data: data }]
    };
  }

  function renderOverlapCombinations(ov) {
    const box = document.getElementById('overlap-combinations-list');
    if (!box) return;
    const combos = (ov && ov.combinations) || [];
    const present = (ov && ov.sources) || [];
    if (!combos.length) {
      box.innerHTML = global.LP_UI.emptyStateHtml('No daily activity overlap yet.', 'Record activities across sources to view co-occurring daily combinations.');
      return;
    }
    const maxDays = Math.max.apply(null, combos.map((c) => c.days)) || 1;
    box.innerHTML = combos.map((c) => {
      const dots = present.map((s) => {
        const on = c.sources.indexOf(s) !== -1;
        return '<span class="overlap-dot' + (on ? ' is-on' : '') + '" title="' + global.LP_UI.esc(s) + '"></span>';
      }).join('');
      const wPct = Math.max(4, Math.round((c.days / maxDays) * 100));
      return (
        '<div class="overlap-row">' +
          '<div style="min-width:0">' +
            '<div class="overlap-dots" style="margin-bottom:3px">' + dots + '</div>' +
            '<div style="font-size:11.5px;color:var(--text-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="' + global.LP_UI.esc(c.title) + '">' +
              global.LP_UI.esc(c.title) +
            '</div>' +
          '</div>' +
          '<div class="overlap-bar-track"><div class="overlap-bar-fill" style="width:' + wPct + '%"></div></div>' +
          '<div class="tnum" style="text-align:right;font-size:11.5px"><strong>' + c.days + 'd</strong> <span style="color:var(--text-muted)">(' + Math.round(c.share_of_active_pct) + '%)</span></div>' +
        '</div>'
      );
    }).join('');
  }

  function render(payload, appActions) {
    const cross = payload.cross_activity || {};
    const corr = cross.correlations || {};
    const ov = cross.overlap || {};
    const metrics = corr.metrics || [];

    const corrNote = document.getElementById('corr-methodology-note');
    if (corrNote) {
      corrNote.textContent = (corr.methodology_note || '') + ' Solid dark cells = positive; hatched cells = negative.';
    }

    const corrWrap = document.getElementById('corr-matrix-wrap');
    const corrEl = document.getElementById('chart-correlation-matrix');
    const scatterWrap = document.getElementById('scatter-explorer-wrap');
    const scatterEl = document.getElementById('chart-scatter-explorer');

    if (metrics.length >= 2) {
      if (!state.scatterX || !metrics.some((m) => m.id === state.scatterX)) {
        state.scatterX = metrics[0].id;
      }
      if (!state.scatterY || !metrics.some((m) => m.id === state.scatterY)) {
        state.scatterY = metrics[1].id;
      }
    }

    const selX = document.getElementById('select-scatter-x');
    const selY = document.getElementById('select-scatter-y');
    if (selX) {
      selX.innerHTML = metrics.map((m) => (
        '<option value="' + global.LP_UI.esc(m.id) + '"' + (m.id === state.scatterX ? ' selected' : '') + '>X: ' + global.LP_UI.esc(m.label) + '</option>'
      )).join('');
    }
    if (selY) {
      selY.innerHTML = metrics.map((m) => (
        '<option value="' + global.LP_UI.esc(m.id) + '"' + (m.id === state.scatterY ? ' selected' : '') + '>Y: ' + global.LP_UI.esc(m.label) + '</option>'
      )).join('');
    }

    if (corrWrap && corrEl) {
      const oldEmpty = corrWrap.querySelector('.empty-state');
      if (oldEmpty) oldEmpty.remove();
      if (!corr.sufficient) {
        global.LP_CHARTS.registry.dispose('correlation-matrix');
        corrEl.style.display = 'none';
        corrWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          'Not enough data to calculate correlations.',
          'Requires at least 2 active metrics and 7+ calendar days in the selected window.'
        ));
      } else {
        corrEl.style.display = 'block';
        global.LP_CHARTS.registry.register(
          'correlation-matrix',
          corrEl,
          (tokens) => buildCorrelationMatrixOption(tokens, corr),
          (params) => {
            if (params && params.data && params.data._cell) {
              const c = params.data._cell;
              state.scatterX = c.x_id;
              state.scatterY = c.y_id;
              render(payload, appActions);
            }
          }
        );
      }
    }

    if (scatterWrap && scatterEl) {
      const oldEmpty = scatterWrap.querySelector('.empty-state');
      if (oldEmpty) oldEmpty.remove();
      if (metrics.length < 2) {
        global.LP_CHARTS.registry.dispose('scatter-explorer');
        scatterEl.style.display = 'none';
        scatterWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          'Not enough metrics for Scatter Explorer.',
          'Enable at least two active sources with recorded data in this period.'
        ));
      } else {
        scatterEl.style.display = 'block';
        const pairSummary = document.getElementById('scatter-pair-summary');
        if (pairSummary) {
          const spCell = (corr.spearman || []).find((c) => c.x_id === state.scatterX && c.y_id === state.scatterY);
          const peCell = (corr.pearson || []).find((c) => c.x_id === state.scatterX && c.y_id === state.scatterY);
          if (spCell) {
            const spTxt = spCell.r === null ? '—' : ((spCell.r > 0 ? '+' : '') + spCell.r.toFixed(2));
            const peTxt = peCell && peCell.r !== null ? ((peCell.r > 0 ? '+' : '') + peCell.r.toFixed(2)) : '—';
            pairSummary.textContent = 'Spearman ρ = ' + spTxt + ' · Pearson r = ' + peTxt + ' · n = ' + spCell.n + ' days';
          }
        }
        global.LP_CHARTS.registry.register(
          'scatter-explorer',
          scatterEl,
          (tokens) => buildScatterOption(tokens, corr),
          (params) => {
            if (params && params.data && params.data.date) {
              appActions.openDayDetail(params.data.date);
            }
          }
        );
      }
    }

    /* 11.3 Activity Overlap */
    const coWrap = document.getElementById('cooccurrence-wrap');
    const coEl = document.getElementById('chart-cooccurrence');
    if (coWrap && coEl) {
      const oldEmpty = coWrap.querySelector('.empty-state');
      if (oldEmpty) oldEmpty.remove();
      if (!ov.sources || ov.sources.length < 2) {
        global.LP_CHARTS.registry.dispose('cooccurrence-matrix');
        coEl.style.display = 'none';
        coWrap.insertAdjacentHTML('beforeend', global.LP_UI.emptyStateHtml(
          'Select at least two active sources to analyze overlap.',
          ''
        ));
      } else {
        coEl.style.display = 'block';
        global.LP_CHARTS.registry.register(
          'cooccurrence-matrix',
          coEl,
          (tokens) => buildCooccurrenceOption(tokens, ov)
        );
      }
    }
    renderOverlapCombinations(ov);
  }

  function bindControls(getPayload, appActions) {
    document.querySelectorAll('.js-corr-method').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.method = btn.getAttribute('data-method') || 'spearman';
        document.querySelectorAll('.js-corr-method').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });

    const selX = document.getElementById('select-scatter-x');
    const selY = document.getElementById('select-scatter-y');
    if (selX) {
      selX.addEventListener('change', () => {
        state.scatterX = selX.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
    if (selY) {
      selY.addEventListener('change', () => {
        state.scatterY = selY.value;
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }

    const activeBtn = document.getElementById('btn-scatter-nonzero');
    if (activeBtn) {
      activeBtn.addEventListener('click', () => {
        state.activeEitherOnly = !state.activeEitherOnly;
        activeBtn.setAttribute('aria-pressed', state.activeEitherOnly ? 'true' : 'false');
        const p = getPayload();
        if (p) render(p, appActions);
      });
    }
  }

  global.LP_SECTION_CROSS = {
    render: render,
    bindControls: bindControls
  };
})(window);
