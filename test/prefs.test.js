'use strict';
/* Preferences arrive from phones running builds that no longer exist. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { migratePrefs, inQuietHours, deliveryFor, tabFor } = require('../backend/sports.js');
const { football, cricket } = require('./helpers.js');

test('an empty object becomes a usable set of preferences', () => {
  const p = migratePrefs({});
  assert.deepEqual(p.leagues, []);
  assert.deepEqual(p.follow, { football: [], cricket: [] });
  assert.equal(typeof p.football, 'object');
});

test('leagues from sports that are gone are dropped', () => {
  const p = migratePrefs({ leagues: ['soccer/eng.1', 'racing/f1', 'basketball/nba', 'cricket/24286'] });
  assert.deepEqual(p.leagues, ['soccer/eng.1', 'cricket/24286']);
});

test('team filters for those leagues go with them', () => {
  const p = migratePrefs({
    leagues: ['soccer/eng.1'],
    teams: { 'soccer/eng.1': ['359'], 'racing/f1': ['1'] },
    teamMode: { 'soccer/eng.1': 'only', 'racing/f1': 'all' },
  });
  assert.deepEqual(Object.keys(p.teams), ['soccer/eng.1']);
  assert.deepEqual(Object.keys(p.teamMode), ['soccer/eng.1']);
});

test('the old f1 switch block does not survive', () => {
  const p = migratePrefs({ f1: { podium: true }, events: ['x'] });
  assert.equal(p.f1, undefined);
  assert.equal(p.events, undefined);
});

test('what you already chose is kept', () => {
  const p = migratePrefs({ digestMinutes: 15, hideScores: true, cricket: { boundary: true } });
  assert.equal(p.digestMinutes, 15);
  assert.equal(p.hideScores, true);
  assert.equal(p.cricket.boundary, true);
});

test('quiet hours across midnight silence the night, not the day', () => {
  const p = { quiet: { on: true, from: 23, to: 7 }, tz: 0 };
  const at = h => new Date(Date.UTC(2026, 11, 15, h, 30));
  assert.equal(inQuietHours(p, at(23)), true);
  assert.equal(inQuietHours(p, at(2)), true);
  assert.equal(inQuietHours(p, at(6)), true);
  assert.equal(inQuietHours(p, at(7)), false);
  assert.equal(inQuietHours(p, at(15)), false);
});

test('quiet hours follow the phone, not the server', () => {
  const p = { quiet: { on: true, from: 23, to: 7 }, tz: -330 };   // India, UTC+5:30
  assert.equal(inQuietHours(p, new Date(Date.UTC(2026, 11, 15, 19, 0))), true, '00:30 there');
  assert.equal(inQuietHours(p, new Date(Date.UTC(2026, 11, 15, 4, 0))), false, '09:30 there');
});

test('a phone that never said where it is is not silenced by guesswork', () => {
  const at = new Date(Date.UTC(2026, 11, 15, 2, 0));
  assert.equal(inQuietHours({ quiet: { on: true, from: 23, to: 7 }, tz: null }, at), false);
  assert.equal(inQuietHours({ quiet: { on: true, from: 23, to: 7 } }, at), false);
  assert.equal(inQuietHours({ quiet: { on: false, from: 23, to: 7 }, tz: 0 }, at), false);
});

test('urgent moments are delivered as urgent', () => {
  assert.equal(deliveryFor('goal').urgency, 'high');
  assert.equal(deliveryFor('wicket').urgency, 'high');
  assert.equal(deliveryFor('sub').urgency, 'normal');
  assert.equal(deliveryFor('final').TTL, 3600, 'a result is worth keeping longer');
});

test('an alert opens the tab it came from', () => {
  assert.equal(tabFor(football(), 'goal'), 'timeline');
  assert.equal(tabFor(cricket(), 'wicket'), 'comm');
});
