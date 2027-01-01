// Orbit Chat Notify service worker.
importScripts('./detect.js', './store.js');
const NETWORK = new URL(self.registration.scope).pathname.includes('/testnet/') ? 'testnet' : 'mainnet';
const API = 'https://orbit-chat-notify.pages.dev/api/';

self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  const title = data.title || 'Orbit Chat';
  const body = data.body || 'New message';
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body,
      icon: '../icon-192.png',
      badge: '../icon-192.png',
      tag: data.tag || 'orbit-chat',
      data: { url: data.url || '../' },
    });
    await resync().catch(() => {});
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '../', self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.startsWith(url) && 'focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  })());
});

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil(resync().catch(() => {}));
});

async function resync() {
  const sub = await self.registration.pushManager.getSubscription();
  if (!sub) return;
  const found = await detectChats(NETWORK);
  if (!found.accounts.length) {
    await fetch(API + 'unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
    return;
  }
  const prefs = (await sget('prefs:' + NETWORK)) || { dm: true, groups: {} };
  const groups = new Map();
  for (const a of found.accounts) for (const g of a.groups) if (!groups.has(g.addr)) groups.set(g.addr, g);
  const body = {
    network: NETWORK,
    subscription: sub.toJSON(),
    deviceId: await deviceId(),
    accounts: found.accounts.map(a => a.addr),
    dm: prefs.dm !== false,
    groups: [...groups.values()].map(g => {
      const v = prefs.groups?.[g.addr];
      return { addr: g.addr, name: g.name, isPublic: g.isPublic, enabled: typeof v === 'boolean' ? v : !g.isPublic };
    }),
  };
  await fetch(API + 'sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
