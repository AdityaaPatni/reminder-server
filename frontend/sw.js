/* Service worker: receives Web Push while the page is closed, swiped away or killed,
   and keeps a copy of the shell so the app opens with no signal. It also holds two
   scratch values: who this install is, and how many alerts are unread.

   The shell is served from the cache first and refreshed behind the back of the
   open page. Network-first cost every single open a wait on the network before
   anything was drawn -- and this app is hosted on a tier that sleeps, so that
   wait was routinely the whole four-second deadline followed by the cached copy
   that was there all along. Cache-first draws the app at once, every time, and
   the page fetches its own scores over the network a moment later, so nothing
   about the shell being one open behind is visible in the scores. */

const ICON = '/scores-192.png';
const CFG = 'sports-cfg';
const SHELL = 'sports-shell-v2';
const UID_URL = '/__uid';
const BADGE_URL = '/__badge';
const LOG_URL = '/__alerts';
const LOG_MAX = 50;          // a few days of a busy weekend, not a database

/* Enough to render the app with nothing but the radio off. Scores come from
   localStorage, which the page writes on every successful poll. */
const PRECACHE = ['/sports.html', '/sports-manifest.json', '/scores-180.png', '/scores-192.png'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const c = await caches.open(SHELL);
      // One miss (a 404, a flaky first load) must not fail the whole install,
      // so they are fetched one at a time rather than with addAll.
      await Promise.all(PRECACHE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    } catch (_) {}
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Drop shells from older builds. CFG holds the uid and badge count and is
    // never versioned, so it has to survive.
    const keep = new Set([CFG, SHELL]);
    for (const name of await caches.keys()) if (!keep.has(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});

/* ------------------------------------------------------------- serving ---- */

/** Scores, standings, subscriptions: always live, never cached. */
const isApi = url =>
  url.pathname.startsWith('/sports/') || url.pathname.startsWith('/__') ||
  url.pathname === '/health' || url.pathname === '/vapid-public-key' ||
  url.pathname === '/subscribe' || url.pathname === '/sync' ||
  url.pathname.startsWith('/reminder');

const isShell = url =>
  url.pathname === '/sports.html' || url.pathname === '/sports-manifest.json' ||
  /\.(png|ico|svg|css|woff2?)$/.test(url.pathname);

async function fromNetwork(request, ms) {
  // Without a deadline a phone with one bar hangs on a dead socket for a minute
  // while a perfectly good copy sits in the cache.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(request, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch and file away, for the open after this one. Never throws. */
async function refresh(request, ms) {
  try {
    const res = await fromNetwork(request, ms);
    if (res && res.ok) {
      const c = await caches.open(SHELL);
      await c.put(request, res.clone());
    }
    return res;
  } catch (_) { return null; }
}

/**
 * The shell, drawn from the cache the instant there is one.
 *
 * The refresh is handed to waitUntil rather than awaited, so the page is already
 * painting while the new copy comes down; iOS would otherwise be free to kill
 * the worker the moment it had answered, leaving the cache to go stale for good.
 *
 * With nothing cached -- the very first open, or a fresh install -- the network
 * is the only answer there is, so it gets a deadline long enough for a sleeping
 * free-tier instance to wake up rather than the short one that only makes sense
 * when there is something to fall back to.
 */
function shellFirst(event, request) {
  return (async () => {
    const hit = await caches.match(request, { ignoreSearch: true });
    if (hit) {
      event.waitUntil(refresh(request, 15000));
      return hit;
    }
    const res = await refresh(request, 60000);
    if (res) return res;
    // A deep link opened cold with no signal still lands on the app.
    const page = await caches.match('/sports.html');
    if (page && request.mode === 'navigate') return page;
    throw new Error('offline and not cached');
  })();
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch (_) { return; }
  if (url.origin !== self.location.origin) return;
  if (isApi(url) || url.pathname === '/sw.js') return;
  if (request.mode === 'navigate' || isShell(url)) event.respondWith(shellFirst(event, request));
});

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

/* The number on the Home Screen icon. iOS 16.4 and up honour this for an
   installed web app, and it is the only thing the app can show while it is
   shut.

   It counts the matches you follow that are being played right now — not
   alerts you have not read. So it appears when something kicks off and goes
   when the last match ends, whether or not you ever opened the app, and
   opening the app does not clear it: the matches are still on. */
async function setBadge(n) {
  const count = Math.max(0, Number(n) || 0);
  await writeCfg(BADGE_URL, count);
  try {
    if (count > 0) { if (self.navigator.setAppBadge) await self.navigator.setAppBadge(count); }
    else if (self.navigator.clearAppBadge) await self.navigator.clearAppBadge();
  } catch (_) { /* a browser without the Badging API loses nothing else */ }
  return count;
}
/* The page sets the badge itself while it is open, so all that is left here is
   the count the worker keeps. Asking the platform a second time is not merely
   wasted — a browser that exposes the Badging API to a worker without wiring
   it up kills the renderer over it, and a try/catch cannot help, because the
   failure is below JavaScript. */
const rememberBadge = n => writeCfg(BADGE_URL, Math.max(0, Number(n) || 0));

/* ----------------------------------------------------------- the log ---- */

/* A banner you miss is gone: iOS clears Notification Centre on its own
   schedule and the app had no record of what it had said. Every alert this
   worker shows is written down here, where the page can read it back — the
   page shares this cache, so no message passing is needed to display it. */
async function readLog() {
  try { return JSON.parse(await readCfg(LOG_URL) || '[]'); } catch (_) { return []; }
}
async function recordAlert(entry) {
  const log = await readLog();
  log.unshift(entry);
  await writeCfg(LOG_URL, JSON.stringify(log.slice(0, LOG_MAX)));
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
  if (d.type === 'badge') event.waitUntil(rememberBadge(d.live));
  if (d.type === 'clearLog') event.waitUntil(writeCfg(LOG_URL, '[]'));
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
    // Written down first, and on its own: whether the banner can be drawn is a
    // separate question from whether this happened, and a browser that refuses
    // the banner is exactly when having the record matters.
    await recordAlert({
      at: options.timestamp, title, body: options.body,
      icon: d.icon || '', id: d.id || null, league: d.league || null,
      tab: d.tab || null, kind: d.kind || 'generic',
    });
    try {
      await self.registration.showNotification(title, options);
    } catch (_) {
      // An option this browser dislikes must never cost someone the alert.
      try {
        await self.registration.showNotification(title, {
          body: options.body, icon: ICON, tag: options.tag, data: options.data,
        });
      } catch (_) { /* no banner, but the log and the badge still stand */ }
    }
    const open = await windows();
    // A page that is open sets the badge from the board it just drew, which is
    // better evidence than a push, so the worker only does it when none is.
    if (typeof d.live === 'number') {
      if (open.some(c => c.visibilityState === 'visible')) await rememberBadge(d.live);
      else await setBadge(d.live);
    }
    // An open page should not have to wait for its next poll to catch up.
    open.forEach(c => c.postMessage({ type: 'push', id: d.id, league: d.league, kind: d.kind }));
  })());
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || '/sports.html';
  event.waitUntil((async () => {
    // The badge is not an unread count, so opening a notification does not
    // earn its removal: the matches are still being played. The page will set
    // it from the board as soon as it has one.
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
