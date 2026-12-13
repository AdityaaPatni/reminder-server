/* Service worker: receives Web Push while the page is closed, swiped away or killed.
   It holds no fetch handler on purpose — nothing is cached, so the app stays a few
   tens of KB on the phone and never serves a stale page. */

const ICON = '/icon-192.png';
const CFG = 'sports-cfg';
const UID_URL = '/__uid';

self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

/* The page tells us who it is, so this worker can re-register a dropped
   subscription on its own, with no page open to ask. */
async function saveUid(uid) {
  const c = await caches.open(CFG);
  await c.put(UID_URL, new Response(String(uid)));
}
async function readUid() {
  try {
    const c = await caches.open(CFG);
    const r = await c.match(UID_URL);
    return r ? (await r.text()) : null;
  } catch (_) { return null; }
}
function b64ToU8(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type === 'uid' && d.uid) event.waitUntil(saveUid(d.uid));
});

self.addEventListener('push', event => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (_) {
    d = { title: 'Update', body: event.data ? event.data.text() : '' };
  }

  const title = d.title || 'Live update';
  const options = {
    body: d.body || '',
    icon: d.icon || ICON,
    badge: d.badge || ICON,
    tag: d.tag || 'update',
    renotify: true,                       // buzz again even when the tag is reused
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
    data: { url: d.url || '/sports.html', id: d.id || null, kind: d.kind || 'generic' },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/sports.html';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if (c.url.includes(url.split('?')[0]) && 'focus' in c) return c.focus();
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  })());
});

/* A push service can retire a subscription at any time. With a page open it can
   re-register; with the app killed there is nobody to ask, so do it here, or the
   next goal would go nowhere and nothing would say so. */
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    all.forEach(c => c.postMessage({ type: 'resubscribe' }));
    if (all.length) return;

    const uid = await readUid();
    if (!uid) return;
    try {
      const { key } = await (await fetch('/vapid-public-key')).json();
      const sub = event.newSubscription || await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64ToU8(key),
      });
      await fetch('/sports/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: uid, subscription: sub }),
      });
    } catch (_) { /* the next time the app opens, the page re-registers */ }
  })());
});
