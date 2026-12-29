'use strict';

const host = 'com.lifeprint.bridge';
const sites = {
  'https://study4.com': 'study4',
  'https://www.metroielts.com': 'metroielts',
};
const local = chrome.storage.local;
const session = chrome.storage.session;
const retry = 'retry-bridge';
let serial = local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});

function run(task) {
  // A single writer owns the persistent queue even with simultaneous tabs.
  const work = serial.then(task);
  serial = work.catch(() => {});
  return work;
}

async function sessionId() {
  let {id} = await session.get('id');
  if (!id) {
    id = crypto.randomUUID();
    await session.set({id});
  }
  return id;
}

async function status() {
  const {queue, synced, rejected} = await local.get({queue:[], synced:{}, rejected:0});
  const {connection} = await session.get({connection:'offline'});
  return {pending:queue.length, synced, rejected, connection, id:await sessionId()};
}

async function badge() {
  const {pending, rejected} = await status();
  await chrome.action.setBadgeText({text: pending ? String(pending) : rejected ? '!' : ''});
}
async function armRetry() {
  if (!await chrome.alarms.get(retry)) await chrome.alarms.create(retry, {periodInMinutes:2});
}

const recordKey = record => record.source + ':' + record.id;

function validReply(reply, sessionId, size) {
  if (reply?.session_id !== sessionId || reply.error) return false;
  const {accepted, rejected, retry = []} = reply;
  if (!Number.isInteger(accepted) || accepted < 0 || !Array.isArray(rejected) || !Array.isArray(retry))
    return false;
  const indices = [...rejected, ...retry];
  return accepted + indices.length === size && new Set(indices).size === indices.length &&
    indices.every(i => Number.isInteger(i) && i >= 0 && i < size);
}

async function flush(probe = false) {
  let {queue, synced} = await local.get({queue:[], synced:{}});
  // A queued record from a retired adapter must never reach the native host.
  const active = Object.values(sites);
  const pending = queue.filter(record => active.includes(record?.source));
  const current = Object.entries(synced).filter(([name]) => active.includes(name));
  if (pending.length !== queue.length || current.length !== Object.keys(synced).length) {
    queue = pending;
    synced = Object.fromEntries(current);
    await local.set({queue, synced});
  }
  const session_id = await sessionId();
  if (queue.length) await armRetry();
  let rejected = 0;
  // Visit the queue once. Hold retries and subsequent captures of the same
  // ID in order, while letting unrelated results through even in later batches.
  const finished = new Set(), waiting = new Set();
  const batch = 8;
  for (let start = 0; start < queue.length || probe; start += batch) {
    const records = queue.slice(start, start + batch).filter(record => !waiting.has(recordKey(record)));
    if (!records.length && !probe) continue;
    const reply = await chrome.runtime.sendNativeMessage(host, {v:1, session_id, records}).catch(() => null);
    if (!validReply(reply, session_id, records.length)) {
      await session.set({connection:reply?.error === 'paused' ? 'paused' : 'offline'});
      await badge();
      return;
    }
    await session.set({connection:'connected'});
    if (!records.length) break;
    probe = false;
    records.forEach((record,i) => {
      if (reply.retry?.includes(i)) {
        waiting.add(recordKey(record));
      } else {
        finished.add(record);
        if (!reply.rejected.includes(i)) synced[record.source] = Date.now();
      }
    });
    rejected += reply.rejected.length;
    // Checkpoint after each acknowledgement in case the next call fails.
    await local.set({queue:queue.filter(record => !finished.has(record)), synced, rejected});
  }
  if (!waiting.size) await chrome.alarms.clear(retry);
  await badge();
}

async function enqueue(records) {
  const {queue} = await local.get({queue:[]});
  // Only the host merges scores and daily totals. Skip unchanged captures,
  // but keep each correction in order, including a change back to an old value.
  const latest = new Map(queue.map(item => [recordKey(item), item]));
  for (const record of records) {
    const key = recordKey(record);
    if (JSON.stringify(latest.get(key)) === JSON.stringify(record)) continue;
    queue.push(record);
    latest.set(key, record);
  }
  await armRetry();
  await local.set({queue});
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (sender.url === chrome.runtime.getURL('popup.html') && msg.type === 'status') {
    run(async () => { await flush(true); return status(); }).then(respond, () => respond({error:true}));
    return true;
  }
  const source = sites[sender.origin];
  if (!source || sender.frameId !== 0 || !sender.tab || sender.tab.incognito || msg.type !== 'capture' ||
      !Array.isArray(msg.records) || !msg.records.length || msg.records.length > 32 ||
      !msg.records.every(r => r?.source === source && new TextEncoder().encode(JSON.stringify(r)).length <= 30000))
    return;
  run(() => enqueue(msg.records)).then(() => {
    respond({queued:true});
    run(() => flush());
  }, () => {
    respond({queued:false});
    chrome.action.setBadgeText({text:'!'});
  });
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === retry) run(() => flush());
});
chrome.runtime.onStartup.addListener(() => run(() => flush()));
chrome.runtime.onInstalled.addListener(() => run(() => flush(true)));
