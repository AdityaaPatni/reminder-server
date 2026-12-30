'use strict';

/* ------------------------------------------------------------ diagnostics
 *
 * The app's own account of what is going wrong: a short list of distinct
 * problems, each with a first-seen, a last-seen and a count, rather than a
 * log. Twelve hundred identical failures are one problem that has happened
 * twelve hundred times.
 *
 * No third-party service, no account, no key.
 */

/** The most distinct problems kept. Beyond this the stalest is dropped. */
const MAX_KINDS = 80;

/* Anyone can post to the client-error route, so what arrives there gets a
   small share of the list and can only ever push out its own kind. */
const AREA_MAX = { client: 20 };

/** A problem nobody has seen for this long is over, whatever became of it. */
const EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;

/** How much of any one string is worth keeping. */
const CAP = 400;

const clip = (v, n = CAP) => {
  const s = typeof v === 'string' ? v : v === undefined ? '' : String(v);
  return s.length > n ? s.slice(0, n - 1) + '\u2026' : s;
};

/**
 * @param {object} opts
 * @param {() => number} [opts.now]   clock, injectable for tests
 * @param {number} [opts.max]         most distinct problems to keep
 */
function createDiag({ now = Date.now, max = MAX_KINDS } = {}) {
  /** @type {Map<string, object>} keyed by area + subject, so repeats merge */
  const seen = new Map();
  let dropped = 0;

  const idOf = (area, subject) => area + '\u0000' + (subject || '');

  /**
   * Record that something went wrong.
   *
   * The same area and subject coming back is the same problem happening
   * again: its count goes up and its last-seen moves, and the newest detail
   * replaces the old one, because when a fault changes shape the current
   * shape is the one worth having.
   */
  function note(area, subject, detail, extra) {
    const id = idOf(area, subject);
    const at = now();
    const had = seen.get(id);
    if (had) {
      had.count += 1;
      had.last = at;
      had.detail = clip(detail);
      if (extra !== undefined) had.extra = clip(extra, 120);
      return had;
    }
    // Full: drop whichever has gone quietest, within its own area if that
    // area is the one that is full.
    const mine = [...seen].filter(([, v]) => v.area === area);
    const crowd = AREA_MAX[area] && mine.length >= AREA_MAX[area] ? mine
      : seen.size >= max ? [...seen] : [];
    if (crowd.length) {
      const oldest = crowd.reduce((a, b) => (b[1].last < a[1].last ? b : a));
      seen.delete(oldest[0]); dropped += 1;
    }
    const rec = {
      area: clip(area, 40), subject: clip(subject, 120),
      detail: clip(detail), count: 1, first: at, last: at,
    };
    if (extra !== undefined) rec.extra = clip(extra, 120);
    seen.set(id, rec);
    return rec;
  }

  /**
   * Say that something is working again.
   *
   * The record goes, rather than being marked better. A problem that has
   * stopped is not news, and a list that keeps everything that ever went
   * wrong is a list nobody can read at a glance.
   */
  function clear(area, subject) {
    return seen.delete(idOf(area, subject));
  }

  /** Is this going wrong right now, and for how long? */
  function standing(area, subject) {
    const rec = seen.get(idOf(area, subject));
    return rec ? { ...rec, forMs: now() - rec.first } : null;
  }

  /** Everything, most recently seen first. */
  function list() {
    for (const [k, v] of seen) if (now() - v.last > EXPIRE_MS) seen.delete(k);
    const out = [...seen.values()].sort((a, b) => b.last - a.last);
    return out.map(r => ({ ...r, forMs: now() - r.first }));
  }

  /** What is kept across a deploy. Render's free tier wipes the disk. */
  function dump() { return { v: 1, items: [...seen].map(([k, v]) => [k, { ...v }]) }; }

  /** Changes when a problem arrives, leaves or changes outcome; not per repeat. */
  function signature() {
    return [...seen].map(([k, v]) => k + '=' + (v.extra || '')).sort().join('|');
  }

  function load(saved) {
    if (!saved || saved.v !== 1 || !Array.isArray(saved.items)) return false;
    seen.clear();
    for (const [k, v] of saved.items) if (k && v && typeof v === 'object') seen.set(k, v);
    return true;
  }

  return {
    note, clear, standing, list, dump, load, signature,
    get size() { return seen.size; },
    get dropped() { return dropped; },
  };
}

module.exports = { createDiag, MAX_KINDS };
