(function (global) {
  'use strict';

  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let selected = '';
  let anchor = '';

  function shiftDay(value, offset) {
    const day = new Date(value + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + offset);
    return day.toISOString().slice(0, 10);
  }

  function beginEdit(actions) {
    // Changing the day or starting another edit would replace the inline form.
    const controls = document.querySelectorAll(
      '#review-prev:enabled, #review-next:enabled, #review-week button, #edit-goals, #review-day [data-link]'
    );
    controls.forEach(button => { button.disabled = true; });
    actions.setEditing(true);
    return () => {
      controls.forEach(button => { button.disabled = false; });
      actions.setEditing(false);
    };
  }

  function renderGoals(payload, day, actions) {
    const { metrics, insights } = payload.weekly_review.goals;
    const root = document.getElementById('review-goals');
    const { esc, fmtNum } = global.LP_UI;
    const progress = metrics.filter(m => m.goal && !day.future).map(m => {
      const value = m.values[day.date];
      const { target, direction } = m.goal;
      const min = direction === 'min';
      const gap = value == null ? null : Math.abs(target - value);
      const result = value == null ? 'No recording' : min
        ? (value >= target ? 'Reached' : fmtNum(gap) + ' to go')
        : (value > target ? fmtNum(gap) + ' over limit' : 'Within limit');
      return '<li><strong>' + esc(m.label) + '</strong> · ' + fmtNum(value) + ' / ' + fmtNum(target) +
        ' ' + esc(m.unit) + (min ? ' minimum' : ' maximum') + ' · ' + result + '</li>';
    });
    root.innerHTML = '<div class="review-toolbar"><h3>Daily targets · ' + esc(day.date) + '</h3>' +
      (payload.demo ? '' : '<button type="button" class="ctrl-btn" id="edit-goals">Edit targets</button>') +
      '</div>' + (progress.length ? '<ul>' + progress.join('') + '</ul>' :
        '<p>' + (day.future ? 'Upcoming day' : 'Choose Edit targets to set a daily minimum or limit.') + '</p>') +
      '<details><summary>Week comparison</summary>' +
      (insights.length ? '<ul>' + insights.map(t => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '') +
      '<p>Changes require at least three completed weekdays recorded in both weeks. Missing days are excluded.</p></details>';
    const edit = document.getElementById('edit-goals');
    if (!edit) return;
    edit.onclick = () => {
      const form = document.createElement('form');
      form.className = 'target-editor';
      form.innerHTML = '<p>Use whole numbers. Leave a field blank to remove its target. Targets apply to every week.</p>' +
        metrics.map(m => {
          const label = esc(m.label + ' (' + m.unit + ')');
          return '<div><label for="goal-' + m.source + '">' + label + '</label>' +
            '<select class="ctrl-input" aria-label="' + label + ' direction"><option value="min">Minimum</option>' +
            '<option value="max"' + (m.goal?.direction === 'max' ? ' selected' : '') + '>Maximum</option></select>' +
            '<input class="ctrl-input" id="goal-' + m.source + '" type="number" min="1" max="1000000" value="' +
            (m.goal?.target ?? '') + '"></div>';
        }).join('') + '<button class="ctrl-btn" type="submit">Save targets</button> ' +
        '<button class="ctrl-btn" type="button">Cancel</button><p role="status"></p>';
      const finish = beginEdit(actions);
      root.replaceChildren(form);
      form.querySelector('select').focus();
      const close = () => {
        finish();
        renderGoals(payload, day, actions);
        document.getElementById('edit-goals').focus();
      };
      const cancel = form.querySelector('[type=button]');
      cancel.onclick = close;
      form.onkeydown = e => { if (e.key === 'Escape') cancel.click(); };
      form.onsubmit = async e => {
        e.preventDefault();
        if (cancel.disabled) return;
        const next = {};
        metrics.forEach(m => {
          const input = form.querySelector('#goal-' + m.source);
          if (input.value) next[m.source] = {
            direction: input.previousElementSibling.value, target: input.valueAsNumber
          };
        });
        for (const control of form.elements) control.disabled = true;
        try {
          await actions.saveGoals(next);
        } catch (_) {
          form.querySelector('[role=status]').textContent = 'Could not save targets. Check the values and try again.';
          for (const control of form.elements) control.disabled = false;
          return;
        }
        metrics.forEach(m => { m.goal = next[m.source] || null; });
        if (form.isConnected) close();
      };
    };
  }

  function render(payload, actions) {
    const review = payload.weekly_review;
    if (!review) return;
    const focused = document.activeElement;
    const { esc, fmtMinutes } = global.LP_UI;
    const minutes = (value) => value == null ? '—' : fmtMinutes(value);
    if (anchor !== review.selected) {
      anchor = review.selected;
      selected = anchor;
    }
    const day = review.days.find(row => row.date === selected)
      || review.days.find(row => row.date === payload.today)
      || review.days[0];
    selected = day.date;
    renderGoals(payload, day, actions);
    document.getElementById('review-title').textContent = review.start + ' → ' + review.end;
    const prev = document.getElementById('review-prev');
    const next = document.getElementById('review-next');
    prev.disabled = !review.can_previous;
    next.disabled = !review.can_next;
    prev.onclick = () => actions.loadWeek(shiftDay(review.start, -7));
    next.onclick = () => actions.loadWeek(shiftDay(review.start, 7));

    const week = document.getElementById('review-week');
    week.innerHTML = review.days.map((row, index) =>
      '<button class="review-day-picker" type="button" data-day="' + esc(row.date) +
      '" aria-pressed="' + (row.date === selected) + '">' +
      '<strong>' + labels[index] + ' ' + esc(row.date.slice(5)) + '</strong>' +
      '<span>' + minutes(row.planned_minutes) + ' scheduled' + (row.schedule_covered ? '' : ' *') + '</span>' +
      '<span>' + minutes(row.focus_minutes) + ' tracked</span>' +
      '<span>' + (row.future ? 'Upcoming' : row.completed.length + ' done · ' + row.habits_met.length + ' goals') + '</span>' +
      '</button>'
    ).join('');
    week.querySelectorAll('button').forEach(button => {
      button.onclick = () => {
        selected = button.dataset.day;
        render(payload, actions);
        week.querySelector('[aria-pressed="true"]').focus();
      };
    });

    const status = document.getElementById('review-status');
    const notes = ['— No recording'];
    if (review.days.some(row => !row.schedule_covered)) notes.push('* Partial calendar coverage');
    if (payload.sync_states?.sp_tasks?.status === 'cached') notes.push('Cached tasks · Open Super Productivity to reconnect');
    status.textContent = notes.join('   ·   ');
    const detail = document.getElementById('review-day');
    const list = (title, rows, empty) => '<section><h3>' + title + '</h3>' +
      (rows.length ? '<ul>' + rows.map(row => '<li>' + esc(row) + '</li>').join('') + '</ul>'
        : '<p class="muted">' + empty + '</p>') + '</section>';
    const due = row => row.due.slice(5) + ' · ' + row.title;
    document.getElementById('review-brief').innerHTML =
      list('Still open · due this week', review.open_due.map(due), 'No open tasks due.') +
      list('Missed goals', review.missed.map(row => row.title + ' · ' + row.count), 'No recorded misses.') +
      list('Due next week', review.upcoming.map(due), 'No open tasks due.');
    detail.innerHTML = '<div class="review-toolbar"><h3>' + esc(day.date) + '</h3>' +
      (day.future ? '' : '<button class="ctrl-btn" id="review-open-day" type="button">Open activity records</button>') +
      '</div><div class="review-records"><section><h3>Schedule</h3>' +
      (day.events.length ? '<ul>' + day.events.map((event, i) =>
        '<li><strong>' + esc(event.time) + '</strong> ' + esc(event.title) +
        '<div class="muted">' + esc(event.calendar) + '</div>' +
        (event.task_title ? '<div>Linked task · ' + esc(event.task_title) + '</div>' : '') +
        (payload.demo || event.local || event.habit_id ? '' : '<button class="ctrl-btn" type="button" data-link="' + i + '">' +
          (event.task_id ? 'Edit task link' : 'Link task') + '</button>') + '</li>'
      ).join('') + '</ul>' : '<p class="muted">No cached events</p>') + '</section>' +
      list('Completed tasks', day.completed, 'No recorded completions') +
      list('Habit goals reached', day.habits_met, 'No recorded goals reached') + '</div>';

    const open = document.getElementById('review-open-day');
    if (open) open.onclick = () => actions.openDay(day.date);
    detail.querySelectorAll('[data-link]').forEach(button => {
      const event = day.events[Number(button.dataset.link)];
      button.dataset.eventKey = JSON.stringify(event.key);
      button.onclick = () => {
        const finish = beginEdit(actions);
        const picker = document.createElement('select');
        picker.setAttribute('aria-label', 'Task for ' + event.title);
        picker.append(new Option('No linked task', ''));
        for (const task of review.task_options) picker.append(new Option(task.title, task.id));
        picker.value = event.task_id || '';
        const save = document.createElement('button');
        save.className = 'ctrl-btn';
        save.type = 'button';
        save.textContent = 'Save link';
        const cancel = document.createElement('button');
        cancel.className = 'ctrl-btn';
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        const error = document.createElement('span');
        error.setAttribute('role', 'status');
        cancel.onclick = () => {
          finish();
          picker.replaceWith(button);
          save.remove();
          cancel.remove();
          error.remove();
          button.focus();
        };
        picker.onkeydown = e => { if (e.key === 'Escape') cancel.click(); };
        picker.className = 'ctrl-input';
        button.replaceWith(picker, save, cancel, error);
        picker.focus();
        save.onclick = async () => {
          save.disabled = cancel.disabled = picker.disabled = true;
          try {
            await actions.saveLink({ event: event.key, task_id: picker.value });
          } catch (_) {
            error.textContent = 'Could not save the task link. Sync your sources and try again.';
            save.disabled = cancel.disabled = picker.disabled = false;
            return;
          }
          event.task_id = picker.value;
          event.task_title = picker.value ? picker.selectedOptions[0].textContent : '';
          if (save.isConnected) {
            finish();
            render(payload, actions);
            detail.querySelector('[data-link="' + button.dataset.link + '"]')?.focus();
          }
        };
      };
      // Calendar order can change during the deferred refresh.
      if (focused?.dataset.eventKey === button.dataset.eventKey) button.focus({preventScroll: true});
    });
    if (focused?.id === 'edit-goals') document.getElementById('edit-goals')?.focus({preventScroll: true});
  }

  global.LP_TAB_REVIEW = { render };
})(window);
