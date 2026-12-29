/* Exercise the actual MV3 worker without Chrome, a native process or any network access. */
'use strict';
const assert = require('node:assert/strict');
const {webcrypto} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const worker = fs.readFileSync(path.join(__dirname, '../lifeprint/bridge/worker.js'), 'utf8');

function storage(state) {
  return {
    setAccessLevel: async ({accessLevel}) => assert.equal(accessLevel, 'TRUSTED_CONTEXTS'),
    get: async keys => structuredClone(typeof keys === 'string' ? {[keys]:state[keys]} : {...keys, ...state}),
    set: async updates => Object.assign(state, structuredClone(updates)),
  };
}

function start(local = {}) {
  const state = {local, session:{}, calls:[], alarm:false};
  const event = {addListener() {}};
  const chrome = {
    storage:{local:storage(local), session:storage(state.session)},
    runtime:{
      id:'fixture', getURL:path => 'chrome-extension://fixture/'+path,
      onMessage:{addListener:fn => { state.message = fn; }}, onInstalled:event, onStartup:event,
      async sendNativeMessage(host, {session_id, records}) {
        const batch = structuredClone(records);
        state.calls.push(batch);
        return {session_id, ...state.reply(batch)};
      },
    },
    alarms:{
      get:async () => state.alarm, create:async () => { state.alarm = true; },
      clear:async () => { state.alarm = false; }, onAlarm:event,
    },
    action:{setBadgeText:async ({text}) => { state.badge = text; }},
  };
  const api = vm.runInNewContext(worker+'\n({enqueue, flush})', {chrome, crypto:webcrypto, TextEncoder});
  return Object.assign(state, api);
}

const hsk = {source:'study4', id:'10', kind:'test', day:'2025-01-02', test:'HSK 3',
  skill:'Listening', duration:400, correct:8, total:10};
const metro = {source:'metroielts', id:'day:2025-01-02', kind:'day', day:'2025-01-02', minutes:25, goal:45};
const accept = records => ({accepted:records.length, rejected:[], retry:[]});

test('paused storage keeps ordered corrections and skips only unchanged captures', async () => {
  const w = start();
  const detail = {...hsk, wrong:1, skipped:1};
  const correction = {...hsk, correct:9};
  const stale = {...metro, minutes:10};
  await w.enqueue([detail, metro]);
  await w.enqueue([detail, metro, correction, stale, detail]);
  w.reply = () => ({error:'paused'});
  await w.flush();
  assert.equal(w.session.connection, 'paused');
  assert.deepEqual(w.local.queue, [detail, metro, correction, stale, detail]);
  assert.equal(w.local.synced, undefined);
  assert.equal(w.alarm, true);
  const resumed = start(w.local);
  resumed.reply = accept;
  await resumed.flush();
  assert.deepEqual(resumed.calls, [[detail, metro, correction, stale, detail]]);
  assert.deepEqual(resumed.local.queue, []);
  assert.equal(resumed.alarm, false);
});

test('a full batch waiting for midnight does not block later IDs or reorder the same ID', async () => {
  const w = start();
  const waiting = Array.from({length:8}, (_, i) => ({...hsk, id:String(i+10)}));
  const correction = {...hsk, correct:9, day:'2025-01-01'};
  const invalid = {...hsk, id:'bad'};
  await w.enqueue([...waiting, correction, invalid, metro]);
  w.reply = () => w.calls.length === 1 ? {accepted:0, retry:waiting.map((_, i) => i), rejected:[]} :
    {accepted:1, rejected:[0], retry:[]};
  await w.flush();
  assert.deepEqual(w.calls, [waiting, [invalid, metro]]);
  assert.deepEqual(w.local.queue, [...waiting, correction]);
  assert.deepEqual(Object.keys(w.local.synced), ['metroielts']);
  assert.equal(w.local.rejected, 1);
  assert.equal(w.alarm, true);
  assert.equal(w.badge, '9');
  w.reply = accept;
  await w.flush();
  assert.deepEqual(w.calls.slice(2), [waiting, [correction]]);
  assert.deepEqual(w.local.queue, []);
  assert.equal(w.alarm, false);
  assert.equal(w.badge, '');
});

test('an interrupted flush keeps deferred and unacknowledged records across restart', async () => {
  const w = start();
  const ok = Array.from({length:7}, (_, i) => ({...hsk, id:String(i+1)}));
  await w.enqueue([metro, ...ok, hsk]);
  w.reply = () => {
    if (w.calls.length > 1) throw Error('offline');
    return {accepted:7, rejected:[], retry:[0]};
  };
  await w.flush();
  assert.equal(w.session.connection, 'offline');
  assert.deepEqual(w.local.queue, [metro, hsk]);
  assert.equal(w.alarm, true);
  for (const reply of [
    {accepted:0, retry:[0], rejected:[0]}, {accepted:1, retry:[2], rejected:[]},
    {accepted:1, rejected:['0']}, {accepted:2, rejected:[], session_id:'wrong'},
  ]) {
    const restarted = start(w.local);
    restarted.reply = () => reply;
    await restarted.flush();
    assert.equal(restarted.session.connection, 'offline');
    assert.deepEqual(restarted.local.queue, [metro, hsk]);
  }
});

test('ignore private windows, subframes and cross-source messages before storage', () => {
  const w = start();
  const sender = {id:'fixture', origin:'https://study4.com', frameId:0, tab:{}};
  for (const override of [{tab:{incognito:true}}, {frameId:1}, {origin:'https://www.metroielts.com'}])
    assert.equal(w.message({type:'capture', records:[hsk]}, {...sender, ...override}), undefined);
  assert.deepEqual(w.local, {});
});
