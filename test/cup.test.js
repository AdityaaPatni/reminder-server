'use strict';
/* A cup's rounds put back together from its matches, and your matches as a calendar. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService, keepFew } = require('../backend/sports.js');
const { createCup, readMatch, tiesOf, roundsOf } = require('../backend/cup.js');
const { createSeason } = require('../backend/season.js');
const { calendar, fold, hoursOf } = require('../backend/calendar.js');
const { football, cricket, noPrefs } = require('./helpers.js');

let n = 0;
const game = (slug, a, b, x = null, y = null, over = {}) => ({ id: String(over.id || ++n), date: over.date || '2026-03-10T20:00Z', season: { year: over.season || 2025, slug },
  competitions: [{ status: { type: x === null ? { state: 'pre' } : { state: 'post', completed: true } }, competitors: [[a, x, 'home', 0], [b, y, 'away', 1]].map(([id, score, homeAway, i]) =>
    ({ homeAway, team: { id, displayName: 'Team ' + id }, score: score === null ? '0' : String(score), winner: over.won === id, advance: over.through === id, shootoutScore: over.pens && over.pens[i] })) }] });
const read = list => list.map(readMatch).filter(Boolean);

test('two legs are one tie, added up, and nobody is through after the first', () => {
  const first = game('semifinals', '1', '2', 3, 0, { id: 'a', won: '1' }), second = game('semifinals', '2', '1', 3, 0, { id: 'b', date: '2026-03-18T20:00Z', won: '2', through: '1', pens: [2, 4] });
  const [mid] = tiesOf(read([first, game('semifinals', '2', '1', null, null, { id: 'b', date: '2026-03-18T20:00Z' })]));
  assert.deepEqual([mid.state, mid.id, mid.winner, mid.teams.map(t => t.score)], ['mid', 'b', '', [3, 0]]);
  const [done] = tiesOf(read([second, first]));
  assert.deepEqual([done.state, done.winner, done.legs], ['post', '1', ['a', 'b']]);
  assert.deepEqual(done.teams.map(t => [t.id, t.score, t.pens, t.legs]), [['1', 3, 4, [3, 0]], ['2', 3, 2, [0, 3]]], 'each side keeps its own goals, wherever it played');
  const [plain] = tiesOf(read([first, game('semifinals', '2', '1', 1, 0, { id: 'b', date: '2026-03-18T20:00Z', won: '2' })]));
  assert.equal(plain.winner, '1', 'on aggregate, where the feed does not say');
});

test('a match that is not in a round, or is still to have sides, is left out', () => {
  assert.equal(readMatch(game('league-phase', '1', '2', 1, 0)), null);
  assert.equal(readMatch({ id: '1', season: { slug: 'final' }, competitions: [{ competitors: [] }] }), null);
  assert.equal(readMatch(game('final', '1', '2')).teams[0].score, null, 'nought is not the score of a match not begun');
});

test('ties stand beside the one their winners meet in, and the third-place match is out of it', () => {
  const r = roundsOf(read([game('final', '4', '1', 1, 0, { won: '4' }), game('3rd-place-match', '2', '3', 1, 0, { won: '2' }), game('semifinals', '1', '2', 1, 0, { won: '1' }), game('semifinals', '3', '4', 0, 1, { won: '4' }),
    game('quarterfinals', '1', '8', 1, 0, { won: '1' }), game('quarterfinals', '2', '7', 1, 0, { won: '2' }), game('quarterfinals', '6', '3', 0, 1, { won: '3' }), game('quarterfinals', '4', '5', 1, 0, { won: '4' })]));
  assert.deepEqual(r.map(x => x.name), ['Quarter-finals', 'Semi-finals', 'Third place', 'Final']);
  assert.deepEqual(r[1].ties.map(t => t.winner), ['4', '1']);
  assert.deepEqual(r[0].ties.map(t => t.winner), ['3', '4', '1', '2']);
});

test('the cup shown is this season\'s, or the last one until this one is drawn', async () => {
  const feed = { 2025: [], 2026: [game('final', '1', '2', 1, 0, { won: '1' }), game('semifinals', '1', '3', 1, 0, { won: '1' }), { ...game('league-phase', '1', '2', 1, 0), season: { year: 2026, slug: 'league-phase' } }] };
  const asked = [], cup = now => createCup({ keepFew, now: () => Date.parse(now), getJson: async url => { const y = /dates=(\d+)/.exec(url)[1]; asked.push(y); return { events: feed[y] || [] }; } });
  const one = cup('2026-10-01T00:00Z'), got = await one.get('soccer/uefa.champions');
  assert.deepEqual([got.season, got.old, got.over, got.winner], [2025, true, true, '1']);
  assert.deepEqual(asked.sort(), ['2025', '2026', '2027']);
  await one.get('soccer/uefa.champions');
  assert.equal(asked.length, 3, 'kept');
  feed[2027] = [game('round-of-16', '1', '2', null, null, { season: 2026, date: '2027-02-10T20:00Z' })];
  assert.deepEqual([(await cup('2026-12-20T00:00Z').get('soccer/uefa.champions')).season, (await cup('2026-12-20T00:00Z').get('soccer/uefa.champions')).old], [2026, false]);
  feed[2026] = []; feed[2027] = [];
  assert.equal(await cup('2026-10-01T00:00Z').get('soccer/ind.1'), null);
  assert.equal(await cup('2026-10-01T00:00Z').get('cricket/1'), null);
});

/* -- the calendar -- */
const AT = Date.parse('2027-01-01T00:00Z');
const unfold = s => s.replace(/\r\n /g, '');

