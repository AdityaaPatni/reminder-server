'use strict';
/* Which crest a notification carries. ESPN spells the same club differently
   across its own endpoints, so the matching has to be forgiving — but not so
   forgiving that one Manchester club claims the other. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const d = require('../backend/sportsDetail.js');
const { diffEvent } = require('../backend/sports.js');
const { football, cricket, snapOf, ARS } = require('./helpers.js');

test('a side is found by id', () => {
  assert.equal(d.crestById(football(), '363'), football().teams[1].logo);
  assert.equal(d.crestById(football(), 'nobody'), '');
  assert.equal(d.crestById(football(), ''), '');
});

test('the other side is the one that is not batting', () => {
  assert.equal(d.crestOfOther(cricket(), 'IND'), 'https://x/sl.png');
});

test('a side is found by the exact name', () => {
  assert.equal(d.crestByName(football(), 'Arsenal'), ARS);
});

test('a side is found by the short name ESPN uses elsewhere', () => {
  const ev = football();
  ev.teams[1].name = 'Brighton & Hove Albion';
  assert.equal(d.crestByName(ev, 'Brighton'), ev.teams[1].logo);
});

test('a shared prefix does not hand one club the other crest', () => {
  const ev = { teams: [
    { id: '1', name: 'Manchester City', logo: 'https://x/city.png' },
    { id: '2', name: 'Manchester United', logo: 'https://x/united.png' },
  ] };
  assert.equal(d.crestByName(ev, 'Manchester United'), 'https://x/united.png');
  assert.equal(d.crestByName(ev, 'Manchester City'), 'https://x/city.png');
});

test('an unknown or empty name has no crest', () => {
  assert.equal(d.crestByName(football(), 'Luton Town'), '');
  assert.equal(d.crestByName(football(), ''), '');
  assert.equal(d.crestByName(football(), null), '');
});

test('plain http is refused, because iOS will not load it', () => {
  assert.equal(d.crestOf({ logo: 'http://a.espncdn.com/x.png' }), '');
  assert.equal(d.crestOf({ logo: 'https://a.espncdn.com/x.png' }), 'https://a.espncdn.com/x.png');
  assert.equal(d.crestOf(null), '');
});

test('the logos[] shape the summary endpoint uses is read too', () => {
  assert.equal(d.crestOf({ logos: [{ href: ARS }] }), ARS);
});

test('a goal carries the crest of the side that scored', () => {
  const before = snapOf(football(), { scores: ['0', '0'] });
  const alerts = diffEvent(before, football(), false);
  const goal = alerts.find(a => a.kind === 'goal');
  assert.ok(goal, 'a goal alert was produced');
  assert.equal(goal.crest, ARS);
  assert.equal(goal.who, 'Arsenal 27\u2032');
});

test('a wicket carries the crest of the side batting', () => {
  const before = snapOf(cricket(), { scores: ['120/2', ''], wickets: [2, null] });
  const alerts = diffEvent(before, cricket(), false);
  const wkt = alerts.find(a => a.kind === 'wicket');
  assert.ok(wkt);
  assert.equal(wkt.crest, 'https://x/ind.png');
});

test('full time belongs to neither side, so it keeps the app icon', () => {
  const alerts = diffEvent(snapOf(football()), football({ state: 'post' }), false);
  const ft = alerts.find(a => a.kind === 'final');
  assert.ok(ft);
  assert.equal(ft.crest, undefined);
});
