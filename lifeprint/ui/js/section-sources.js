/* ==========================================================================
   Section 7 & 8: Source-Specific Analytics + Monochrome XP Analytics
   - Anki, Chess, Obsidian Journal, Super Productivity, ActivityWatch, Readest, GitHub, Local Git
   - Extensible generic handler for future sources
   - Monochrome XP Analytics (Daily / Weekly / Monthly / Cumulative / Distribution / Levels)
   ========================================================================== */
(function (global) {
  'use strict';

  const state = {
    activeSource: 'anki',
    xpGranularity: 'daily' // 'daily' | 'weekly' | 'monthly' | 'cumulative'
  };

  function statPillsHtml(items) {
    return (
      '<div class="stat-pills-grid">' +
      items.map((it) => (
        '<div class="stat-pill">' +
          '<div class="stat-pill-key">' + global.LP_UI.esc(it[0]) + '</div>' +
          '<div class="stat-pill-val tnum">' + global.LP_UI.esc(it[1]) + '</div>' +
          (it[2] ? '<div class="stat-pill-sub">' + global.LP_UI.esc(it[2]) + '</div>' : '') +
        '</div>'
      )).join('') +
      '</div>'
    );
  }

  function chessResults(modes, platforms) {
    if (!modes?.length) return '';
    const records = platforms.flatMap(total => {
      const group = modes.filter(m => m.provider === total.provider);
      return group.length > 1 ? [total, ...group] : group;
    });
    const rows = records.map(m => {
      const known = m.win + m.draw + m.loss;
      return '<tr><td>' + global.LP_UI.esc(m.provider) + '</td><td>' + global.LP_UI.esc(m.speed) +
        '</td><td class="num tnum">' + global.LP_UI.fmtNum(m.games) +
        '</td><td class="num tnum">' + (known ? [m.win, m.draw, m.loss].join(' / ') : '—') +
        '</td><td class="num tnum">' + (m.win_pct == null ? '—' : m.win_pct + '%') +
        '</td><td class="num tnum">' + (m.rating ?? '—') + '</td></tr>';
    }).join('');
    return '<div class="panel" style="margin-top:14px"><div class="panel-header"><div class="panel-title-wrap">' +
      '<h4 class="panel-title">Results by platform</h4>' +
      '<p class="panel-subtitle">Win rate uses known results. Rating is the latest recorded for each time control in this period.</p>' +
      '</div></div><div style="overflow-x:auto"><table class="data-table chess-results"><thead><tr><th>Platform</th><th>Mode</th>' +
      '<th class="num">Games</th><th class="num">W / D / L</th><th class="num">Win rate</th>' +
      '<th class="num">Rating</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
  }

  function buildDailyCumDualOption(tokens, ser, unitPlural) {
    if (!ser || !Array.isArray(ser.dates) || !ser.dates.length) return null;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'cross', crossStyle: { color: tokens.crosshair } }
      }),
      legend: { top: 0, right: 0, textStyle: { color: tokens.sub, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
      grid: { left: 48, right: 54, top: 38, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: ser.dates }),
      yAxis: [
        global.LP_CHARTS.baseAxis(tokens, 'value', { name: 'daily ' + unitPlural, nameGap: 10, nameTextStyle: { color: tokens.muted, fontSize: 10 } }),
        global.LP_CHARTS.baseAxis(tokens, 'value', { name: 'cumulative', nameGap: 10, splitLine: { show: false }, nameTextStyle: { color: tokens.muted, fontSize: 10 } })
      ],
      series: [
        {
          name: 'Daily ' + unitPlural,
          type: ser.dates.length <= 60 ? 'bar' : 'line',
          barMaxWidth: 12,
          showSymbol: false,
          itemStyle: { color: tokens.series[2], borderRadius: [2, 2, 0, 0] },
          lineStyle: { width: 1.1, color: tokens.series[2] },
          data: ser.daily
        },
        {
          name: 'Cumulative',
          type: 'line',
          yAxisIndex: 1,
          showSymbol: false,
          lineStyle: { width: 2.0, color: tokens.series[0] },
          itemStyle: { color: tokens.series[0] },
          data: ser.cumulative
        }
      ]
    };
  }

  function buildHorizontalRankOption(tokens, items, unitSuffix) {
    if (!Array.isArray(items) || !items.length) return null;
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (params) {
          const r = items[params[0].dataIndex];
          return '<strong>' + global.LP_UI.esc(r.name) + '</strong><br/>' +
            global.LP_UI.fmtNum(r.value) + (unitSuffix || '') +
            (r.sub ? '<br/>' + global.LP_UI.esc(r.sub) : '');
        }
      }),
      grid: { left: 162, right: 56, top: 10, bottom: 22 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {}),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'category', {
        inverse: true,
        data: items.map((x) => x.name.length > 26 ? x.name.slice(0, 25) + '…' : x.name),
        axisLine: { show: false }
      }),
      series: [{
        type: 'bar',
        barMaxWidth: 15,
        itemStyle: { color: tokens.series[0], borderRadius: [0, 3, 3, 0] },
        data: items.map((x) => x.value),
        label: {
          show: true,
          position: 'right',
          color: tokens.sub,
          fontSize: 10.5,
          formatter: function (p) { return global.LP_UI.fmtNum(p.value); }
        }
      }]
    };
  }

  function computerTimeChart(tokens, labels, minutes) {
    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        formatter: function (params) {
          const i = params[0].dataIndex;
          const value = minutes[i] == null ? 'No recording' : global.LP_UI.fmtMinutes(minutes[i]);
          return global.LP_UI.esc(labels[i]) + '<br/>' + value;
        }
      }),
      grid: { left: 64, right: 16, top: 12, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: labels }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', {
        min: 0, minInterval: 1, axisLabel: { color: tokens.sub, formatter: global.LP_UI.fmtMinutes }
      }),
      series: [{
        name: 'Computer time', type: 'bar', data: minutes, barMaxWidth: 22,
        itemStyle: { color: tokens.series[0], borderRadius: [2, 2, 0, 0] }
      }]
    };
  }

  function buildDonutBreakdownOption(tokens, items) {
    if (!Array.isArray(items) || !items.length) return null;
    const tot = items.reduce((s, x) => s + x.count, 0) || 1;
    return {
      aria: { enabled: true, decal: { show: true } },
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        formatter: function (p) {
          const r = items[p.dataIndex];
          return '<strong>' + global.LP_UI.esc(r.name) + '</strong>: ' +
            global.LP_UI.fmtNum(r.count) + ' (' + ((r.count / tot) * 100).toFixed(1) + '%)';
        }
      }),
      legend: {
        orient: 'vertical',
        right: 6,
        top: 'middle',
        textStyle: { color: tokens.text, fontSize: 11 },
        formatter: function (name) {
          const r = items.find((x) => x.name === name);
          return r ? name + '  ' + global.LP_UI.fmtNum(r.count) + ' (' + Math.round((r.count / tot) * 100) + '%)' : name;
        }
      },
      series: [{
        type: 'pie',
        radius: ['48%', '76%'],
        center: ['28%', '50%'],
        itemStyle: { borderColor: tokens.card, borderWidth: 2 },
        label: { show: false },
        data: items.map((r, idx) => ({
          name: r.name,
          value: r.count,
          itemStyle: {
            color: tokens.series[idx % tokens.series.length],
            decal: global.LP_CHARTS.DECALS[idx % global.LP_CHARTS.DECALS.length]
          }
        }))
      }]
    };
  }

  function renderActiveSourceView(payload, appActions) {
    const sa = payload.source_analytics || {};
    const catalog = payload.sources_catalog || [];
    const tabsEl = document.getElementById('source-analytics-tabs');
    const bodyEl = document.getElementById('source-analytics-body');
    if (!tabsEl || !bodyEl) return;

    if (!sa[state.activeSource]) {
      const firstActive = catalog.find((s) => s.total_active_days > 0);
      state.activeSource = firstActive ? firstActive.key : (catalog[0] ? catalog[0].key : 'anki');
    }

    tabsEl.innerHTML = catalog.map((s) => (
      '<button type="button" class="seg-btn js-src-tab" data-src="' + global.LP_UI.esc(s.key) +
      '" aria-pressed="' + (s.key === state.activeSource ? 'true' : 'false') + '">' +
      global.LP_UI.esc(s.short_label) +
      '</button>'
    )).join('');

    tabsEl.querySelectorAll('.js-src-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeSource = btn.getAttribute('data-src') || 'anki';
        renderActiveSourceView(payload, appActions);
      });
    });

    /* Dispose previous source-specific chart instances before re-mounting */
    ['src-chart-primary', 'src-chart-secondary', 'src-chart-tertiary'].forEach((id) => {
      global.LP_CHARTS.registry.dispose(id);
    });

    const d = sa[state.activeSource];
    let note=document.getElementById('source-context');
    if (!note) {
      note=document.createElement('p');
      note.id='source-context';
      note.className='report-note';
      bodyEl.before(note);
    }
    note.textContent=d?'Longest streak in range · '+d.best_streak+' days'+
      (d.peak_hour==null?'':'   /   Peak recorded hour · '+String(d.peak_hour).padStart(2,'0')+':00'):'';

    if (!d) {
      bodyEl.innerHTML = global.LP_UI.emptyStateHtml('Connect an activity source to view analytics.', '');
      return;
    }

    const src = state.activeSource;

    if (src === 'anki') {
      bodyEl.innerHTML =
        statPillsHtml([
          ['Total Reviews', global.LP_UI.fmtNum(d.reviews_total), d.series.active_days + ' active days (' + d.series.consistency_pct + '%)'],
          ['Recorded Study Time', d.study_time_available ? d.study_time_formatted : 'Unavailable', d.avg_seconds_per_card ? d.avg_seconds_per_card + 's / card' : ''],
          ['Retention Pass Rate', d.has_retention ? d.retention_pct + '%' : '—', 'Good + Easy + Hard'],
          ['Distinct Cards', global.LP_UI.fmtNum(d.unique_cards), 'Unique card IDs reviewed']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily & Cumulative Reviews</h4><p class="panel-subtitle">Click any bar to inspect that day</p></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Answer Rating Distribution</h4><p class="panel-subtitle">Grayscale + accessible hatch patterns</p></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>' +
        '<div class="panel" style="margin-top:14px"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">' +
          (d.top_decks && d.top_decks.length ? 'Top Decks by Review Count' : 'Card Stage Breakdown (Learning vs Review vs Relearning)') +
          '</h4><p class="panel-subtitle">' + global.LP_UI.esc(d.deck_note || 'Breakdown from synced review metadata') + '</p></div></div><div id="src-el-3" class="chart-box chart-box-sm"></div></div>';

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      const el3 = document.getElementById('src-el-3');
      if (d.reviews_total > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'reviews'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No Anki reviews in this period.', '');
      }
      if (d.ratings && d.ratings.length) {
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => buildDonutBreakdownOption(t, d.ratings));
      } else {
        el2.outerHTML = global.LP_UI.emptyStateHtml('Rating breakdown unavailable.', 'Requires card review log sync via AnkiConnect.');
      }
      const rankSrc = (d.top_decks && d.top_decks.length ? d.top_decks : d.review_types || []).map((x) => ({ name: x.name, value: x.count }));
      if (rankSrc.length) {
        global.LP_CHARTS.registry.register('src-chart-tertiary', el3, (t) => buildHorizontalRankOption(t, rankSrc, ' reviews'));
      } else {
        el3.outerHTML = global.LP_UI.emptyStateHtml('No deck or card-stage metadata in range.', '');
      }
      return;
    }

    if (src === 'chess') {
      const peakHrTxt = d.peak_hour !== null && d.peak_hour !== undefined ? String(d.peak_hour).padStart(2, '0') + ':00' : '—';
      const provTxt = (d.providers || []).map((p) => p.name + ': ' + global.LP_UI.fmtNum(p.count)).join(' · ') || 'None';
      bodyEl.innerHTML =
        statPillsHtml([
          ['Games Played', global.LP_UI.fmtNum(d.games_total), d.series.active_days + ' play days'],
          ['Avg / Play Day', global.LP_UI.fmtNum(d.avg_games_per_day), 'Max day: ' + global.LP_UI.fmtNum(d.max_day_games) + ' games'],
          ['Peak Hour', peakHrTxt, 'Local timezone'],
          ['Providers', provTxt, 'Synced archives']
        ]) + chessResults(d.modes, d.platforms) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily & Cumulative Games</h4><p class="panel-subtitle">Click any bar to inspect match titles & links</p></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Time Control Distribution</h4><p class="panel-subtitle">Rapid, Blitz, Bullet, and Daily modes</p></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>' +
        '<div class="panel" style="margin-top:14px"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Monthly Game Volume</h4><p class="panel-subtitle">' + global.LP_UI.esc(d.schema_note || '') + '</p></div></div><div id="src-el-3" class="chart-box chart-box-sm"></div></div>';

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      const el3 = document.getElementById('src-el-3');
      if (d.games_total > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'games'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => buildDonutBreakdownOption(t, d.speeds || []));
        global.LP_CHARTS.registry.register('src-chart-tertiary', el3, (t) => ({
          tooltip: global.LP_CHARTS.baseTooltip(t, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
          grid: { left: 44, right: 16, top: 18, bottom: 28 },
          xAxis: global.LP_CHARTS.baseAxis(t, 'category', { data: d.series.monthly.labels }),
          yAxis: global.LP_CHARTS.baseAxis(t, 'value', { name: 'games', nameTextStyle: { color: t.muted, fontSize: 10 } }),
          series: [{ type: 'bar', barMaxWidth: 22, itemStyle: { color: t.series[0], borderRadius: [3, 3, 0, 0] }, data: d.series.monthly.values }]
        }));
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No chess games recorded in this period.', '');
        el2.outerHTML = global.LP_UI.emptyStateHtml('No time control breakdown.', '');
        el3.outerHTML = global.LP_UI.emptyStateHtml('No monthly chess history in range.', '');
      }
      return;
    }

    if (src === 'journal') {
      const longestRows = (d.longest_entries || []).map((e) => (
        '<tr style="cursor:pointer" class="js-jour-day" data-date="' + global.LP_UI.esc(e.date) + '">' +
          '<td class="tnum">' + global.LP_UI.esc(e.date) + '</td>' +
          '<td class="num tnum"><strong>' + global.LP_UI.fmtNum(e.words) + ' words</strong></td>' +
        '</tr>'
      )).join('');

      bodyEl.innerHTML =
        statPillsHtml([
          ['Total Entries', global.LP_UI.fmtNum(d.entries_count), d.series.consistency_pct + '% writing frequency'],
          ['Words Written', global.LP_UI.fmtNum(d.total_words), 'Cleaned prose count'],
          ['Mean / Entry', global.LP_UI.fmtNum(d.avg_words) + 'w', 'Median: ' + global.LP_UI.fmtNum(d.median_words) + 'w'],
          ['Longest Entry', d.best_words ? global.LP_UI.fmtNum(d.best_words) + 'w' : '—', d.best_day || '']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily & Cumulative Words</h4><p class="panel-subtitle">' + global.LP_UI.esc(d.privacy_note) + '</p></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Word Count Distribution</h4><p class="panel-subtitle">Entry length tiers & frequency</p></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>' +
        '<div class="panel" style="margin-top:14px"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Longest Entries in Period</h4><p class="panel-subtitle">Click a date to inspect full daily activity</p></div></div>' +
          (longestRows
            ? '<table class="data-table"><thead><tr><th>Date</th><th class="num">Word Count</th></tr></thead><tbody>' + longestRows + '</tbody></table>'
            : global.LP_UI.emptyStateHtml('No journal entries in this period.', '')) +
        '</div>';

      bodyEl.querySelectorAll('.js-jour-day').forEach((trEl) => {
        trEl.addEventListener('click', () => appActions.openDayDetail(trEl.getAttribute('data-date')));
      });

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      if (d.entries_count > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'words'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
        const tierItems = (d.tiers || []).map((x) => ({ name: x.label, value: x.days }));
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => buildHorizontalRankOption(t, tierItems, ' entries'));
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No journal entries in this period.', '');
        el2.outerHTML = global.LP_UI.emptyStateHtml('No word distribution available.', '');
      }
      return;
    }

    if (src === 'super_productivity') {
      bodyEl.innerHTML =
        statPillsHtml([
          ['Total Tracked Time', d.total_formatted, global.LP_UI.fmtNum(d.total_minutes) + ' min'],
          ['Tasks Tracked', global.LP_UI.fmtNum(d.total_tasks), 'Distinct daily leaf tasks w/ time'],
          ['Avg Daily Focus', d.avg_daily_focus_minutes + 'm / day', d.avg_active_focus_minutes + 'm / active day'],
          ['Avg Time / Task', d.avg_minutes_per_task + 'm', d.best_day ? 'Peak: ' + d.best_day : '']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily Focus Minutes & Cumulative Time</h4><p class="panel-subtitle">Click any bar to inspect day</p></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Weekly Focus Minutes vs Tasks Tracked</h4><p class="panel-subtitle">Bars = Focus minutes · Line = Tasks tracked</p></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>' +
        '<p class="panel-note" style="margin-top:10px">' + global.LP_UI.esc(d.schema_note) + '</p>';

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      if (d.total_minutes > 0 || d.total_tasks > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'minutes'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
        const wDual = d.weekly_dual || [];
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => ({
          tooltip: global.LP_CHARTS.baseTooltip(t, { trigger: 'axis', axisPointer: { type: 'cross' } }),
          legend: { top: 0, left: 0, textStyle: { color: t.sub, fontSize: 11 }, itemWidth: 14, itemHeight: 8 },
          grid: { left: 46, right: 44, top: 34, bottom: 26 },
          xAxis: global.LP_CHARTS.baseAxis(t, 'category', { data: wDual.map((x) => x.label) }),
          yAxis: [
            global.LP_CHARTS.baseAxis(t, 'value', { name: 'min', nameTextStyle: { color: t.muted, fontSize: 10 } }),
            global.LP_CHARTS.baseAxis(t, 'value', { name: 'tasks', splitLine: { show: false }, nameTextStyle: { color: t.muted, fontSize: 10 } })
          ],
          series: [
            { name: 'Focus Minutes', type: 'bar', barMaxWidth: 18, itemStyle: { color: t.series[2], borderRadius: [2, 2, 0, 0] }, data: wDual.map((x) => x.minutes) },
            { name: 'Tasks Tracked', type: 'line', yAxisIndex: 1, showSymbol: wDual.length <= 24, symbolSize: 5, lineStyle: { width: 1.8, color: t.series[0] }, itemStyle: { color: t.series[0] }, data: wDual.map((x) => x.tasks) }
          ]
        }));
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No Super Productivity focus sessions in this period.', '');
        el2.outerHTML = global.LP_UI.emptyStateHtml('No weekly focus history in range.', '');
      }
      return;
    }

    if (src === 'activitywatch') {
      if (!d.recorded_days) {
        bodyEl.innerHTML = global.LP_UI.emptyStateHtml('No ActivityWatch recordings in this period.',
          'Choose another date range or check the ActivityWatch AFK watcher in Sources.');
        return;
      }
      bodyEl.innerHTML =
        statPillsHtml([
          ['Active computer time', global.LP_UI.fmtMinutes(d.total_minutes)],
          ['Daily average', global.LP_UI.fmtMinutes(d.average_minutes), 'Per recorded day'],
          ['Days recorded', d.recorded_days, d.active_days + ' with active use'],
          ['Highest daily use', d.best_day ? global.LP_UI.fmtMinutes(d.best_minutes) : '—', d.best_day || '']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><h4 class="panel-title">Daily computer time</h4></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><h4 class="panel-title">Average by weekday</h4></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>';
      const dates = d.series.dates;
      global.LP_CHARTS.registry.register('src-chart-primary', document.getElementById('src-el-1'),
        (t) => computerTimeChart(t, dates, d.series.daily),
        (p) => { if (dates[p.dataIndex]) appActions.openDayDetail(dates[p.dataIndex]); });
      global.LP_CHARTS.registry.register('src-chart-secondary', document.getElementById('src-el-2'),
        (t) => computerTimeChart(t, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], d.weekday_average_minutes));
      return;
    }

    if (src === 'readest') {
      bodyEl.innerHTML =
        statPillsHtml([
          ['Reading Time', d.total_formatted, global.LP_UI.fmtNum(d.total_minutes) + ' min'],
          ['Books Read', global.LP_UI.fmtNum(d.books_count), d.series.active_days + ' reading days'],
          ['Avg / Reading Day', d.avg_minutes_per_day + 'm', 'Active-day average'],
          ['Peak Day', d.best_day || '—', d.best_minutes ? d.best_minutes + ' min' : '']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily & Cumulative Reading Minutes</h4></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Top Books by Recorded Reading Time</h4></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>';

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      if (d.total_minutes > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'minutes'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
        const bookItems = (d.top_books || []).map((b) => ({ name: b.title, value: b.minutes, sub: b.days + ' reading day(s)' }));
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => buildHorizontalRankOption(t, bookItems, ' min'));
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No Readest sessions in this period.', '');
        el2.outerHTML = global.LP_UI.emptyStateHtml('No books recorded in range.', '');
      }
      return;
    }

    if (src === 'github' || src === 'local_git') {
      bodyEl.innerHTML =
        statPillsHtml([
          ['Total Commits', global.LP_UI.fmtNum(d.total_commits), d.series.active_days + ' active commit days'],
          ['Repositories', global.LP_UI.fmtNum(d.repos_count || 0), 'Contributed in period'],
          ['Public Commits', global.LP_UI.fmtNum(d.public_commits || 0), 'Visible repos'],
          ['Private / Local', global.LP_UI.fmtNum(d.private_commits || 0), 'Private or local-only']
        ]) +
        '<div class="grid-2" style="margin-top:14px">' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Daily & Cumulative Commits</h4></div></div><div id="src-el-1" class="chart-box chart-box-sm"></div></div>' +
          '<div class="panel"><div class="panel-header"><div class="panel-title-wrap"><h4 class="panel-title">Top Repositories</h4></div></div><div id="src-el-2" class="chart-box chart-box-sm"></div></div>' +
        '</div>';

      const el1 = document.getElementById('src-el-1');
      const el2 = document.getElementById('src-el-2');
      if (d.total_commits > 0) {
        global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, 'commits'), (p) => {
          const dt = d.series.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        });
        const repoItems = (d.top_repos || []).map((r) => ({
          name: r.name,
          value: r.commits,
          sub: (r.private ? 'Private' : 'Public') + ' · ' + r.days + ' active day(s)'
        }));
        global.LP_CHARTS.registry.register('src-chart-secondary', el2, (t) => buildHorizontalRankOption(t, repoItems, ' commits'));
      } else {
        el1.outerHTML = global.LP_UI.emptyStateHtml('No commits recorded in this period.', '');
        el2.outerHTML = global.LP_UI.emptyStateHtml('No repository breakdown.', '');
      }
      return;
    }

    /* Generic extensible source fallback */
    bodyEl.innerHTML =
      statPillsHtml([
        ['Total', global.LP_UI.fmtNum(d.total || 0), d.unit || 'units'],
        ['Active Days', global.LP_UI.fmtNum(d.series.active_days), d.series.consistency_pct + '%']
      ]) +
      '<div class="panel" style="margin-top:14px"><div id="src-el-1" class="chart-box chart-box-sm"></div></div>';
    const el1 = document.getElementById('src-el-1');
    global.LP_CHARTS.registry.register('src-chart-primary', el1, (t) => buildDailyCumDualOption(t, d.series, d.unit || 'units'));
  }

  /* --------------------------------------------------------------------------
     Section 8: Monochrome XP Analytics (Preserving exact Lifeprint XP logic)
     -------------------------------------------------------------------------- */
  function buildXpSeriesOption(tokens, xp) {
    if (!xp || !Array.isArray(xp.dates) || !xp.dates.length) return null;
    let xData = xp.dates;
    let yData = xp.daily_xp;
    let type = xp.dates.length <= 60 ? 'bar' : 'line';

    if (state.xpGranularity === 'weekly') {
      xData = xp.weekly.labels;
      yData = xp.weekly.values;
      type = 'bar';
    } else if (state.xpGranularity === 'monthly') {
      xData = xp.monthly.labels;
      yData = xp.monthly.values;
      type = 'bar';
    } else if (state.xpGranularity === 'cumulative') {
      xData = xp.dates;
      yData = xp.cumulative_xp;
      type = 'line';
    }

    return {
      tooltip: global.LP_CHARTS.baseTooltip(tokens, {
        trigger: 'axis',
        axisPointer: { type: type === 'bar' ? 'shadow' : 'line' }
      }),
      grid: { left: 52, right: 16, top: 18, bottom: 26 },
      xAxis: global.LP_CHARTS.baseAxis(tokens, 'category', { data: xData }),
      yAxis: global.LP_CHARTS.baseAxis(tokens, 'value', { name: 'XP', nameTextStyle: { color: tokens.muted, fontSize: 10 } }),
      series: [{
        name: 'XP',
        type: type,
        barMaxWidth: 18,
        showSymbol: false,
        itemStyle: { color: tokens.series[0], borderRadius: [2, 2, 0, 0] },
        lineStyle: { width: 2.0, color: tokens.series[0] },
        areaStyle: state.xpGranularity === 'cumulative' ? { color: tokens.areaFill } : undefined,
        data: yData
      }]
    };
  }

  function buildXpByActivityOption(tokens, xp) {
    const items = ((xp && xp.by_activity) || []).filter((x) => x.period_xp > 0);
    if (!items.length) return null;
    return buildHorizontalRankOption(
      tokens,
      items.map((x) => ({ name: x.label, value: x.period_xp, sub: x.share_pct + '% of period XP · All-time: ' + global.LP_UI.fmtNum(x.all_time_xp) + ' XP' })),
      ' XP'
    );
  }

  function renderXpSection(payload, appActions) {
    const xp = payload.xp;
    const xpPillsEl = document.getElementById('xp-summary-pills');
    const xpHistEl = document.getElementById('chart-xp-history');
    const xpDistEl = document.getElementById('chart-xp-distribution');
    const xpSkillsBody = document.getElementById('xp-skills-tbody');
    const xpLevelsBody = document.getElementById('xp-levels-tbody');
    if (!xp) return;

    const ov = xp.overall || {};
    if (xpPillsEl) {
      xpPillsEl.innerHTML = statPillsHtml([
        ['Period XP', global.LP_UI.fmtNum(xp.period_xp) + ' XP', 'Selected range'],
        ['All-Time XP', global.LP_UI.fmtNum(ov.total_xp) + ' XP', 'Since 2023 (incl. ' + global.LP_UI.fmtNum(ov.synergy_xp) + ' synergy XP)'],
        ['Overall Level', 'Lv. ' + ov.level + ' · ' + ov.rank, Math.round((ov.progress || 0) * 100) + '% to Lv. ' + (ov.level + 1)],
        ['Profile Archetype', ov.archetype || '—', global.LP_UI.fmtNum(ov.level_xp) + ' / ' + global.LP_UI.fmtNum(ov.next_xp) + ' XP']
      ]);
    }

    if (xpHistEl) {
      global.LP_CHARTS.registry.register('xp-history', xpHistEl, (t) => buildXpSeriesOption(t, xp), (p) => {
        if (state.xpGranularity === 'daily' || state.xpGranularity === 'cumulative') {
          const dt = xp.dates[p.dataIndex];
          if (dt) appActions.openDayDetail(dt);
        }
      });
    }
    if (xpDistEl) {
      if (xp.period_xp > 0) {
        xpDistEl.style.display = 'block';
        global.LP_CHARTS.registry.register('xp-distribution', xpDistEl, (t) => buildXpByActivityOption(t, xp));
      } else {
        global.LP_CHARTS.registry.dispose('xp-distribution');
        xpDistEl.innerHTML = global.LP_UI.emptyStateHtml('No XP earned in this period.', '');
      }
    }

    if (xpSkillsBody) {
      xpSkillsBody.innerHTML = (xp.skills || []).map((s) => (
        '<tr>' +
          '<td><strong>' + global.LP_UI.esc(s.name) + '</strong> <span style="color:var(--text-secondary)">(' + global.LP_UI.esc(s.sources_label) + ')</span></td>' +
          '<td class="num tnum">Lv. ' + s.level + ' · ' + global.LP_UI.esc(s.rank) + '</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(s.total_xp) + ' XP</td>' +
          '<td class="num tnum">' + global.LP_UI.fmtNum(s.level_xp) + ' / ' + global.LP_UI.fmtNum(s.next_xp) + ' (' + Math.round((s.progress || 0) * 100) + '%)</td>' +
        '</tr>'
      )).join('');
    }

    if (xpLevelsBody) {
      const lvls = (xp.level_history || []).slice().reverse().slice(0, 8);
      xpLevelsBody.innerHTML = lvls.length
        ? lvls.map((l) => (
            '<tr style="cursor:pointer" class="js-xp-day" data-date="' + global.LP_UI.esc(l.date) + '">' +
              '<td class="tnum">' + global.LP_UI.esc(l.date) + '</td>' +
              '<td class="num tnum"><strong>Lv. ' + l.level + '</strong> (' + global.LP_UI.esc(l.rank) + ')</td>' +
              '<td class="num tnum">' + global.LP_UI.fmtNum(l.cumulative_xp) + ' XP</td>' +
            '</tr>'
          )).join('')
        : '<tr><td colspan="3" style="color:var(--text-secondary)">No level milestones recorded yet.</td></tr>';

      xpLevelsBody.querySelectorAll('.js-xp-day').forEach((trEl) => {
        trEl.addEventListener('click', () => appActions.openDayDetail(trEl.getAttribute('data-date')));
      });
    }
  }

  function render(payload, appActions) {
    if (payload.active_tab==='life') return renderXpSection(payload, appActions);
    if (payload.selected_sources.length===1 && payload!==state.payload)
      state.activeSource=payload.selected_sources[0];
    state.payload=payload;
    renderActiveSourceView(payload, appActions);
  }

  function bindControls(getPayload, appActions) {
    document.querySelectorAll('.js-xp-gran').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.xpGranularity = btn.getAttribute('data-gran') || 'daily';
        document.querySelectorAll('.js-xp-gran').forEach((b) => {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        const p = getPayload();
        if (p) renderXpSection(p, appActions);
      });
    });
  }

  global.LP_SECTION_SOURCES = {
    render: render,
    bindControls: bindControls
  };
})(window);
