'use strict';
/* What the scores do not say: that it is counted right, and that wording put
   to it can say no more than it does. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pointsOf, keepsTo, tableFrom } = require('../backend/meaning.js');

const NAMES = ['Arsenal', 'Chelsea', 'Everton', 'Fulham'];
const teams = NAMES.map((name, i) => ({ id: String(i), name, pts: 0 }));
const season = (story, over = {}) => { const s = { league: 'soccer/eng.1', teams: teams.map(t => ({ ...t })), story, ...over };
  for (const [h, a, x, y] of story) { const w = s.sport === 'cricket' ? 2 : 3; s.teams[h].pts += x > y ? w : x === y ? 1 : 0; s.teams[a].pts += y > x ? w : x === y ? 1 : 0; } return s; };
//            Arsenal win three, Everton lose three, and the last day puts Fulham over Chelsea
const STORY = [[0, 1, 2, 0, '2026-12-01'], [2, 3, 0, 1, '2026-12-02'], [0, 2, 1, 0, '2026-12-08'], [1, 3, 2, 0, '2026-12-09'], [3, 0, 0, 3, '2026-12-15'], [2, 1, 1, 1, '2026-12-16'], [3, 2, 2, 0, '2026-12-28']];
const ev = (id, h, a, state, date, over = {}) => ({ id, league: 'soccer/eng.1', sport: 'football', state, date, teams: [h, a].map(i => ({ id: String(i), name: NAMES[i] })), ...over });
const fact = (e, team, kind, more = {}) => ({ ev: e, comp: 'Premier League', own: team === null ? 0 : 1, team: team === null ? undefined : String(team), kind, ...more });
const SPAN = [Date.parse('2026-12-26T00:30Z'), Date.parse('2027-01-02T00:30Z')];
const points = (facts, all, s, said = new Set()) => pointsOf({ facts }, all, new Map([['soccer/eng.1', s]]), SPAN, said);

test('a result says what it did to the table, counted without it and with it', () => {
  const e = ev('1', 3, 2, 'post', '2026-12-28T15:00Z'), s = season(STORY);
  assert.deepEqual(points([fact(e, 3, 'done')], [e], s).map(p => p.text), ['Fulham went up from 3rd to 2nd in the Premier League.']);
  assert.deepEqual(points([fact(e, 2, 'done')], [e], s).map(p => p.text), ['Everton stay 4th in the Premier League, 3 points behind Chelsea.']);
  // Not one the season has yet to hear of: it would be told as having changed nothing.
  assert.deepEqual(points([fact(e, 3, 'done')], [e], season(STORY.slice(0, 6))), []);
});

test('the next match says what winning it would do, who they are, and when they last met', () => {
  const e = ev('9', 0, 3, 'pre', '2027-01-01T15:00Z');
  assert.deepEqual(points([fact(e, 0, 'next', { when: 'at 8:30 pm' })], [e], season(STORY)).map(p => p.text), [
    'As the table stands, a win would put Arsenal 6 points clear at the top of the Premier League.',
    'Arsenal’s opponents Fulham are 2nd in the Premier League.',
    'Arsenal beat Fulham 3–0 when they met in December.']);
  assert.deepEqual(points([fact(e, 3, 'next', { when: 'at 8:30 pm' })], [e], season(STORY)).map(p => p.text), [
    'Fulham’s opponents Arsenal are 1st in the Premier League and have won 3 in a row.',
    'Arsenal beat Fulham 3–0 when they met in December.'], 'and nothing where a win would move nobody');
});

test('what a win would do waits while an earlier match is being played', () => {
  const on = ev('8', 0, 1, 'in', '2026-12-31T15:00Z'), e = ev('9', 0, 3, 'pre', '2027-01-01T15:00Z');
  const said = points([fact(e, 0, 'next', { when: 'at 8:30 pm' })], [on, e], season(STORY)).map(p => p.text);
  assert.equal(said.some(t => /a win would/.test(t)), false);
  assert.equal(said.length, 2);
});

test('a place a tie leaves open is not told, where goals do not settle it', () => {
  const level = [[0, 1, 1, 0, '2026-12-01'], [2, 3, 5, 0, '2026-12-01']];
  assert.deepEqual(tableFrom(season(level), level).map(r => r.place), [2, 3, 1, 4]);
  assert.deepEqual(tableFrom(season(level, { league: 'soccer/esp.1' }), level).map(r => r.place), [null, null, null, null]);
});

test('points a side was docked stay docked when the table is counted back', () => {
  const s = season(STORY); s.teams[0].pts -= 6;
  assert.equal(tableFrom(s, STORY.slice(0, 5))[0].pts, 3);
});

test('a series between two countries says where it stands, and when one match settles it', () => {
  const ind = (id, title, state, date, note = '') => ({ id, league: 'cricket/1', sport: 'cricket', title, state, date, note, teams: [{ id: '6', name: 'India' }, { id: '9', name: 'Zimbabwe' }] });
  const one = ind('1', '1st T20I', 'post', '2026-12-28T08:00Z', 'India led the 3-match series 1-0'), two = ind('2', '2nd T20I', 'pre', '2026-12-30T08:00Z'), test1 = ind('3', '1st Test', 'pre', '2027-01-01T08:00Z');
  const f = (e, kind) => ({ ev: e, comp: 'Zimbabwe tour of India', own: 1, team: '6', kind, when: 'at 2 pm' });
  const say = (...fs) => pointsOf({ facts: fs }, [one, two, test1], new Map(), SPAN, new Set()).map(p => p.text);
  assert.deepEqual(say(f(one, 'done')), ['India lead the 3-match T20I series 1–0.']);
  assert.deepEqual(say(f(two, 'next')), ['India lead the 3-match T20I series 1–0. India would win the series by winning this one.']);
  assert.deepEqual(say(f(test1, 'next')), [], 'the T20s are not the Tests');
});

test('wording is held to what is known of the side it is about', () => {
  const pts = [
    { claims: [{ who: 'Arsenal', text: 'are top of the Premier League, 6 points clear of Manchester City' }, { who: 'Manchester City', text: '' }] },
    { claims: [{ who: 'Arsenal', text: 'are unbeaten in 13 Premier League matches' }] },
    { claims: [{ who: 'Manchester United', text: 'went up from 20th to 15th in the Premier League' }] },
    { claims: [{ who: 'Ipswich Town', text: 'are 20th in the Premier League' }, { who: 'Ipswich Town', text: 'are without a win in 12 matches' }] },
    { claims: [{ who: 'Everton', text: 'have lost 3 in a row' }] },
  ];
  const listed = [{ who: 'Arsenal', text: 'beat' }, { who: 'Fulham', text: 'lost' }, { who: 'Everton', text: 'beat' }];
  for (const ok of [
    'Arsenal are six points clear of Manchester City at the top of the Premier League, and are unbeaten in 13.',
    'Arsenal beat Fulham to go six points clear at the top. They have not lost in the league for weeks.'.split('. ')[0] + '.',
    'Manchester United climbed from 20th to 15th. Ipswich Town, without a win in 12 matches, sit 20th.',
    'Everton have lost three in a row.',
    'Arsenal are unbeaten in 13 and are 6 points clear of Manchester City.']) assert.equal(keepsTo(ok, pts, listed), true, ok);
  for (const no of [
    'Manchester City are six points clear of Arsenal.',
    'Arsenal are 13 points clear at the top.',
    'Arsenal are unbeaten in 12.',
    'Manchester United dropped from 20th to 15th.',
    'Manchester United are 20th.'.replace('20th', '14th'),
    'Arsenal have won six in a row.',
    'Everton have won three in a row.',
    'Ipswich Town are unbeaten in 12 matches.',
    'Arsenal are favourites for the title.',
    'Manchester United are in a relegation fight.',
    'Arsenal are unbeaten in 13 and Manchester City are six points clear.',
    'Ipswich Town beat Fulham and are six points clear of Arsenal.',
    'Arsenal lost to Fulham.']) assert.equal(keepsTo(no, pts, listed), false, no);
});

test('what it says itself would pass its own test', () => {
  const a = ev('1', 3, 2, 'post', '2026-12-28T15:00Z'), b = ev('9', 0, 3, 'pre', '2027-01-01T15:00Z'), s = season(STORY);
  for (const t of [0, 2, 3]) for (const [e, kind] of [[a, 'done'], [b, 'next']]) for (const p of points([fact(e, t, kind, { when: 'at 8:30 pm' })].filter(f => f.ev.teams.some(x => x.id === String(t))), [a, b], s)) assert.equal(keepsTo(p.text, [p]), true, p.text);
});

test('the ways a newsreader would put it all pass, and their wrong twins do not', () => {
  const pts = [
    { claims: [{ who: 'Manchester United', text: 'a win would move up take Manchester United from 15th to 13th' }] },
    { claims: [{ who: 'Brighton & Hove Albion', text: 'are 3rd in the Premier League' }, { who: 'Brighton & Hove Albion', text: 'are unbeaten in 6 matches' }] },
    { claims: [{ who: 'Arsenal', text: 'a win would move up put Arsenal 9 points clear at the top' }] },
    { claims: [{ who: 'Ipswich Town', text: 'are 20th in the Premier League bottom' }, { who: 'Ipswich Town', text: 'are without a win in 12 matches' }] },
    { claims: [{ who: 'Brentford', text: 'drew 1–1 when they met in December' }, { who: 'Arsenal', text: 'drew 1–1 when they met in December' }] },
    { claims: [{ who: 'India', text: 'won the 3-match T20I series 3–0' }] },
  ];
  const listed = ['Manchester United', 'Brighton & Hove Albion'].map(who => ({ who, text: 'at 6 pm' }));
  for (const ok of [
    'Manchester United could climb from 15th to 13th with a win over Brighton & Hove Albion, who are 3rd and unbeaten in six.',
    'Manchester United visit third-placed Brighton at 6 pm, and a win would lift them to 13th.',
    'Victory would take Manchester United from 15th to 13th.',
    'A win at Brighton & Hove Albion would take Manchester United up to 13th.',
    'Arsenal host Ipswich Town, and victory would put them nine points clear at the top.',
    'Arsenal meet Ipswich Town, the league’s bottom club.',
    'Manchester United visit Brighton & Hove Albion, 3rd in the table.',
    'Arsenal would go nine points clear at the top by beating Ipswich Town, who are bottom and without a win in 12.',
    'Arsenal can move nine points clear against bottom side Ipswich Town.',
    'Ipswich Town (20th) have not won in 12 matches.',
    'Brighton & Hove Albion have not lost in six.',
    'Arsenal and Brentford drew 1–1 when they met in December.',
    'India swept the three-match T20I series 3–0.']) assert.equal(keepsTo(ok, pts, listed), true, ok);
  for (const no of [
    'Manchester United climbed from 15th to 13th.',
    'A win over Manchester United would take Brighton & Hove Albion up to 13th.',
    'Ipswich Town host Arsenal, the league’s bottom club.',
    'Brighton & Hove Albion host Manchester United, 3rd in the table.',
    'Manchester United, who are 3rd, visit Brighton & Hove Albion.',
    'Manchester United could climb to 3rd with a win over Brighton & Hove Albion.',
    'Third-placed Manchester United visit Brighton.',
    'Arsenal are nine points clear at the top.',
    'Arsenal would go nine points clear by beating Ipswich Town, who are unbeaten in 12.',
    'Ipswich Town have not lost in 12 matches.',
    'Brentford drew 2–2 with Arsenal in December.',
    'India lost the series 3–0.']) assert.equal(keepsTo(no, pts, listed), false, no);
});
