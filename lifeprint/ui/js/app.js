/* ==========================================================================
   Lifeprint Personal Analytics Dashboard — Main Controller
   ========================================================================== */
(function (global) {
  'use strict';

  const DEFAULT_SUBVIEWS = {
    heatmaps: 'sec-overview',
    schedule: 'sec-sched-overview',
    tasks: 'sec-tasks-overview',
    habits: 'sec-habits-overview',
    review: 'sec-review'
  };

  const VALID_TABS = new Set(['heatmaps', 'schedule', 'tasks', 'habits', 'review']);

  const SYNC_TARGETS = {
    heatmaps: { target: 'all', title: 'Sync all activity sources' },
    schedule: { target: 'gcal', title: 'Sync Google Calendar' },
    tasks: { target: 'sp_tasks', title: 'Sync Super Productivity tasks' },
    habits: { target: 'super_productivity', title: 'Sync Super Productivity habits' },
    review: { target: 'all', title: 'Sync data for Weekly Review' }
  };

  const LIGHT_PAIR_THEME = {
    seamless_dark: 'seamless_light',
    bw_noir: 'bw_minimal',
    dark: 'light',
    mono: 'light',
    angular: 'light',
    retro_arcade: 'light',
    seamless_light: 'seamless_dark',
    bw_minimal: 'bw_noir',
    light: 'dark',
    cartoon: 'dark',
    sketch: 'dark',
    brutalist: 'dark',
    riso: 'dark',
    clay: 'dark'
  };

  const LIGHT_STYLES = new Set([
    'light', 'seamless_light', 'bw_minimal', 'cartoon', 'sketch', 'brutalist', 'riso', 'clay'
  ]);

  const appState = {
    activeTab: 'heatmaps',
    subviewByTab: Object.assign({}, DEFAULT_SUBVIEWS),
    preset: '30d',
    year: 0,
    customStart: '',
    customEnd: '',
    week: '',
    selectedSources: null,     // null = follow desklet visible defaults
    selectedCalendars: null,   // null = follow desklet hidden-calendars defaults
    selectedProjects: null,    // null = all active projects
    selectedHabits: null,      // null = enabled habits
    includeInactiveHabits: false,
    compareEnabled: true,
    themeOverride: null,       // null = follow desklet raw_theme
    payload: null,
    expandChartInstance: null
  };
  let dashboardRequest = 0;
  let dashboardController;
  let dayRequest = 0;
  let dayTrigger = null;
  let expandTrigger = null;

  /* Parse optional initial query string (?preset=year&year=2026&tab=tasks) */
  (function initFromQuery() {
    const q = new URLSearchParams(window.location.search);
    const qTab = q.get('tab');
    if (qTab && VALID_TABS.has(qTab)) appState.activeTab = qTab;
    const qSub = q.get('subview');
    if (qSub && document.getElementById(qSub)) {
      appState.subviewByTab[appState.activeTab] = qSub;
    }
    appState.week = q.get('week') || '';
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
    const deskStyle = rawTheme || (themeName === 'light' ? 'light' : 'dark');
    const styleName = appState.themeOverride || deskStyle;
    const resolved = LIGHT_STYLES.has(styleName) ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-style', styleName);
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.innerHTML = global.LP_ICONS.icon(resolved === 'dark' ? 'sun' : 'moon', 14);
      themeBtn.setAttribute(
        'title',
        appState.themeOverride
          ? ('Restore desklet theme (' + deskStyle + ')')
          : (resolved === 'dark' ? 'Preview Light theme' : 'Preview Dark theme')
      );
    }
  }

  function formatDemoHabitValue(val, unitKind) {
    if (unitKind === 'duration_ms') {
      return global.LP_UI.fmtMinutes(Math.round(Math.max(0, val) / 60000));
    }
    return global.LP_UI.fmtNum(Math.max(0, val));
  }

  function applyDemoHabitAction(payload, body) {
    const hb = payload && payload.habits_analytics;
    if (!hb) return;
    const today = payload.today;
    const act = body.action;
    const list = hb.habits_breakdown || [];
    const cat = hb.habits_catalog || [];

    if (act === 'add') {
      const title = String(body.title || '').trim();
      if (!title) return;
      const type = body.type === 'StopWatch' ? 'StopWatch' : 'ClickCounter';
      const unitKind = type === 'StopWatch' ? 'duration_ms' : 'count';
      const thresh = Math.max(1, Number(body.goal) || 1);
      const id = 'demo_custom_' + Date.now();
      const base14 = (list[0] && list[0].recent_14d)
        ? list[0].recent_14d.map((d) => ({ date: d.date, value: 0, formatted: formatDemoHabitValue(0, unitKind), done: false }))
        : [{ date: today, value: 0, formatted: formatDemoHabitValue(0, unitKind), done: false }];
      const newRow = {
        id: id,
        title: title,
        type: type,
        source: 'local',
        unit_kind: unitKind,
        is_enabled: true,
        is_track_streaks: true,
        streak_min_value: thresh,
        step_delta: type === 'StopWatch' ? 900000 : 1,
        goal_formatted: formatDemoHabitValue(thresh, unitKind),
        today_value: 0,
        today_formatted: formatDemoHabitValue(0, unitKind),
        today_done: false,
        current_streak: 0,
        longest_streak: 0,
        window_completed_days: 0,
        window_logged_days: 0,
        window_adherence_pct: 0,
        recent_14d: base14
      };
      list.push(newRow);
      cat.push(Object.assign({}, newRow, { selected: true }));
      if (hb.selected_habits) hb.selected_habits.push(id);
      hb.has_data = true;
    } else if (act === 'delete') {
      hb.habits_breakdown = list.filter((h) => h.id !== body.habit_id);
      hb.habits_catalog = cat.filter((h) => h.id !== body.habit_id);
      if (hb.selected_habits) hb.selected_habits = hb.selected_habits.filter((id) => id !== body.habit_id);
    } else {
      const h = list.find((item) => item.id === body.habit_id);
      if (!h) return;
      const targetDay = body.day || today;
      const thresh = Math.max(1, h.streak_min_value || 1);
      const dot = (h.recent_14d || []).find((d) => d.date === targetDay);
      const curVal = dot ? Number(dot.value || 0) : (targetDay === today ? Number(h.today_value || 0) : 0);
      let nextVal = curVal;
      if (act === 'toggle') nextVal = curVal >= thresh ? 0 : thresh;
      else if (act === 'step') nextVal = Math.max(0, curVal + Number(body.delta || 0));
      else if (act === 'set') nextVal = Math.max(0, Number(body.value || 0));

      const done = nextVal >= thresh;
      if (dot) {
        dot.value = nextVal;
        dot.formatted = formatDemoHabitValue(nextVal, h.unit_kind);
        dot.done = done;
      }
      if (targetDay === today) {
        h.today_value = nextVal;
        h.today_formatted = formatDemoHabitValue(nextVal, h.unit_kind);
        h.today_done = done;
      }
      if (hb.matrix_series && Array.isArray(hb.matrix_series.cells)) {
        const hIdx = (hb.matrix_series.habit_ids || []).indexOf(h.id);
        const dIdx = (hb.matrix_series.dates || []).indexOf(targetDay);
        if (hIdx >= 0 && dIdx >= 0) {
          const cell = hb.matrix_series.cells.find((c) => c[0] === dIdx && c[1] === hIdx);
          if (cell) {
            cell[2] = done ? 2 : (nextVal > 0 ? 1 : 0);
            cell[3] = nextVal;
            cell[4] = formatDemoHabitValue(nextVal, h.unit_kind);
          }
        }
      }
    }

    const activeRows = hb.habits_breakdown || [];
    const todayDone = activeRows.filter((x) => x.today_done).length;
    const todayKpi = (hb.kpis || []).find((k) => k.id === 'habit_today');
    if (todayKpi) {
      todayKpi.value = todayDone;
      todayKpi.formatted = todayDone + '/' + activeRows.length;
    }
  }

  const appActions = {
    getCompareEnabled: function () {
      return appState.compareEnabled;
    },
    habitAction: async function (body) {
      if (!body || !body.action) return;
      if (appState.payload && appState.payload.demo) {
        applyDemoHabitAction(appState.payload, body);
        renderActiveDomain(appState.payload);
        return;
      }
      await fetchJson('/api/habit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      await loadDashboard();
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
      if (!drawer.classList.contains('is-open')) dayTrigger = document.activeElement;
      backdrop.classList.add('is-open');
      drawer.classList.add('is-open');
      drawer.removeAttribute('inert');
      drawer.setAttribute('aria-hidden', 'false');
      document.getElementById('btn-close-drawer')?.focus();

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
      const active = drawer.classList.contains('is-open');
      drawer.classList.remove('is-open');
      if (active && dayTrigger?.isConnected) dayTrigger.focus();
      dayTrigger = null;
      drawer.setAttribute('inert', '');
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
    if (!modal.classList.contains('is-open')) expandTrigger = document.activeElement;
    backdrop.classList.add('is-open');
    modal.classList.add('is-open');
    modal.removeAttribute('inert');
    document.getElementById('btn-close-expand')?.focus();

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
    if (modal) {
      const active = modal.classList.contains('is-open');
      modal.classList.remove('is-open');
      if (active && expandTrigger?.isConnected) expandTrigger.focus();
      expandTrigger = null;
      modal.setAttribute('inert', '');
    }
    if (appState.expandChartInstance) {
      appState.expandChartInstance.dispose();
      appState.expandChartInstance = null;
    }
  }

  function applyTabLayout() {
    const tab = appState.activeTab;
    const weekly = tab === 'review';
    for (const id of ['date-presets', 'btn-compare-toggle']) {
      document.getElementById(id).hidden = weekly;
    }
    if (weekly) document.getElementById('custom-range-bar').classList.remove('is-open');
    const activeSubview = appState.subviewByTab[tab] || DEFAULT_SUBVIEWS[tab];

    document.querySelectorAll('.domain-tab').forEach((btn) => {
      const match = btn.getAttribute('data-domain') === tab;
      btn.classList.toggle('is-active', match);
      btn.setAttribute('aria-selected', match ? 'true' : 'false');
    });

    document.querySelectorAll('.domain-workspace').forEach((ws) => {
      const isMatch = ws.id === 'workspace-' + tab;
      if (!isMatch) {
        global.LP_CHARTS.registry.disposeSection(ws);
        ws.hidden = true;
      } else {
        ws.hidden = false;
      }
    });

    document.querySelectorAll('.js-subview-btn').forEach((btn) => {
      const btnTab = btn.getAttribute('data-domain');
      const btnSub = btn.getAttribute('data-subview');
      btn.hidden = btnTab !== tab;
      btn.classList.toggle('is-active', btnTab === tab && btnSub === activeSubview);
    });

    const activeWs = document.getElementById('workspace-' + tab);
    if (activeWs) {
      activeWs.querySelectorAll('.dash-section').forEach((sec) => {
        const show = sec.id === activeSubview;
        if (!show) {
          global.LP_CHARTS.registry.disposeSection(sec);
          sec.hidden = true;
          sec.classList.remove('is-active-view');
        } else {
          sec.hidden = false;
          sec.classList.add('is-active-view');
          sec.classList.remove('is-collapsed');
        }
      });
    }

    const syncBtn = document.getElementById('btn-sync-now');
    if (syncBtn && SYNC_TARGETS[tab]) {
      syncBtn.setAttribute('title', SYNC_TARGETS[tab].title);
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => global.LP_CHARTS.registry.refreshVisible());
    } else {
      global.LP_CHARTS.registry.refreshVisible();
    }
  }

  function renderContextualChips(payload) {
    const bar = document.getElementById('global-source-chips');
    if (!bar || !payload) return;
    const tab = appState.activeTab;
    if (tab === 'review') { bar.replaceChildren(); return; }
    const tokens = global.LP_CHARTS.readTokens();
    const isMono = global.LP_CHARTS.isMonochromeStyle(tokens);

    if (tab === 'heatmaps') {
      const catalog = payload.sources_catalog || [];
      bar.innerHTML =
        '<span class="filter-label">Sources:</span>' +
        catalog.map((s) => (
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
      return;
    }

    if (tab === 'schedule') {
      const sched = payload.schedule_analytics || {};
      const catalog = sched.calendars_catalog || [];
      if (!catalog.length) {
        bar.innerHTML = '';
        return;
      }
      bar.innerHTML =
        '<span class="filter-label">Calendars:</span>' +
        catalog.map((c, idx) => {
          const dot = !isMono ? global.LP_UI.swatchHtml(c.color, 'chip-swatch') : '';
          return (
            '<button type="button" class="source-chip js-cal-chip" data-cal="' + global.LP_UI.esc(c.id) +
            '" aria-pressed="' + (c.selected ? 'true' : 'false') + '" title="Toggle ' + global.LP_UI.esc(c.name) + '">' +
            dot + global.LP_UI.esc(c.name) +
            '</button>'
          );
        }).join('');

      bar.querySelectorAll('.js-cal-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cid = btn.getAttribute('data-cal');
          const current = new Set(sched.selected_calendars || []);
          if (current.has(cid)) {
            if (current.size > 1) current.delete(cid);
          } else {
            current.add(cid);
          }
          appState.selectedCalendars = Array.from(current);
          loadDashboard();
        });
      });
      return;
    }

    if (tab === 'tasks') {
      const tk = payload.tasks_analytics || {};
      const catalog = tk.projects_catalog || [];
      if (!catalog.length) {
        bar.innerHTML = '';
        return;
      }
      bar.innerHTML =
        '<span class="filter-label">Projects:</span>' +
        catalog.map((p) => {
          const dot = !isMono ? global.LP_UI.swatchHtml(p.color, 'chip-swatch') : '';
          return (
            '<button type="button" class="source-chip js-proj-chip" data-proj="' + global.LP_UI.esc(p.id) +
            '" aria-pressed="' + (p.selected ? 'true' : 'false') + '" title="Toggle ' + global.LP_UI.esc(p.title) + '">' +
            dot + global.LP_UI.esc(p.title) +
            '</button>'
          );
        }).join('');

      bar.querySelectorAll('.js-proj-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pid = btn.getAttribute('data-proj');
          const current = new Set(tk.selected_projects || []);
          if (current.has(pid)) {
            if (current.size > 1) current.delete(pid);
          } else {
            current.add(pid);
          }
          appState.selectedProjects = Array.from(current);
          loadDashboard();
        });
      });
      return;
    }

    if (tab === 'habits') {
      const hb = payload.habits_analytics || {};
      const catalog = (hb.habits_catalog || []).filter((h) => appState.includeInactiveHabits || h.is_enabled);
      const chipsHtml = catalog.map((h) => (
        '<button type="button" class="source-chip js-habit-chip" data-habit="' + global.LP_UI.esc(h.id) +
        '" aria-pressed="' + (h.selected ? 'true' : 'false') + '" title="Toggle ' + global.LP_UI.esc(h.title) + '">' +
        global.LP_UI.esc(h.title) +
        '</button>'
      )).join('');
      const hasAnyInactive = (hb.habits_catalog || []).some((h) => !h.is_enabled);
      const inactiveBtn = hasAnyInactive
        ? '<button type="button" class="source-chip js-habit-inactive" aria-pressed="' +
          (appState.includeInactiveHabits ? 'true' : 'false') + '" title="Include disabled habits">Show inactive</button>'
        : '';
      bar.innerHTML =
        (chipsHtml ? '<span class="filter-label">Habits:</span>' + chipsHtml : '') +
        inactiveBtn;

      bar.querySelectorAll('.js-habit-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          const hid = btn.getAttribute('data-habit');
          const current = new Set(hb.selected_habits || []);
          if (current.has(hid)) {
            if (current.size > 1) current.delete(hid);
          } else {
            current.add(hid);
          }
          appState.selectedHabits = Array.from(current);
          loadDashboard();
        });
      });
      const inactBtn = bar.querySelector('.js-habit-inactive');
      if (inactBtn) {
        inactBtn.addEventListener('click', () => {
          appState.includeInactiveHabits = !appState.includeInactiveHabits;
          appState.selectedHabits = null;
          loadDashboard();
        });
      }
    }
  }

  function updateHeaderState(payload) {
    const win = payload.window || {};
    const cap = document.getElementById('period-caption');
    if (cap) {
      const weekly = payload.weekly_review;
      cap.textContent = weekly ? weekly.start + ' → ' + weekly.end
        : win.label + ' · ' + win.start + ' → ' + win.end + ' (' + win.days + 'd)';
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
      customBar.classList.toggle('is-open', appState.activeTab !== 'review' && win.preset === 'custom');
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

  function renderActiveDomain(payload) {
    if (!payload || payload.active_tab !== appState.activeTab) return;
    const prefs = payload.preferences || {};
    applyTheme(prefs.theme || 'dark', prefs.raw_theme || prefs.theme || 'dark');
    updateHeaderState(payload);
    renderContextualChips(payload);
    applyTabLayout();

    const tab = appState.activeTab;
    if (tab === 'heatmaps') {
      const noSourcesBanner = document.getElementById('no-sources-banner');
      if (noSourcesBanner) {
        noSourcesBanner.style.display = payload.has_any_data ? 'none' : 'block';
      }
      const section = {
        'sec-overview': global.LP_SECTION_OVERVIEW,
        'sec-trends': global.LP_SECTION_TRENDS,
        'sec-breakdown': global.LP_SECTION_BREAKDOWN,
        'sec-patterns': global.LP_SECTION_PATTERNS,
        'sec-correlations': global.LP_SECTION_CROSS,
        'sec-records': global.LP_SECTION_RECORDS,
        'sec-sources': global.LP_SECTION_SOURCES,
        'sec-xp': global.LP_SECTION_SOURCES
      }[appState.subviewByTab.heatmaps];
      if (section) section.render(payload, appActions);
    } else if (tab === 'schedule' && global.LP_TAB_SCHEDULE) {
      global.LP_TAB_SCHEDULE.render(payload, appActions);
    } else if (tab === 'tasks' && global.LP_TAB_TASKS) {
      global.LP_TAB_TASKS.render(payload, appActions);
    } else if (tab === 'habits' && global.LP_TAB_HABITS) {
      global.LP_TAB_HABITS.render(payload, appActions);
    } else if (tab === 'review') {
      global.LP_TAB_REVIEW.render(payload, {
        loadWeek: day => { appState.week = day; return loadDashboard(); },
        openDay: appActions.openDayDetail,
        saveGoals: body => fetchJson('/api/goals', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        }),
        saveLink: body => fetchJson('/api/review-link', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        })
      });
    }

    setTimeout(() => global.LP_CHARTS.registry.refreshVisible(), 20);
  }

  async function loadDashboard() {
    const request = ++dashboardRequest;
    const params = new URLSearchParams();
    params.set('preset', appState.preset);
    const tab = appState.activeTab;
    params.set('tab', tab);
    if (tab === 'review' && appState.week) params.set('week', appState.week);
    if (appState.preset === 'year' && appState.year > 0) {
      params.set('year', String(appState.year));
    }
    if (appState.preset === 'custom') {
      if (appState.customStart) params.set('start', appState.customStart);
      if (appState.customEnd) params.set('end', appState.customEnd);
    }
    if (tab === 'heatmaps' && Array.isArray(appState.selectedSources) && appState.selectedSources.length) {
      params.set('sources', appState.selectedSources.join(','));
    }
    if (tab === 'schedule' && Array.isArray(appState.selectedCalendars) && appState.selectedCalendars.length) {
      params.set('calendars', appState.selectedCalendars.join(','));
    }
    if (tab === 'tasks' && Array.isArray(appState.selectedProjects) && appState.selectedProjects.length) {
      params.set('projects', appState.selectedProjects.join(','));
    }
    if (tab === 'habits' && Array.isArray(appState.selectedHabits) && appState.selectedHabits.length) {
      params.set('habits', appState.selectedHabits.join(','));
    }
    if (tab === 'habits' && appState.includeInactiveHabits) {
      params.set('include_inactive_habits', '1');
    }

    if (dashboardController) dashboardController.abort();
    dashboardController = new AbortController();
    const errorNode = document.getElementById('dashboard-load-error');
    errorNode.hidden = true;
    let payload;
    try {
      payload = await fetchJson('/api/dashboard?' + params.toString(), { signal: dashboardController.signal });
    } catch (error) {
      if (request === dashboardRequest && error.name !== 'AbortError') errorNode.hidden = false;
      return;
    }
    if (request !== dashboardRequest) return;
    if (appState.payload && appState.payload.demo !== payload.demo) {
      closeDayDrawer();
      closeExpandModal();
      document.documentElement.style.visibility = 'hidden';
      window.location.reload();
      return;
    }
    appState.payload = payload;
    renderActiveDomain(payload);
  }

  function switchTab(nextTab) {
    if (!VALID_TABS.has(nextTab)) return;
    if (appState.activeTab === nextTab) return;
    appState.activeTab = nextTab;
    closeDayDrawer();
    closeExpandModal();
    document.getElementById('period-caption').textContent = 'Loading…';
    applyTabLayout();
    loadDashboard();
  }

  function bindGlobalChrome() {
    /* Inject static SVG icons into toolbar & expand buttons */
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
    document.querySelectorAll('.js-expand-chart').forEach((btn) => {
      if (!btn.innerHTML.trim()) {
        btn.innerHTML = global.LP_ICONS.icon('expand', 13);
      }
    });

    document.addEventListener('click', (ev) => {
      const expBtn = ev.target.closest('.js-expand-chart');
      if (expBtn) {
        openExpandModal(expBtn.getAttribute('data-chart-key'), expBtn.getAttribute('data-chart-title'));
      }
    });

    /* Topbar 4-Domain Tabs */
    document.querySelectorAll('.domain-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchTab(btn.getAttribute('data-domain'));
      });
    });

    /* Sub-view navigation inside active domain */
    document.querySelectorAll('.js-subview-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const domain = btn.getAttribute('data-domain');
        const subview = btn.getAttribute('data-subview');
        if (!domain || !subview) return;
        appState.subviewByTab[domain] = subview;
        applyTabLayout();
        if (domain === 'heatmaps') renderActiveDomain(appState.payload);
      });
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
          renderActiveDomain(appState.payload);
        }
      });
    }

    /* Theme Toggle (Flip preview <-> restore desklet theme) */
    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const prefs = (appState.payload && appState.payload.preferences) || {};
        const rawStyle = prefs.raw_theme || prefs.theme || 'dark';
        if (appState.themeOverride) {
          appState.themeOverride = null;
        } else {
          appState.themeOverride = LIGHT_PAIR_THEME[rawStyle] || (LIGHT_STYLES.has(rawStyle) ? 'dark' : 'light');
        }
        if (appState.payload) {
          renderActiveDomain(appState.payload);
          global.LP_CHARTS.registry.refreshAll();
        } else {
          applyTheme(prefs.theme || 'dark', rawStyle);
        }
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
        appState.selectedCalendars = null;
        appState.selectedProjects = null;
        appState.selectedHabits = null;
        appState.includeInactiveHabits = false;
        appState.compareEnabled = true;
        if (compBtn) compBtn.setAttribute('aria-pressed', 'true');
        loadDashboard();
      });
    }

    /* Sync Button (domain-scoped when appropriate) */
    if (syncBtn) {
      syncBtn.addEventListener('click', async () => {
        const spec = SYNC_TARGETS[appState.activeTab] || SYNC_TARGETS.heatmaps;
        syncBtn.classList.add('is-syncing');
        try {
          await fetchJson('/api/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: spec.target })
          });
        } finally {
          setTimeout(() => syncBtn.classList.remove('is-syncing'), 950);
        }
      });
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
      if (ev.key !== 'Tab') return;
      const dialog = document.querySelector('.expand-modal.is-open') || document.querySelector('.detail-drawer.is-open');
      if (!dialog) return;
      const controls = Array.from(dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled])'))
        .filter(node => node.getClientRects().length);
      if (!controls.length) return;
      const current = controls.indexOf(document.activeElement);
      if (current < 0 || (ev.shiftKey ? current === 0 : current === controls.length - 1)) {
        ev.preventDefault();
        controls[ev.shiftKey ? controls.length - 1 : 0].focus();
      }
    });

    /* Bind Section & Domain Interactive Controls */
    const getter = () => appState.payload;
    global.LP_SECTION_OVERVIEW.bindControls(getter, appActions);
    global.LP_SECTION_TRENDS.bindControls(getter, appActions);
    global.LP_SECTION_BREAKDOWN.bindControls(getter, appActions);
    global.LP_SECTION_PATTERNS.bindControls(getter, appActions);
    global.LP_SECTION_CROSS.bindControls(getter, appActions);
    global.LP_SECTION_RECORDS.bindControls(getter, appActions);
    global.LP_SECTION_SOURCES.bindControls(getter, appActions);
    if (global.LP_TAB_SCHEDULE) global.LP_TAB_SCHEDULE.bindControls(getter, appActions);
    if (global.LP_TAB_TASKS) global.LP_TAB_TASKS.bindControls(getter, appActions);
    if (global.LP_TAB_HABITS) global.LP_TAB_HABITS.bindControls(getter, appActions);
  }

  global.LP_APP = {
    reloadFromBackend: function (domains) {
      const tab = appState.activeTab;
      if (tab === 'review' && domains && document.querySelector('.target-editor, #review-day select')) return;
      if (!domains || domains.includes(tab) || (tab === 'review' && domains.length)) loadDashboard();
    },
    setWindowPaused: function (paused) {
      global.LP_CHARTS.registry.paused = Boolean(paused);
      if (!paused) global.LP_CHARTS.registry.refreshVisible();
    },
    navigate: function (tabName, week) {
      if (!VALID_TABS.has(tabName)) return;
      if (tabName === 'review') appState.week = week || '';
      if (tabName === appState.activeTab) loadDashboard();
      else switchTab(tabName);
    },
    setTab: switchTab
  };

  document.addEventListener('DOMContentLoaded', () => {
    bindGlobalChrome();
    applyTabLayout();
    loadDashboard();
  });
})(window);
