'use strict';
/* Up to speed: what a period's facts are, and that nothing written about them
   can say what they do not. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRecap, windows, result, rightWayRound, namesKnown, clip } = require('../backend/recap.js');
const { createAi } = require('../backend/ai.js');

const IST = -330, NOW = Date.parse('2027-01-02T03:00:00Z');      // Saturday, 8:30 in the morning in India
const few = () => { const m = new Map(); return { get: k => m.get(k), set: (k, v) => m.set(k, v) }; };
const side = (id, name, score = '') => ({ id, name, abbr: name.slice(0, 3).toUpperCase(), score });
const foot = (id, date, state, a, b, more = {}) => ({ id, date, state, sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League', summary: state === 'post' ? 'FT' : '', teams: [a, b], ...more });
const DAYS = [
  foot('1', '2026-12-30T20:00Z', 'post', side('359', 'Arsenal', '2'), side('370', 'Fulham', '1')),
  foot('2', '2027-01-01T20:00Z', 'post', side('363', 'Chelsea', '0'), side('364', 'Liverpool', '3')),          // 1:30 am on Saturday in India
  foot('3', '2027-01-02T15:00Z', 'pre', side('373', 'Ipswich Town'), side('359', 'Arsenal')),
  foot('4', '2027-01-02T20:00Z', 'pre', side('363', 'Chelsea'), side('370', 'Fulham')),
  foot('5', '2027-01-03T15:00Z', 'pre', side('364', 'Liverpool'), side('370', 'Fulham')),
  foot('6', '2027-01-05T19:30Z', 'pre', side('337', 'Brentford'), side('359', 'Arsenal')),
  foot('9', '2027-01-02T15:00Z', 'pre', side('1', 'Not'), side('2', 'Followed'), { league: 'soccer/xyz.1' }),
];
const PREFS = { leagues: ['soccer/eng.1'], follow: { football: ['359'], cricket: [] } };
const make = (ai = null, over = {}) => createRecap({ ai, keepFew: few, unplayable: () => false, labelFor: (_, n) => n,
  onBoard: (p, e) => p.leagues.includes(e.league), keenly: (p, e) => e.teams.some(t => p.follow.football.includes(t.id)),
  dayFeed: async (sport, day) => (sport === 'soccer' ? [{ events: DAYS.filter(e => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(Date.parse(e.date)).replace(/-/g, '') === day) }] : []), ...over });
const texts = got => Object.fromEntries(got.parts.map(p => [p.id, p.text]));

test('each part has its own days, yours first, and a late kick-off belongs to the evening', async () => {
  const got = await make().recap(PREFS, { tz: IST, now: NOW });
  assert.deepEqual(texts(got), {
    yesterday: 'Liverpool beat Chelsea 3–0.',
    today: 'Arsenal play Ipswich Town at 8:30 pm.',
    tomorrow: 'One match to come in the competitions you follow, Liverpool v Fulham at 8:30 pm.',
    week: 'Arsenal beat Fulham 2–1. 1 other match finished in the competitions you follow.',
    ahead: 'Arsenal play Brentford on Wednesday 6 Jan at 1 am.' });
  assert.equal(got.parts.every(p => p.by === 'app'), true);
  assert.deepEqual(got.parts.find(p => p.id === 'today').rows.map(e => e.id), ['3', '4']);
  const later = await make().recap(PREFS, { tz: IST, now: NOW + 7 * 3600000 });
  assert.equal(later.parts.some(p => p.id === 'yesterday'), false, 'by the afternoon yesterday is not news');
  const [from, to] = windows(NOW, IST).today;
  assert.deepEqual([new Date(from).toISOString(), to - from], ['2027-01-02T00:30:00.000Z', 86400000]);
});

test('scores that are hidden are not told here either', async () => {
  const got = await make().recap({ ...PREFS, hideScores: true }, { tz: IST, now: NOW });
  assert.deepEqual(got.parts.map(p => p.id), ['today', 'tomorrow', 'ahead']);
});

test('a part whose days cannot all be read is left out, and none at all is an error', async () => {
  const feed = bad => ({ dayFeed: async (s, day) => { if (bad(day)) throw new Error('503'); return s === 'soccer' ? [{ events: DAYS }] : []; } });
  const got = await make(null, feed(d => d === '20261228')).recap(PREFS, { tz: IST, now: NOW });
  assert.equal(got.parts.some(p => p.id === 'week'), false);
  assert.equal(got.parts.some(p => p.id === 'today'), true);
  await assert.rejects(make(null, feed(() => true)).recap(PREFS, { tz: IST, now: NOW }));
});

test('a result is a sentence with the full names in it', () => {
  const t = (...a) => result(...a).text;
  assert.equal(t({ sport: 'cricket', summary: 'Thunder won by 5 wkts (21b rem)', teams: [side('1', 'Perth Scorchers'), side('2', 'Sydney Thunder')] }), 'Sydney Thunder won by 5 wickets against Perth Scorchers');
  assert.equal(t({ sport: 'cricket', summary: 'Match drawn', teams: [side('1', 'India'), side('2', 'England')] }), 'India v England: match drawn');
  assert.equal(result({ sport: 'cricket', summary: 'Result', teams: [side('1', 'India'), side('2', 'England')] }), null);
  assert.equal(t(foot('1', '', 'post', side('1', 'A', '1'), side('2', 'B', '1'))), 'A and B drew 1–1');
  assert.equal(t(foot('1', '', 'post', side('1', 'A', '1'), { ...side('2', 'B', '1'), winner: true })), 'B beat A on penalties after it finished 1–1');
});

test('who won is who won, and nobody is brought in from outside', () => {
  const facts = [['Arsenal', 'Fulham', '2–1'], ['Liverpool', 'Chelsea', '3–0']].map(([won, lost, s]) => ({ text: `${won} beat ${lost} ${s}`, r: { won, lost } }));
  const ok = s => rightWayRound(s, facts) && namesKnown(s, facts.map(f => f.text).join('\n'));
  assert.equal(ok('Arsenal beat Fulham 2–1, and Liverpool were comfortable in a 3–0 win over Chelsea.'), true);
  for (const wrong of ['Fulham beat Arsenal 2–1.', 'Arsenal beat Chelsea 2–1.', 'Chelsea won 3–0.', 'Arsenal lost 2–1.', 'Arsenal won 3–0.', 'Arsenal beat Fulham 2–1 thanks to Saka.']) assert.equal(ok(wrong), false, wrong);
  assert.equal(clip('One two. Three four. Five.', 20), 'One two. Three four.');
});

test('the AI writes each part once, and a part it gets wrong is told plainly', async () => {
  let calls = 0;
  const fetcher = async () => { calls += 1; return { ok: true, json: async () => ({ choices: [{ message: { content:
    '[yesterday] Liverpool eased past Chelsea with a 3–0 win.\n[today] Arsenal are the ones to watch, away at Ipswich Town at 8:30 pm.\n[tomorrow] Fulham beat Liverpool 4–1.\n[week] Arsenal lost to Fulham.\n[ahead] Arsenal go to Brentford on Wednesday 6 Jan at 1 am.' } }] }) }; };
  const ai = createAi({ key: 'k', fetcher, keepFew: few, now: () => NOW }), r = make(ai);
  const got = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW });
  assert.deepEqual(got.parts.map(p => [p.id, p.by]), [['yesterday', 'ai'], ['today', 'ai'], ['tomorrow', 'app'], ['week', 'app'], ['ahead', 'ai']]);
  assert.equal(texts(got).week, 'Arsenal beat Fulham 2–1. 1 other match finished in the competitions you follow.');
  await r.recap(PREFS, { user: 'u', tz: IST, now: NOW + 60000 });
  assert.equal(calls, 1, 'looking again costs nothing');
  await make(ai).recap(PREFS, { tz: IST, now: NOW });
  assert.equal(calls, 1, 'nor does a phone this server does not know');
});

test('a slow AI does not hold the page up', async () => {
  let done;
  const ai = { on: true, recap: () => new Promise(r => { done = r; }) }, r = make(ai);
  const first = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW, wait: 5 });
  assert.equal(first.pending, true);
  assert.equal(first.parts[0].by, 'app');
  done({ today: 'Arsenal go to Ipswich Town at 8:30 pm.' });
  const next = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW + 5000 });
  assert.equal(next.pending, false);
  assert.equal(texts(next).today, 'Arsenal go to Ipswich Town at 8:30 pm.');
});
