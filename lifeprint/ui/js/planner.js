/* A single planner shares the report window, source selections and local calendar. */
(function (global) {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (x) => global.LP_UI.esc(x);
  const fmt = (v) => (v == null ? '—' : global.LP_UI.fmtMinutes(v));
  const pad = (n) => String(n).padStart(2, '0');
  const quantity = (v) => Number(v.toFixed(1)).toLocaleString('en-US');
  const time = (n) => pad(Math.floor(n / 60)) + ':' + pad(n % 60);
  const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const field = (title, content) => '<label>' + esc(title) + content + '</label>';
  const note = (t) => '<p class="pl-note">' + esc(t) + '</p>';
  const heading = (t) => '<h2>' + esc(t) + '</h2>';
  const option = (key, text, value) =>
    '<option value="' + esc(key) + '"' + (key === value ? ' selected' : '') + '>' + esc(text) + '</option>';
  const select = (id, choices, value) =>
    '<select id="' + id + '">' + choices.map(([key, t]) => option(key, t, value)).join('') + '</select>';
  const input = (id, type, value, attrs = '') =>
    '<input id="' + id + '" type="' + type + '" value="' + esc(value) + '" ' + attrs + '>';
  const meter = (label, n, max) =>
    '<meter aria-label="' +
    esc(label) +
    '" min="0" max="' +
    Math.max(max, 1) +
    '" value="' +
    Math.min(n, max) +
    '"></meter>';
  let context = {},
    payload,
    data,
    root,
    actions,
    clockId,
    dirty = false,
    saving = false;
  let handles = [],
    items = [],
    day,
    selected,
    block,
    goal,
    rule,
    drag;
  function bind(fn) {
    handles.push(fn);
    return handles.length - 1;
  }
  function button(title, fn, cls = '', attrs = '') {
    return (
      '<button type="button" class="ctrl-btn ' +
      cls +
      '" data-handler="' +
      bind(fn) +
      '" ' +
      attrs +
      '>' +
      esc(title) +
      '</button>'
    );
  }
  const primary = (t, fn) => button(t, fn, 'pl-primary');
  function launch(c) {
    context = c;
    day = selected = block = goal = rule = null;
    dirty = false;
    return 'sec-' + (['plan', 'focus', 'goals', 'insights', 'rules'].includes(c.page) ? c.page : 'today');
  }
  function status(msg) {
    $('plan-status').textContent = msg;
  }
  async function submit(body, success) {
    if (payload.demo) {
      status('Demo is read-only. Turn off Demo to save changes.');
      return;
    }
    if (saving) return;
    saving = true;
    try {
      await actions.post(body);
      dirty = false;
      if (success) success();
      await actions.load();
    } catch (err) {
      status(err.message || 'Could not save. Try again.');
    } finally {
      saving = false;
    }
  }
  function stopClock() {
    clearInterval(clockId);
  }
  function tick() {
    const c = data.tasks.focus;
    if (!c || !$('pl-clock')) return;
    const limit = c[c.phase] * 60;
    const elapsed = c.elapsed + (c.paused ? 0 : Date.now() / 1000 - c.started);
    const seconds = Math.max(0, limit ? Math.ceil(limit - elapsed) : Math.floor(elapsed));
    $('pl-clock').textContent =
      c.phase === 'ready' ? 'Ready' : pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
    if (limit && !seconds && !c.paused && !dirty && !saving && Math.floor(Date.now() / 1000) % 3 === 0)
      actions.load();
  }
  function running() {
    const c = data.tasks.focus;
    const op = c.phase === 'ready' ? 'next' : c.paused ? 'resume' : 'pause';
    const run = (op) => submit({ op, id: c.id });
    return (
      '<div class="pl-running">' +
      note(
        (c.phase === 'rest' ? 'Break' : 'Focus') +
          (c.paused && c.phase !== 'ready' ? ' paused' : '') +
          ' · Session ' +
          c.round +
          (c.remote ? ' · Super Productivity' : ' · Local'),
      ) +
      heading(c.title) +
      '<div id="pl-clock" role="timer"></div><div class="pl-tools">' +
      primary({ resume: 'Resume', pause: 'Pause', next: 'Next session' }[op], () => run(op)) +
      (c.phase === 'rest' ? button('Skip break', () => run('skip')) : '') +
      button('Stop', () => run('stop')) +
      button('Minimize', () => {
        location.href = 'lifeprint:mini';
      }) +
      '</div></div>'
    );
  }
  function choose(item, page) {
    selected = item;
    block = null;
    day = payload.today;
    actions.show(page);
  }
  function report(item) {
    const habit = item.kind === 'habit';
    actions.open(habit ? 'habits' : 'tasks', habit ? { habit: item.id } : { project: item.projectId });
  }
  function taskRow(item) {
    const habit = item.kind === 'habit';
    const done = habit ? item.todayValue >= item.streakMinValue : item.isDone;
    const count = habit && item.streakMinValue > 1 && !done;
    const canCheck = habit
      ? !item.auto &&
        !item.timer &&
        item.type === 'ClickCounter' &&
        (count || (item.streakMinValue === 1 && !item.linked?.[payload.today]))
      : !done;
    const amount = habit
      ? item.type === 'StopWatch'
        ? fmt(item.todayValue / 60000) + ' / ' + fmt(item.streakMinValue / 60000)
        : item.auto && item.days[payload.today] == null
          ? 'No data'
          : item.todayValue + ' / ' + item.streakMinValue + (item.unit ? ' ' + item.unit : '')
      : item.dueDay < payload.today && item.dueDay && !done
        ? 'Overdue'
        : item.timeEstimate
          ? fmt(item.timeEstimate / 60000)
          : '';
    return (
      '<div class="pl-row">' +
      button(
        done ? '✓' : canCheck ? (count ? '+' : '') : item.auto ? '↻' : '◷',
        () => submit({ op: habit ? (count ? 'increment' : 'check') : 'done', id: item.id }),
        'pl-check' + (done ? ' met' : ''),
        'aria-label="' +
          esc(
            (done ? 'Completed ' : canCheck ? (count ? 'Add one to ' : 'Complete ') : 'Tracked separately ') +
              item.title,
          ) +
          '" ' +
          (canCheck ? '' : 'disabled'),
      ) +
      button(item.title, () => report(item), 'pl-name', 'title="Open statistics"') +
      '<span>' +
      esc(amount) +
      '</span>' +
      (done ? '' : button('Focus', () => choose(item, 'focus')) + button('Plan', () => choose(item, 'plan'))) +
      '</div>'
    );
  }
  function agenda(key) {
    return data.events
      .filter((e) => e.startDate <= key && e.endDate >= key)
      .map((e) => ({
        ...e,
        a: e.allDay || e.startDate < key ? 0 : mins(e.startTime || '00:00'),
        b: e.allDay || e.endDate > key ? 1440 : mins(e.endTime || '24:00'),
      }))
      .filter((e) => e.b > e.a)
      .sort((x, y) => x.a - y.a);
  }
  const localTime = () =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: payload.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date());
  function today() {
    const key = payload.today;
    const tasks = items.filter(
      (t) => t.kind === 'task' && !t.parentId && (t.isDone ? t.doneDay === key : t.dueDay && t.dueDay <= key),
    );
    tasks.sort(
      (a, b) => Number(a.isDone) - Number(b.isDone) || String(a.dueDay).localeCompare(String(b.dueDay)),
    );
    const habits = items.filter((t) => t.kind === 'habit' && t.due);
    habits.sort((a, b) => Number(a.todayValue >= a.streakMinValue) - Number(b.todayValue >= b.streakMinValue));
    const clock = localTime();
    const events = agenda(key).filter(
      (e) =>
        e.b > mins(clock) &&
        !items.some(
          (i) =>
            (i.kind === 'task' && i.id === e.taskId && i.isDone) ||
            (i.kind === 'habit' && i.id === e.habitId && i.todayValue >= i.streakMinValue),
        ),
    );
    const current =
      data.tasks.apiConnected && items.find((i) => i.kind === 'task' && i.id === data.tasks.currentTaskId);
    const target = data.daily.super_productivity;
    const recorded = data.tasks.workMinutes[key];
    const progress = (name, v, n, caption) =>
      '<div class="pl-progress"><b>' +
      name +
      '</b><span>' +
      esc(caption || v + ' / ' + n) +
      '</span>' +
      (n ? meter(name, v, n) : '<span class="pl-empty"></span>') +
      '</div>';
    const activity = Object.entries(data.activity).filter(([, v]) => v != null);
    const dateLabel = new Date(key + 'T12:00:00Z').toLocaleDateString('en-US', {
      timeZone: 'UTC',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    const list = (name, rows, empty) =>
      '<section>' + heading(name) + (rows.length ? rows.map(taskRow).join('') : note(empty)) + '</section>';
    root.innerHTML =
      '<div class="pl-toolbar"><h1>' +
      esc(dateLabel) +
      '</h1>' +
      primary(data.tasks.focus ? 'Return to focus' : 'Start focus', () => actions.show('focus')) +
      '</div>' +
      '<div class="pl-overview">' +
      progress('Tasks', tasks.filter((t) => t.isDone).length, tasks.length) +
      progress('Habits', habits.filter((h) => h.todayValue >= h.streakMinValue).length, habits.length) +
      progress(
        target?.direction === 'max' ? 'Focus limit' : 'Focus',
        recorded || 0,
        target?.target,
        fmt(recorded) + (target ? ' / ' + fmt(target.target) : ''),
      ) +
      '</div>' +
      '<div class="pl-layout"><div>' +
      list('Tasks', tasks, 'No tasks due today.') +
      list('Habits', habits, 'No scheduled habits today.') +
      '</div><aside>' +
      (data.tasks.focus
        ? running()
        : current
          ? heading('Now') +
            button(current.title, () => choose(current, 'focus'), 'pl-name') +
            note('Super Productivity · ' + fmt(current.timeSpent / 60000) + ' tracked on this task')
          : '') +
      heading('Up next') +
      (events.length
        ? events
            .map(
              (e) =>
                '<div class="pl-row"><span>' +
                esc(e.allDay ? 'All day' : e.a <= mins(clock) ? 'Now' : time(e.a)) +
                '</span>' +
                button(
                  e.title,
                  () => {
                    day = key;
                    block = e.block;
                    actions.show('plan');
                  },
                  'pl-name',
                ) +
                '</div>',
            )
            .join('')
        : note('No more events today.')) +
      button('Plan time', () => {
        day = key;
        actions.show('plan');
      }) +
      heading('Activity') +
      (activity.length
        ? activity
            .map(
              ([k, v]) =>
                '<div class="pl-row">' +
                button(data.metrics[k][0], () => actions.open('heatmaps', { source: k }), 'pl-name') +
                '<span>' +
                esc(v + ' ' + data.metrics[k][1]) +
                '</span></div>',
            )
            .join('')
        : note('No activity recorded yet.')) +
      (data.goals.length
        ? heading('Goals') +
          data.goals
            .map(
              (g) =>
                '<div class="pl-row">' +
                button(g.title, () => actions.show('goals'), 'pl-name') +
                '<span>' +
                esc(
                  (g.values.some((v) => v != null) ? quantity(g.value) : '—') +
                    ' / ' +
                    quantity(g.target) +
                    ' ' +
                    data.metrics[g.metric][1],
                ) +
                '</span></div>',
            )
            .join('')
        : '') +
      '</aside></div>';
  }
  function choices(free) {
    return (free ? [['free', 'Open focus']] : []).concat(
      items
        .filter((i) => !i.isDone)
        .map((i) => [i.kind + ':' + i.id, (i.kind === 'task' ? 'Task · ' : 'Habit · ') + i.title]),
    );
  }
  function chosen() {
    const key = $('pl-target').value;
    return (
      items.find((i) => i.kind + ':' + i.id === key) ||
      (block && key === block.kind + ':' + block.target ? selected : null)
    );
  }
  function focus() {
    if (data.tasks.focus) {
      root.innerHTML = running() + note('Recorded today · ' + fmt(data.tasks.workMinutes[payload.today]));
      return;
    }
    const start = () => {
      const item = chosen();
      if (!$('pl-setup').reportValidity()) return;
      submit(
        {
          op: 'start',
          kind: item?.kind || 'free',
          target: item?.id || '',
          work: Number($('pl-work').value),
          rest: $('pl-rest').disabled ? 5 : Number($('pl-rest').value),
          remote: $('pl-sync').checked,
          credit: !$('pl-count').hidden && $('pl-credit').checked,
        },
        () => {
          selected = null;
          if ($('pl-mini').checked) location.href = 'lifeprint:mini';
        },
      );
    };
    root.innerHTML =
      '<form id="pl-setup" class="pl-center">' +
      heading('Focus session') +
      field(
        'Focus on',
        select('pl-target', choices(true), selected ? selected.kind + ':' + selected.id : 'free'),
      ) +
      '<div class="pl-tools">' +
      [
        [25, 5, '25 / 5'],
        [50, 10, '50 / 10'],
        [0, 5, 'Stopwatch'],
      ]
        .map(([w, r, t]) =>
          button(
            t,
            () => {
              $('pl-work').value = w;
              $('pl-rest').value = r;
              preset();
              dirty = true;
            },
            '',
            'data-work="' + w + '" data-rest="' + r + '"',
          ),
        )
        .join('') +
      '</div>' +
      '<div class="pl-pair">' +
      field('Work · min', input('pl-work', 'number', 25, 'min="0" max="720" required')) +
      field('Break · min', input('pl-rest', 'number', 5, 'min="1" max="120" required')) +
      '</div>' +
      note('Set work to 0 for a stopwatch. Breaks start automatically. Start the next round when ready.') +
      '<label class="pl-inline"><input type="checkbox" id="pl-sync">Track in Super Productivity</label><p id="pl-hint" class="pl-note"></p>' +
      '<label class="pl-inline" id="pl-count" hidden><input type="checkbox" id="pl-credit">Add one check-in after each full round</label>' +
      '<label class="pl-inline"><input type="checkbox" id="pl-mini" checked>Minimize to the desktop timer</label>' +
      primary('Start session', start) +
      '</form>';
    const preset = () => {
      const item = chosen();
      $('pl-count').hidden = !(
        item?.kind === 'habit' &&
        item.type === 'ClickCounter' &&
        !item.auto &&
        Number($('pl-work').value) > 0
      );
      $('pl-rest').disabled = $('pl-work').value === '0';
      root.querySelectorAll('[data-work]').forEach((b) => {
        b.setAttribute(
          'aria-pressed',
          String(
            b.dataset.work === $('pl-work').value &&
              (b.dataset.work === '0' || b.dataset.rest === $('pl-rest').value),
          ),
        );
      });
    };
    $('pl-work').oninput = $('pl-rest').oninput = preset;
    const hint = () => {
      preset();
      $('pl-credit').checked = false;
      const item = chosen(),
        available = item?.kind === 'task' && data.tasks.apiConnected;
      $('pl-sync').disabled = !available;
      $('pl-sync').checked = !!available;
      $('pl-hint').textContent =
        item?.kind === 'habit'
          ? item.type === 'StopWatch'
            ? 'Recorded minutes count toward this timer habit.'
            : item.auto
              ? 'This habit follows its automatic rule.'
              : 'Only full timed rounds can add check-ins.'
          : available
            ? 'With tracking enabled, Super Productivity supplies the recorded minutes.'
            : 'Time is recorded locally in Lifeprint.';
    };
    $('pl-target').onchange = hint;
    hint();
  }
  function plan() {
    day = day || payload.today;
    const events = agenda(day);
    const slots = events.filter((e) => !e.allDay);
    const list = choices(false);
    if (block) selected = items.find((i) => i.id === block.target && i.kind === block.kind);
    if (block && (!selected || selected.isDone)) {
      selected = { kind: block.kind, id: block.target, title: block.title };
      list.unshift([block.kind + ':' + block.target, block.title + ' · Inactive']);
    } else if (!selected || selected.isDone) selected = items.find((i) => !i.isDone);
    const estimate = (item) =>
      Math.min(720, Math.max(1, Math.round(item?.timeEstimate / 60000) || item?.block?.minutes || 30));
    const nextQuarter = Math.ceil(mins(localTime()) / 15) * 15;
    let cursor = day === payload.today ? Math.max(420, nextQuarter) : 420;
    const gaps = [];
    for (const event of slots) {
      if (event.a > cursor) gaps.push([cursor, Math.min(1380, event.a)]);
      cursor = Math.max(cursor, event.b);
    }
    if (cursor < 1380) gaps.push([cursor, 1380]);
    const available = gaps.filter(([a, b]) => b - a >= 15);
    const first = available.find(([a, b]) => b - a >= estimate(selected));
    const start = block
      ? mins(block.at)
      : (first?.[0] ?? (day === payload.today ? Math.min(nextQuarter, 1440 - estimate(selected)) : 540));
    const lo = Math.floor(Math.min(420, start, ...slots.map((e) => e.a)) / 60) * 60;
    const hi = Math.ceil(Math.max(1380, start + estimate(selected), ...slots.map((e) => e.b)) / 60) * 60;
    const scale = 1.1;
    const rows = Array.from(
      { length: Math.min(24, hi / 60) - lo / 60 },
      (_, i) =>
        '<div class="pl-hour" style="height:' + scale * 60 + 'px"><span>' + time(lo + i * 60) + '</span></div>',
    ).join('');
    const columns = [];
    const eventHTML = slots
      .map((e, i) => {
        let col = columns.findIndex((end) => end <= e.a);
        if (col < 0) col = columns.length;
        columns[col] = e.b;
        const conflict = slots.some((other) => other !== e && other.a < e.b && other.b > e.a);
        const title = time(e.a) + '–' + time(e.b) + ' · ' + e.title;
        return (
          '<button type="button" class="pl-event ' +
          (e.block ? 'editable' : '') +
          '" data-event="' +
          i +
          '" style="top:' +
          (e.a - lo) * scale +
          'px;height:' +
          Math.max(17, (e.b - e.a) * scale - 2) +
          'px;--lane:' +
          col +
          '" title="' +
          esc(title) +
          '">' +
          esc(title) +
          (conflict ? ' · Overlap' : '') +
          (e.block ? '<i title="Drag to resize"></i>' : '') +
          '</button>'
        );
      })
      .join('');
    const setDay = (next) => {
      day = next;
      block = null;
      redraw();
    };
    const shift = (n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
    const dateButton = (n, title) =>
      button(
        title,
        () => setDay(shift(n)),
        '',
        shift(n) < data.window[0] || shift(n) > data.window[1] ? 'disabled' : '',
      );
    let boundary = 0,
      total = 0;
    for (const e of slots) {
      total += Math.max(0, e.b - Math.max(boundary, e.a));
      boundary = Math.max(boundary, e.b);
    }
    root.innerHTML =
      '<div class="pl-toolbar"><div class="pl-tools">' +
      dateButton(-1, 'Previous') +
      input(
        'pl-date',
        'date',
        day,
        'aria-label="Planning date" min="' + data.window[0] + '" max="' + data.window[1] + '"',
      ) +
      dateButton(1, 'Next') +
      button('Today', () => setDay(payload.today)) +
      '</div>' +
      note('Planned ' + fmt(total) + ' · Recorded focus ' + fmt(data.tasks.workMinutes[day])) +
      '</div>' +
      '<div class="pl-columns"><section>' +
      heading('Tasks & habits') +
      note('Drag onto the schedule or select an item to set its time.') +
      '<div class="pl-list">' +
      (list
        .map(([key, title]) =>
          button(
            title,
            () => {
              block = null;
              selected = items.find((i) => i.kind + ':' + i.id === key);
              redraw();
            },
            'pl-pick',
            'aria-pressed="' + (key === selected?.kind + ':' + selected?.id) + '" data-pick="' + esc(key) + '"',
          ),
        )
        .join('') || note('Add a habit or sync tasks first.')) +
      '</div></section>' +
      '<section>' +
      events
        .filter((e) => e.allDay)
        .map((e) => note('All day · ' + e.title))
        .join('') +
      '<div id="pl-scroll"><div id="pl-grid" style="--lanes:' +
      Math.max(1, columns.length) +
      '">' +
      rows +
      eventHTML +
      '</div></div></section>' +
      '<aside>' +
      heading(block ? 'Edit block' : 'New block') +
      (list.length
        ? '<form id="pl-editor">' +
          field('Item', select('pl-target', list, selected?.kind + ':' + selected?.id)) +
          '<div class="pl-pair">' +
          field('Starts', input('pl-at', 'time', time(start), 'required')) +
          field(
            'Minutes',
            input('pl-length', 'number', block?.minutes || estimate(selected), 'min="1" max="1440" required'),
          ) +
          '</div><p id="pl-warning" role="status"></p>' +
          '<div class="pl-tools">' +
          primary(block ? 'Save changes' : 'Add block', saveBlock) +
          (block
            ? button('Cancel', () => {
                block = null;
                redraw();
              }) +
              button('Remove', () =>
                submit({ op: 'unblock', id: block.id, rev: block.rev }, () => (block = null)),
              )
            : '') +
          '</div></form>'
        : '') +
      heading('Open time') +
      note((day === payload.today ? 'Remaining today until 23:00' : '07:00–23:00') + ' · Visible calendars') +
      (available.length ? '' : note('No open slots of 15 minutes or more.')) +
      available
        .map(([a, b]) =>
          button(
            time(a) + ' – ' + time(b),
            () => {
              if (list.length) {
                $('pl-at').value = time(a);
                dirty = true;
                warn();
              }
            },
            'pl-slot',
          ),
        )
        .join('') +
      heading('Planned / recorded') +
      summaryTimes(slots) +
      '</aside></div>';
    const grid = $('pl-grid');
    if (day === payload.today) {
      const minute = mins(localTime());
      if (minute >= lo && minute < hi) {
        const line = document.createElement('div');
        line.className = 'pl-now';
        line.style.top = (minute - lo) * scale + 'px';
        grid.appendChild(line);
      }
    }
    const scroll = $('pl-scroll');
    scroll.scrollTop = Math.max(0, (start - lo - 65) * scale);
    $('pl-date').onchange = (e) => {
      if (e.target.value && e.target.validity.valid) setDay(e.target.value);
    };
    function warn() {
      if (!$('pl-at').value) {
        $('pl-warning').textContent = 'Choose a start time.';
        return;
      }
      const a = mins($('pl-at').value),
        b = a + Number($('pl-length').value);
      const hits = slots.filter((e) => (!block || e.id !== block.id) && a < e.b && b > e.a);
      $('pl-warning').textContent =
        b > 1440 ? 'End by midnight.' : hits.length ? 'Overlaps ' + hits.map((h) => h.title).join(', ') : '';
    }
    function saveBlock() {
      if (!$('pl-editor').reportValidity()) return;
      const item = chosen();
      submit(
        {
          op: 'block',
          id: block?.id,
          rev: block?.rev,
          kind: item.kind,
          target: item.id,
          day,
          at: $('pl-at').value,
          minutes: Number($('pl-length').value),
        },
        () => (block = null),
      );
    }
    if (list.length) {
      $('pl-target').onchange = () => {
        selected = chosen();
        $('pl-length').value = estimate(selected);
        root
          .querySelectorAll('[data-pick]')
          .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pick === $('pl-target').value)));
        warn();
      };
      $('pl-at').oninput = $('pl-length').oninput = warn;
      warn();
    }
    const snap = (y) =>
      Math.max(0, Math.min(1440, lo + Math.round((y - grid.getBoundingClientRect().top) / scale / 15) * 15));
    grid.onclick = (e) => {
      if (list.length && !e.target.closest('button')) {
        $('pl-at').value = time(snap(e.clientY));
        warn();
        dirty = true;
      }
    };
    root.querySelectorAll('[data-pick],[data-event]').forEach((el) => {
      const event = slots[el.dataset.event];
      if (event) {
        el.onclick = () => {
          if (event.block) {
            block = event.block;
            redraw();
            if (window.innerWidth <= 1020) $('pl-editor')?.scrollIntoView({ block: 'nearest' });
          } else status(event.title + ' · ' + time(event.a) + '–' + time(event.b));
        };
        if (!event.block) return;
      }
      el.onpointerdown = (e) => {
        if (e.button !== 0) return;
        const resizing = e.target.tagName === 'I',
          y = e.clientY,
          x = e.clientX;
        const offset = event ? y - el.getBoundingClientRect().top : 0;
        el.setPointerCapture(e.pointerId);
        let marker;
        drag = true;
        el.onpointermove = (move) => {
          if (!marker && Math.hypot(move.clientX - x, move.clientY - y) < 5) return;
          if (!marker) {
            marker = document.createElement('div');
            marker.className = 'pl-marker';
            grid.appendChild(marker);
          }
          const box = scroll.getBoundingClientRect();
          if (move.clientY > box.bottom - 25) scroll.scrollTop += 14;
          if (move.clientY < box.top + 25) scroll.scrollTop -= 14;
          const item = event ? event.block : items.find((i) => i.kind + ':' + i.id === el.dataset.pick);
          const a = resizing ? event.a : snap(move.clientY - offset);
          const length = resizing ? Math.max(15, snap(move.clientY) - a) : item.minutes || estimate(item);
          marker.style.top = (a - lo) * scale + 'px';
          marker.style.height = length * scale + 'px';
          marker.textContent = time(a) + ' · ' + length + ' min';
          marker.result = {
            op: 'block',
            id: event?.id,
            rev: event?.block.rev,
            day,
            kind: item.kind,
            target: item.target || item.id,
            at: time(a),
            minutes: length,
          };
        };
        el.onpointercancel = () => {
          marker?.remove();
          drag = false;
          el.onpointermove = null;
        };
        el.onpointerup = (up) => {
          drag = false;
          el.onpointermove = null;
          if (!marker) return;
          marker.remove();
          el.addEventListener('click', (ev) => ev.stopImmediatePropagation(), { capture: true, once: true });
          const bounds = grid.getBoundingClientRect();
          if (
            up.clientX < bounds.left ||
            up.clientX > bounds.right ||
            up.clientY < bounds.top ||
            up.clientY > bounds.bottom
          )
            return;
          const r = marker.result,
            a = mins(r.at);
          if (slots.some((s) => s.id !== r.id && a < s.b && a + r.minutes > s.a)) {
            block = event?.block || null;
            selected = items.find((i) => i.kind === r.kind && i.id === r.target);
            redraw();
            $('pl-at').value = r.at;
            $('pl-length').value = r.minutes;
            warn();
            $('pl-warning').scrollIntoView({ block: 'nearest' });
            dirty = true;
            return;
          }
          submit(r, () => (block = null));
        };
      };
    });
  }
  function summaryTimes(slots) {
    const sums = new Map();
    slots.forEach((e) => {
      const key = e.taskId ? 'task:' + e.taskId : e.habitId && 'habit:' + e.habitId;
      if (!key) return;
      const h = data.habits.find((h) => h.id === e.habitId);
      const recorded = e.taskId
        ? data.actuals[e.taskId]?.[day]
        : h?.type === 'StopWatch'
          ? h.days[day] / 60000
          : h?.unit === 'min'
            ? h.days[day]
            : null;
      sums.set(key, { title: e.title, planned: (sums.get(key)?.planned || 0) + e.b - e.a, recorded });
    });
    return (
      [...sums.values()]
        .map((t) =>
          note(t.title + ' · ' + fmt(t.planned) + ' / ' + fmt(Number.isFinite(t.recorded) ? t.recorded : null)),
        )
        .join('') || note('Add a task or timer block to compare time.')
    );
  }
  function measurement(check, isRule) {
    const row = document.createElement('div');
    row.className = 'pl-condition';
    const options = Object.entries(data.metrics)
      .filter(([key]) => !isRule || key !== 'habit')
      .map(([key, [name, unit]]) => [key, name + ' · ' + unit]);
    row.innerHTML =
      field(
        'Measurement',
        '<select class="metric">' + options.map(([k, t]) => option(k, t, check.metric)).join('') + '</select>',
      ) +
      '<div class="pl-filter"></div>' +
      field(
        isRule ? 'At least' : 'Target',
        '<input type="number" class="amount" required min="1" max="10000000" value="' +
          esc(check.target) +
          '">',
      );
    const metric = row.querySelector('.metric');
    function filter() {
      const k = metric.value;
      const choices = {
        project: data.tasks.projects.map((p) => [p.id, p.title]),
        habit: data.habits.map((h) => [h.id, h.title]),
        repeat: Object.entries(data.repeat),
      };
      const labels = {
        title: 'Task title contains',
        tag: 'Tag name or ID',
        app: 'App name · e.g. code',
        site: 'Website · e.g. lichess.org',
        deck: 'Deck including subdecks',
        book: 'Book title contains',
      };
      const query = check.metric === k ? check.query || '' : '';
      if (query && choices[k] && !choices[k].some(([key]) => key === query))
        choices[k].push([query, query + ' · Inactive']);
      const suggestions = k === 'tag' ? Object.values(data.tags) : k === 'deck' ? data.decks : [];
      const id = 'suggestions-' + ++nextList;
      const el = row.querySelector('.pl-filter');
      el.innerHTML = choices[k]
        ? field(
            { habit: 'Habit', project: 'Project', repeat: 'Recurring task' }[k],
            '<select required class="query">' +
              (choices[k].map(([key, t]) => option(key, t, query)).join('') ||
                '<option value="">No matching items</option>') +
              '</select>',
          )
        : labels[k]
          ? field(
              labels[k],
              '<input required maxlength="400" class="query" list="' +
                id +
                '" value="' +
                esc(query) +
                '"><datalist id="' +
                id +
                '">' +
                suggestions.map((s) => option(s, s, '')).join('') +
                '</datalist>',
            )
          : '';
      if (['books', 'rating', 'puzzles'].includes(k)) el.innerHTML = note('Uses daily entries in Goals.');
      if (k === 'deck') el.innerHTML += note('Uses deck details from the next Anki sync.');
      if (['site', 'app'].includes(k))
        el.innerHTML += note(
          (k === 'site' ? 'Browser watcher' : 'Window watcher') +
            ' required on this computer. Uses active minutes only.',
        );
    }
    metric.onchange = filter;
    filter();
    if (isRule) {
      const remove = document.createElement('button');
      remove.className = 'ctrl-btn';
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.onclick = () => {
        if (row.parentNode.children.length > 1) {
          row.remove();
          dirty = true;
        } else status('Keep one condition or turn off this rule.');
      };
      row.appendChild(remove);
    }
    return row;
  }
  let nextList = 0;
  function read(row) {
    return {
      metric: row.querySelector('.metric').value,
      query: row.querySelector('.query')?.value.trim() || '',
      target: Number(row.querySelector('.amount').value),
    };
  }
  function describe(c) {
    const label = data.metrics[c.metric][0];
    const name =
      c.metric === 'project'
        ? data.tasks.projects.find((p) => p.id === c.query)?.title
        : c.metric === 'habit'
          ? data.habits.find((h) => h.id === c.query)?.title
          : c.metric === 'repeat'
            ? data.repeat[c.query]
            : c.query;
    return label + (c.query ? ' · ' + (name || c.query) : '');
  }
  function rules() {
    const eligible = data.habits.filter((h) => h.type === 'ClickCounter' && !Object.keys(h.tasks || {}).length);
    if (!eligible.length) {
      root.innerHTML =
        heading('Smart Habits') + note('Create a counter in Habits or choose one without linked tasks.');
      return;
    }
    const h = eligible.find((h) => h.id === (rule || selected?.id)) || eligible[0];
    rule = h.id;
    root.innerHTML =
      '<div class="pl-layout"><form id="pl-rule">' +
      heading('Automatic check-in') +
      field(
        'Habit',
        select(
          'pl-routine',
          eligible.map((i) => [i.id, i.title]),
          rule,
        ),
      ) +
      field(
        'Mark the goal as met when',
        select(
          'pl-mode',
          [
            ['all', 'All conditions match'],
            ['any', 'Any condition matches'],
          ],
          h.rules?.mode,
        ),
      ) +
      '<div id="pl-checks"></div><div class="pl-tools">' +
      button('Add condition', () => {
        if ($('pl-checks').children.length < 8) {
          const condition = measurement({ metric: 'anki', target: 20 }, true);
          $('pl-checks').appendChild(condition);
          condition.querySelector('select').focus();
          dirty = true;
        } else status('Use up to eight conditions.');
      }) +
      primary('Save rule', () => {
        if ($('pl-rule').reportValidity())
          submit({
            op: 'rule',
            id: rule,
            mode: $('pl-mode').value,
            conditions: Array.from(root.querySelectorAll('.pl-condition'), read),
          });
      }) +
      (h.rules ? button('Turn off', () => submit({ op: 'rule', id: rule, conditions: [] })) : '') +
      '</div>' +
      note(
        'Rules replace manual check-ins starting today. Editing recalculates from the first rule date. Turn off to restore the original tracking method.',
      ) +
      '</form><aside>' +
      heading('Active rules') +
      (eligible
        .filter((i) => i.rules)
        .map(
          (i) =>
            '<div class="pl-rule-item">' +
            button(
              i.title,
              () => {
                rule = i.id;
                redraw();
              },
              'pl-name',
            ) +
            note(
              i.rules.checks
                .map((c) => describe(c) + ' ≥ ' + c.target + ' ' + data.metrics[c.metric][1])
                .join(i.rules.mode === 'any' ? ' or ' : ' and '),
            ) +
            '</div>',
        )
        .join('') || note('Choose a habit and save its first rule.')) +
      heading('How it works') +
      note(
        'Selecting a recurring task follows new occurrences with the same series ID. Title matching also works across repeated tasks.',
      ) +
      note('Missing data stays unknown until the available conditions determine the result.') +
      '</aside></div>';
    for (const c of h.rules?.checks || [{ metric: 'readest', target: 15 }])
      $('pl-checks').appendChild(measurement(c, true));
    $('pl-routine').onchange = (e) => {
      rule = e.target.value;
      redraw();
    };
  }
  function goalEditor() {
    const g = goal || { metric: 'focus', period: 'month', target: 600 };
    const saveGoal = () => {
      if ($('pl-goal').reportValidity())
        submit(
          {
            op: 'goal',
            id: g.id,
            title: $('pl-title').value,
            period: $('pl-period').value,
            ...read($('pl-measure')),
          },
          () => (goal = null),
        );
    };
    return (
      heading(g.id ? 'Edit goal' : 'New goal') +
      '<form id="pl-goal">' +
      field(
        'Name',
        input('pl-title', 'text', g.title || '', 'maxlength="120" required placeholder="Reading this month"'),
      ) +
      field(
        'Period',
        select(
          'pl-period',
          [
            ['week', 'Week'],
            ['month', 'Month'],
            ['quarter', 'Quarter'],
            ['year', 'Year'],
          ],
          g.period,
        ),
      ) +
      '<div id="pl-measure"></div><div class="pl-tools">' +
      primary(g.id ? 'Save goal' : 'Add goal', saveGoal) +
      (g.id
        ? button('Cancel', () => {
            goal = null;
            redraw();
          }) + button('Remove', () => submit({ op: 'remove', id: g.id }, () => (goal = null)))
        : '') +
      '</div></form>'
    );
  }
  function goalRow(g) {
    const unit = data.metrics[g.metric][1];
    const peak = Math.max(...g.values, 1);
    const heat = g.values
      .map((v, i) => {
        const key = new Date(Date.parse(g.start) + i * 86400000).toISOString().slice(0, 10);
        const title = key + ' · ' + (v == null ? 'No recording' : quantity(v) + ' ' + unit);
        return (
          '<span role="img" aria-label="' +
          esc(title) +
          '" title="' +
          esc(title) +
          '" style="opacity:' +
          (v == null ? 0.09 : 0.27 + (0.73 * v) / peak) +
          '"></span>'
        );
      })
      .join('');
    return (
      '<article class="pl-goal"><div class="pl-toolbar">' +
      heading(g.title) +
      button('Edit', () => {
        goal = g;
        redraw();
        $('pl-title').focus();
      }) +
      '</div>' +
      note(g.start + ' – ' + g.end + ' · ' + describe(g)) +
      '<div class="pl-progress"><b>' +
      esc(
        (g.values.some((v) => v != null) ? quantity(g.value) : '—') + ' / ' + quantity(g.target) + ' ' + unit,
      ) +
      '</b><span>' +
      Math.round((g.value * 100) / g.target) +
      '%</span>' +
      meter(g.title, g.value, g.target) +
      '</div>' +
      '<div class="pl-heat">' +
      heat +
      '</div>' +
      note(
        g.value >= g.target
          ? 'Goal reached'
          : g.metric === 'rating'
            ? 'Latest recorded rating in this period'
            : 'Average ' +
              g.pace +
              ' / day · Need ' +
              g.needed +
              ' / day · ' +
              (g.eta ? 'Projected ' + g.eta : 'Waiting for a pace'),
      ) +
      '</article>'
    );
  }
  function goals() {
    const logs = ['books', 'puzzles', 'rating'];
    root.innerHTML =
      '<div class="pl-layout"><div>' +
      heading('Current goals') +
      (data.goals.map(goalRow).join('') ||
        note('Choose a period and a target to start tracking your progress.')) +
      heading('Daily entries') +
      note('Enter the total for a date. Saving replaces that day’s entry.') +
      '<form id="pl-log" class="pl-tools">' +
      field(
        'Measure',
        select(
          'pl-log-metric',
          logs.map((k) => [k, data.metrics[k][0]]),
        ),
      ) +
      field('Day', input('pl-log-day', 'date', payload.today, 'max="' + payload.today + '" required')) +
      field('Total', input('pl-value', 'number', '', 'min="0" max="1000000" required')) +
      button('Save entry', () => {
        if ($('pl-log').reportValidity())
          submit({
            op: 'log',
            metric: $('pl-log-metric').value,
            day: $('pl-log-day').value,
            value: Number($('pl-value').value),
          });
      }) +
      '</form></div><aside>' +
      goalEditor() +
      note(
        'Goals renew at the beginning of each calendar period. The heatmap shows daily values through today. Hover over a square for its date and value.',
      ) +
      '</aside></div>';
    $('pl-measure').appendChild(measurement(goal || { metric: 'focus', target: 600 }, false));
    const fill = () => {
      $('pl-value').value = data.logs[$('pl-log-metric').value]?.[$('pl-log-day').value] ?? '';
    };
    $('pl-log-metric').onchange = $('pl-log-day').onchange = fill;
    fill();
  }
  function insights() {
    root.innerHTML =
      heading('Recent insights') +
      note(
        'Reading compares matching dates. Focus, estimates and habit patterns use the last five weeks. Patterns need at least three samples. Daily targets use the remaining goal and days.',
      ) +
      (data.insights
        .map(
          ([label, text]) =>
            '<div class="pl-observation"><b>' + esc(label) + '</b><span>' + esc(text) + '</span></div>',
        )
        .join('') || note('More recorded days are needed.')) +
      heading('Explore your data') +
      '<div class="pl-tools">' +
      button('Weekly Review', () => actions.open('review', { day: payload.today })) +
      button('Life Overview', () => actions.open('life', {})) +
      button('Goals', () => actions.show('goals')) +
      '</div>';
  }
  function redraw() {
    handles = [];
    dirty = false;
    stopClock();
    status('');
    root.oninput = () => (dirty = true);
    root.onsubmit = (e) => {
      e.preventDefault();
      e.target.querySelector('.pl-tools .pl-primary, .pl-primary, #pl-log button')?.click();
    };
    root.onclick = (e) => {
      const btn = e.target.closest('[data-handler]');
      if (btn && root.contains(btn)) handles[Number(btn.dataset.handler)]?.();
    };
    const page = root.id.slice(4);
    ({ today, focus, plan, rules, goals, insights })[page]();
    if ($('pl-clock') && root.contains($('pl-clock'))) {
      tick();
      clockId = setInterval(tick, 1000);
    }
  }
  function render(p, section, api) {
    payload = p;
    data = p.planner;
    actions = api;
    const previous = root;
    root = $(section);
    if (previous && previous !== root) previous.replaceChildren();
    items = [
      ...data.tasks.items.filter((t) => !t.id.startsWith('pending:')).map((t) => ({ ...t, kind: 'task' })),
      ...data.habits.map((h) => ({ ...h, kind: 'habit' })),
    ];
    if (selected) selected = items.find((i) => i.kind === selected.kind && i.id === selected.id && !i.isDone);
    if (block) block = data.events.find((e) => e.id === block.id)?.block;
    if (context) {
      day = context.day >= data.window[0] && context.day <= data.window[1] ? context.day : payload.today;
      selected = items.find((t) => t.kind === context.kind && t.id === context.target);
      block = context.block ? data.events.find((e) => e.id === context.block)?.block : null;
      context = null;
    }
    const scroll = previous === root && $('pl-scroll')?.scrollTop;
    redraw();
    if (typeof scroll === 'number' && $('pl-scroll')) $('pl-scroll').scrollTop = scroll;
  }
  global.LP_PLANNER = { render, launch, stopClock, editing: () => dirty || saving || drag };
})(window);
