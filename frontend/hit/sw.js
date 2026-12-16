/* Keeps the game playable with no signal. The face itself lives in
   localStorage, not here, so an offline launch still knows whose face it is. */
const SHELL = 'hit-shell-v1';
const FILES = ['./index.html', './game.js', './manifest.json', './icon-192.png', './icon-180.png', './aditya.jpg'];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    try {
      const c = await caches.open(SHELL);
      await Promise.all(FILES.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    } catch (_) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('hit-shell-') && k !== SHELL).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

/* Network first, so a new version of the game is picked up as soon as there is
   signal, and the cache is only ever a fallback. */
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !url.pathname.includes('/hit/')) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res && res.ok) { const c = await caches.open(SHELL); c.put(e.request, res.clone()); }
      return res;
    } catch (_) {
      const hit = await caches.match(e.request);
      return hit || caches.match('./index.html');
    }
  })());
});
