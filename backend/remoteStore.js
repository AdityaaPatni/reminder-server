'use strict';

/**
 * Render's free tier hands the service a fresh disk on every deploy, so
 * `backend/.data` — and with it every phone's push subscription — is gone the
 * moment anything ships. The subscriptions themselves stay valid and the VAPID
 * keys come from a seed, so nothing is actually broken: the server has simply
 * forgotten where to send. Until the app is opened again it is silent, which is
 * the one failure you cannot see from the phone.
 *
 * So the half of the store that matters is kept off the box as well.
 *
 * Upstash's Redis REST API is what this talks to: two plain fetches (GET and
 * SET), no dependency to install, no connection pool to keep warm on a service
 * that sleeps, and a free tier that does not expire after a month the way a
 * hosted Postgres does. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN
 * in the dashboard and this switches itself on; leave them unset and the server
 * behaves exactly as it did before, file only.
 *
 * Only the durable keys go up. The poll baselines (`sportsSnap`,
 * `sportsDetail`) are deliberately left behind: they are rebuilt on the first
 * cycle after a restart, and re-uploading them every 20 seconds would spend the
 * whole free quota keeping a scratchpad warm.
 */

// sportsLabels is what competitions outside the built-in list are called.
// Losing it is not losing data, but it is losing every name until each one
// happens to have a match again, which on a quiet week is a long time.
//
// sportsDiag is the fault list and sportsWatch is who has been told about an
// outage. Both are written sparingly by sports.js: whatever is named here is
// uploaded each time it changes, so neither may change on every poll.
const DURABLE = ['subs', 'reminders', 'sportsSubs', 'sportsCalendars', 'sportsLabels',
  'sportsDiag', 'sportsWatch', 'briefSubs'];

