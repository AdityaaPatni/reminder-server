'use strict';
/* The alerts no single scoreboard answer contains: the toss, a close finish,
   the line-ups, what a result means for the series, and the morning list. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sports = require('../backend/sports.js');
const { seriesAfter, sideNamed } = require('../backend/series.js');
const webpush = require('../backend/node_modules/web-push');
const { football, cricket, noPrefs } = require('./helpers.js');
const { compose, diffEvent, snapshotOf, tossOf, tightFinish, scorersOf, migratePrefs, tabFor } = sports;

const side = (id, name, score = '', over = {}) => ({ id, name, short: name, abbr: name.slice(0, 3).toUpperCase(), score, wickets: null, home: false, logo: '', ...over });
const T20 = (score, over = {}) => cricket({ teams: [side('6', 'India', '191/8 (20 ov)'), side('8', 'Sri Lanka', score)], ...over });
const said = (ev, alerts) => { const { title, body } = compose(ev, alerts); return [title, ...body.split('\n')]; };

test('the toss is told once, in whole names', () => {
  const before = T20('', { summary: '' }), after = T20('', { summary: 'Sri Lanka won toss &amp; fielded' });
  after.teams[0].score = before.teams[0].score = '';
  const prev = snapshotOf(before);
  const [alert, ...rest] = diffEvent(prev, after, true);
  assert.equal(rest.length, 0);
  assert.deepEqual(said(after, [alert]), ['Toss · India v Sri Lanka', 'Sri Lanka won and bowl first', 'Test series']);
  const next = snapshotOf(after, prev);
  assert.deepEqual(diffEvent(next, { ...after, summary: 'India 12/0' }, true), []);
  assert.deepEqual(diffEvent(snapshotOf({ ...after, summary: 'x' }, next), after, true), [], 'not again when the line comes back');
  const { toss, close, ...old } = prev;
  assert.deepEqual(diffEvent(old, after, true), [], 'a record from before this existed cannot say');
  const bbl = cricket({ summary: 'Sixers won toss & batted', teams: [side('1', 'Sydney Sixers'), side('2', 'Sydney Thunder')] });
  assert.equal(tossOf(bbl), 'Sydney Sixers won and bat first');
});

test('a tight finish is one in the balance, not one already settled', () => {
  const at = (score, balls, of = 20) => tightFinish(T20(`${score} (${balls}/${of} ov, target 192)`));
  assert.equal(at('174/6', '18.3'), '18 needed from 9 balls');
  assert.equal(at('190/6', '19.5'), '2 needed from 1 ball');
  assert.equal(at('174/6', '12.0'), '', 'too early');
  assert.equal(at('189/2', '16.0'), '', 'won');
  assert.equal(at('120/8', '18.0'), '', 'lost');
  assert.equal(at('174/10', '18.3'), '', 'all out');
  const ev = T20('174/6 (18.3/20 ov, target 192)', { leagueLabel: 'Sri Lanka tour of India 2026/27' });
  const prev = snapshotOf(T20('160/6 (15.0/20 ov, target 192)'));
  const alerts = diffEvent(prev, ev, true);
  assert.deepEqual(said(ev, alerts), ['Tight finish · Sri Lanka 174/6', '18 needed from 9 balls', 'v India · 18.3 overs']);
  assert.deepEqual(diffEvent(snapshotOf(ev, prev), ev, true), []);
});

test('the overs are said only when they belong to the score above them', () => {
  const ev = T20('93/3 (12.1/20 ov, target 192)', { leagueLabel: '' });
  assert.deepEqual(said(ev, [{ kind: 'wicket', what: 'Wicket', who: 'X 8 (7)', line: 'Sri Lanka 93/4' }]).pop(), 'v India');
});

test('a cricket result is its own headline, with the series under it', () => {
  const ev = T20('161/7', { state: 'post', summary: 'India won by 30 runs' });
  assert.deepEqual(said(ev, [{ kind: 'final', what: 'Match over', who: ev.summary, extra: ['India win the series 3–0', 'Player of the match: Arshdeep Singh'] }]),
    ['India won by 30 runs', 'India 191/8 · Sri Lanka 161/7', 'India win the series 3–0', 'Player of the match: Arshdeep Singh', 'Test series']);
  const w = cricket({ state: 'post', teams: [side('a', 'South Africa Women', '224 (41 ov, target 379)'), side('b', 'India Women', '378/5 (50 ov)')] });
  assert.deepEqual(said(w, [{ kind: 'final', what: 'Match over', who: 'IND Women won by 5 wkts (15b rem)' }]).slice(0, 3),
    ['India Women won by 5 wickets', 'South Africa Women 224 (41 overs)', 'India Women 378/5 (50 overs)']);
});

test('the series is counted with the result that has just come in', () => {
  const teams = [side('6', 'India'), side('8', 'Sri Lanka')];
  const m = (id, state, summary = '') => ({ id, state, summary, teams });
  const now = { id: '3', teams, summary: 'India won by 30 runs' };
  const after = (list, over = {}) => seriesAfter({ tour: true, matches: list, ...over }, now);
  assert.equal(after([m('1', 'post', 'India won by 5 wkts'), m('2', 'post', 'SL won by 9 runs'), m('3', 'in')]), 'India win the series 2–1');
  assert.equal(after([m('1', 'post', 'SL won by 9 runs'), m('3', 'in'), m('4', 'pre')]), 'Series level 1–1');
  assert.equal(after([m('3', 'in'), m('4', 'pre'), m('5', 'pre')]), 'India lead the series 1–0');
  assert.equal(after([m('1', 'post', 'India won by 5 wkts'), m('3', 'in'), m('4', 'pre')]), 'India win the series 2–0', 'won with one to play');
  assert.equal(after([m('1', 'post', 'SL won by 9 runs'), m('2', 'post', 'Match drawn'), m('3', 'in')]), 'Series drawn 1–1');
  assert.equal(after([m('1', 'post', 'Result to follow'), m('3', 'in')]), '', 'one unread result, and nothing is claimed');
  assert.equal(after([m('1', 'post', 'India won by 5 wkts'), m('3', 'in')], { tour: false }), '', 'a league meeting twice is no series');
  assert.equal(sideNamed('NZ Women', [side('1', 'New Zealand Women'), side('2', 'Bangladesh Women')]).id, '1');
  assert.equal(sideNamed('Sydney', [side('1', 'Sydney Sixers'), side('2', 'Sydney Thunder')]), null);
});

test('scorers are listed only when they add up to the score', () => {
  const ev = football({ state: 'post', teams: football().teams.map((t, i) => ({ ...t, score: i ? '1' : '2' })) });
  const goal = (player, clock, teamId, typeText = 'Goal') => ({ typeText, clock, teamId, players: [player] });
  const all = [goal('Bukayo Saka', "9'", '359'), goal('Cole Palmer', "33'", '363'), goal('Bukayo Saka', "67'", '359')];
  assert.equal(scorersOf(ev, all), 'Saka 9′, 67′ · Palmer 33′');
  assert.equal(scorersOf(ev, all.slice(1)), '');
});

/* ------------------------------------------------------- through the poller */

