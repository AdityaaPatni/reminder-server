'use strict';
/* How the fortnight of fixtures is fetched.

   Discovery reads ESPN's scoreboard header once per day for the next fourteen
   days. That used to be fourteen requests one after another, each with a
   twelve-second ceiling, on the path of a board request a phone was waiting
   on — so a cold cache meant a visibly stalled app. They now go a handful at a
   time, and two callers arriving together share one sweep rather than starting
   two.

   Both of those are easy to undo by accident with an await in the wrong place,
   and neither shows up as a failure anywhere else: the board still comes back,
   just slowly. Hence these. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDiscovery } = require('../backend/discover.js');

const DAYS = 14;

/** One competition with one match, which is all parseHeader needs to keep it. */
const header = () => ({
  sports: [{
    leagues: [{
      id: '1', name: 'A Series', slug: 'eng.1',
      events: [{
        id: 'e1', date: new Date().toISOString(), status: 'in',
        competitors: [
          { id: '1', abbreviation: 'AAA', displayName: 'Team A', homeAway: 'home', score: '0' },
          { id: '2', abbreviation: 'BBB', displayName: 'Team B', homeAway: 'away', score: '0' },
        ],
      }],
    }],
  }],
});

/**
 * Stands in for ESPN, counting how many requests are in the air at once and
 * holding each one open until it is let go, so concurrency is observable
 * rather than a matter of timing.
 */
function fakeEspn() {
  const state = { calls: 0, open: 0, peak: 0, waiting: [] };
  const real = globalThis.fetch;
  globalThis.fetch = async () => {
    state.calls++;
    state.open++;
    state.peak = Math.max(state.peak, state.open);
    await new Promise(r => state.waiting.push(r));
    state.open--;
    return { ok: true, status: 200, json: async () => header() };
  };
  state.release = () => { state.waiting.splice(0).forEach(r => r()); };
  state.restore = () => { globalThis.fetch = real; };
  return state;
}

const discovery = () => createDiscovery({
  store: {},
  persist: () => {},
});

/** Let every batch through, one wave at a time, until the sweep finishes. */
async function drain(espn, job) {
  let done = false;
  job.then(() => { done = true; }, () => { done = true; });
  for (let i = 0; i < DAYS + 2 && !done; i++) {
    await new Promise(r => setImmediate(r));
    espn.release();
    await new Promise(r => setImmediate(r));
  }
  return job;
}

test('the fortnight is fetched several days at a time, not one after another', async () => {
  const espn = fakeEspn();
  try {
    const d = discovery();
    const comps = await drain(espn, d.competitions('cricket'));
    assert.equal(espn.calls, DAYS, 'every day was asked for');
    assert.ok(espn.peak > 1, 'but not strictly one at a time (peak was ' + espn.peak + ')');
    // A burst of all fourteen at one public feed is the other thing to avoid.
    assert.ok(espn.peak <= 5, 'and not all at once either (peak was ' + espn.peak + ')');
    assert.equal(comps.length, 1);
  } finally { espn.restore(); }
});

test('two callers arriving together share one sweep', async () => {
  const espn = fakeEspn();
  try {
    const d = discovery();
    // The app's own poll and the Home Screen widget's, landing on a cold cache.
    const both = Promise.all([d.competitions('cricket'), d.competitions('cricket')]);
    const [a, b] = await drain(espn, both);
    assert.equal(espn.calls, DAYS, 'the feed was asked once per day, not twice');
    assert.equal(a, b, 'and both callers got the very same answer');
  } finally { espn.restore(); }
});

test('a sweep that has finished is not shared with the next caller', async () => {
  const espn = fakeEspn();
  try {
    const d = discovery();
    await drain(espn, d.competitions('cricket'));
    // Served from the cache, not from a sweep still thought to be running.
    const again = await d.competitions('cricket');
    assert.equal(espn.calls, DAYS, 'nothing more was fetched');
    assert.equal(again.length, 1);
    // ...and once the cache has aged out, a fresh sweep does start.
    await drain(espn, d.competitions('cricket', 0));
    assert.equal(espn.calls, DAYS * 2);
  } finally { espn.restore(); }
});

test('a day the feed refuses does not take the fortnight down with it', async () => {
  const espn = fakeEspn();
  try {
    const real = globalThis.fetch;
    let n = 0;
    globalThis.fetch = async (...a) => {
      if (++n === 3) { espn.calls++; throw new Error('ESPN said no'); }
      return real(...a);
    };
    const d = discovery();
    const comps = await drain(espn, d.competitions('soccer'));
    assert.equal(comps.length, 1, 'the other thirteen days still answered');
  } finally { espn.restore(); }
});
