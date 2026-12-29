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
    planner: 'sec-today',
    life: 'sec-life',
    review: 'sec-review'
  };

  const VALID_TABS = new Set(['heatmaps', 'schedule', 'tasks', 'habits', 'review', 'life','planner']);

  const SYNC_TARGETS = {
    heatmaps: { target: 'all', title: 'Sync all activity sources' },
    schedule: { target: 'gcal', title: 'Sync Google Calendar' },
    tasks: { target: 'sp_tasks', title: 'Sync Super Productivity tasks' },
    habits: { target: 'super_productivity', title: 'Sync Super Productivity habits' },
    planner: {target:'all',title:'Sync planner sources'},
    life: { target: 'all', title: 'Sync all sources' },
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

  const DEFAULT_FILTERS = {
    preset: '30d',
    year: 0,
    customStart: '',
    customEnd: '',
    selectedSources: null,     // null = follow desklet visible defaults
    selectedCalendars: null,   // null = follow desklet hidden-calendars defaults
    selectedProjects: null,    // null = all active projects
    selectedHabits: null,      // null = enabled habits
    includeInactiveHabits: false
  };
  const appState = {
    ...DEFAULT_FILTERS,
    activeTab: 'heatmaps',
    subviewByTab: Object.assign({}, DEFAULT_SUBVIEWS),
    week: '',
    compareEnabled: true,
    themeOverride: null,       // null = follow desklet raw_theme
    payload: null,
    expandChartInstance: null
  };
  let appliedFilters = DEFAULT_FILTERS;
  let dashboardRequest = 0;
  let dashboardController;
  let reviewDraft = null;
  let reviewReloadPending = false;
  let dayRequest = 0;
  let dayTrigger = null;
  let expandTrigger = null;

  const names = {planner:'Today',heatmaps:'Activity', schedule:'Calendar', tasks:'Task', habits:'Habit'};
  let origin = null, beforeYear = null;
  function launch(tab, options) {
    let c = {};
    try { c = JSON.parse(options.context || '{}') || {}; } catch (_) {}
    const one = id => id ? [id] : null;
    Object.assign(appState, {year:Number(options.year)||0, preset:options.preset || '30d',
      customStart:c.start || '', customEnd:c.end || '', week:options.week || c.day || '',
      selectedSources:one(c.source), selectedProjects:one(c.project), selectedCalendars:one(c.calendar),
      selectedHabits:one(c.habit), includeInactiveHabits:false});
    appState.subviewByTab[tab] = c.source && tab==='heatmaps' ? 'sec-sources' : DEFAULT_SUBVIEWS[tab];
    if (tab==='life' && c.languages) appState.subviewByTab.life='sec-languages';
    if (tab==='planner') {
      appState.subviewByTab.planner=global.LP_PLANNER.launch(c);
    }
    beforeYear = origin = null;
  }
  (function initFromQuery() {
    const q = new URLSearchParams(window.location.search);
    if (VALID_TABS.has(q.get('tab'))) appState.activeTab = q.get('tab');
    launch(appState.activeTab, Object.fromEntries(q));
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
    } else if (act === 'enable') {
      for (const item of [...list, ...cat]) {
        if (item.id === body.habit_id) item.is_enabled = body.enabled;
      }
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
    const planner = tab === 'planner';
    document.getElementById('planner-home').hidden=planner;
    const family = weekly || tab === 'life';
    const activeSubview = appState.subviewByTab[tab] || DEFAULT_SUBVIEWS[tab];
    const yearly = activeSubview === 'sec-year';
    document.body.dataset.report = tab;
    document.getElementById('scope-title').textContent = planner?'Lifeprint':family ? 'Life Overview' : names[tab]+' Statistics';
    const home = document.getElementById('scope-home');
    home.hidden = family && !origin;
    home.textContent = family && origin ? '‹ '+names[origin.tab] : 'Life Overview';
    for (const id of ['date-presets','btn-reset-filters']) document.getElementById(id).hidden = planner || weekly || yearly;
    document.getElementById('btn-compare-toggle').hidden = planner || family;
    document.getElementById('review-year').hidden = !yearly;
    if (planner || weekly || yearly) document.getElementById('custom-range-bar').classList.remove('is-open');
    document.querySelectorAll('.domain-workspace').forEach((ws) => {
      const isMatch = ws.id === 'workspace-' + tab;
      if (!isMatch) {
        global.LP_CHARTS.registry.disposeSection(ws);
        ws.hidden = true;
        ws.querySelectorAll('.is-active-view').forEach(sec => sec.classList.remove('is-active-view'));
      } else {
        ws.hidden = false;
      }
    });

    document.querySelectorAll('.js-subview-btn').forEach((btn) => {
      const btnTab = btn.getAttribute('data-domain');
      const btnSub = btn.getAttribute('data-subview');
      btn.hidden = family ? !['review','life'].includes(btnTab) : btnTab !== tab;
      btn.setAttribute('aria-current',btnTab === tab && btnSub === activeSubview ? 'page':'false');
      btn.classList.toggle('is-active', btnTab === tab && btnSub === activeSubview);
    });

    const activeWs = document.getElementById('workspace-' + tab);
    if (activeWs) {
      activeWs.querySelectorAll('.dash-section').forEach((sec) => {
        const show = sec.id === activeSubview || (activeSubview==='sec-trends' && sec.id==='sec-breakdown');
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
    if (tab==='planner' || tab === 'review' || tab === 'life' || (tab==='heatmaps' && appState.subviewByTab.heatmaps==='sec-sources')) { bar.replaceChildren(); return; }
    const tokens = global.LP_CHARTS.readTokens();
    const isMono = global.LP_CHARTS.isMonochromeStyle(tokens);

    function filters(selector, attribute, selected, key) {
      bar.querySelectorAll(selector).forEach(btn => {
        btn.addEventListener('click', event => {
          const id = btn.getAttribute(attribute);
          const current = new Set(appState[key] || selected || []);
          if (!event.shiftKey && !event.ctrlKey) {
            appState[key] = current.size === 1 && current.has(id) ? null : [id];
          } else {
            if (!current.has(id)) current.add(id);
            else if (current.size > 1) current.delete(id);
            appState[key] = Array.from(current);
          }
          loadDashboard();
        });
      });
    }
    if (tab === 'heatmaps') {
      const catalog = payload.sources_catalog || [];
      bar.innerHTML =
        '<span class="filter-label">Sources:</span>' +
        catalog.map((s) => (
          '<button type="button" class="source-chip js-global-src" data-src="' + global.LP_UI.esc(s.key) +
          '" aria-pressed="' + (s.selected ? 'true' : 'false') + '" title="Click to isolate or restore defaults. Shift-click to toggle · ' + global.LP_UI.esc(s.label) + '">' +
          (isMono?'':global.LP_UI.swatchHtml(payload.preferences.colors[s.key],'chip-swatch')) +
          global.LP_UI.esc(s.short_label) +
          '</button>'
        )).join('');

      filters('.js-global-src', 'data-src', payload.selected_sources, 'selectedSources');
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
            '" aria-pressed="' + (c.selected ? 'true' : 'false') + '" title="Click to isolate or restore defaults. Shift-click to toggle · ' + global.LP_UI.esc(c.name) + '">' +
            dot + global.LP_UI.esc(c.name) +
            '</button>'
          );
        }).join('');

      filters('.js-cal-chip', 'data-cal', sched.selected_calendars, 'selectedCalendars');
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
            '" aria-pressed="' + (p.selected ? 'true' : 'false') + '" title="Click to isolate or restore all. Shift-click to toggle · ' + global.LP_UI.esc(p.title) + '">' +
            dot + global.LP_UI.esc(p.title) +
            '</button>'
          );
        }).join('');

      filters('.js-proj-chip', 'data-proj', tk.selected_projects, 'selectedProjects');
      return;
    }

    if (tab === 'habits') {
      const hb = payload.habits_analytics || {};
      const catalog = (hb.habits_catalog || []).filter((h) => appState.includeInactiveHabits || h.is_enabled);
      const chipsHtml = catalog.map((h) => (
        '<button type="button" class="source-chip js-habit-chip" data-habit="' + global.LP_UI.esc(h.id) +
        '" aria-pressed="' + (h.selected ? 'true' : 'false') + '" title="Click to isolate or restore all. Shift-click to toggle · ' + global.LP_UI.esc(h.title) + '">' +
        (isMono?'':global.LP_UI.swatchHtml(payload.preferences.colors[h.auto] || h.color,'chip-swatch')) +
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

      filters('.js-habit-chip', 'data-habit', hb.selected_habits, 'selectedHabits');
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
      cap.textContent = payload.planner ? payload.today : weekly ? weekly.start + ' → ' + weekly.end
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
    if (sInput && document.activeElement!==sInput) sInput.value = win.start;
    if (eInput && document.activeElement!==eInput) eInput.value = win.end;
    const max = payload.active_tab==='schedule' ? (payload.current_year+1)+'-12-31' : payload.today;
    if (sInput) sInput.max = max;
    if (eInput) eInput.max = max;

    const syncBtn = document.getElementById('btn-sync-now');
    const isSyncing = Object.values(payload.sync_states || {}).some((s) => s && s.status === 'syncing');
    if (syncBtn) {
      syncBtn.disabled = payload.demo;
      syncBtn.classList.toggle('is-syncing', isSyncing);
    }
  }

  function compactHeatmaps() {
    return appState.activeTab === 'heatmaps' && ['sec-overview', 'sec-records'].includes(appState.subviewByTab.heatmaps);
  }

  function missingDetails(payload) {
    return appState.activeTab === 'heatmaps' && payload?.event_details === false && !compactHeatmaps();
  }

  function cancelDashboardRequest() {
    ++dashboardRequest;
    dashboardController?.abort();
    dashboardController = null;
  }

  function setReviewEditing(editing) {
    reviewDraft = editing ? appState.payload : null;
    if (editing && dashboardController) {
      // A refresh may already be in flight when an editor opens.
      cancelDashboardRequest();
      reviewReloadPending = true;
    }
    if (!editing && reviewReloadPending && appState.activeTab === 'review') loadDashboard();
  }

  function renderActiveDomain(payload) {
    if (!payload || payload.active_tab !== appState.activeTab) return;
    if (missingDetails(payload)) return;
    const prefs = payload.preferences || {};
    applyTheme(prefs.theme || 'dark', prefs.raw_theme || prefs.theme || 'dark');
    updateHeaderState(payload);
    renderContextualChips(payload);
    applyTabLayout();

    const tab = appState.activeTab;
    global.LP_PLANNER.stopClock();
    if (tab==='planner') {
      global.LP_PLANNER.render(payload, appState.subviewByTab.planner, {
        load:loadDashboard, post:async body=>{
          const res=await fetch(apiBase()+'/api/planner',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
          if(!res.ok) throw Error((await res.json()).error);
        },
        open:(domain,context)=>global.LP_APP.navigate(domain,null,{context:JSON.stringify(context)}),
        show:page=>document.querySelector('[data-subview="sec-'+page+'"]').click()
      });
      return;
    }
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
        'sec-records': global.LP_SECTION_RECORDS,
        'sec-sources': global.LP_SECTION_SOURCES,
      }[appState.subviewByTab.heatmaps];
      if (section) section.render(payload, appActions);
      if (appState.subviewByTab.heatmaps==='sec-trends') global.LP_SECTION_BREAKDOWN.render(payload, appActions);
    } else if (tab==='life') {
      const section=appState.subviewByTab.life;
      if (section==='sec-correlations') global.LP_SECTION_CROSS.render(payload,appActions);
      if (section==='sec-xp') global.LP_SECTION_SOURCES.render(payload,appActions);
      const year=document.getElementById('review-year');
      year.replaceChildren(...payload.available_years.slice().reverse().map(y=>new Option(y,y)));
      year.value=payload.window.start.slice(0,4);

    } else if (tab === 'schedule' && global.LP_TAB_SCHEDULE) {
      global.LP_TAB_SCHEDULE.render(payload, appActions);
    } else if (tab === 'tasks' && global.LP_TAB_TASKS) {
      global.LP_TAB_TASKS.render(payload, appActions);
    } else if (tab === 'habits' && global.LP_TAB_HABITS) {
      global.LP_TAB_HABITS.render(payload, appActions);
    } else if (tab === 'review' && !reviewDraft) {
      global.LP_TAB_REVIEW.render(payload, {
        setEditing: setReviewEditing,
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

    global.LP_REPORTS.render(payload,appState.subviewByTab[tab],appActions);
    setTimeout(() => global.LP_CHARTS.registry.refreshVisible(), 20);
  }

  function dashboardQuery(tab, summary) {
    const params = new URLSearchParams();
    params.set('preset', appState.preset);
    params.set('tab', tab);
    if (summary) params.set('details', '0');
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
    const [field, ids] = {
      schedule: ['calendar_id', appState.selectedCalendars],
      tasks: ['project_id', appState.selectedProjects],
      habits: ['habit_id', appState.selectedHabits]
    }[tab] || [];
    const limits = appState.payload?.filter_limits;
    if (limits && ids?.length > limits.ids) return null;
    if (ids) ids.forEach(id => params.append(field, id));
    if (tab === 'habits' && appState.includeInactiveHabits) {
      params.set('include_inactive_habits', '1');
    }
    // URLSearchParams serializes to ASCII, including percent-encoded IDs.
    const query = params.toString();
    return limits && query.length > limits.query_bytes ? null : query;
  }

  async function loadDashboard() {
    const tab = appState.activeTab;
    cancelDashboardRequest();
    if (tab === 'review' && reviewDraft) {
      reviewReloadPending = true;
      return;
    }
    reviewReloadPending = false;
    const request = dashboardRequest;
    const summary = compactHeatmaps();
    const query = dashboardQuery(tab, summary);
    const errorNode = document.getElementById('dashboard-load-error');
    errorNode.hidden = true;
    function failed(message) {
      Object.assign(appState, appliedFilters);
      if (appState.payload?.active_tab === tab) updateHeaderState(appState.payload);
      errorNode.textContent = message;
      errorNode.hidden = false;
    }
    if (query === null) {
      failed('Too many filters. Select one item, then Shift-click to add others.');
      return;
    }
    dashboardController = new AbortController();
    let payload;
    try {
      payload = await fetchJson('/api/dashboard?' + query, { signal: dashboardController.signal });
    } catch (error) {
      if (request === dashboardRequest && error.name !== 'AbortError') {
        failed('Could not load Lifeprint Statistics. Try again or choose a different date range.');
      }
      return;
    } finally {
      if (request === dashboardRequest) dashboardController = null;
    }
    if (request !== dashboardRequest) return;
    if (appState.payload && appState.payload.demo !== payload.demo) {
      closeDayDrawer();
      closeExpandModal();
      document.documentElement.style.visibility = 'hidden';
      window.location.reload();
      return;
    }
    // The selected section may have changed while its summary was loading.
    if (missingDetails(payload)) {
      if (summary) return loadDashboard();
      failed('Could not load activity details. Try again or choose a different date range.');
      return;
    }
    appliedFilters = Object.fromEntries(Object.keys(DEFAULT_FILTERS).map(key => [key, appState[key]]));
    appState.payload = payload;
    renderActiveDomain(payload);
  }

  function switchTab(nextTab) {
    if (!VALID_TABS.has(nextTab)) return;
    if (appState.activeTab === nextTab) return;
    appState.activeTab = nextTab;
    window.scrollTo(0,0);
    closeDayDrawer();
    closeExpandModal();
    if (nextTab === 'review' && reviewDraft) {
      // On return from another report, reuse the editor and its original week.
      appState.payload = reviewDraft;
      renderActiveDomain(reviewDraft);
    } else {
      document.getElementById('period-caption').textContent = 'Loading…';
      applyTabLayout();
    }
    loadDashboard();
  }

  function bindGlobalChrome() {
    document.querySelector('.dashboard-main').prepend(document.getElementById('dashboard-load-error'));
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

    const range = () => ({preset:appState.preset,year:appState.year,
      customStart:appState.customStart,customEnd:appState.customEnd});
    document.getElementById('planner-home').onclick=()=>global.LP_APP.navigate('planner');
    document.getElementById('scope-home').onclick = () => {
      if (origin) {
        const saved=origin;
        origin=beforeYear=null;
        Object.assign(appState,saved.range);
        switchTab(saved.tab);
      } else {
        origin={tab:appState.activeTab,range:range()};
        appState.subviewByTab.life='sec-life';
        if (appState.customStart>appState.payload?.today) appState.preset='30d';
        switchTab('life');
      }
    };
    document.getElementById('review-year').onchange=e=>{
      appState.year=Number(e.target.value);
      loadDashboard();
    };
    document.querySelectorAll('.js-subview-btn').forEach(btn=>{
      btn.onclick=()=>{
        const {domain,subview}=btn.dataset;
        if (domain==='review' && !appState.week) appState.week=appState.payload?.window?.end || '';
        if (subview===appState.subviewByTab[appState.activeTab]) return;
        let reload=false;
        if (beforeYear) {
          Object.assign(appState,beforeYear);
          beforeYear=null;
          reload=true;
        }
        if (subview==='sec-year') {
          beforeYear=range();
          appState.year=Number(appState.payload?.window?.end?.slice(0,4)) || 0;
          appState.preset='year';
          reload=true;
        }
        appState.subviewByTab[domain]=subview;
        window.scrollTo(0,0);
        if (domain!==appState.activeTab) switchTab(domain);
        else {
          applyTabLayout();
          if (reload || missingDetails(appState.payload)) loadDashboard();
          else renderActiveDomain(appState.payload);
        }
      };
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
        Object.assign(appState, DEFAULT_FILTERS);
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
    const getter = () => missingDetails(appState.payload) ? null : appState.payload;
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
      if(tab==='planner' && global.LP_PLANNER.editing()) return;
      if (!domains || domains.includes(tab) || (['review','life','habits','schedule','planner'].includes(tab) && domains.length)) loadDashboard();
    },
    setWindowPaused: function (paused) {
      global.LP_CHARTS.registry.paused = Boolean(paused);
      if (!paused) global.LP_CHARTS.registry.refreshVisible();
    },
    navigate: function (tabName, week, options) {
      if (!VALID_TABS.has(tabName)) return;
      launch(tabName, options || {week});
      closeDayDrawer();
      closeExpandModal();
      window.scrollTo(0,0);
      if (tabName === appState.activeTab) {applyTabLayout();loadDashboard();}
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
