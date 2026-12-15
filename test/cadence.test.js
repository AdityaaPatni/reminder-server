'use strict';
/* How hard the server works, and for whom. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { football, cricket, noPrefs, service } = require('./helpers.js');

test('a competition follow alone does not earn the fast tier', () => {
  const keen = service().__keenlyFollowed;
  assert.equal(keen(noPrefs({ leagues: ['soccer/eng.1'] }), football()), false);
});

test('a match followed by hand earns the fast tier', () => {
  const keen = service().__keenlyFollowed;
  assert.equal(keen(noPrefs({ matches: [{ id: '401' }] }), football()), true);
  assert.equal(keen(noPrefs({ matches: [{ id: 401 }] }), football()), true, 'number ids too');
});

test('a team followed everywhere earns the fast tier', () => {
  const keen = service().__keenlyFollowed;
  assert.equal(keen(noPrefs({ follow: { football: ['363'], cricket: [] } }), football()), true);
  assert.equal(keen(noPrefs({ follow: { football: ['999'], cricket: [] } }), football()), false);
});

test('a cricket follow does not earn it for a football match', () => {
  const keen = service().__keenlyFollowed;
  assert.equal(keen(noPrefs({ follow: { football: [], cricket: ['359'] } }), football()), false);
  assert.equal(keen(noPrefs({ follow: { football: [], cricket: ['IND'] } }), cricket()), true);
});

test('three speeds, in order', () => {
  const c = service().__cadenceSeconds;
  assert.equal(c(1, 3), 8, 'something you follow is live');
  assert.equal(c(0, 3), 20, 'live, but nobody is watching it closely');
  assert.equal(c(0, 0), 180, 'nothing is on');
});

test('a bad setting cannot make a hot loop', () => {
  const svc = service();
  const slow = require('../backend/sports.js').createSportsService({
    store: { sportsSubs: {} }, persist: () => {}, keenPollSeconds: 0, livePollSeconds: -5,
  });
  assert.equal(slow.__cadenceSeconds(1, 1), 5);
  assert.equal(slow.__cadenceSeconds(0, 1), 5);
  assert.ok(svc.__cadenceSeconds(0, 0) >= 5);
});
