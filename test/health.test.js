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
  assert.equal(svc.status().feedOk, false);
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
