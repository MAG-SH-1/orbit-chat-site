const SHELL_CACHE = "orbit-chat-shell-v1";
const SHELL = [
  "./",
  "./config.js",
  "./loader.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./apple-touch-icon.png"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL.map(p => new Request(new URL(p, self.registration.scope), { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(k => k.startsWith("orbit-chat-shell-") && k !== SHELL_CACHE)
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Network first: each start gets the current loader, which then checks the ledger.
// The loader itself stores and reads the last verified app bundle.
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const scope = new URL(self.registration.scope);
  const url = new URL(req.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  let key = url.origin + url.pathname;
  if (req.mode === "navigate") {
    if (url.pathname !== scope.pathname && url.pathname !== scope.pathname + "index.html") return;
    key = scope.href;
  } else if (!SHELL.some(p => new URL(p, scope).href === key)) {
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const response = await fetch(req, { cache: "no-cache", signal: ctl.signal });
      if (response.ok && response.type === "basic") {
        await cache.put(key, response.clone());
        return response;
      }
      const cached = await cache.match(key);
      return cached || response;
    } catch (e) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw e;
    } finally {
      clearTimeout(timer);
    }
  })());
});