function rig(t, { events, prefs, now = Date.UTC(2026, 11, 30, 2, 31), fixtures = [], summary = {}, series = null }) {
  const pushed = [];
  t.mock.method(webpush, 'sendNotification', async (_s, body) => { pushed.push(JSON.parse(body)); });
  t.mock.timers.enable({ apis: ['Date'], now });
  sports.__liveCache.clear(); t.after(() => sports.__liveCache.clear());
  const store = { sportsSubs: { a: { subscription: { endpoint: 'https://push/a' }, prefs: noPrefs({ morning: { on: false }, ...prefs }) } } };
  const box = { events, summary, asked: 0 };
  const svc = sports.createSportsService({ store, persist() {},
    discovery: { competitions: async () => [], leaguesForTeams: async () => [], scanLeagues: async () => [], directory: () => [],
      fixtures: async feed => { if (box.down) throw new Error('503'); return fixtures.filter(f => (feed === 'soccer') === (f.sport === 'football')); } },
    leagueEvents: async () => box.events, summaryOf: async () => { box.asked += 1; return box.summary; }, seriesOf: async () => series });
  return { svc, store, pushed, box, tick: m => t.mock.timers.tick(m * 60000) };
}
const ELEVEN = { rosters: [['359', 'Arsenal', '4-3-3'], ['363', 'Chelsea', '4-2-3-1']].map(([id, n, formation]) =>
  ({ team: { id, displayName: n }, formation, roster: [{ starter: true, athlete: { id: '1', displayName: 'X' } }] })) };

test('line-ups are told once, when they come out, to who follows the team', async t => {
  const now = Date.UTC(2026, 11, 30, 2, 31);
  const ev = football({ state: 'pre', date: new Date(now + 75 * 60000).toISOString(), teams: football().teams.map(x => ({ ...x, score: '' })) });
  const r = rig(t, { now, events: [ev], prefs: { leagues: ['soccer/eng.1'], follow: { football: ['359'], cricket: [] } } });
  await r.svc.poll(); r.tick(3); await r.svc.poll();
  assert.equal(r.box.asked > 0, true);
  assert.deepEqual(r.pushed, []);
  r.box.summary = ELEVEN; r.tick(3); await r.svc.poll(); r.tick(3); await r.svc.poll();
  assert.equal(r.pushed.length, 1);
  assert.equal(r.pushed[0].title, 'Line-ups out · Arsenal v Chelsea');
  assert.equal(r.pushed[0].body, 'Arsenal 4-3-3\nChelsea 4-2-3-1\nPremier League');
  assert.equal(r.pushed[0].tab, 'lineups');
  assert.equal(tabFor(ev, 'lineup'), 'lineups');
});

test('a league followed for its scores does not buzz for every line-up', async t => {
  const now = Date.UTC(2026, 11, 30, 2, 31);
  const ev = football({ state: 'pre', date: new Date(now + 75 * 60000).toISOString() });
  const r = rig(t, { now, events: [ev], prefs: { leagues: ['soccer/eng.1'] } });
  await r.svc.poll(); r.box.summary = ELEVEN; r.tick(3); await r.svc.poll();
  assert.equal(r.box.asked, 0, 'nor is ESPN asked');
  assert.deepEqual(r.pushed, []);
});

