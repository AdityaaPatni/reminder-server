'use strict';
/* The three things that look past today: how a season may finish, any other
   day's matches, and what somebody said a match would finish. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService, keepFew } = require('../backend/sports.js');
const { createSeason, strengths, startingFrom, zonesOf } = require('../backend/season.js');
const { cleanPicks, pointsFor, pickLine } = require('../backend/picks.js');
const { football, cricket, noPrefs } = require('./helpers.js');

const IDS = Array.from({ length: 10 }, (_, i) => String(i + 1));
/** A league where the lower the number the better the side, home and away. */
const round = (ids = IDS) => ids.flatMap(h => ids.filter(a => a !== h).map(a => [h, a, Number(h) < Number(a) ? 3 : 1, Number(h) < Number(a) ? 0 : 2]));
const even = ids => ({ attack: ids.map(() => 1), defence: ids.map(() => 1) });

test('a side that keeps winning is rated above one that keeps losing', () => {
  const s = strengths(round(), IDS, even(IDS));
  assert.ok(s.attack[0] > s.attack[9] && s.defence[0] < s.defence[9]);
  assert.ok(Math.abs(s.attack.reduce((a, b) => a + b) / 10 - 1) < 1e-9);
  const none = strengths([], IDS, even(IDS));
  assert.deepEqual([none.attack[0], none.home, none.away], [1, 1.5, 1.2], 'nothing played says nothing');
});

test('a season starts from most of the last one, and a promoted side a little below par', () => {
  const s = startingFrom(round(), ['1', '10', 'new']);
  assert.ok(s.attack[0] > 1 && s.attack[1] < 1);
  assert.deepEqual([s.attack[2], s.defence[2]], [.88, 1.12]);
  assert.deepEqual(startingFrom([], ['1']).attack, [1]);
});

test('each league\'s own rules say how many go up and how many go down', () => {
  const table = (n, top, low) => Array.from({ length: n }, (_, i) => ({ note: i < top.length ? top[i] : low[i - (n - low.length)] || '' }));
  const CL = 'Champions League', R = 'Relegation';
  assert.deepEqual(zonesOf(table(20, [CL, CL, CL, CL, 'Europa League'], [R, R, R])), { up: false, top: 4, down: 3 });
  assert.deepEqual(zonesOf(table(20, [CL, CL, CL, CL, CL, 'Europa League'], ['Relegated', 'Relegated', 'Relegated'])), { up: false, top: 5, down: 3 });
  assert.deepEqual(zonesOf(table(18, [CL, CL + ' qualifying', 'Europa League qualifying'], ['Relegation playoff', R, R])), { up: false, top: 2, down: 2 });
  assert.deepEqual(zonesOf(table(24, ['Promotion', 'Promotion', 'Promotion playoffs'], [R, R, R])), { up: true, top: 2, down: 3 });
});

const event = ([h, a, x, y], i, over = {}) => ({ id: String(1000 + i), date: '2026-09-01T15:00Z', season: { year: 2026, slug: '2026-27-league' },
  competitions: [{ status: { type: x === null ? { state: 'pre' } : { state: 'post', completed: true } },
    competitors: [{ homeAway: 'home', team: { id: h }, score: x === null ? undefined : String(x) }, { homeAway: 'away', team: { id: a }, score: x === null ? undefined : String(y) }] }], ...over });
const standings = async () => ({ groups: [{ rows: IDS.map((id, i) => ({ id, name: 'Team ' + id, points: id === '3' ? '-2' : '0', win: '0', draw: '0', note: i < 2 ? 'Champions League' : i > 7 ? 'Relegation' : '' })) }] });

