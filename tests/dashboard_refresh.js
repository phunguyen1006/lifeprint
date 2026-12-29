// Run in WebKit by webkit_smoke.py using a temporary database with auto-sync off.
async function checkDashboardRefresh() {
  'use strict';
  const find = selector => document.querySelector(selector);
  const click = selector => find(selector).click();
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  async function until(test, message) {
    const deadline = performance.now() + 5000;
    while (!test()) {
      check(performance.now() < deadline, message);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  await until(() => find('#edit-goals') && find('[data-link]'), 'Review fixture did not load');
  const fetch = window.fetch.bind(window);
  const requests = [];
  let failNext;
  window.fetch = (url, options) => {
    const target = new URL(url, location.href);
    const action = target.pathname.split('/').pop();
    if (action === 'dashboard') requests.push(target.searchParams);
    if (action === failNext) {
      failNext = null;
      return Promise.resolve(new Response('{}', {status: 400}));
    }
    return fetch(url, options);
  };
  const last = () => requests[requests.length - 1];
  const refresh = () => LP_APP.reloadFromBackend(null);
  const day = () => find('#review-week button');

  // Open while one request is in flight. Coalesce later full and partial updates.
  let previous = day();
  refresh();
  click('#edit-goals');
  const input = find('#goal-anki');
  input.focus();
  input.value = '23';
  refresh();
  LP_APP.reloadFromBackend(['tasks']);
  click('#btn-theme-toggle');
  check(requests.length === 1 && input.isConnected && document.activeElement === input && input.value === '23',
    'A refresh replaced the target draft');
  click('.target-editor [type=button]');
  await until(() => day() !== previous, 'Cancel did not flush the deferred refresh');
  check(requests.length === 2 && document.activeElement === find('#edit-goals'), 'Cancel lost focus or reloaded twice');

  previous = day();
  click('#edit-goals');
  find('#goal-anki').value = '23';
  refresh();
  failNext = 'goals';
  click('.target-editor [type=submit]');
  await until(() => find('.target-editor [role=status]')?.textContent, 'Missing save error');
  check(find('#goal-anki').value === '23' && requests.length === 2, 'Failed save discarded or refreshed the draft');
  click('.target-editor [type=submit]');
  await until(() => day() !== previous, 'Saving targets did not flush the deferred refresh');
  check(requests.length === 3 && find('#review-goals').textContent.includes('23'), 'Target did not persist');

  for (const save of [false, true]) {
    previous = day();
    const count = requests.length;
    click('[data-link]');
    const picker = find('#review-day select');
    picker.value = 'read';
    refresh();
    LP_APP.reloadFromBackend(['schedule']);
    check(requests.length === count && picker.value === 'read', 'Refresh replaced the task picker');
    if (save) {
      failNext = 'review-link';
      click('#review-day select + button');
      await until(() => find('#review-day [role=status]')?.textContent, 'Missing task link error');
      check(picker.isConnected && !picker.disabled && picker.value === 'read' && requests.length === count,
        'Failed save discarded or refreshed the task link');
    }
    click(save ? '#review-day select + button' : '#review-day select + button + button');
    await until(() => day() !== previous && document.activeElement === find('[data-link]'),
      'Closing the task picker did not refresh the review or restore focus');
    check(requests.length === count + 1 && find('#review-day').textContent.includes('Linked task · Read') === save,
      'Unexpected task link or refresh count');
  }

  LP_APP.navigate('tasks');
  const chip = '.js-proj-chip';
  const toggle = (selector = chip) => find(selector).dispatchEvent(new MouseEvent('click', {shiftKey: true}));
  await until(() => document.querySelectorAll(chip).length === 16, 'Missing project filters');
  toggle();
  await until(() => find(chip).ariaPressed === 'false', 'Could not deselect one of 16 projects');
  const accepted = last().getAll('project_id');
  check(accepted.length === 15, 'Incorrect project count');
  click('[data-preset="7d"]');
  await until(() => find('[data-preset="7d"]').ariaPressed === 'true', 'Date filter failed with 15 projects');
  check(last().getAll('project_id').join() === accepted.join(), 'Date change dropped the selected projects');
  const filters = requests.length;
  toggle();
  check(requests.length === filters && !find('#dashboard-load-error').hidden, 'ID count exceeded server limit');
  failNext = 'dashboard';
  toggle(chip + '[aria-pressed=true]');
  check(last().getAll('project_id').length === 14, 'Rejected filters carried over to the next click');
  await until(() => !find('#dashboard-load-error').hidden, 'Missing dashboard error');
  click('[data-preset="30d"]');
  await until(() => find('[data-preset="30d"]').ariaPressed === 'true', 'Date filter did not recover');
  check(last().getAll('project_id').join() === accepted.join() && find('#dashboard-load-error').hidden,
    'A rejected project selection carried over');
  const oldChip = find(chip);
  const count = requests.length;
  LP_APP.reloadFromBackend(['schedule']);
  LP_APP.reloadFromBackend(['tasks']);
  await until(() => !oldChip.isConnected, 'Tasks did not refresh on a tasks revision');
  check(requests.length === count + 1, 'Tasks also reloaded for an unrelated calendar change');

  LP_APP.navigate('schedule');
  await until(() => find('.js-cal-chip'), 'Missing calendar filter');
  const schedule = requests.length;
  click('.js-cal-chip[data-cal^="long"]');
  check(requests.length === schedule && !find('#dashboard-load-error').hidden, 'Query exceeded server size limit');
  click('.js-cal-chip[data-cal=c]');
  await until(() => find('.js-cal-chip[data-cal^="long"]').ariaPressed === 'false', 'Calendar did not recover');

  LP_APP.navigate('habits');
  await until(() => document.querySelectorAll('.js-habit-chip').length === 16, 'Missing habit filters');
  toggle('.js-habit-chip');
  await until(() => find('.js-habit-chip').ariaPressed === 'false', 'Could not deselect one of 16 habits');
  check(last().getAll('habit_id').length === 15, 'Incorrect habit count');

  LP_APP.navigate('heatmaps');
  await until(() => find('#kpi-strip .kpi-cell'), 'Missing Heatmaps summary');
  check(last().get('details') === '0', 'Overview requested event details');
  click('[data-subview=sec-records]');
  const oldSource = find('.js-global-src');
  refresh();
  await until(() => !oldSource.isConnected, 'Records did not refresh');
  check(last().get('details') === '0', 'Records requested event details');
  click('[data-subview=sec-sources]');
  await until(() => find('.js-src-tab'), 'Sources did not reload details from a summary');
  check(!last().has('details'), 'Sources requested a summary');

  // Switch sections while a summary is pending and an older full report is visible.
  click('[data-subview=sec-overview]');
  const before = requests.length;
  refresh();
  click('[data-subview=sec-sources]');
  const source = find('.js-src-tab');
  await until(() => !source.isConnected, 'Late summary did not trigger a full render');
  check(requests.length === before + 2 && !last().has('details') && find('.js-src-tab'),
    'Late summary replaced the details');
  click('.js-src-tab[data-src=chess]');
  await until(() => find('.chess-results tbody tr'), 'Missing chess table');
  const chess = find('.chess-results');
  check(chess.querySelectorAll('tbody tr').length === 2 &&
    ['Chess.com','Lichess','100%','1502'].every(text => chess.innerText.includes(text)),
    'Missing platform, rating or win rate');
  return true;
}
