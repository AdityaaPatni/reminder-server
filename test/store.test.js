'use strict';
/* Render wipes the disk on every deploy, so the subscriber list lives off-box.
   What matters is that coming back from that copy never loses a phone. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const remote = require('../backend/remoteStore.js');

const phone = id => ({ subscription: { endpoint: 'https://push/' + id }, prefs: { leagues: [] } });

test('with nothing configured it reports itself off rather than pretending', () => {
  assert.equal(remote.configured(), false);
  assert.deepEqual(remote.describe(), { kind: 'off' });
});

test('only durable things are carried, not caches', () => {
  // Subscriptions and reminders, for every app the server hosts. Anything
  // rebuildable from ESPN stays on the disk that gets wiped.
  //
  // sportsLabels is the one judgement call. What a competition outside the
  // built-in list is called *is* rebuildable — but only from an answer that
  // mentions it, and a tour between legs or a league out of season is in no
  // answer at all. Dropping it meant a followed competition showing as its own
  // id after every redeploy, sometimes for weeks.
  //
  // sportsDiag and sportsWatch are what has been going wrong and who has been
  // told. A deploy is when that record is most wanted, and forgetting who was
  // told would repeat the news. resilience.test.js checks they change rarely.
  //
  // sportsCalendars is the address a phone's calendar asks. Lost, the calendar
  // on that phone never updates again and nothing says why.
  // briefSubs is the phones News rings, and what each has been told.
  assert.deepEqual([...remote.DURABLE].sort(),
    ['briefSubs', 'reminders', 'sportsCalendars', 'sportsDiag', 'sportsLabels', 'sportsSubs', 'sportsWatch', 'subs']);
});

test('a copy from off-box is merged into the live store in place', () => {
  const store = { sportsSubs: {}, subs: {}, reminders: [], sportsSnap: { keep: 1 } };
  const same = store;
  const how = remote.restoreInto(store, {
    savedAt: 2000, sportsSubs: { a: phone('a') }, subs: {}, reminders: [],
  });
  assert.equal(how, 'restored');
  assert.equal(store, same, 'the service holds this same object, so it must not be replaced');
  assert.deepEqual(Object.keys(store.sportsSubs), ['a']);
  assert.deepEqual(store.sportsSnap, { keep: 1 }, 'things that are not durable are untouched');
});

test('a newer local store wins over an older copy', () => {
  const store = { savedAt: 5000, sportsSubs: { live: phone('live') } };
  assert.equal(remote.restoreInto(store, { savedAt: 1000, sportsSubs: { old: phone('old') } }),
    'local is newer');
  assert.deepEqual(Object.keys(store.sportsSubs), ['live']);
});

test('no copy at all changes nothing', () => {
  const store = { sportsSubs: { a: phone('a') } };
  assert.equal(remote.restoreInto(store, null), 'local');
  assert.deepEqual(Object.keys(store.sportsSubs), ['a']);
});

test('a fresh instance with no timestamp takes the stored copy', () => {
  const store = { sportsSubs: {} };
  assert.equal(remote.restoreInto(store, { savedAt: 1, sportsSubs: { a: phone('a') } }), 'restored');
  assert.deepEqual(Object.keys(store.sportsSubs), ['a']);
});
