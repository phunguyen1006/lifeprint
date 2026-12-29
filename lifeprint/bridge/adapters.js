/* Isolated content script. Only structured study metrics leave this context. */
'use strict';

const Learning = (() => {
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const text = node => clean(node?.textContent);
  const cells = tableRow => Array.from(tableRow.cells, text);
  const iso = date => [date.getFullYear(), date.getMonth()+1, date.getDate()]
    .map(n => String(n).padStart(2, '0')).join('-');
  const fraction = s => {
    const m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
    return m && +m[2] && +m[1] <= +m[2] ? {correct: +m[1], total: +m[2]} : null;
  };
  const seconds = s => {
    const m = s.match(/^(\d{1,2}):([0-5]\d):([0-5]\d)$/);
    return m ? +m[1]*3600 + +m[2]*60 + +m[3] : null;
  };
  function calendarDay(value, latest) {
    const m = value.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/);
    if (!m) return null;
    // Metro shows newest first and often omits the year.
    const year = +m[3] || +latest.slice(0,4);
    for (let y=year; y >= year-(m[3] ? 0 : 4); y--) {
      const date = new Date(y, +m[2]-1, +m[1]);
      if (date.getDate() === +m[1] && date.getMonth()+1 === +m[2] && iso(date) <= latest)
        return iso(date);
    }
    return null;
  }

  const resultPath = /^\/tests\/\d+\/[^/]+\/results\/([1-9]\d*)\/?$/;
  function studyHistory(root, path, today) {
    const test = text(root.querySelector('h1'));
    if (!/^HSK\s*[1-9]\b/i.test(test)) return [];
    const rows = [];
    for (const row of root.querySelectorAll('tr')) {
      const href = row.querySelector('a[href*="/results/"]')?.getAttribute('href');
      if (!href) continue;
      const url = new URL(href, 'https://study4.com'+path);
      const id = url.pathname.match(resultPath)?.[1];
      if (!id || url.origin !== 'https://study4.com' || !url.pathname.startsWith(path+'results/')) continue;
      const [info, value, time] = cells(row);
      const day = calendarDay(info.match(/^\d{1,2}\/\d{1,2}\/\d{4}/)?.[0] || '', today);
      const marks = fraction(value || '');
      const duration = seconds(time || '');
      if (!day || !marks || duration == null) continue;
      const skill = info.match(/\b(Listening|Reading|Writing)\b/)?.[1] ||
        (/full\s*test/i.test(info) ? 'Full test' : 'Practice');
      rows.push({source:'study4', kind:'test', id, day, test:test.slice(0,120), skill, duration, ...marks});
    }
    return rows;
  }

  function studyDetails(root, id, today) {
    const title = text(root.querySelector('h1'));
    const test = title.match(/\bHSK\s*[1-9]\b.*/i)?.[0];
    if (!test) return null;
    const summary = clean(root.body.innerText).split('Phân tích chi tiết')[0];
    const marks = fraction(summary.match(/Kết quả làm bài\s*(\d+\s*\/\s*\d+)/i)?.[1] || '');
    const duration = seconds(summary.match(/Thời gian hoàn thành\s*([\d:]+)/i)?.[1] || '');
    if (!marks || duration == null) return null;
    const skill = test.match(/\b(Listening|Reading|Writing)$/)?.[1] ||
      (/luyện tập/i.test(title) ? 'Practice' : 'Full test');
    const record = {source:'study4', kind:'test', id, day:today, observed:true,
      test:test.replace(/\s+(Listening|Reading|Writing)$/, '').slice(0,120), skill, duration, ...marks};
    const wrong = summary.match(/Trả lời sai\s*(\d+)/i)?.[1];
    const skipped = summary.match(/Bỏ qua\s*(\d+)/i)?.[1];
    if (+wrong + +skipped + marks.correct === marks.total) {
      record.wrong = +wrong;
      record.skipped = +skipped;
      const parts = new Map();
      for (const row of root.querySelectorAll('table tr')) {
        const [name, correct, missed, blank] = cells(row);
        if (!/^\[HSK\b/i.test(name) || ![correct,missed,blank].every(n => /^\d+$/.test(n))) continue;
        parts.set(name, {name:name.slice(0,120), correct:+correct, wrong:+missed, skipped:+blank});
      }
      if (parts.size) record.sections = Array.from(parts.values()).slice(0,48);
    }
    return record;
  }

  async function study4(root, url, today, historyFor) {
    const path = url.pathname.replace(/\/?$/, '/');
    const id = path.match(resultPath)?.[1];
    if (!id) return studyHistory(root, path, today);
    const detail = studyDetails(root, id, today);
    if (!detail) return [];
    // The result page omits the test date. Match the same ID on its parent page.
    const parent = path.split('results/')[0];
    const history = await historyFor(parent, today);
    const match = history.find(r => r.id === id);
    if (match) {
      delete detail.observed;
      detail.day = match.day;
      detail.test = match.test;
      if (detail.skill === 'Practice') detail.skill = match.skill;
    }
    return [detail];
  }

  async function digest(input) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
  }
  async function metroHistory(rows, today) {
    let latest = today;
    const records = [], counts = new Map();
    for (const [date, skill, title, result] of rows) {
      if (!date || !title || !result || !/^(Listening|Reading|Speaking|Writing)$/.test(skill)) continue;
      const day = calendarDay(date, latest);
      if (!day) continue;
      const marks = fraction(result) ||
        (/^[0-9](?:[.,][05])?$/.test(result) ? {band:Number(result.replace(',','.'))} : null);
      if (!marks) continue;
      latest = day;
      records.push({source:'metroielts', kind:'test', day, skill, ...marks,
        ...(date.split('/').length === 2 ? {estimatedYear:true} : {}), title});
    }
    // Count from oldest to newest so prepending the next attempt preserves older IDs.
    for (const record of records.reverse()) {
      const key = JSON.stringify([record.day, record.skill, record.title]);
      const occurrence = (counts.get(key) || 0) + 1;
      counts.set(key, occurrence);
      record.id = 'test:' + await digest(key + '#' + occurrence);
      delete record.title;
    }
    return records;
  }

  // Metro is read from the live page. STUDY4 also parses an inert template
  // where there is no layout, so these checks belong only to Metro.
  function visible(node) {
    if (!node || node.closest('[hidden], [aria-hidden="true" i]') ||
        !node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  }

  function visibleText(node) {
    if (!visible(node)) return '';
    if (!node.firstElementChild) return clean(node.innerText);
    // innerText alone includes aria-hidden and transparent descendants.
    const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) {
      const child = walker.currentNode;
      if (child.parentElement === node || visible(child.parentElement)) parts.push(child.data);
    }
    // Inline markup must not introduce spaces into the title used for the ID.
    return clean(parts.join(''));
  }

  async function metroielts(root, url, today) {
    const results = [];
    const time = visibleText(root.getElementById('hnRing')).match(/(\d+)\s*\/\s*(\d+)\s*(?:phút|min)/i);
    if (time) {
      const target = visibleText(root.getElementById('hnExam')).match(/Mục tiêu\s*(\d(?:\.\d)?)/i)?.[1];
      const streak = visibleText(root.getElementById('stBtn')).match(/(\d+)\s*ngày liên tiếp/i)?.[1];
      results.push({source:'metroielts', id:'day:'+today, day:today, kind:'day',
        minutes:+time[1], goal:+time[2], ...(target && {target:+target}), ...(streak && {streak:+streak})});
    }
    for (const table of root.querySelectorAll('table.parts-table')) {
      if (!visible(table)) continue;
      const rows = Array.from(table.rows).filter(visible).map(row => Array.from(row.cells, visibleText));
      if (!rows.some(row => /NGÀY.*KỸ NĂNG.*BÀI.*KẾT QUẢ/iu.test(row.join(' ')))) continue;
      results.push(...await metroHistory(rows, today));
    }
    return results;
  }

  return {study4, studyHistory, studyDetails, metroielts, metroHistory, iso};
})();
