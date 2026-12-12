(function (global) {
  'use strict';

  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let selected = '';

  function shiftDay(value, offset) {
    const day = new Date(value + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + offset);
    return day.toISOString().slice(0, 10);
  }

  function render(payload, actions) {
    const review = payload.weekly_review;
    if (!review) return;
    const { esc, fmtMinutes } = global.LP_UI;
    const minutes = (value) => value == null ? '—' : fmtMinutes(value);
    const day = review.days.find(row => row.date === selected)
      || review.days.find(row => row.date === payload.today)
      || review.days[0];
    selected = day.date;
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
    status.textContent = review.days.some(row => !row.schedule_covered)
      ? '* Calendar coverage is incomplete. Available scheduled time is shown.' : '';
    const detail = document.getElementById('review-day');
    const list = (title, rows, empty) => '<section><h3>' + title + '</h3>' +
      (rows.length ? '<ul>' + rows.map(row => '<li>' + esc(row) + '</li>').join('') + '</ul>'
        : '<p class="muted">' + empty + '</p>') + '</section>';
    detail.innerHTML = '<div class="review-toolbar"><h3>' + esc(day.date) + '</h3>' +
      (day.future ? '' : '<button class="ctrl-btn" id="review-open-day" type="button">Open activity records</button>') +
      '</div><div class="review-records"><section><h3>Schedule</h3>' +
      (day.events.length ? '<ul>' + day.events.map((event, i) =>
        '<li><strong>' + esc(event.time) + '</strong> ' + esc(event.title) +
        '<div class="muted">' + esc(event.calendar) + '</div>' +
        (event.task_title ? '<div>Linked task · ' + esc(event.task_title) + '</div>' : '') +
        (payload.demo ? '' : '<button class="ctrl-btn" type="button" data-link="' + i + '">' +
          (event.task_id ? 'Edit task link' : 'Link task') + '</button>') + '</li>'
      ).join('') + '</ul>' : '<p class="muted">No cached events</p>') + '</section>' +
      list('Completed tasks', day.completed, 'No recorded completions') +
      list('Habit goals reached', day.habits_met, 'No recorded goals reached') + '</div>';

    const open = document.getElementById('review-open-day');
    if (open) open.onclick = () => actions.openDay(day.date);
    detail.querySelectorAll('[data-link]').forEach(button => {
      button.onclick = () => {
        const event = day.events[Number(button.dataset.link)];
        const picker = document.createElement('select');
        picker.setAttribute('aria-label', 'Task for ' + event.title);
        picker.append(new Option('No linked task', ''));
        for (const task of review.task_options) picker.append(new Option(task.title, task.id));
        picker.value = event.task_id || '';
        const save = document.createElement('button');
        save.className = 'ctrl-btn';
        save.type = 'button';
        save.textContent = 'Save link';
        button.replaceWith(picker, save);
        picker.focus();
        save.onclick = async () => {
          save.disabled = true;
          try {
            await actions.saveLink({ event: event.key, task_id: picker.value });
            await actions.loadWeek(review.start);
          } catch (error) {
            status.textContent = 'Could not save the task link. Sync your sources and try again.';
            save.disabled = false;
          }
        };
      };
    });
  }

  global.LP_TAB_REVIEW = { render };
})(window);
