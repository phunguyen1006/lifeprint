'use strict';
const $ = id => document.getElementById(id);
const retry = $('retry');
const format = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short',hour:'2-digit',minute:'2-digit'});

async function refresh() {
  retry.disabled = true;
  const state = await chrome.runtime.sendMessage({type:'status'}).catch(() => null);
  const connection = state?.connection || 'offline';
  $('status').dataset.state = connection;
  $('status').textContent = {connected:'Connected to Lifeprint', paused:'Sync paused', offline:'Lifeprint unavailable'}[connection];
  const warning = connection === 'paused' ?
    'Bridge still queues results in Chrome. Enable Lifeprint to sync, or disable the extension to stop collection.' :
    connection === 'offline' ? 'Check the Lifeprint Bridge installation on this computer, then retry.' :
    state.rejected ? 'Unsupported results were skipped. Reload the results page after updating Bridge.' :
    state.pending ? 'Some study dates are ahead of Lifeprint’s local date. Bridge will retry automatically.' : '';
  $('error').textContent = warning;
  $('error').hidden = !warning;
  $('queue').textContent = state?.pending ? state.pending+' pending' : state?.id ? 'Queue empty' : '';
  $('session').value = state?.id || '';
  for (const site of ['study4','metroielts']) {
    const when = state?.synced?.[site];
    const stamp = $(site);
    stamp.textContent = when ? format.format(when) : 'No sync yet';
    if (when) stamp.dateTime = new Date(when).toISOString();
    else stamp.removeAttribute('datetime');
  }
  retry.textContent = connection === 'connected' ? 'Refresh' : 'Retry';
  retry.disabled = false;
}
$('session').addEventListener('focus', e => e.target.select());
retry.addEventListener('click', refresh);
refresh();
