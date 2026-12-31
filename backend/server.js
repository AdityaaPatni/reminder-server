const express = require('express');
const cors = require('cors');
const webpush = require('web-push');
const cron = require('node-cron');
const { createSportsService } = require('./sports');
const { createNewsService } = require('./news');
const epaper = require('./epaper');
const remote = require('./remoteStore');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../frontend')));

/**
 * VAPID keys.
 *
 * A push subscription is bound to the public key it was made with, so the pair
 * has to be the same on every boot. Anything else and every phone silently
 * stops receiving until it next opens the app.
 *
 * In order of preference:
 *   1. VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY, set by hand.
 *   2. VAPID_SEED, one value Render generates once and keeps across deploys
 *      (see render.yaml). The pair is derived from it, so it is stable without
 *      anyone copying keys into a dashboard.
 *   3. backend/.vapid on disk, which the free tier wipes on redeploy.
 *   4. A fresh pair, printed so it can be pinned as 1.
 */
const crypto = require('crypto');
const b64u = b => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function vapidFromSeed(seed) {
  // SHA-256 of the seed is the private scalar; its curve point is the public
  // key. A digest outside the curve order is vanishingly unlikely, so rehash
  // with a counter rather than fail.
  for (let i = 0; i < 100; i++) {
    const d = crypto.createHash('sha256').update('vapid:' + seed + (i ? ':' + i : '')).digest();
    try {
      const ecdh = crypto.createECDH('prime256v1');
      ecdh.setPrivateKey(d);
      return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(d) };
    } catch { /* out of range, try the next counter */ }
  }
  return null;
}

const KEYS_PATH = path.join(__dirname, '.vapid');
let vapid, vapidSource;
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  vapid = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  vapidSource = 'env';
} else if (process.env.VAPID_SEED && vapidFromSeed(process.env.VAPID_SEED)) {
  vapid = vapidFromSeed(process.env.VAPID_SEED);
  vapidSource = 'seed';
} else if (fs.existsSync(KEYS_PATH)) {
  vapid = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf8'));
  vapidSource = 'disk';
} else {
  vapid = webpush.generateVAPIDKeys();
  vapidSource = 'generated';
  try { fs.writeFileSync(KEYS_PATH, JSON.stringify(vapid)); } catch {}
  console.log('\n=== NO VAPID_SEED OR KEY PAIR SET: THIS PAIR DIES ON THE NEXT REDEPLOY ===');
  console.log('VAPID_PUBLIC_KEY  =', vapid.publicKey);
  console.log('VAPID_PRIVATE_KEY =', vapid.privateKey);
  console.log('Set those two, or a single VAPID_SEED, in the Render dashboard.');
  console.log('========================================================================\n');
}
console.log('VAPID keys from:', vapidSource);
// A malformed pair pasted into the dashboard would otherwise throw here and
// crash-loop the service, taking the scores down with the notifications. Say
// so loudly and carry on with a derived or generated pair instead.
try {
  webpush.setVapidDetails('mailto:adityapatni.patni@gmail.com', vapid.publicKey, vapid.privateKey);
} catch (e) {
  console.error('VAPID keys from ' + vapidSource + ' are not usable:', e.message);
  const fallback = (process.env.VAPID_SEED && vapidFromSeed(process.env.VAPID_SEED)) || webpush.generateVAPIDKeys();
  vapid = fallback;
  vapidSource = process.env.VAPID_SEED ? 'seed (after bad keys)' : 'generated (after bad keys)';
  webpush.setVapidDetails('mailto:adityapatni.patni@gmail.com', vapid.publicKey, vapid.privateKey);
  console.error('Falling back to:', vapidSource, '— fix VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY or remove them.');
}