test('a calendar says who, when and where, and the score once there is one', () => {
  const text = calendar([football({ state: 'pre', date: '2027-01-02T12:30Z', venue: 'Emirates Stadium, London; UK' }), football({ id: '402', state: 'post', date: '2026-12-30T12:30Z' }),
    football({ id: '403', state: 'pre', date: '2027-05-02T12:30Z', noTime: true }), cricket({ state: 'pre', date: '2027-01-03T08:00Z', title: '1st Test' }), football({ id: 'x', date: 'never' })], { now: AT, origin: 'https://a.b', linkTo: e => '/s?i=' + e.id });
  const say = unfold(text), all = say.split('BEGIN:VEVENT');
  assert.equal(all.length, 5, 'four, and not the one with no date');
  assert.match(all[1], /UID:football-401@live-scores\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270102T123000Z\r\nDTEND:20270102T143000Z\r\nSUMMARY:Arsenal v Chelsea\r\n/);
  assert.match(all[1], /LOCATION:Emirates Stadium\\, London\\; UK\r\nURL:https:\/\/a\.b\/s\?i=401/);
  assert.match(all[2], /SUMMARY:Arsenal 1–0 Chelsea/);
  assert.match(all[3], /DTSTART;VALUE=DATE:20270502\r\nSUMMARY/, 'a day with no kick-off yet is the whole day');
  assert.match(all[4], /DTEND:20270103T150000Z/);
  assert.ok(text.endsWith('END:VCALENDAR\r\n') && !/[^\r]\n/.test(text));
});

test('long lines are folded where the standard says, and never through a letter', () => {
  const long = 'SUMMARY:' + 'Köln \u2013 München '.repeat(12), out = fold(long);
  assert.ok(out.split('\r\n').every(l => Buffer.byteLength(l) <= 75));
  assert.equal(unfold(out), long);
  assert.deepEqual([hoursOf({ sport: 'football' }), hoursOf({ sport: 'cricket', title: '3rd T20I' }), hoursOf({ sport: 'cricket', title: '2nd ODI' })], [2, 4, 8]);
});

async function serving(opts, run) {
  const app = express();
  app.use(express.json());
  createSportsService({ persist: () => {}, discovery: { competitions: async () => [], leaguesForTeams: async () => [], scanLeagues: async () => [], fixtures: async () => [] }, leagueEvents: async () => [], ...opts }).register(app);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { await run((url, body) => fetch('http://127.0.0.1:' + server.address().port + url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })); }
  finally { await new Promise(r => server.close(r)); }
}

