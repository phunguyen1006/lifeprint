'use strict';

(() => {
  const adapter = {
    'study4.com': Learning.study4,
    'www.metroielts.com': Learning.metroielts,
  }[location.hostname];
  if (!adapter) return;

  let parentHistory;
  function historyFor(path, today) {
    // Fetch only the same test's summary, once. Parsing in a template keeps
    // scripts and embedded resources inert. Never follow a login redirect.
    if (!parentHistory) parentHistory = (async () => {
      const url = new URL(path, location.origin);
      if (url.origin !== location.origin || !/^\/tests\/\d+\/[^/]+\/$/.test(path)) return [];
      const response = await fetch(url, {mode:'same-origin', redirect:'error',
        credentials:'same-origin', signal:AbortSignal.timeout(8000)});
      if (!response.ok) return [];
      const template = document.createElement('template');
      template.innerHTML = await response.text();
      return Learning.studyHistory(template.content, path, today);
    })().catch(() => []);
    return parentHistory;
  }

  let last = '', timer, busy = false;
  function schedule() {
    if (!timer && !document.hidden) timer = setTimeout(capture, 600);
  }
  async function capture() {
    timer = null;
    if (!chrome.runtime?.id) { observer.disconnect(); return; }
    if (busy) { schedule(); return; }
    if (document.hidden) return;
    busy = true;
    try {
      const records = await adapter(document, location, Learning.iso(new Date()), historyFor);
      const signature = JSON.stringify(records);
      if (records.length && signature !== last) {
        for (let i=0; i<records.length; i+=32) {
          if (document.hidden) return;
          const reply = await chrome.runtime.sendMessage({type:'capture', records:records.slice(i, i+32)});
          if (!reply?.queued) return;
        }
        last = signature;
      }
    } catch (_) {
      // Never log the page or personal results.
      console.warn('Lifeprint Bridge could not read this page. Try reloading it.');
    } finally {
      busy = false;
    }
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, {subtree:true, childList:true, characterData:true,
    attributes:true, attributeFilter:adapter === Learning.metroielts ?
      ['hidden','aria-hidden','class','style'] : ['hidden','aria-hidden']});
  document.addEventListener('visibilitychange', schedule);
  window.addEventListener('hashchange', schedule);
  window.addEventListener('pageshow', schedule);
  schedule();
})();
