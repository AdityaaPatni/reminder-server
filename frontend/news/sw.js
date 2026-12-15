/* Service worker for Indore Daily — receives Web Push while the page is
   closed, swiped away or killed.

   Scoped to /news/ deliberately. The Live Scores app registers its own worker
   at the root, and a second registration with the same scope replaces the
   first: two apps on one origin, two workers, neither standing on the other.

   No fetch handler, so nothing is cached and the app stays a few tens of KB on
   the phone and never serves a stale page. The only things kept are two scratch
   values: who this install is, and how many unread alerts there are. */

const ICON = 'icon-192.png';
const CFG = 'news-cfg';
const UID_URL = '__news_uid';
const BADGE_URL = '__news_badge';

self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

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
const saveUid = uid => writeCfg(UID_URL, uid);
const readUid = () => readCfg(UID_URL);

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
/* Both apps sit on one origin, so matchAll() hands this worker the Live Scores
   windows as well. Everything posted from here is marked and addressed only to
   this app's own pages, or a scores tab would act on a news alert. */
const myWindows = async () => (await windows()).filter(c => c.url.includes('/news/'));

self.addEventListener('message', event => {
  const d = event.data || {};
  if (d.type === 'uid' && d.uid) event.waitUntil(saveUid(d.uid));
  if (d.type === 'seen') event.waitUntil(clearBadge());
});

self.addEventListener('push', event => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (_) {
    d = { title: 'Indore Daily', body: event.data ? event.data.text() : '' };
  }

  const options = {
    body: d.body || '',
    icon: ICON,
    badge: ICON,
    // The lead picture, where Android and desktop will show one. iOS ignores it.
    image: d.image || undefined,
    tag: d.tag || 'news',
    renotify: true,
    lang: 'en-IN',
    dir: 'auto',
    // The moment the story was published, not the moment the phone got it, so a
    // late delivery still files itself under the right time.
    timestamp: Number(d.ts) || Date.now(),
    vibrate: [120, 60, 120],
    data: {
      url: d.url || '/news/',
      id: d.id || null,
      section: d.section || null,
      kind: d.kind || 'news',
    },
  };

  event.waitUntil((async () => {
    try {
      await self.registration.showNotification(d.title || 'Indore Daily', options);
    } catch (_) {
      // An option this browser dislikes must never cost someone the alert.
      await self.registration.showNotification(d.title || 'Indore Daily', {
        body: options.body, icon: ICON, tag: options.tag, data: options.data,
      });
    }
    const open = await myWindows();
    if (!open.some(c => c.visibilityState === 'visible')) await bumpBadge();
    open.forEach(c => c.postMessage({ app: 'news', type: 'push', id: d.id, section: d.section }));
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || '/news/';
  event.waitUntil((async () => {
    await clearBadge();
    const open = await windows();
    for (const c of open) {
      if (c.url.includes('/news/') && 'focus' in c) {
        // Already running: jump straight to the story rather than reload the app.
        c.postMessage({ app: 'news', type: 'open', id: data.id, section: data.section });
        return c.focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
  })());
});

/* A push service can retire a subscription at any time. With a page open it can
   re-register; with the app killed there is nobody to ask, so do it here, or the
   next story would go nowhere and nothing would say so. */
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const open = await myWindows();
    open.forEach(c => c.postMessage({ app: 'news', type: 'resubscribe' }));
    if (open.length) return;

    const uid = await readUid();
    if (!uid) return;
    try {
      const { key } = await (await fetch('/vapid-public-key')).json();
      const sub = event.newSubscription || await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: b64ToU8(key),
      });
      await fetch('/news-api/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: uid, subscription: sub }),
      });
    } catch (_) { /* the next time the app opens, the page re-registers */ }
  })());
});
