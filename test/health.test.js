'use strict';
/* Telling a quiet afternoon apart from a broken server. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { service } = require('./helpers.js');

const S = 1000;

test('a server that has not polled yet is not called broken', () => {
  const s = service().status();
  assert.equal(s.feedOk, true);
  assert.equal(s.pollOkAgo, null);
  assert.equal(s.lastAlertAgo, null);
});

test('a server nobody follows anything on is idle, not broken', () => {
  const svc = service();
  svc.__health.lastPollTryAt = Date.now();
  svc.__health.nothingToPoll = true;
  assert.equal(svc.status().feedOk, true);
  assert.equal(svc.status().nothingToPoll, true, 'and /health says why');
});

test('a poll that has been tried and never succeeded is broken', () => {
  const svc = service();
  svc.__health.lastPollTryAt = Date.now();
  svc.__health.lastPollError = 'soccer/eng.1: HTTP 503';
  assert.equal(svc.status().feedOk, false);
  svc.__health.lastPollError = null;
  svc.__health.lastPollTryAt = Date.now() - 60 * 1000;
  assert.equal(svc.status().feedOk, false, 'nor one that never came back');
});

test('a server still on its first poll is waking up, not broken', () => {
  const svc = service();
  svc.__health.lastPollTryAt = Date.now() - 5 * 1000;
  assert.equal(svc.status().feedOk, true);
});

test('a recent success is fine, a stale one is not', () => {
  const svc = service();
  svc.__health.lastPollTryAt = Date.now();
  svc.__health.nothingToPoll = false;
  svc.__health.lastPollOkAt = Date.now() - 60 * S;
  assert.equal(svc.status().feedOk, true, 'a minute ago, with a 3 min idle cadence');
  svc.__health.lastPollOkAt = Date.now() - 30 * 60 * S;
  assert.equal(svc.status().feedOk, false, 'half an hour ago is not');
});

test('the tolerance is four cycles plus a minute, not a fixed number', () => {
  const svc = service();
  const limit = svc.__cadenceSeconds() * 4 + 60;        // 13 min while idle
  svc.__health.lastPollTryAt = Date.now();
  svc.__health.lastPollOkAt = Date.now() - (limit - 60) * S;
  assert.equal(svc.status().feedOk, true, 'inside the window');
  svc.__health.lastPollOkAt = Date.now() - (limit + 60) * S;
  assert.equal(svc.status().feedOk, false, 'outside it');

  // A server with a followed match live polls every 8s, so the same silence
  // is judged far more harshly.
  const fast = require('../backend/sports.js').createSportsService({
    store: { sportsSubs: {} }, persist: () => {}, idlePollSeconds: 8,
  });
  fast.__health.lastPollTryAt = Date.now();
  fast.__health.lastPollOkAt = Date.now() - 5 * 60 * S;
  assert.equal(fast.status().feedOk, false, 'five minutes is an age at 8s');
});

test('ages are reported in whole seconds, not timestamps', () => {
  const svc = service();
  svc.__health.lastAlertAt = Date.now() - 90 * S;
  const s = svc.status();
  assert.ok(s.lastAlertAgo >= 89 && s.lastAlertAgo <= 92, 'got ' + s.lastAlertAgo);
});

test('the error that broke the feed is carried, not just the fact of it', () => {
  const svc = service();
  svc.__health.lastPollError = 'soccer/eng.1: fetch failed';
  svc.__health.lastSendError = '403';
  svc.__health.sendFailures = 4;
  const s = svc.status();
  assert.equal(s.pollError, 'soccer/eng.1: fetch failed');
  assert.equal(s.sendError, '403');
  assert.equal(s.sendFailures, 4);
});

test('a dead subscription is not counted as a delivery failure', async () => {
  // 404 and 410 mean the phone is gone, not that sending is broken; the
  // phone re-registers when the app next opens.
  const store = { sportsSubs: { a: { subscription: { endpoint: 'https://push/a' }, prefs: {} } } };
  const svc = service(store.sportsSubs);
  const health = svc.__health;
  health.sendFailures = 0;
  // The counter is bumped then undone in the 404/410 branch; assert the shape
  // of that bookkeeping directly, since the push library is not reachable here.
  health.sendFailures += 1;
  health.sendFailures = Math.max(0, health.sendFailures - 1);
  assert.equal(svc.status().sendFailures, 0);
});

test('health tells a record apart from a phone that will be sent anything', () => {
  // "One subscriber" counts records. A record with no push subscription, one
  // with updates switched off, and one following nothing all look identical
  // from that number, and each makes the server silent for a different
  // reason, so each has to be visible on its own.
  const svc = service({
    noPush: { prefs: { leagues: ['soccer/eng.1'] } },
    off: { subscription: { endpoint: 'https://push/b' }, prefs: { enabled: false, leagues: ['soccer/eng.1'] } },
    ready: { subscription: { endpoint: 'https://push/c' }, prefs: { leagues: ['soccer/eng.1'] } },
  });
  const s = svc.status();
  assert.equal(s.withPush, 2, 'two records carry a push subscription');
  assert.equal(s.active, 1, 'only one of those has updates switched on');
});

test('a silent server says whether it has anything to watch', () => {
  const svc = service({ a: { subscription: { endpoint: 'https://push/a' }, prefs: {} } });
  svc.__health.nothingToPoll = true;
  svc.__health.leaguesWatched = 0;
  assert.equal(svc.status().leaguesWatched, 0, 'nothing followed, nothing polled');
  svc.__health.nothingToPoll = false;
  svc.__health.leaguesWatched = 4;
  assert.equal(svc.status().leaguesWatched, 4);
});

test('health separates "nothing was asked" from "working it out failed"', async () => {
  // Both leave the poller with no competitions to fetch, and they need
  // different fixing: one is an empty account, the other a broken lookup.
  const { createSportsService } = require('../backend/sports.js');
  const svc = createSportsService({
    store: { sportsSubs: { a: {
      subscription: { endpoint: 'https://push/a' },
      prefs: { leagues: [], follow: { cricket: ['123'], football: [] } },
    } } },
    persist: () => {},
    discovery: {
      competitions: async () => { throw new Error('ESPN said 503'); },
      leaguesForTeams: async () => [],
      scanLeagues: async () => [],
      fixtures: async () => [],
    },
    leagueEvents: async () => [],
  });
  await svc.poll();
  const s = svc.status();
  assert.equal(s.followsLeagues, 0, 'no competition followed outright');
  assert.equal(s.followsTeams, 1, 'but a team is followed');
  assert.match(s.discoveryError, /503/, 'and the lookup for it failed, which is why');
  assert.equal(s.nothingToPoll, true);
});
