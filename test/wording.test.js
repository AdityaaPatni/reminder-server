'use strict';
/* What the phone actually says.

   A lock screen gets the title and two or three lines underneath it, and
   nothing else: no crest to recognise, no league column, no second row to work
   an abbreviation out from. So the title names the match and the score, the
   body says what happened, and every fact appears exactly once — the teams are
   in the title, so no line underneath repeats them. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scoreline, diffEvent, normalizeEvent, compose, minute } = require('../backend/sports.js');
const detail = require('../backend/sportsDetail.js');
const { football, cricket, snapOf } = require('./helpers.js');

const PRIORITY = {
  goal: 100, red: 90, final: 85, wicket: 80, batterMilestone: 70, bowlerMilestone: 65,
  teamMilestone: 60, other: 55, start: 50, innings: 45, sub: 40, break: 35,
  boundary: 20, yellow: 15,
};
const rank = alerts => [...alerts].sort((a, b) => (PRIORITY[b.kind] || 0) - (PRIORITY[a.kind] || 0));
/** The notification as it leaves the server, as { title, lines }. */
const note = (ev, alerts) => {
  const { title, body } = compose(ev, rank(alerts));
  return { title, lines: body.split('\n') };
};
const keyEvent = o => Object.assign({
  id: 'k', typeText: '', text: '', shortText: '', clock: '', teamId: '1',
  teamName: 'Arsenal', players: [],
}, o);
const fromFeed = (ev, events, score) =>
  detail.diffFootball(ev, { seen: [] }, score || 'Arsenal 2–1 Chelsea', events).alerts;

/* ------------------------------------------------------------ the score */

test('the board uses abbreviations', () => {
  assert.equal(scoreline(football()), 'ARS 1–0 CHE');
});

test('a notification spells both sides out', () => {
  assert.equal(scoreline(football(), { full: true }), 'Arsenal 1–0 Chelsea');
});

test('a score is set with an en dash, not a hyphen', () => {
  assert.ok(scoreline(football()).includes('–'), 'en dash');
  assert.ok(!scoreline(football()).includes('-'), 'no hyphen-minus');
  // The detail feed builds its own score from prose and must agree.
  const fromText = detail.scoreFromGoalText(football(), 'Goal! Arsenal 2, Chelsea 1.');
  assert.equal(fromText, 'Arsenal 2–1 Chelsea');
});

test('the home side comes first whichever order the feed gives', () => {
  const ev = football();
  ev.teams = [ev.teams[1], ev.teams[0]];          // away first
  assert.equal(scoreline(ev, { full: true }), 'Arsenal 1–0 Chelsea');
});