test('what is left is every pairing not yet played, and points come from the results', async () => {
  const all = round(), done = all.slice(0, 40), asked = [];
  const season = createSeason({ keepFew, standings, now: () => Date.parse('2027-01-01T12:00Z'), getJson: async url => {
    const y = /dates=(\d+)/.exec(url)[1]; asked.push(y);
    return { events: y !== '2026' ? [] : [...done.map((m, i) => event(m, i)), event([...all[41].slice(0, 2), null, null], 41),
      event(['9', '10', 9, 0], 90, { season: { year: 2026, slug: 'relegation-playoff' } })] };
  } });
  const s = await season.get('soccer/eng.1');
  assert.equal(s.left.length, 50, 'ninety in all, forty of them played');
  assert.deepEqual(s.left.filter(m => m[2]).map(m => m[2]), ['1041'], 'one of them has a date');
  const pts = s.teams.map(t => t.pts), want = done.reduce((t, m) => t + (m[2] === m[3] ? 2 : 3), 0);
  assert.equal(pts.reduce((a, b) => a + b, 0), want - 2, 'two of them docked');
  assert.deepEqual(s.zones, { up: false, top: 2, down: 2 });
  await season.get('soccer/eng.1');
  assert.deepEqual(asked, ['2027', '2026', '2025'], 'and kept');
  assert.equal(await season.get('soccer/ind.1'), null, 'not one it was tried on');
});

test('a prediction is worth three, one or nothing, and the alert says which', () => {
  assert.deepEqual([pointsFor([2, 1], [2, 1]), pointsFor([2, 1], [1, 0]), pointsFor([1, 1], [0, 0]), pointsFor([2, 1], [0, 3])], [3, 1, 1, 0]);
  const over = football({ state: 'post' });                       // Arsenal 1-0 Chelsea
  assert.equal(pickLine({ s: [1, 0] }, over), 'You said 1\u20130: exactly right, 3 points');
  assert.equal(pickLine({ s: [3, 1] }, over), 'You said 3\u20131: right result, 1 point');
  assert.equal(pickLine({ s: [0, 0] }, over), 'You said 0\u20130: no points');
  assert.equal(pickLine({ s: [1, 0] }, football()), '', 'not while it is being played');
  assert.equal(pickLine(undefined, over), '');
  const test1 = cricket({ state: 'post' });
  assert.equal(pickLine({ w: 'IND' }, test1, 'IND'), 'You said India: right, 1 point');
  assert.equal(pickLine({ w: 'IND' }, test1, 'SL'), 'You said India: no points');
  assert.equal(pickLine({ w: 'IND' }, test1, ''), '', 'a draw is nobody\u2019s');
});

test('only predictions are kept as predictions', () => {
  const ok = { l: 'soccer/eng.1', d: '2027-01-02T12:30Z', n: ['A', 'B'], g: ['https://a.b/c.png', 'javascript:x'], s: [2, 1] };
  const got = cleanPicks({ 401: ok, 402: { ...ok, s: undefined, w: '9' }, 403: { ...ok, s: [1] }, 404: { ...ok, l: 'nfl' }, 405: { ...ok, d: 'x' }, bad: ok,
    406: { ...ok, r: [0, 0], c: [50, 30, 20], more: 'x'.repeat(9999) } });
  assert.deepEqual(Object.keys(got).sort(), ['401', '402', '406']);
  assert.deepEqual(got[401], { l: 'soccer/eng.1', d: '2027-01-02T12:30:00.000Z', n: ['A', 'B'], g: ['https://a.b/c.png', ''], s: [2, 1] });
  assert.deepEqual([got[406].r, got[406].c, got[406].more], [[0, 0], [50, 30, 20], undefined]);
  for (const junk of [null, 'x', [ok], 7]) assert.deepEqual(cleanPicks(junk), {});
  const many = Object.fromEntries(Array.from({ length: 260 }, (_, i) => [i + 1, { ...ok, d: new Date(1.7e12 + i * 1e7).toISOString() }]));
  assert.equal(Object.keys(cleanPicks(many)).length, 200);
  assert.ok(cleanPicks(many)[260] && !cleanPicks(many)[1], 'the newest');
});

