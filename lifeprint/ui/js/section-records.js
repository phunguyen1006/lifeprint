/* ==========================================================================
   Section 6: Personal Records
   - Editorial minimalist hairline ledger (All-Time Milestones vs Period Highs)
   - Clickable dates to open Daily Detail drill-down
   - Zero confetti, flashing animations, or gamified pressure
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    scope: 'all_time' // 'all_time' | 'period'
  };

  function render(payload, appActions) {
    const recBlock = payload.records || {};
    const items = state.scope === 'period' ? (recBlock.period || []) : (recBlock.all_time || []);
    const container = document.getElementById('records-ledger-container');
    if (!container) return;

    if (!items.length) {
      container.className = '';
      container.innerHTML = global.LP_UI.emptyStateHtml(
        'No personal records available for this selection.',
        'Connect an activity source or widen your date range to view historical milestones.'
      );
      return;
    }

    container.className = 'records-ledger';
    container.style.setProperty('--rec-cols', String(global.LP_UI.chooseEvenCols(items.length)));
    container.innerHTML = items.map((r) => (
      '<article class="record-item" tabindex="0" role="button" data-date="' + global.LP_UI.esc(r.date || '') +
      '" title="Click to inspect ' + global.LP_UI.esc(r.date || '') + '">' +
        '<div class="record-head">' +
          '<span>' + global.LP_UI.esc(r.title) + '</span>' +
          '<span class="tnum">' + global.LP_UI.esc(r.date || '') + '</span>' +
        '</div>' +
        '<div class="record-value tnum">' + global.LP_UI.esc(r.formatted) + '</div>' +
        '<div class="record-context">' +
          '<strong>' + global.LP_UI.esc(r.source_label) + '</strong>' +
          (r.context ? ' · ' + global.LP_UI.esc(r.context) : '') +
        '</div>' +
      '</article>'
    )).join('');

    container.querySelectorAll('.record-item').forEach((el) => {
      const openIt = () => {
        const d = el.getAttribute('data-date');
        if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) appActions.openDayDetail(d);
      };
      el.addEventListener('click', openIt);
      el.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openIt();
        }
      });
    });
  }

  function bindControls(getPayload, appActions) {
    document.querySelectorAll('.js-records-scope').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.getAttribute('data-scope') || 'all_time';
        document.querySelectorAll('.js-records-scope').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) render(p, appActions);
      });
    });
  }

  global.LP_SECTION_RECORDS = {
    render: render,
    bindControls: bindControls
  };
})(window);