// Persistent storage
const DATA_PATH = path.join(__dirname, '.data');
let store = { subs: {}, reminders: [], sportsSubs: {}, sportsSnap: {}, newsSubs: {} };
if (fs.existsSync(DATA_PATH)) {
  try { store = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')); } catch {}
}
function persist() {
  // Off-box first: it decides whether anything durable actually changed, and
  // stamps the store when it did, so the file written below carries it too.
  remote.schedule(store);
  try { fs.writeFileSync(DATA_PATH, JSON.stringify(store)); } catch {}
}

const REPEAT_INTERVAL = 2 * 60 * 1000; // re-push every 2 minutes until acknowledged
const MAX_REPEAT_HOURS = 1;             // stop after 1 hour regardless

app.get('/health', (_, res) => res.json({
  ok: true,
  reminders: store.reminders.length,
  sportsSubscribers: Object.keys(store.sportsSubs || {}).length,
  newsSubscribers: Object.keys(store.newsSubs || {}).length,
  store: remote.describe(),
  liveMatches: sports.status().live,
  // Silence looks the same whether nothing is happening or nothing works, so
  // say when ESPN was last answered and when an alert last got through.
  sports: sports.status(),
  news: news.status(),
  // 'env' or 'seed' survive a redeploy; 'disk' and 'generated' do not, and
  // every phone has to reopen the app once to re-subscribe.
  vapidKeys: vapidSource,
  // Running out ends the process with status 134, days after the cause. These
  // three say whether it is on its way there.
  memory: {
    heapMb: Math.round(process.memoryUsage().heapUsed / 1048576),
    limitMb: Math.round(require('v8').getHeapStatistics().heap_size_limit / 1048576),
    upHours: Math.round(process.uptime() / 360) / 10,
  },
}));
app.get('/vapid-public-key', (_, res) => res.json({ key: vapid.publicKey }));

app.post('/subscribe', (req, res) => {
  const { userId, subscription } = req.body;
  if (!userId || !subscription) return res.status(400).json({ error: 'missing fields' });
  store.subs[userId] = subscription;
  persist();
  res.json({ ok: true });
});

app.post('/sync', (req, res) => {
  const { userId, reminders } = req.body;
  if (!userId) return res.status(400).json({ error: 'missing userId' });
  store.reminders = store.reminders.filter(r => r.userId !== userId);
  if (Array.isArray(reminders)) {
    reminders.forEach(r => store.reminders.push({ ...r, userId, acknowledged: false, lastFired: null }));
  }
  persist();
  res.json({ ok: true, queued: reminders?.length ?? 0 });
});

app.delete('/reminder/:id', (req, res) => {
  store.reminders = store.reminders.filter(r => r.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// Dismiss — stop repeating this reminder
app.post('/acknowledge', (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: 'missing id' });
  const r = store.reminders.find(r => r.id === id);
  if (r) { r.acknowledged = true; persist(); }
  res.json({ ok: true });
});

app.post('/snooze', (req, res) => {
  const { id, minutes = 5 } = req.body;
  if (!id) return res.status(400).json({ error: 'missing id' });
  const r = store.reminders.find(r => r.id === id);
  if (!r) return res.status(404).json({ error: 'not found' });
  r.date = new Date(Date.now() + minutes * 60 * 1000).toISOString();
  r.fired = false;
  r.acknowledged = false;
  r.lastFired = null;
  persist();
  res.json({ ok: true, newDate: r.date });
});

// Cron: every minute — fire due reminders and re-fire unacknowledged ones
cron.schedule('* * * * *', async () => {
  const now = Date.now();
  let dirty = false;
  for (const r of store.reminders) {
    if (r.acknowledged) continue;
    const dueTime = new Date(r.date).getTime();
    if (dueTime > now) continue;
    // Stop repeating after MAX_REPEAT_HOURS
    if (now - dueTime > MAX_REPEAT_HOURS * 60 * 60 * 1000) {
      r.acknowledged = true; dirty = true; continue;
    }
    // Skip if fired recently (within repeat interval)
    if (r.lastFired && now - r.lastFired < REPEAT_INTERVAL) continue;

    const sub = store.subs[r.userId];
    if (!sub) { r.acknowledged = true; dirty = true; continue; }
    try {
      const isRepeat = !!r.lastFired;
      await webpush.sendNotification(sub, JSON.stringify({
        title: isRepeat ? '⏰ ' + r.title : r.title,
        body: isRepeat ? 'Still waiting — tap to dismiss.' : (r.notes || 'Time for your reminder!'),
        id: r.id,
        wa: r.wa,
        phone: r.phone,
      }));
      r.lastFired = now;
      r.fired = true;
      dirty = true;
      console.log(`[${new Date().toLocaleTimeString()}] ${isRepeat ? 'Repeat' : 'Fired'}: ${r.title}`);
    } catch (e) {
      console.error('Push error:', e.statusCode, r.id);
      if (e.statusCode === 410 || e.statusCode === 404) {
        delete store.subs[r.userId];
        r.acknowledged = true;
        dirty = true;
      }
    }
  }
  if (dirty) {
    store.reminders = store.reminders.filter(
      r => !r.acknowledged || now - new Date(r.date).getTime() < 86400000
    );
    persist();
  }
});

// Live sports updates (ESPN polling -> Web Push)
const sports = createSportsService({
  store,
  persist,
  livePollSeconds: Number(process.env.SPORTS_LIVE_POLL_SECONDS || 20),
  idlePollSeconds: Number(process.env.SPORTS_IDLE_POLL_SECONDS || 180),
  keenPollSeconds: Number(process.env.SPORTS_KEEN_POLL_SECONDS || 8),
});
sports.register(app);

// Indore Daily: an English edition built from public feeds (served at /news/)
const news = createNewsService({
  store,
  persist,
  pollSeconds: Number(process.env.NEWS_POLL_SECONDS || 300),
});
news.register(app);
// Covers of today's printed Indore editions, which open in Bhaskar's own app.
epaper.register(app);

const PORT = process.env.PORT || 3000;

// Nothing is served until the off-box store has been read back, because a phone
// that reopens the app in that window would be written over a store we had not
// loaded yet. It is one request, it is bounded by its own timeout, and when it
// is not configured it returns immediately.
(async () => {
  if (remote.configured()) {
    const blob = await remote.load();
    console.log('Remote store:', remote.restoreInto(store, blob),
      '-', Object.keys(store.sportsSubs || {}).length, 'sports subscriber(s)');
  } else {
    console.log('Remote store: off (set UPSTASH_REDIS_REST_URL and ' +
      'UPSTASH_REDIS_REST_TOKEN to keep subscriptions across a redeploy)');
  }

  app.listen(PORT, () => {
    console.log(`Reminder + live sports push server on port ${PORT}`);
    sports.start();
    news.start();
    const selfUrl = process.env.RENDER_EXTERNAL_URL;
    if (selfUrl) {
      setInterval(() => fetch(selfUrl + '/health').catch(() => {}), 10 * 60 * 1000);
      console.log('Self-ping enabled:', selfUrl);
    }
  });
})();

// Render sends SIGTERM before it replaces the instance, which is exactly the
// moment a few seconds of settling would otherwise be thrown away.
let goingDown = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (goingDown) return;
    goingDown = true;
    if (remote.configured()) {
      try { console.log('Shutting down, flushing store:', await remote.flush(store)); }
      catch (e) { console.error('Flush on shutdown failed:', e.message); }
    }
    process.exit(0);
  });
}
