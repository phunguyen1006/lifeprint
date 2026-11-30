/* ==========================================================================
   Lifeprint — Personal Analytics Dashboard Controller
   - Global Date Range Selector (7d / 30d / 90d / 1y / All / Custom)
   - Source Filter Bar + Compare Previous Toggle + Reset Filters
   - Light / Dark Monochrome Theme Switcher
   - Collapsible Sections (disposing collapsed charts to save RAM)
   - Slide-Over Daily Detail Drill-Down Drawer
   - Full-Screen Expand Chart Inspector
   ========================================================================== */
(function (global) {
  'use strict';

  const appState = {
    preset: '30d',
    year: 0,
    customStart: '',
    customEnd: '',
    selectedSources: null, // null = follow desklet visible defaults
    compareEnabled: true,
    themeOverride: null,   // null = follow desklet theme ('light' | 'dark')
    payload: null,
    expandChartInstance: null
  };
  let dashboardRequest = 0;
  let dayRequest = 0;

  /* Parse optional initial query string (?preset=year&year=2026) */
  (function initFromQuery() {
    const q = new URLSearchParams(window.location.search);
    if (q.get('preset')) appState.preset = q.get('preset');
    if (q.get('year') && Number(q.get('year')) > 0) {
      appState.year = Number(q.get('year'));
      if (!q.get('preset')) appState.preset = 'year';
    }
    if (q.get('theme') === 'light' || q.get('theme') === 'dark') {
      appState.themeOverride = q.get('theme');
    }
  })();

  function apiBase() {
    return window.location.pathname.replace(/\/index\.html$/, '').replace(/\/$/, '');
  }

  async function fetchJson(subpath, opts) {
    const res = await fetch(apiBase() + subpath, opts || {});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function applyTheme(themeName, rawTheme) {
    const resolved = appState.themeOverride || (themeName === 'light' ? 'light' : 'dark');
    const styleName = appState.themeOverride ? appState.themeOverride : (rawTheme || resolved);
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-style', styleName);
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.innerHTML = global.LP_ICONS.icon(resolved === 'dark' ? 'sun' : 'moon', 14);
      themeBtn.setAttribute('title', resolved === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme');
    }
  }

  const appActions = {
    getCompareEnabled: function () {
      return appState.compareEnabled;
    },
    openDayDetail: async function (dateStr) {
      if (!dateStr) return;
      const backdrop = document.getElementById('day-drawer-backdrop');
      const drawer = document.getElementById('day-detail-drawer');
      const titleEl = document.getElementById('drawer-date-title');
      const bodyEl = document.getElementById('drawer-body-content');
      if (!drawer || !bodyEl) return;
      const request = ++dayRequest;

      if (titleEl) titleEl.textContent = dateStr;
      bodyEl.innerHTML = '<p style="color:var(--text-secondary)">Loading daily records…</p>';
      backdrop.classList.add('is-open');
      drawer.classList.add('is-open');
      drawer.setAttribute('aria-hidden', 'false');

      try {
        const det = await fetchJson('/api/day?date=' + encodeURIComponent(dateStr));
        if (request !== dayRequest || det.demo !== appState.payload?.demo) return;
        renderDayDrawerBody(bodyEl, det);
      } catch (err) {
        if (request !== dayRequest) return;
        bodyEl.innerHTML = global.LP_UI.emptyStateHtml('Could not load daily details.', String(err.message || err));
      }
    }
  };

  function renderDayDrawerBody(bodyEl, det) {
    const activeItems = (det.sources || []).filter((s) => s.active || s.extra?.recorded || (s.events && s.events.length));
    const summaryHtml =
      '<div class="stat-pills-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">' +
        '<div class="stat-pill"><div class="stat-pill-key">Active Sources</div><div class="stat-pill-val tnum">' + det.active_sources_count + '</div></div>' +
        '<div class="stat-pill"><div class="stat-pill-key">Activity Timers</div><div class="stat-pill-val tnum">' + global.LP_UI.esc(det.tracked_formatted) + '</div></div>' +
        '<div class="stat-pill"><div class="stat-pill-key">Earned XP</div><div class="stat-pill-val tnum">+' + global.LP_UI.fmtNum(det.xp_earned) + ' XP</div></div>' +
      '</div>';

    if (!activeItems.length) {
      bodyEl.innerHTML = summaryHtml + global.LP_UI.emptyStateHtml('No recorded activities on ' + det.date + '.', '');
      return;
    }

    const blocksHtml = activeItems.map((s) => {
      const evRows = (s.events || []).slice(0, 12).map((e) => {
        const timePrefix = (e.at && s.source !== 'github')
          ? '<span class="tnum" style="color:var(--text-muted);margin-right:6px">' + global.LP_UI.esc(new Date(e.at).toTimeString().slice(0, 5)) + '</span>'
          : '';
        const safeUrl = e.url && /^https:\/\/(github\.com|(?:www\.)?chess\.com|lichess\.org)\//i.test(e.url);
        const titleNode = safeUrl
          ? '<a class="day-event-link js-ext-link" href="' + global.LP_UI.esc(e.url) + '">' + global.LP_UI.esc(e.title || s.label) + '</a>'
          : '<span>' + global.LP_UI.esc(e.title || s.label) + '</span>';
        const cntSuffix = e.count > 1 ? '<span class="tnum">×' + global.LP_UI.fmtNum(e.count) + '</span>' : '';
        return '<li class="day-event-row"><div style="min-width:0;overflow:hidden;text-overflow:ellipsis">' + timePrefix + titleNode + '</div>' + cntSuffix + '</li>';
      }).join('');

      return (
        '<div class="day-source-block">' +
          '<div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px">' +
            '<strong>' + global.LP_UI.esc(s.label) + '</strong>' +
            '<span class="tnum" style="color:var(--text-secondary);font-size:12px">' + global.LP_UI.esc(s.value_display) + '</span>' +
          '</div>' +
          (evRows ? '<ul class="day-event-list">' + evRows + '</ul>' : '') +
        '</div>'
      );
    }).join('');

    bodyEl.innerHTML = summaryHtml + '<div>' + blocksHtml + '</div>';

    bodyEl.querySelectorAll('.js-ext-link').forEach((link) => {
      link.addEventListener('click', (ev) => {
        ev.preventDefault();
        const url = link.getAttribute('href');
        fetchJson('/api/open-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: url })
        }).catch(() => {
          window.open(url, '_blank', 'noopener');
        });
      });
    });
  }

  function closeDayDrawer() {
    dayRequest++;
    const backdrop = document.getElementById('day-drawer-backdrop');
    const drawer = document.getElementById('day-detail-drawer');
    if (backdrop) backdrop.classList.remove('is-open');
    if (drawer) {
      drawer.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
    }
  }

  function openExpandModal(chartId, titleText) {
    const rec = global.LP_CHARTS.registry.entries.get(chartId);
    if (!rec || !rec.specFn || !global.echarts) return;
    const backdrop = document.getElementById('expand-modal-backdrop');
    const modal = document.getElementById('expand-chart-modal');
    const titleEl = document.getElementById('expand-modal-title');
    const canvasEl = document.getElementById('expand-modal-canvas');
    if (!modal || !canvasEl) return;

    if (titleEl) titleEl.textContent = titleText || 'Expanded Chart';
    backdrop.classList.add('is-open');
    modal.classList.add('is-open');

    if (appState.expandChartInstance) {
      appState.expandChartInstance.dispose();
      appState.expandChartInstance = null;
    }
    const tokens = global.LP_CHARTS.readTokens();
    const opt = rec.specFn(tokens);
    if (opt) {
      appState.expandChartInstance = global.echarts.init(canvasEl, null, { renderer: 'canvas' });
      opt.animation = false;
      appState.expandChartInstance.setOption(opt, { notMerge: true });
    }
  }

  function closeExpandModal() {
    const backdrop = document.getElementById('expand-modal-backdrop');
    const modal = document.getElementById('expand-chart-modal');
    if (backdrop) backdrop.classList.remove('is-open');
    if (modal) modal.classList.remove('is-open');
    if (appState.expandChartInstance) {
      appState.expandChartInstance.dispose();
      appState.expandChartInstance = null;
    }
  }

  function renderGlobalSourceChips(payload) {
    const bar = document.getElementById('global-source-chips');
    if (!bar) return;
    const catalog = payload.sources_catalog || [];
    bar.innerHTML = catalog.map((s) => (
      '<button type="button" class="source-chip js-global-src" data-src="' + global.LP_UI.esc(s.key) +
      '" aria-pressed="' + (s.selected ? 'true' : 'false') + '" title="Toggle ' + global.LP_UI.esc(s.label) + '">' +
      global.LP_UI.esc(s.short_label) +
      '</button>'
    )).join('');

    bar.querySelectorAll('.js-global-src').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-src');
        const current = new Set(payload.selected_sources || []);
        if (current.has(key)) {
          if (current.size > 1) current.delete(key);
        } else {
          current.add(key);
        }
        appState.selectedSources = Array.from(current);
        loadDashboard();
      });
    });
  }

  function updateHeaderState(payload) {
    const win = payload.window || {};
    const cap = document.getElementById('period-caption');
    if (cap) {
      cap.textContent = win.label + ' · ' + win.start + ' → ' + win.end + ' (' + win.days + 'd)';
    }
    const demoBadge = document.getElementById('demo-badge');
    if (demoBadge) {
      demoBadge.style.display = payload.demo ? 'inline-flex' : 'none';
    }

    document.querySelectorAll('.js-date-preset').forEach((btn) => {
      const p = btn.getAttribute('data-preset');
      btn.setAttribute('aria-pressed', p === win.preset ? 'true' : 'false');
    });

    const customBar = document.getElementById('custom-range-bar');
    if (customBar) {
      customBar.classList.toggle('is-open', win.preset === 'custom');
    }
    const sInput = document.getElementById('input-custom-start');
    const eInput = document.getElementById('input-custom-end');
    if (sInput && !sInput.value) sInput.value = win.start;
    if (eInput && !eInput.value) eInput.value = win.end;
    if (sInput) sInput.max = payload.today;
    if (eInput) eInput.max = payload.today;

    const syncBtn = document.getElementById('btn-sync-now');
    const isSyncing = Object.values(payload.sync_states || {}).some((s) => s && s.status === 'syncing');
    if (syncBtn) {
      syncBtn.disabled = payload.demo;
      syncBtn.classList.toggle('is-syncing', isSyncing);
    }
  }

  async function loadDashboard() {
    const request = ++dashboardRequest;
    const params = new URLSearchParams();
    params.set('preset', appState.preset);
    if (appState.preset === 'year' && appState.year > 0) {
      params.set('year', String(appState.year));
    }
    if (appState.preset === 'custom') {
      if (appState.customStart) params.set('start', appState.customStart);
      if (appState.customEnd) params.set('end', appState.customEnd);
    }
    if (Array.isArray(appState.selectedSources) && appState.selectedSources.length) {
      params.set('sources', appState.selectedSources.join(','));
    }

    const payload = await fetchJson('/api/dashboard?' + params.toString());
    if (request !== dashboardRequest) return;
    if (appState.payload && appState.payload.demo !== payload.demo) {
      closeDayDrawer();
      closeExpandModal();
      document.documentElement.style.visibility = 'hidden';
      window.location.reload();
      return;
    }
    appState.payload = payload;

    const prefs = payload.preferences || {};
    applyTheme(prefs.theme || 'dark', prefs.raw_theme || prefs.theme || 'dark');
    updateHeaderState(payload);
    renderGlobalSourceChips(payload);

    const noSourcesBanner = document.getElementById('no-sources-banner');
    if (noSourcesBanner) {
      noSourcesBanner.style.display = payload.has_any_data ? 'none' : 'block';
    }

    global.LP_SECTION_OVERVIEW.render(payload, appActions);
    global.LP_SECTION_TRENDS.render(payload, appActions);
    global.LP_SECTION_BREAKDOWN.render(payload, appActions);
    global.LP_SECTION_PATTERNS.render(payload, appActions);
    global.LP_SECTION_CROSS.render(payload, appActions);
    global.LP_SECTION_RECORDS.render(payload, appActions);
    global.LP_SECTION_SOURCES.render(payload, appActions);
  }

  function bindGlobalChrome() {
    /* Inject static SVG icons into toolbar buttons */
    const syncBtn = document.getElementById('btn-sync-now');
    if (syncBtn) syncBtn.innerHTML = global.LP_ICONS.icon('refresh', 14) + '<span>Sync</span>';
    const resetBtn = document.getElementById('btn-reset-filters');
    if (resetBtn) resetBtn.innerHTML = global.LP_ICONS.icon('reset', 13) + '<span>Reset</span>';
    const closeDrawerBtn = document.getElementById('btn-close-drawer');
    if (closeDrawerBtn) closeDrawerBtn.innerHTML = global.LP_ICONS.icon('close', 15);
    const closeExpandBtn = document.getElementById('btn-close-expand');
    if (closeExpandBtn) closeExpandBtn.innerHTML = global.LP_ICONS.icon('close', 15);

    document.querySelectorAll('.js-expand-slot').forEach((slot) => {
      const cid = slot.getAttribute('data-target-chart');
      const title = slot.getAttribute('data-target-title');
      slot.innerHTML = global.LP_UI.expandButtonHtml(cid, title);
    });

    document.addEventListener('click', (ev) => {
      const expBtn = ev.target.closest('.js-expand-chart');
      if (expBtn) {
        openExpandModal(expBtn.getAttribute('data-chart-key'), expBtn.getAttribute('data-chart-title'));
      }
    });

    /* Date preset buttons */
    document.querySelectorAll('.js-date-preset').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.getAttribute('data-preset') || '30d';
        appState.preset = p;
        if (p === 'custom') {
          const customBar = document.getElementById('custom-range-bar');
          if (customBar) customBar.classList.add('is-open');
          const sIn = document.getElementById('input-custom-start');
          const eIn = document.getElementById('input-custom-end');
          if (sIn && eIn && sIn.value && eIn.value) {
            appState.customStart = sIn.value;
            appState.customEnd = eIn.value;
            loadDashboard();
          }
          return;
        }
        loadDashboard();
      });
    });

    const applyCustomBtn = document.getElementById('btn-apply-custom');
    if (applyCustomBtn) {
      applyCustomBtn.addEventListener('click', () => {
        const sIn = document.getElementById('input-custom-start');
        const eIn = document.getElementById('input-custom-end');
        if (sIn && eIn && sIn.value && eIn.value) {
          appState.preset = 'custom';
          appState.customStart = sIn.value;
          appState.customEnd = eIn.value;
          loadDashboard();
        }
      });
    }

    /* Compare Previous Toggle */
    const compBtn = document.getElementById('btn-compare-toggle');
    if (compBtn) {
      compBtn.addEventListener('click', () => {
        appState.compareEnabled = !appState.compareEnabled;
        compBtn.setAttribute('aria-pressed', appState.compareEnabled ? 'true' : 'false');
        if (appState.payload) {
          global.LP_SECTION_OVERVIEW.render(appState.payload, appActions);
          global.LP_SECTION_TRENDS.render(appState.payload, appActions);
          global.LP_SECTION_BREAKDOWN.render(appState.payload, appActions);
        }
      });
    }

    /* Theme Toggle */
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
        appState.themeOverride = cur === 'dark' ? 'light' : 'dark';
        applyTheme(appState.themeOverride);
        global.LP_CHARTS.registry.refreshAll();
      });
    }

    /* Reset Filters */
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        appState.preset = '30d';
        appState.year = 0;
        appState.customStart = '';
        appState.customEnd = '';
        appState.selectedSources = null;
        appState.compareEnabled = true;
        if (compBtn) compBtn.setAttribute('aria-pressed', 'true');
        loadDashboard();
      });
    }

    /* Sync Button */
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        syncBtn.classList.add('is-syncing');
        try {
          await fetchJson('/api/sync', { method: 'POST' });
        } finally {
          setTimeout(() => syncBtn.classList.remove('is-syncing'), 950);
        }
      });
    }

    /* Collapsible Sections */
    document.querySelectorAll('.js-collapse-section').forEach((btn) => {
      btn.innerHTML = global.LP_ICONS.icon('chevronDown', 14) + '<span>Collapse</span>';
      btn.addEventListener('click', () => {
        const sec = btn.closest('.dash-section');
        if (!sec) return;
        const collapsed = sec.classList.toggle('is-collapsed');
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        btn.innerHTML = global.LP_ICONS.icon(collapsed ? 'chevronRight' : 'chevronDown', 14) +
          '<span>' + (collapsed ? 'Expand' : 'Collapse') + '</span>';
        if (collapsed) {
          global.LP_CHARTS.registry.disposeSection(sec);
        } else if (appState.payload) {
          setTimeout(() => global.LP_CHARTS.registry.refreshVisible(), 30);
        }
      });
    });

    /* Section Nav + Scroll-Spy */
    const navLinks = Array.from(document.querySelectorAll('.js-nav-section'));
    navLinks.forEach((lnk) => {
      lnk.addEventListener('click', (ev) => {
        ev.preventDefault();
        const targetId = lnk.getAttribute('href').slice(1);
        const sec = document.getElementById(targetId);
        if (sec) {
          if (sec.classList.contains('is-collapsed')) {
            const btn = sec.querySelector('.js-collapse-section');
            if (btn) btn.click();
          }
          sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });

    if (typeof IntersectionObserver !== 'undefined') {
      const spy = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const id = entry.target.id;
            navLinks.forEach((l) => l.classList.toggle('is-active', l.getAttribute('href') === '#' + id));
          }
        }
      }, { rootMargin: '-18% 0px -68% 0px' });
      document.querySelectorAll('.dash-section').forEach((s) => spy.observe(s));
    }

    /* Drawer & Modal Dismissal */
    document.getElementById('day-drawer-backdrop').addEventListener('click', closeDayDrawer);
    closeDrawerBtn.addEventListener('click', closeDayDrawer);
    document.getElementById('expand-modal-backdrop').addEventListener('click', closeExpandModal);
    closeExpandBtn.addEventListener('click', closeExpandModal);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        closeDayDrawer();
        closeExpandModal();
      }
    });

    /* Bind Section-Level Controls */
    const getter = () => appState.payload;
    global.LP_SECTION_OVERVIEW.bindControls(getter, appActions);
    global.LP_SECTION_TRENDS.bindControls(getter, appActions);
    global.LP_SECTION_BREAKDOWN.bindControls(getter, appActions);
    global.LP_SECTION_PATTERNS.bindControls(getter, appActions);
    global.LP_SECTION_CROSS.bindControls(getter, appActions);
    global.LP_SECTION_RECORDS.bindControls(getter, appActions);
    global.LP_SECTION_SOURCES.bindControls(getter, appActions);
  }

  global.LP_APP = {
    reloadFromBackend: function () {
      loadDashboard().catch(() => {});
    },
    setWindowPaused: function (paused) {
      global.LP_CHARTS.registry.paused = Boolean(paused);
      if (!paused) global.LP_CHARTS.registry.refreshVisible();
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindGlobalChrome();
    loadDashboard().catch((err) => {
      const main = document.querySelector('.dashboard-main');
      if (main) {
        main.innerHTML = global.LP_UI.emptyStateHtml('Unable to load Lifeprint Statistics.', String(err.message || err));
      }
    });
  });
})(window);