test('cricket reads as a scorecard, not a hyphenated score', () => {
  assert.equal(scoreline(cricket(), { full: true }), 'India 120/3 · Sri Lanka yet to bat');
  const yet = cricket({ teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  assert.equal(scoreline(yet, { full: true }), 'India v Sri Lanka');
});

test('a minute is written with a prime, however the feed spells it', () => {
  assert.equal(minute("27'"), '27′');
  assert.equal(minute("90'+3'"), '90+3′');
  assert.equal(minute(''), '');
  assert.equal(minute(undefined), '');
});

/* ------------------------------------------------------- the whole thing */

test('the title carries the emoji and the score, the body the news', () => {
  const ev = football();
  const { title, lines } = note(ev, diffEvent(snapOf(ev, { scores: ['0', '0'] }), ev, false));
  assert.equal(title, '⚽ Arsenal 1–0 Chelsea');
  assert.equal(lines[0], 'Goal · Arsenal 27′');
  assert.equal(lines[lines.length - 1], 'Premier League');
});

test('no line under the title repeats the teams or the score', () => {
  const ev = football();
  const feed = [
    keyEvent({ id: 'a', typeText: 'Goal', clock: "67'", players: ['Bukayo Saka'] }),
    keyEvent({ id: 'b', typeText: 'Yellow Card', clock: "69'", players: ['Moisés Caicedo'], teamName: 'Chelsea' }),
  ];
  const { title, lines } = note(ev, fromFeed(ev, feed));
  assert.equal(title, '⚽ Arsenal 2–1 Chelsea');
  for (const line of lines) {
    assert.ok(!/\d–\d/.test(line), `the score is in the title, not in "${line}"`);
  }
  // The side a player plays for is said once, in brackets after their name.
  assert.equal(lines[0], 'Goal · Bukayo Saka (Arsenal) 67′');
  assert.equal(lines[1], 'Booked · Moisés Caicedo (Chelsea) 69′');
});

test('the loudest moment of a cycle leads, the rest follow in order', () => {
  const ev = football();
  const feed = [
    keyEvent({ id: 'a', typeText: 'Substitution', clock: "60'", players: ['Havertz', 'Jesus'] }),
    keyEvent({ id: 'b', typeText: 'Red Card', clock: "62'", players: ['Gabriel'] }),
  ];
  const { title, lines } = note(ev, fromFeed(ev, feed));
  assert.equal(title, '🟥 Arsenal 2–1 Chelsea');   // the red card, not the sub
  assert.equal(lines[0], 'Red card · Gabriel (Arsenal) 62′');
  assert.equal(lines[1], 'Substitution · Havertz on for Jesus (Arsenal) 60′');
});

test('a body never runs past four lines, whatever the minute brings', () => {
  const ev = football();
  const feed = [1, 2, 3, 4, 5].map(n =>
    keyEvent({ id: 'k' + n, typeText: 'Yellow Card', clock: n + "0'", players: ['Player ' + n] }));
  const { lines } = note(ev, fromFeed(ev, feed));
  assert.ok(lines.length <= 4, `four lines at most, got ${lines.length}`);
  assert.equal(lines[lines.length - 1], 'Premier League');
});

test('a goal names the scorer, their side and who set it up', () => {
  const ev = football();
  const feed = [keyEvent({
    id: 'a', typeText: 'Goal', clock: "67'", players: ['Bukayo Saka'],
    text: 'Goal! Arsenal 2, Chelsea 1. Bukayo Saka. Assisted by Declan Rice with a cross.',
  })];
  const { lines } = note(ev, fromFeed(ev, feed));
  assert.equal(lines[0], 'Goal · Bukayo Saka (Arsenal) 67′, assist Declan Rice');
});

test('a penalty and an own goal say so instead of just "goal"', () => {
  const ev = football();
  const pen = note(ev, fromFeed(ev, [keyEvent({ id: 'p', typeText: 'Penalty - Scored', clock: "80'", players: ['Ødegaard'] })]));
  assert.equal(pen.lines[0], 'Penalty · Ødegaard (Arsenal) 80′');
  // ESPN files an own goal under the side that gained by it, so the player
  // must not be given a team in brackets: it would be the wrong one.
  const own = note(ev, fromFeed(ev, [keyEvent({ id: 'o', typeText: 'Own Goal', clock: "12'", players: ['Colwill'], teamName: 'Arsenal' })]));
  assert.equal(own.lines[0], 'Own goal · Colwill 12′');
});

test('a restart is not a pause, and reads as a match report would write it', () => {
  const ev = football();
  const ht = note(ev, fromFeed(ev, [keyEvent({ id: 'h', typeText: 'Halftime' })]));
  assert.equal(ht.title, '⏸ Arsenal 2–1 Chelsea');
  assert.equal(ht.lines[0], 'Half-time');

  const second = note(ev, fromFeed(ev, [keyEvent({ id: 's', typeText: 'Start 2nd Half' })]));
  assert.equal(second.title, '▶️ Arsenal 2–1 Chelsea');
  assert.equal(second.lines[0], 'Second half under way');
});

test('kick-off reads as a goalless score, not as a fixture with no news', () => {
  const kickoff = football({ state: 'in', teams: football().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(kickoff, diffEvent(snapOf(football({ state: 'pre' }), { state: 'pre' }), kickoff, false));
  assert.equal(title, '🔴 Arsenal 0–0 Chelsea');
  assert.deepEqual(lines, ['Kick-off', 'Premier League']);
});

test('full time says the result once and does not repeat the fixture', () => {
  const ft = football({ state: 'post', summary: 'Arsenal won' });
  const { title, lines } = note(ft, diffEvent(snapOf(football()), ft, false));
  assert.equal(title, '🏁 Arsenal 1–0 Chelsea');
  assert.deepEqual(lines, ['Full time · Arsenal won', 'Premier League']);
});

/* -------------------------------------------------------------- cricket */

test('a cricket title shows the side batting, so the body names the fixture', () => {
  const ev = cricket();
  const { title, lines } = note(ev, diffEvent(snapOf(ev, { scores: ['120/2', ''], wickets: [2, null] }), ev, false));
  assert.equal(title, '🏏 India 120/3');
  assert.equal(lines[0], 'Wicket');
  assert.equal(lines[lines.length - 1], 'India v Sri Lanka · Test series');
});

test('a cricket title is never a bare team name', () => {
  const ev = cricket({ teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(ev, [{ kind: 'wicket', what: 'Wicket', line: '' }]);
  assert.equal(title, '🏏 India v Sri Lanka');
  // Both sides are in the title now, so the fixture line would say it twice.
  assert.deepEqual(lines, ['Wicket', 'Test series']);
});

/* ---------------------------------------------------------- the feed in */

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

test('nothing is announced when nothing changed', () => {
  assert.deepEqual(diffEvent(snapOf(football()), football(), false), []);
});
