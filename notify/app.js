


const NETWORK = document.documentElement.dataset.network === 'testnet' ? 'testnet' : 'mainnet';
const CFG = NETWORKS[NETWORK];
const API = 'https://orbit-chat-notify.pages.dev/api/';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = a => a.slice(0, 6) + '…' + a.slice(-4);

let detected = { accounts: [] };
let prefs = null; // { dm: bool, groups: { addr: bool } }
let reg = null;

function defaults() { return { dm: true, groups: {} }; }
function groupDefault(g) { return !g.isPublic; }
function groupEnabled(g) {
  const v = prefs?.groups?.[g.addr];
  return typeof v === 'boolean' ? v : groupDefault(g);
}

function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }

function allGroups() {
  const m = new Map();
  for (const a of detected.accounts) for (const g of a.groups) if (!m.has(g.addr)) m.set(g.addr, g);
  return [...m.values()];
}

function status(text, bad = false) {
  const el = $('status');
  el.textContent = text;
  el.className = bad ? 'status bad' : 'status';
}

function render() {
  const signedIn = detected.accounts.length > 0;
  $('signin').hidden = signedIn;
  $('main').hidden = !signedIn;
  if (!signedIn) return;
  $('accounts').innerHTML = detected.accounts.map(a => '<div class="mono">' + esc(short(a.addr)) + '</div>').join('');
  const groups = allGroups();
  const nameCount = {};
  for (const g of groups) nameCount[g.name] = (nameCount[g.name] || 0) + 1;
  $('groups').innerHTML = groups.length ? groups.map(g =>
    '<label class="toggle"><span>' + esc(g.name) + (nameCount[g.name] > 1 ? ' <span class="mono">·' + esc(g.addr.slice(-4)) + '</span>' : '') + ' <small>' + (g.isPublic ? 'public' : 'private') + '</small></span>' +
    '<input type="checkbox" role="switch" data-group="' + esc(g.addr) + '" ' + (groupEnabled(g) ? 'checked' : '') + '></label>').join('')
    : '<p class="muted small">No groups found on this device.</p>';
  $('dm').checked = prefs?.dm !== false;
  for (const input of document.querySelectorAll('[data-group]')) {
    input.onchange = async () => {
      prefs.groups[input.dataset.group] = input.checked;
      await savePrefs();
      await syncIfEnabled();
    };
  }
}

async function savePrefs() { await sput('prefs:' + NETWORK, prefs); }

async function currentSub() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  reg = reg || await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

function payloadFor(sub) {
  const groups = allGroups().map(g => ({ addr: g.addr, name: g.name, isPublic: g.isPublic, enabled: groupEnabled(g) }));
  return {
    network: NETWORK,
    subscription: sub.toJSON(),
    deviceId: null,
    accounts: detected.accounts.map(a => a.addr),
    dm: prefs?.dm !== false,
    groups,
  };
}

async function api(path, body) {
  const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

async function syncIfEnabled() {
  const sub = await currentSub();
  if (!sub) { updateButtons(null); return; }
  if (!detected.supported || !detected.accounts.length) {
    // Do not change the subscription when the chat login cannot be read right now.
    updateButtons(sub);
    return;
  }
  const body = payloadFor(sub);
  body.deviceId = await deviceId();
  try {
    await api('sync', body);
    status('Notifications are on. Choices are saved on this device and on the notification service.');
  } catch (e) {
    status('Could not update the notification service: ' + e.message, true);
  }
  updateButtons(sub);
}

function updateButtons(sub) {
  const on = !!sub && Notification.permission === 'granted';
  $('enable').hidden = on;
  $('disable').hidden = !on;
  $('test').hidden = !on;
  $('state').textContent = on ? 'On' : 'Off';
}

async function enable() {
  if (!('Notification' in window) || !('PushManager' in window) || !('serviceWorker' in navigator)) {
    status(isIOS() && !standalone()
      ? 'On iPhone and iPad, notifications work only after you add this page to the Home Screen: tap Share, then Add to Home Screen, and open it from there.'
      : 'This browser does not support push notifications.', true);
    return;
  }
  if (isIOS() && !standalone()) {
    status('On iPhone and iPad, add this page to the Home Screen first: tap Share, then Add to Home Screen, and open it from there.', true);
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { status('Notifications were not allowed by the browser.', true); return; }
  try {
    const cfg = await (await fetch(API + 'config')).json();
    if (!cfg.vapidPublicKey) throw new Error('notification service is not configured');
    reg = reg || await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(cfg.vapidPublicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await sput('enabled:' + NETWORK, true);
    await syncIfEnabled();
    if (sub) status('Notifications are on. You will be notified of new messages even when Orbit Chat is closed.');
  } catch (e) {
    const msg = String(e && e.message || e);
    if (navigator.brave && /push service error/i.test(msg)) {
      status('Could not turn on notifications: ' + msg + '. In Brave, open brave://settings/privacy, enable "Use Google services for push messaging", restart Brave, then try again.', true);
    } else {
      status('Could not turn on notifications: ' + msg, true);
    }
  }
}

async function disable() {
  const sub = await currentSub();
  if (sub) {
    await api('unsubscribe', { subscription: sub.toJSON() }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  await sput('enabled:' + NETWORK, false);
  updateButtons(null);
  status('Notifications are off.');
}

async function testNote() {
  const sub = await currentSub();
  if (!sub) return;
  try {
    const r = await api('test', { subscription: sub.toJSON() });
    status(r.ok ? 'Test notification sent.' : 'The push service answered ' + r.status + '.', !r.ok);
  } catch (e) { status('Test failed: ' + e.message, true); }
}

async function boot() {
  $('net').textContent = CFG.label;
  $('open-chat').href = CFG.chat;
  if (isIOS() && !standalone()) $('ios').hidden = false;
  detected = await detectChats(NETWORK);
  prefs = (await sget('prefs:' + NETWORK)) || null;

  // If local settings were lost but the browser push subscription still exists, restore choices from the service.
  const sub = await currentSub().catch(() => null);
  if (sub && !prefs) {
    try {
      const r = await api('restore', { subscription: sub.toJSON() });
      if (r.found && r.network === NETWORK) {
        prefs = { dm: r.dm !== false, groups: {} };
        for (const [addr, g] of Object.entries(r.groups || {})) prefs.groups[addr] = g.enabled === true;
        await savePrefs();
      }
    } catch {}
  }
  if (!prefs) prefs = defaults();
  render();
  $('dm').onchange = async () => { prefs.dm = $('dm').checked; await savePrefs(); await syncIfEnabled(); };
  $('enable').onclick = enable;
  $('disable').onclick = disable;
  $('test').onclick = testNote;
  updateButtons(sub);
  if (sub && detected.supported) await syncIfEnabled(); // re-sync joined/left groups and choices
  if (!detected.supported && detected.accounts.length === 0) {
    // cannot list databases
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async ev => {
      if (ev.data === 'resync') {
        detected = await detectChats(NETWORK);
        render();
        await syncIfEnabled();
      }
    });
  }
}
boot().catch(e => status(String(e.message || e), true));
