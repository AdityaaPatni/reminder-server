/* Service worker: receives Web Push while the page is closed, swiped away or killed.
   It holds no fetch handler on purpose — nothing is cached, so the app stays a few
   tens of KB on the phone and never serves a stale page. The one thing it does keep
   is two scratch values: who this install is, and how many alerts are unread. */

const ICON = '/scores-192.png';
const CFG = 'sports-cfg';
const UID_URL = '/__uid';
const BADGE_URL = '/__badge';

self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

/* ------------------------------------------------------------ scratch ---- */

async function readCfg(url) {
  try {
    const c = await caches.open(CFG);
    const r = await c.match(url);
    return r ? await r.text() : null;
  } catch (_) { return null; }
}
async function writeCfg(url, value) {
  try {
    const c = await caches.open(CFG);
    await c.put(url, new Response(String(value)));
  } catch (_) { /* a private-mode cache failure is not worth a dropped alert */ }
}

/* The page tells us who it is, so this worker can re-register a dropped
   subscription on its own, with no page open to ask. */
const saveUid = uid => writeCfg(UID_URL, uid);
const readUid = () => readCfg(UID_URL);

/* The red number on the Home Screen icon. iOS 16.4 and up honour this for an
   installed web app, and it is the only thing the app can show while it is shut. */
async function bumpBadge() {
  const n = Number(await readCfg(BADGE_URL) || 0) + 1;
  await writeCfg(BADGE_URL, n);
  try { if (self.navigator.setAppBadge) await self.navigator.setAppBadge(n); } catch (_) {}
  return n;
}
async function clearBadge() {
  await writeCfg(BADGE_URL, 0);
  try { if (self.navigator.clearAppBadge) await self.navigator.clearAppBadge(); } catch (_) {}
}

function b64ToU8(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type === 'uid' && d.uid) event.waitUntil(saveUid(d.uid));
  if (d.type === 'seen') event.waitUntil(clearBadge());
});

/* --------------------------------------------------------------- push ---- */

self.addEventListener('push', event => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (_) {
    d = { title: 'Update', body: event.data ? event.data.text() : '' };
  }

  const title = d.title || 'Live update';
  const quiet = d.quiet === true;
  const options = {
    body: d.body || '',
    icon: d.icon || ICON,
    badge: d.badge || ICON,
    tag: d.tag || 'update',
    // Reusing a tag replaces the match's old banner; renotify buzzes anyway.
    // The spec forbids renotify together with silent, and throws if you try,
    // so a quiet alert simply updates in place.
    renotify: !quiet,
    silent: quiet,
    // The moment the server saw it, not the moment the phone got it, so a late
    // delivery still files itself under the right time in Notification Centre.
    timestamp: Number(d.ts) || Date.now(),
    vibrate: quiet ? undefined : [120, 60, 120],
    data: {
      url: d.url || '/sports.html',
      id: d.id || null,
      league: d.league || null,
      tab: d.tab || null,
      kind: d.kind || 'generic',
    },
  };

  event.waitUntil((async () => {
    try {
      await self.registration.showNotification(title, options);
    } catch (_) {
      // An option this browser dislikes must never cost someone the alert.
      await self.registration.showNotification(title, {
        body: options.body, icon: ICON, tag: options.tag, data: options.data,
      });
    }
    const open = await windows();
    // A badge for an app you are already looking at is just noise.
    if (!open.some(c => c.visibilityState === 'visible')) await bumpBadge();
    // An open page should not have to wait for its next poll to catch up.
    open.forEach(c => c.postMessage({ type: 'push', id: d.id, league: d.league, kind: d.kind }));
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || '/sports.html';
  event.waitUntil((async () => {
    await clearBadge();
    const open = await windows();
    for (const c of open) {
      if (c.url.includes('/sports.html') && 'focus' in c) {
        // Already running: jump straight to the match rather than reload the app.
        c.postMessage({ type: 'open', id: data.id, league: data.league, tab: data.tab });
        return c.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  })());
});

/* A push service can retire a subscription at any time. With a page open it can
   re-register; with the app killed there is nobody to ask, so do it here, or the
   next goal would go nowhere and nothing would say so. */
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const open = await windows();
    open.forEach(c => c.postMessage({ type: 'resubscribe' }));
    if (open.length) return;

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