async function serving(opts, run) {
  const app = express(), store = opts.store || { sportsSubs: {} };
  app.use(express.json());
  createSportsService({ store, persist: () => {}, discovery: { competitions: async () => [], leaguesForTeams: async () => [], scanLeagues: async () => [], fixtures: async () => [] }, leagueEvents: async () => [], ...opts }).register(app);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = 'http://127.0.0.1:' + server.address().port;
  try { await run(async (url, body) => { const r = await fetch(at + url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; }); }
  finally { await new Promise(r => server.close(r)); }
}

test('a day is the phone\'s own day, put together from two of the feed\'s', async () => {
  const from = Date.parse('2027-01-01T18:30Z'), to = from + 86400000, asked = [];   // 2 January in India
  const ev = (over, side = {}) => { const e = football({ state: 'pre', ...over }); return { ...e, teams: e.teams.map(t => ({ ...t, short: t.name, colour: 'ef0107', ...side })) }; };
  const dayFeed = async (sport, day) => {
    asked.push(sport + day);
    if (sport === 'cricket') return [{ events: [
      { ...cricket({ id: 't', date: '2026-12-30T04:00Z', title: '3rd Test' }) }, { ...cricket({ id: 'o', date: '2026-12-31T04:00Z', state: 'post', title: '2nd ODI' }) }] }];
    return [{ events: day === '20270101' ? [ev({ id: 'early', date: '2027-01-01T15:00Z' }), ev({ id: 'night', date: '2027-01-01T20:00Z' })]
      : [ev({ id: 'noon', date: '2027-01-02T12:30Z' }), ev({ id: 'night', date: '2027-01-01T20:00Z' }), ev({ id: 'tba', date: '2027-01-02T12:30Z' }, { abbr: 'TBD' }), ev({ id: 'late', date: '2027-01-02T20:00Z' })] }];
  };
  await serving({ dayFeed }, async ask => {
    const url = `/sports/day?from=${from}&to=${to}`, { body } = await ask(url);
    assert.deepEqual(body.events.map(e => e.id), ['t', 'night', 'noon'], 'and the Test that is still going on');
    assert.equal(body.events[1].leagueLabel, 'Premier League');
    assert.deepEqual(body.missing, []);
    assert.deepEqual(asked.sort(), ['cricket20270101', 'cricket20270102', 'soccer20270101', 'soccer20270102']);
    await ask(url);
    assert.equal(asked.length, 4, 'kept');
    for (const bad of ['', '?from=5', `?from=${from}&to=${from}`, `?from=${from}&to=${from + 9e8}`, `?from=1&to=2`]) assert.equal((await ask('/sports/day' + bad)).status, 400);
  });
});

test('half a day is sent with what is missing, and none at all is an error', async () => {
  const from = Date.parse('2027-01-02T00:00Z'), url = `/sports/day?from=${from}&to=${from + 86400000}`;
  await serving({ dayFeed: async sport => { if (sport === 'cricket') throw new Error('502'); return []; } }, async ask => {
    assert.deepEqual((await ask(url)).body, { events: [], missing: ['cricket'] });
  });
  await serving({ dayFeed: async () => { throw new Error('502'); } }, async ask => assert.equal((await ask(url)).status, 502));
});

test('predictions are kept with a phone\'s choices, and a phone that lost its own does not wipe them', async () => {
  const pick = { 401: { l: 'soccer/eng.1', d: '2027-01-02T12:30:00.000Z', n: ['A', 'B'], g: ['', ''], s: [2, 1] } };
  const store = { sportsSubs: {} }, subscription = { endpoint: 'https://push.example/x', keys: {} };
  await serving({ store, season: { offers: l => l === 'soccer/eng.1', get: async () => ({ teams: [] }) } }, async ask => {
    await ask('/sports/subscribe', { userId: 'u', subscription, prefs: noPrefs({ picks: pick }) });
    assert.deepEqual(store.sportsSubs.u.prefs.picks, pick);
    assert.deepEqual((await ask('/sports/subscribe', { userId: 'u', subscription, prefs: noPrefs() })).body.prefs.picks, pick);
    assert.deepEqual((await ask('/sports/prefs', { userId: 'u', prefs: { picks: {} } })).body.prefs.picks, {}, 'taking the last one back is not that');
    assert.deepEqual((await ask('/sports/season?league=soccer/eng.1')).body, { season: { teams: [] } });
    assert.deepEqual((await ask('/sports/season?league=soccer/ind.1')).body, { season: null });
  });
});
