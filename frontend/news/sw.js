/* Shows alerts while the app is closed, and opens the app with no signal.
   It shares an origin with SCORES, so it only ever touches its own cache. That
   app's worker clears every cache but its own when it updates, so the shell is
   put back on each load and who this phone is lives in IndexedDB. */
const SHELL = 'news-shell-v10';
const FILES = ['/news/', '/news/manifest.json', '/news/fonts/archivo-var.woff2', '/news/icon-192.png'];

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(SHELL);
  await Promise.all(FILES.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
  await self.skipWaiting();
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const n of await caches.keys()) if (n.startsWith('news-') && n !== SHELL) await caches.delete(n);
  await self.clients.claim();
})()));

/* The saved page at once, and a fresh copy for next time. */
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.pathname.startsWith('/news/') || u.pathname.startsWith('/news/api/') || u.pathname === '/news/sw.js') return;
  const key = e.request.mode === 'navigate' ? '/news/' : e.request;
  const fresh = fetch(e.request).then(async r => { if (r.ok) await (await caches.open(SHELL)).put(key, r.clone()); return r; });
  e.respondWith(caches.match(key).then(hit => hit || fresh));
  e.waitUntil(fresh.catch(() => {}));
});

const oneMore = () => new Promise(done => {
  const r = indexedDB.open('news', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => done(1);
  r.onsuccess = () => { const kv = r.result.transaction('kv', 'readwrite').objectStore('kv'), g = kv.get('unseen'); g.onerror = () => done(1); g.onsuccess = () => { const n = (g.result || 0) + 1; kv.put(n, 'unseen'); done(n); }; };
});

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch { /* an alert with nothing in it still has to show */ }
  e.waitUntil((async () => {
  await self.registration.showNotification(d.title || 'News', { body: d.body || '', tag: d.tag || 'news', icon: '/news/icon-192.png', badge: '/news/icon-192.png', timestamp: d.at || Date.now(), data: { url: d.url || '/news/' } });
  // The number on the icon is how many have come since the app was last opened.
  if (self.navigator && self.navigator.setAppBadge) await self.navigator.setAppBadge(await oneMore()).catch(() => {});
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const to = new URL(e.notification.data.url, location.origin).href;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).find(c => new URL(c.url).pathname.startsWith('/news/'));
    if (!open) return self.clients.openWindow(to);
    open.postMessage({ open: new URL(to).hash.slice(1) });
    await open.focus().catch(() => self.clients.openWindow(to));
  })());
});

const me = () => new Promise(done => {
  const r = indexedDB.open('news', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onerror = () => done(null);
  r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get('uid'); g.onsuccess = () => done(g.result || null); g.onerror = () => done(null); };
});

/* The push service sometimes retires a sign-up. Sign up again without the app. */
self.addEventListener('pushsubscriptionchange', e => e.waitUntil((async () => {
  const userId = await me();
  if (!userId) return;
  const { key } = await (await fetch('/vapid-public-key')).json();
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
  await fetch('/news/api/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, subscription }) });
})()));