test('a result arrives with the series, and without it if that cannot be had', async t => {
  const live = T20('160/7', { id: '3', leagueLabel: 'Sri Lanka tour of India 2026/27' });
  const done = { ...live, state: 'post', summary: 'India won by 30 runs' };
  const series = { tour: true, matches: [{ id: '1', state: 'post', summary: 'India won by 5 wkts', teams: live.teams }, { id: '3', state: 'in', teams: live.teams }] };
  const r = rig(t, { events: [live], prefs: { leagues: ['cricket/24286'] }, series });
  r.store.sportsSnap = {}; await r.svc.poll();
  r.box.events = [done]; await r.svc.poll();
  assert.equal(r.pushed.length, 1);
  assert.equal(r.pushed[0].title, 'India won by 30 runs');
  assert.match(r.pushed[0].body, /\nIndia win the series 2–0/);
});

test('the morning list comes once, at its hour, in the phone’s own time', async t => {
  const fx = (id, hours, a, b, sport = 'football') => ({ id, sport, league: 'soccer/eng.1', leagueLabel: 'Premier League', state: 'pre',
    date: new Date(Date.UTC(2026, 11, 30) + hours * 3600000).toISOString(), teams: [side('359', a), side(id + 'x', b)] });
  const r = rig(t, { now: Date.UTC(2026, 11, 30, 2, 0), events: [], prefs: { tz: -330, morning: { on: true, at: 8 }, follow: { football: ['359'], cricket: [] } },
    fixtures: [fx('9', 15, 'Arsenal', 'Fulham'), fx('7', 12.5, 'Arsenal', 'Chelsea'), fx('8', 60, 'Arsenal', 'Leeds'), { ...fx('6', 13, 'A', 'B'), teams: [side('1', 'A'), side('2', 'B')] }] });
  await r.svc.poll();
  assert.deepEqual(r.pushed, [], 'half past seven');
  r.box.down = true; r.tick(31); await r.svc.poll();
  assert.deepEqual(r.pushed, [], 'no fixtures to be had, so it is asked again');
  r.box.down = false; r.tick(3); await r.svc.poll(); r.tick(3); await r.svc.poll();
  assert.equal(r.pushed.length, 1);
  assert.equal(r.pushed[0].title, '2 matches today');
  assert.equal(r.pushed[0].body, '6 pm  Arsenal v Chelsea\n8:30 pm  Arsenal v Fulham');
  r.tick(24 * 60); await r.svc.poll();
  assert.equal(r.pushed.length, 1, 'the next day has none left to tell');
});

test('a kick-off after midnight is tonight, not today', async t => {
  const fx = (id, hours) => ({ id, sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League', state: 'pre',
    date: new Date(Date.UTC(2026, 11, 30) + hours * 3600000).toISOString(), teams: [side('359', 'Arsenal'), side(id, 'Leeds')] });
  const prefs = { tz: -330, morning: { on: true, at: 8 }, follow: { football: ['359'], cricket: [] } };
  const one = rig(t, { events: [], prefs, fixtures: [fx('7', 20)] });
  await one.svc.poll();
  assert.deepEqual([one.pushed[0].title, one.pushed[0].body, one.pushed[0].tab], ['Arsenal v Leeds', 'Tonight at 1:30 am\nPremier League', 'preview']);
  t.mock.restoreAll(); t.mock.timers.reset();
  const two = rig(t, { events: [], prefs, fixtures: [fx('7', 20), fx('8', 12)] });
  await two.svc.poll();
  assert.equal(two.pushed[0].title, '2 matches today and tonight');
});

test('the morning list is on at eight for a phone that never chose, and stays off once off', () => {
  assert.deepEqual(migratePrefs({}).morning, { on: true, at: 8 });
  assert.deepEqual(migratePrefs({ morning: { on: false, at: 6 } }).morning, { on: false, at: 6 });
  for (const k of ['toss', 'close']) assert.equal(migratePrefs({}).cricket[k], true);
  assert.equal(migratePrefs({}).football.lineup, true);
});

test('full time says how your prediction did, and still fits', async t => {
  const now = Date.UTC(2026, 11, 30, 2, 31), ev = football({ date: new Date(now - 6000000).toISOString() });
  const picks = { 401: { l: 'soccer/eng.1', d: ev.date, n: ['Arsenal', 'Chelsea'], s: [1, 0] } };
  const r = rig(t, { now, events: [ev], prefs: { leagues: ['soccer/eng.1'], picks } });
  await r.svc.poll(); r.tick(1);
  r.box.events = [football({ ...ev, state: 'post', detail: 'FT', clock: '' })]; await r.svc.poll();
  const said = r.pushed.find(p => /^Full time/.test(p.title)).body.split('\n');
  assert.equal(said.at(-1), 'You said 1\u20130: exactly right, 3 points');
  assert.ok(said.length <= 4);
});