const URL_ENV = (process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';
const KEY = process.env.REMOTE_STORE_KEY || 'reminder-server:store';

const QUIET_MS = 3000;          // settle after a burst of changes
const MAX_WAIT_MS = 30000;      // but never sit on a change longer than this
const TIMEOUT_MS = 8000;

const configured = () => !!(URL_ENV && TOKEN);

const RETRY_MS = [15000, 30000, 60000, 120000, 300000];

let lastSent = null;            // the JSON we last got acknowledged
let timer = null, firstQueuedAt = 0, inFlight = null;
let retryTimer = null, retryStep = 0;
let needsLoad = false;     // the boot read failed, so what is up there is unknown
const state = { writes: 0, lastOk: null, lastError: null, lastAt: null, restored: null };

function slice(store) {
  const out = { savedAt: Number(store.savedAt) || Date.now() };
  for (const k of DURABLE) if (store[k] !== undefined) out[k] = store[k];
  return out;
}

/** Everything but savedAt, so a re-save of identical data is recognised. */
const fingerprint = blob => JSON.stringify(DURABLE.map(k => blob[k]));

async function command(path, init) {
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(URL_ENV + path, {
      ...init,
      signal: ctl.signal,
      headers: { Authorization: 'Bearer ' + TOKEN, ...(init || {}).headers },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timeout); }
}

/**
 * Read the durable half back. Returns null when there is nothing there, the
 * store is not configured, or it could not be reached — the caller carries on
 * with whatever the local file had, which is the right answer in all three
 * cases.
 */
async function load() {
  if (!configured()) return null;
  try {
    const body = await command('/get/' + encodeURIComponent(KEY), { method: 'GET' });
    const raw = body && body.result;
    if (!raw) { state.restored = 'empty'; return null; }
    const blob = JSON.parse(raw);
    // Something up there that is no longer kept, such as the sign-ups of an app
    // since removed, is a difference: the first save writes it away.
    const known = Object.keys(blob).every(k => k === 'savedAt' || DURABLE.includes(k));
    lastSent = known ? fingerprint(blob) : null;
    state.restored = 'ok';
    return blob;
  } catch (e) {
    state.restored = 'failed: ' + e.message;
    state.lastError = e.message;
    // What is up there is now unknown, so nothing may be written over it until
    // it has been read: see mergeMissing().
    needsLoad = true;
    return null;
  }
}

/**
 * A boot read that failed leaves this process not knowing what the store holds.
 * Writing then would replace it with whatever this instance happens to have,
 * which on a shared store is how you lose someone else's subscription. So the
 * read is retried first, and anything up there that this instance does not have
 * is folded in. Local always wins a conflict: it is the copy a phone has been
 * talking to.
 */
async function mergeMissing(store) {
  const body = await command('/get/' + encodeURIComponent(KEY), { method: 'GET' });
  const raw = body && body.result;
  needsLoad = false;
  state.restored = raw ? 'ok (late)' : 'empty (late)';
  if (!raw) return;
  const blob = JSON.parse(raw);
  for (const k of ['subs', 'sportsSubs', 'briefSubs']) {
    for (const [id, v] of Object.entries(blob[k] || {})) {
      store[k] = store[k] || {};
      if (store[k][id] === undefined) store[k][id] = v;
    }
  }
  const have = new Set((store.reminders || []).map(r => r && r.id));
  for (const r of blob.reminders || []) if (r && !have.has(r.id)) (store.reminders = store.reminders || []).push(r);
}

async function write(store) {
  if (needsLoad) await mergeMissing(store);
  const blob = slice(store);
  const print = fingerprint(blob);
  if (print === lastSent) return 'unchanged';
  await command('/set/' + encodeURIComponent(KEY), {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(blob),
  });
  lastSent = print;
  state.writes += 1;
  state.lastOk = new Date().toISOString();
  state.lastAt = state.lastOk;
  return 'written';
}

/**
 * Write now, waiting for any write already in flight. Used on shutdown, and by
 * the settle timer.
 *
 * A failure is retried on a backoff rather than left for whenever the next
 * change happens to come along: the whole point of this is the subscription
 * that was saved minutes before a deploy, and a store that was briefly
 * unreachable must not be the reason it is lost. `lastSent` is only moved on
 * success, so a retry sends the state as it is then, not a stale copy.
 */
async function flush(store, { retrying = false } = {}) {
  if (!configured()) return 'off';
  if (timer) { clearTimeout(timer); timer = null; firstQueuedAt = 0; }
  if (retryTimer && !retrying) { clearTimeout(retryTimer); retryTimer = null; }
  if (inFlight) await inFlight.catch(() => {});
  inFlight = write(store);
  try {
    const r = await inFlight;
    retryStep = 0;
    return r;
  } catch (e) {
    state.lastError = e.message;
    state.lastAt = new Date().toISOString();
    scheduleRetry(store);
    return 'failed';
  } finally { inFlight = null; }
}

function scheduleRetry(store) {
  if (retryTimer) clearTimeout(retryTimer);
  const wait = RETRY_MS[Math.min(retryStep, RETRY_MS.length - 1)];
  retryStep += 1;
  state.retryIn = Math.round(wait / 1000) + 's';
  retryTimer = setTimeout(() => {
    retryTimer = null;
    delete state.retryIn;
    flush(store, { retrying: true });
  }, wait);
  if (retryTimer.unref) retryTimer.unref();
}

/**
 * Called on every persist(). Settles for a few seconds so that changing four
 * switches in a row is one upload, and does nothing at all when the durable
 * half has not actually changed — which is most calls, because the poller
 * persists its baselines every cycle.
 */
function schedule(store) {
  if (!configured()) return;
  if (fingerprint(slice(store)) === lastSent) return;
  // Stamp only on a real change, so the timestamp means "when a subscription or
  // a preference last moved" and can settle which copy is newer on the next
  // boot. A poll baseline rewritten every 20 seconds must not bump it.
  const now = Date.now();
  store.savedAt = now;
  if (!firstQueuedAt) firstQueuedAt = now;
  if (timer) clearTimeout(timer);
  const wait = Math.min(QUIET_MS, Math.max(0, firstQueuedAt + MAX_WAIT_MS - now));
  timer = setTimeout(() => {
    timer = null; firstQueuedAt = 0;
    flush(store);
  }, wait);
  if (timer.unref) timer.unref();
}

/**
 * Merge what came back into the live store object. It has to be merged in
 * place: the sports service was handed the same object and holds that
 * reference. Local wins only if the file on disk is somehow newer, which
 * happens after a plain restart that kept the disk.
 */
function restoreInto(store, blob) {
  if (!blob) return 'local';
  const localAt = Number(store.savedAt || 0);
  if (localAt && localAt > Number(blob.savedAt || 0)) return 'local is newer';
  for (const k of DURABLE) if (blob[k] !== undefined) store[k] = blob[k];
  store.savedAt = blob.savedAt;
  return 'restored';
}

const describe = () => (configured()
  ? { kind: 'upstash', key: KEY, restored: state.restored, writes: state.writes,
      lastOk: state.lastOk, lastError: state.lastError,
      ...(state.retryIn ? { retryIn: state.retryIn } : {}) }
  : { kind: 'off' });

module.exports = { configured, load, restoreInto, schedule, flush, describe, DURABLE };
