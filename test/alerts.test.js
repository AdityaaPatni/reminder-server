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
  assert.deepEqual(said(ev, alerts), ['Tight finish · Sri Lanka 174/6', '18 needed from 9 balls', '174/6 in 18.3 of 20 overs', 'v India']);
  assert.deepEqual(diffEvent(snapshotOf(ev, prev), ev, true), []);
});

test('the overs are said only when they belong to the score above them', () => {
  const ev = T20('93/3 (12.1/20 ov, target 192)', { leagueLabel: '' });
  assert.deepEqual(said(ev, [{ kind: 'wicket', what: 'Wicket', who: 'X 8 (7)', line: 'Sri Lanka 93/4' }]).pop(), 'v India');
});

test('a cricket result is its own headline, with the series under it', () => {
  const ev = T20('161/7 (20 ov, target 192)', { state: 'post', summary: 'India won by 30 runs' });
  assert.deepEqual(said(ev, [{ kind: 'final', what: 'Match over', who: ev.summary, extra: ['India win the series 3–0', 'Player of the match: Arshdeep Singh'] }]),
    ['India won by 30 runs', 'India 191/8 in 20 overs', 'Sri Lanka 161/7 in 20 overs', 'India win the series 3–0', 'Player of the match: Arshdeep Singh']);
  const w = cricket({ state: 'post', teams: [side('a', 'South Africa Women', '224 (41 ov, target 379)'), side('b', 'India Women', '378/5 (50 ov)')] });
  assert.deepEqual(said(w, [{ kind: 'final', what: 'Match over', who: 'IND Women won by 5 wkts (15b rem)' }]).slice(0, 3),
    ['India Women won by 5 wickets', 'India Women 378/5 in 50 overs', 'South Africa Women 224 in 41 overs']);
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

function rig(t, { events, prefs, now = Date.UTC(2026, 11, 30, 2, 31), fixtures = [], days = [], ai = null, season = null, summary = {}, series = null }) {
  const pushed = [];
  t.mock.method(webpush, 'sendNotification', async (_s, body) => { pushed.push(JSON.parse(body)); });
  t.mock.timers.enable({ apis: ['Date'], now });
  sports.__liveCache.clear(); t.after(() => sports.__liveCache.clear());
  const store = { sportsSubs: { a: { subscription: { endpoint: 'https://push/a' }, prefs: noPrefs({ morning: { on: false }, evening: { on: false }, ...prefs }) } } };
  const box = { events, summary, asked: 0 };
  const svc = sports.createSportsService({ store, persist() {},
    discovery: { competitions: async () => [], leaguesForTeams: async () => [], scanLeagues: async () => [], directory: () => [],
      fixtures: async feed => { if (box.down) throw new Error('503'); return fixtures.filter(f => (feed === 'soccer') === (f.sport === 'football')); } },
    ...(ai ? { ai } : {}), season: season || { offers: () => false }, dayFeed: async sport => (sport === 'soccer' ? [{ events: days }] : []),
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

/* Arsenal first on nine points, Chelsea second on six. */
const RACE = () => { const at = (id, name, pts) => ({ id, name, pts });
  return { offers: l => l === 'soccer/eng.1', get: async () => ({ league: 'soccer/eng.1', teams: [at('359', 'Arsenal', 9), at('363', 'Chelsea', 6), at('2x', 'Fulham', 3), at('1x', 'Leeds', 0)],
    story: [[0, 3, 1, 0, '2026-12-01'], [1, 3, 1, 0, '2026-12-02'], [0, 1, 2, 0, '2026-12-08'], [2, 3, 1, 0, '2026-12-09'], [1, 2, 2, 0, '2026-12-16'], [0, 2, 2, 1, '2026-12-30']] }) }; };
test('an alert has the score, and then what it changed', async t => {
  const fx = (id, at, state, b, x = '', y = '', bid = id + 'x') => ({ id, sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League', state, date: at, summary: '', teams: [side('359', 'Arsenal', x), side(bid, b, y)] });
  const days = [fx('2', '2026-12-30T12:30Z', 'post', 'Fulham', '2', '1'), fx('3', '2026-12-31T15:00Z', 'pre', 'Chelsea', '', '', '363')];
  const r = rig(t, { now: Date.UTC(2026, 11, 30, 15, 31), events: [], days, season: RACE(), prefs: { tz: -330, evening: { on: true, at: 21 }, follow: { football: ['359'], cricket: [] } } });
  await r.svc.poll(); r.tick(1); await r.svc.poll();
  assert.deepEqual(r.pushed.map(p => p.body), ['Arsenal beat Fulham 2–1.\nArsenal are top of the Premier League, 3 points clear of Chelsea. Arsenal have won 3 in a row.\nTomorrow: Arsenal play Chelsea at 8:30 pm. As the table stands, a win would put Arsenal 6 points clear at the top of the Premier League.']);
});

test('the evening says how today went and what is tomorrow, and a Sunday’s the week', async t => {
  const fx = (id, at, state, a, b, x = '', y = '') => ({ id, sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League', state, date: at, summary: '', teams: [side('359', a, x), side(id + 'x', b, y)] });
  const days = [fx('1', '2026-12-29T15:00Z', 'post', 'Arsenal', 'Leeds', '0', '0'), fx('2', '2026-12-30T12:30Z', 'post', 'Arsenal', 'Fulham', '2', '1'), fx('3', '2026-12-31T15:00Z', 'pre', 'Arsenal', 'Chelsea'), fx('4', '2027-01-05T15:00Z', 'pre', 'Arsenal', 'Everton')];
  const prefs = { tz: -330, morning: { on: true, at: 8 }, evening: { on: true, at: 21 }, follow: { football: ['359'], cricket: [] } };
  const r = rig(t, { now: Date.UTC(2026, 11, 30, 15, 31), events: [], prefs, days });
  await r.svc.poll(); r.tick(3); await r.svc.poll();
  assert.deepEqual(r.pushed.map(p => [p.title, p.body, p.tab, p.url]), [['Today in sport', 'Arsenal beat Fulham 2–1.\nTomorrow: Arsenal play Chelsea at 8:30 pm.', 'recap', '/sports.html?t=recap']]);
  t.mock.restoreAll(); t.mock.timers.reset();
  const s = rig(t, { now: Date.UTC(2027, 0, 3, 15, 31), events: [], prefs, days });
  await s.svc.poll();
  assert.deepEqual([s.pushed[0].title, s.pushed[0].body], ['Your week in sport', 'Arsenal beat Fulham 2–1. Arsenal and Leeds drew 0–0.\nLater this week: Arsenal play Everton on Tuesday 5 Jan at 8:30 pm.']);
  t.mock.restoreAll(); t.mock.timers.reset();
  const m = rig(t, { now: Date.UTC(2026, 11, 31, 2, 31), events: [], prefs, days });
  await m.svc.poll();
  assert.deepEqual([m.pushed[0].title, m.pushed[0].body], ['How yesterday went', 'Arsenal beat Fulham 2–1.']);
  t.mock.restoreAll(); t.mock.timers.reset();
  const h = rig(t, { now: Date.UTC(2026, 11, 30, 15, 31), events: [], prefs: { ...prefs, hideScores: true }, days });
  await h.svc.poll();
  assert.deepEqual([h.pushed[0].title, h.pushed[0].body], ['Tomorrow in sport', 'Arsenal play Chelsea at 8:30 pm.'], 'hidden scores stay hidden');
});

test('the evening one waits for the AI without holding a goal up', async t => {
  const days = [{ id: '3', sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League', state: 'pre', date: '2026-12-31T15:00Z', summary: '', teams: [side('359', 'Arsenal'), side('363', 'Chelsea')] }];
  const words = 'A win would put Arsenal six points clear at the top.';
  let done, asked = 0;
  const ai = { on: true, recap: () => { asked += 1; return new Promise(r => { done = r; }); } };
  const r = rig(t, { now: Date.UTC(2026, 11, 30, 15, 31), events: [], ai, days, season: RACE(), prefs: { tz: -330, evening: { on: true, at: 21 }, follow: { football: ['359'], cricket: [] } } });
  await r.svc.poll();
  assert.deepEqual(r.pushed, [], 'the poll came back before the AI did');
  done({ tomorrow: words });
  await new Promise(setImmediate); r.tick(1); await r.svc.poll(); r.tick(1); await r.svc.poll();
  assert.deepEqual(r.pushed.map(p => [p.title, p.body]), [['Tomorrow in sport', 'Arsenal play Chelsea at 8:30 pm. ' + words]]);
  assert.equal(asked, 1);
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

/* -- the runs, the overs, and what is left to get -- */

const detail = require('../backend/sportsDetail.js');
const ball = (sequence, over = {}) => ({ sequence, period: 2, periodText: '2nd innings', team: { id: '8', displayName: 'Sri Lanka' }, homeScore: '0', awayScore: '142/4',
  playType: { description: 'no run' }, batsman: {}, bowler: {}, innings: { runs: 142, target: 180, ballLimit: 120, remainingBalls: 22, leadBy: 0, trailBy: 0 }, over: { overs: 16.2, limit: 20 }, ...over });
const out = { playType: { description: 'out' }, batsman: { athlete: { id: '1', displayName: 'Pavan Rathnayake' }, totalRuns: 8, faced: 7 }, bowler: { athlete: { id: '2', displayName: 'Nitish Kumar Reddy' } } };
const afterBall = (b, ev = T20('1/0 (0.1/20 ov, target 180)'), from = {}) => said(ev, detail.diffCricket(ev, detail.diffCricket(ev, null, [ball(1, from)], 1).state, [ball(2, b)], 1).alerts);

test('a wicket in a chase says the runs, the overs, and what is needed from how many balls', () => {
  assert.deepEqual(afterBall(out), ['Wicket · Sri Lanka 142/4', 'Pavan Rathnayake 8 off 7 balls', 'Bowler Nitish Kumar Reddy', '142/4 in 16.2 of 20 overs', '38 needed from 22 balls']);
  assert.deepEqual(afterBall({ ...out, innings: { runs: 142 }, over: { overs: 15.6, limit: 20 } }).slice(3), ['142/4 in 16 of 20 overs', 'v India · Test series'], 'nothing to chase, and a finished over is whole');
  assert.deepEqual(afterBall({ ...out, awayScore: '112/10', innings: { runs: 112, target: 180, ballLimit: 120, remainingBalls: 20 }, over: { overs: 16.4, limit: 20 } }).slice(3),
    ['All out for 112 in 16.4 overs', 'v India · Test series'], 'nobody is left to get them');
});

test('a Test says the lead, the deficit, or what is left to win', () => {
  const of = (more, overs = 45) => afterBall({ ...out, innings: { runs: 142, ballLimit: 0, remainingBalls: 0, ...more }, over: { overs, limit: 0 } }).slice(3);
  assert.deepEqual(of({ trailBy: 41 }), ['142/4 in 45 overs', 'Trail by 41 runs']);
  assert.deepEqual(of({ leadBy: 1 }), ['142/4 in 45 overs', 'Lead by 1 run']);
  assert.deepEqual(of({ target: 180 }), ['142/4 in 45 overs', '38 needed to win']);
});

test('a chase begins with its target, and never with a side cut to initials', () => {
  const ev = T20('1/0 (0.1/20 ov, target 165)'); ev.teams[1].name = 'Melbourne Renegades'; ev.teams[1].short = 'MR';
  const first = { team: { id: '8', displayName: 'Melbourne Renegades' }, awayScore: '2/0', innings: { runs: 2, target: 165, ballLimit: 120, remainingBalls: 119 }, over: { overs: 0.1, limit: 20 } };
  assert.deepEqual(afterBall(first, ev, { period: 1, periodText: '1st innings' }),
    ['Melbourne Renegades 2/0', '2nd innings · Target 165 from 20 overs', '2/0 in 0.1 of 20 overs', '163 needed from 119 balls', 'v India · Test series']);
});

test('the board says the overs of both sides, and the sweep can do without the balls', () => {
  const c = (id, name, score, ls) => ({ id, score, team: { id, displayName: name, shortDisplayName: name, abbreviation: name.slice(0, 3) }, linescores: ls });
  const ev = sports.normalizeEvent('cricket/8044', { id: '9', competitions: [{ status: { type: { state: 'in' } }, competitors: [
    c('1', 'Heat', '106/1 (13/20 ov, target 156)', [{ isBatting: false, overs: 20, runs: 0 }, { isBatting: true, overs: 13, runs: 106 }]),
    c('2', 'Hurricanes', '155/7', [{ isBatting: true, overs: 20, runs: 155 }, { isBatting: false, overs: 13, runs: 0 }])] }] });
  assert.deepEqual(ev.teams.map(t => t.overs), ['13', '20']);
  assert.deepEqual(said(ev, [{ kind: 'wicket', what: 'Wicket', line: 'Heat 106/1' }]).slice(1, 3), ['106/1 in 13 of 20 overs', '50 needed from 42 balls']);
  assert.equal(sports.brief(ev), 'HEA 106/1, need 50 from 42 balls'.replace('HEA', ev.teams[0].abbr));
});

test('a goal in a second leg says how the tie stands, and half-time who scored', async () => {
  const ev = football({ league: 'soccer/uefa.champions' });
  const first = { id: '300', date: '2026-02-10', statusType: { state: 'post' }, competitors: [{ homeAway: 'home', score: '2', team: { id: '363', displayName: 'Chelsea' } }, { homeAway: 'away', score: '1', team: { id: '359', displayName: 'Arsenal' } }] };
  const summary = leg => ({ header: { competitions: [{ series: [{ totalCompetitions: 2, leg, title: 'Semi-final', events: [{ id: '300' }, { id: '401' }] }] }] }, seasonseries: [{ events: [first] }] });
  const svc = leg => sports.createSportsService({ store: { sportsSubs: {} }, persist() {}, summaryOf: async () => summary(leg) });
  const goal = { kind: 'goal', what: 'Goal', who: 'Saka', line: 'Arsenal 3–0 Chelsea' };
  await svc(2).footballMore(ev, [goal]);
  assert.deepEqual(goal.more, ['Arsenal lead 4–2 on aggregate'], 'from the score in the alert, which the board has not reached');
  const other = { ...goal, more: undefined };
  await svc(1).footballMore(ev, [other]);
  assert.equal(other.more, undefined, 'a first leg has no total yet');
  let asked = 0;
  await sports.createSportsService({ store: { sportsSubs: {} }, persist() {}, summaryOf: async () => { asked++; return summary(2); } }).footballMore(football(), [{ ...goal }]);
  assert.equal(asked, 0, 'a league match has no second leg to ask about');
});