test('a calendar has its own address, opens nothing else, and half of one is never sent', async () => {
  const store = { sportsSubs: { me: { prefs: noPrefs({ follow: { football: ['359'], cricket: ['6'] } }) } } };
  let down = false, asked = 0;
  const soon = football({ state: 'pre', date: new Date(Date.now() + 86400000).toISOString() }), old = football({ id: '300', state: 'post', date: new Date(Date.now() - 60 * 86400000).toISOString() });
  const teams = { get: async (sport, id, how) => { asked++; assert.ok(how.all); if (sport === 'cricket' && down) throw new Error('502'); return { team: {}, events: sport === 'cricket' ? [] : [old, soon] }; } };
  await serving({ store, teams }, async ask => {
    assert.equal((await ask('/sports/calendar', { userId: 'nobody' })).status, 404);
    const { path: at } = await (await ask('/sports/calendar', { userId: 'me' })).json();
    assert.match(at, /^\/sports\/calendar\/[\w-]{24}\.ics$/);
    assert.ok(!at.includes('me.ics'), 'not the phone\'s own id');
    assert.equal((await (await ask('/sports/calendar', { userId: 'me' })).json()).path, at, 'the same one every time');
    for (const bad of ['me', 'undefined', '', 'x'.repeat(24)]) assert.equal((await ask('/sports/calendar/' + bad + '.ics')).status, 404);
    down = true;
    assert.equal((await ask(at)).status, 503, 'the phone keeps the one it has');
    down = false;
    const res = await ask(at), text = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/calendar/);
    assert.equal(text.split('BEGIN:VEVENT').length, 2, 'the one ahead, and not one from two months ago');
    const before = asked;
    await ask(at);
    assert.equal(asked, before, 'asked again soon after, it is the same page');
  });
});

test('the address of a calendar outlives the subscription, for the phone that comes back', async () => {
  const store = { sportsSubs: { me: { prefs: noPrefs(), calendar: 'k'.repeat(24) }, other: { prefs: noPrefs() } } };
  await serving({ store, teams: { get: async () => ({ events: [] }) } }, async ask => {
    await ask('/sports/unsubscribe', { userId: 'me' });
    await ask('/sports/unsubscribe', { userId: 'other' });
    assert.deepEqual([store.sportsSubs, store.sportsCalendars], [{}, { me: 'k'.repeat(24) }]);
    await ask('/sports/subscribe', { userId: 'me', subscription: { endpoint: 'https://push.example/x', keys: {} }, prefs: noPrefs() });
    assert.equal((await (await ask('/sports/calendar', { userId: 'me' })).json()).path, '/sports/calendar/' + 'k'.repeat(24) + '.ics');
  });
});

/* -- twenty overs a side -- */
test('a Twenty20 season is points from results, what is left, and who is strong, and no final counts', async () => {
  const ids = ['1', '2', '3', '4', '5', '6'];
  const ev = (i, a, b, won, over = {}) => ({ id: String(i), date: '2026-12-2' + i + 'T08:00Z', season: { year: 2026 }, competitions: [{ description: i + 'th Match', status: { type: { state: won === undefined ? 'pre' : 'post' } },
    competitors: [a, b].map(id => ({ team: { id }, winner: String(won === id) })) }], ...over });
  const final = ev(9, '1', '2'); final.competitions[0].description = 'Final';
  const feed = { 2026: [ev(4, '1', '2', '1'), ev(5, '3', '4', null)], 2027: [ev(6, '1', '3'), final] };
  const season = createSeason({ keepFew, now: () => Date.parse('2027-01-01T00:00Z'), getJson: async url => ({ events: feed[/dates=(\d+)/.exec(url)[1]] || [] }),
    standings: async () => ({ groups: [{ rows: ids.map((id, i) => ({ id, name: 'T' + id, nrr: String(1 - i * .4) })) }] }) });
  assert.ok(season.offers('cricket/8044') && season.offers('cricket/8048') && !season.offers('cricket/1'));
  const s = await season.get('cricket/8044');
  assert.deepEqual(s.teams.map(t => [t.pts, t.played]), [[2, 1], [0, 1], [1, 1], [1, 1], [0, 0], [0, 0]], 'two for a win, one each for no result');
  assert.deepEqual(s.left.map(m => m[2]), ['6']);
  assert.deepEqual([s.sport, s.zones.top], ['cricket', 4]);
  assert.ok(s.teams[0].rate > 0 && s.teams[0].rate < .1 && s.teams[1].rate > 0);
  feed[2027] = [final];
  const late = createSeason({ keepFew, now: () => Date.parse('2027-01-20T00:00Z'), getJson: async url => ({ events: feed[/dates=(\d+)/.exec(url)[1]] || [] }), standings: async () => ({ groups: [{ rows: ids.map(id => ({ id, name: id, nrr: '0' })) }] }) });
  assert.equal(await late.get('cricket/8044'), null, 'with the league over there is nothing left to work out');
});
