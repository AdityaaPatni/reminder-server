'use strict';
/* What the phone actually says. A lock screen has no crest, no league and no
   second line to work an abbreviation out from, so notifications spell the
   sides out where the board does not. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scoreline, diffEvent, normalizeEvent } = require('../backend/sports.js');
const { football, cricket, snapOf } = require('./helpers.js');

test('the board uses abbreviations', () => {
  assert.equal(scoreline(football()), 'ARS 1-0 CHE');
});

test('a notification spells both sides out', () => {
  assert.equal(scoreline(football(), { full: true }), 'Arsenal 1-0 Chelsea');
});

test('the home side comes first whichever order the feed gives', () => {
  const ev = football();
  ev.teams = [ev.teams[1], ev.teams[0]];          // away first
  assert.equal(scoreline(ev, { full: true }), 'Arsenal 1-0 Chelsea');
});

test('cricket reads as a scorecard, not a hyphenated score', () => {
  assert.equal(scoreline(cricket(), { full: true }), 'India 120/3  |  Sri Lanka yet to bat');
  const yet = cricket({ teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  assert.equal(scoreline(yet, { full: true }), 'India v Sri Lanka');
});

test('kick-off names the fixture, not the feed shorthand', () => {
  const alerts = diffEvent(snapOf(football({ state: 'pre' }), { state: 'pre' }), football(), false);
  const start = alerts.find(a => a.kind === 'start');
  assert.ok(start);
  assert.equal(start.head, '🔴 Kick-off: Arsenal v Chelsea');
  assert.match(start.sub, /Arsenal 1-0 Chelsea · Premier League/);
});

test('a goal says who scored rather than labelling itself', () => {
  const alerts = diffEvent(snapOf(football(), { scores: ['0', '0'] }), football(), false);
  const goal = alerts.find(a => a.kind === 'goal');
  assert.equal(goal.head, '⚽ Arsenal 1-0 Chelsea');
  assert.equal(goal.sub, "Arsenal scored 27' · Premier League");
});

test('a goal with no identifiable scorer still reads as a sentence', () => {
  const before = snapOf(football(), { scores: ['x', 'y'] });   // unparseable
  const alerts = diffEvent(before, football(), false);
  assert.equal(alerts.find(a => a.kind === 'goal').sub, "Goal 27' · Premier League");
});

test('full time does not repeat the fixture under a head that names it', () => {
  const ft = diffEvent(snapOf(football()), football({ state: 'post', summary: 'Arsenal won' }), false)
    .find(a => a.kind === 'final');
  assert.equal(ft.head, '🏁 Arsenal 1-0 Chelsea');
  assert.equal(ft.sub, 'Arsenal won · Premier League');
});

test('a wicket names both sides in full', () => {
  const wkt = diffEvent(snapOf(cricket(), { scores: ['120/2', ''], wickets: [2, null] }), cricket(), false)
    .find(a => a.kind === 'wicket');
  assert.equal(wkt.head, '🏏 Wicket! India 120/3  |  Sri Lanka yet to bat');
});

test('nothing is announced when nothing changed', () => {
  assert.deepEqual(diffEvent(snapOf(football()), football(), false), []);
});

test('normalizeEvent builds the fixture line the alerts rely on', () => {
  const raw = {
    id: '9', date: '2026-12-15T20:00Z', status: { type: { state: 'pre', detail: 'Scheduled' }, period: 0 },
    competitions: [{ competitors: [
      { id: '1', homeAway: 'home', score: '0', team: { id: '1', displayName: 'Hull City', abbreviation: 'HUL' } },
      { id: '2', homeAway: 'away', score: '0', team: { id: '2', displayName: 'Tottenham Hotspur', abbreviation: 'TOT' } },
    ] }],
  };
  const ev = normalizeEvent('soccer/eng.1', raw);
  assert.equal(ev.fixture, 'Hull City v Tottenham Hotspur');
});
