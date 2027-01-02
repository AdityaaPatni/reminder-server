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
const saids = got => Object.fromEntries(got.parts.map(p => [p.id, p.said]));
const texts = got => Object.fromEntries(got.parts.map(p => [p.id, p.text]));
/* A season in which Arsenal are first and Fulham, Chelsea and Liverpool follow. */
const row = (id, name, pts) => ({ id, name, pts });
const SEASON = { league: 'soccer/eng.1', teams: [row('359', 'Arsenal', 9), row('364', 'Liverpool', 6), row('370', 'Fulham', 3), row('363', 'Chelsea', 0), row('337', 'Brentford', 0), row('373', 'Ipswich Town', 0)],
  story: [[0, 3, 3, 0, '2026-12-01'], [1, 4, 1, 0, '2026-12-01'], [2, 5, 2, 0, '2026-12-01'], [0, 4, 2, 0, '2026-12-08'], [3, 5, 0, 0, '2026-12-08'], [0, 2, 2, 1, '2026-12-30'], [3, 1, 0, 3, '2027-01-01']] };
SEASON.teams[3].pts = 1; SEASON.teams[5].pts = 1;
const season = { offers: l => l === 'soccer/eng.1', get: async () => SEASON };

test('each part has its own days, yours first, and a late kick-off belongs to the evening', async () => {
  const got = await make().recap(PREFS, { tz: IST, now: NOW });
  assert.deepEqual(saids(got), {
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

test('the page is told what the scores under it do not say, or nothing', async () => {
  const bare = await make().recap(PREFS, { tz: IST, now: NOW });
  assert.equal(bare.parts.every(p => p.text === ''), true);
  const got = texts(await make(null, { season }).recap(PREFS, { tz: IST, now: NOW }));
  assert.equal(got.week, 'Arsenal are top of the Premier League, 3 points clear of Liverpool. Arsenal have won 3 in a row.');
  assert.equal(got.today, 'As the table stands, a win would put Arsenal 6 points clear at the top of the Premier League.');
  assert.equal(got.ahead, 'Arsenal beat Brentford 2–0 when they met in December.');
  for (const t of Object.values(got)) assert.doesNotMatch(t, /2–1|3–0/, 'no score that is listed under it');
  const hidden = await make(null, { season }).recap({ ...PREFS, hideScores: true }, { tz: IST, now: NOW });
  assert.equal(hidden.parts.every(p => p.text === ''), true, 'a table gives a score away');
});

test('a match the words pick out is listed under them', async () => {
  const names = Array.from({ length: 8 }, (_, i) => 'Club ' + 'ABCDEFGH'[i]), at = i => side(String(i), names[i]);
  const story = []; for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) story.push([i, j, 1, 0, '2026-12-01']);
  const s = { league: 'soccer/eng.1', story, teams: names.map((name, i) => ({ id: String(i), name, pts: 3 * (7 - i) })) };
  const on = [foot('a', '2027-01-02T12:00Z', 'pre', at(7), at(6)), foot('b', '2027-01-02T13:00Z', 'pre', at(5), at(4)), foot('c', '2027-01-02T14:00Z', 'pre', at(6), at(5)), foot('d', '2027-01-02T15:00Z', 'pre', at(0), at(1))];
  const r = make(null, { season: { offers: () => true, get: async () => s }, dayFeed: async (sport, day) => (sport === 'soccer' && day === '20270102' ? [{ events: on }] : []) });
  const today = (await r.recap({ leagues: ['soccer/eng.1'], follow: { football: [], cricket: [] } }, { tz: IST, now: NOW })).parts.find(p => p.id === 'today');
  assert.equal(today.text, 'The big one in the Premier League is Club A, 1st, against Club B, 2nd, at 8:30 pm.');
  assert.deepEqual(today.rows.map(e => e.id), ['a', 'b', 'd']);
});

test('the AI puts the points into words once, and what it gets wrong is told plainly', async () => {
  let calls = 0, asked = '', says = '[week] Arsenal have won three in a row and are 3 points clear of Liverpool at the top of the Premier League.\n[today] Arsenal are 9 points clear.';
  const fetcher = async (u, o) => { calls += 1; asked = JSON.parse(o.body).messages.map(m => m.content).join('\n'); return { ok: true, json: async () => ({ choices: [{ message: { content: says } }] }) }; };
  const fresh = () => { const ai = createAi({ key: 'k', fetcher, keepFew: few, now: () => NOW }); return make(ai, { season }); };
  const r = fresh(), got = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW });
  const week = got.parts.find(p => p.id === 'week');
  assert.deepEqual([week.by, week.text], ['ai', 'Arsenal have won three in a row and are 3 points clear of Liverpool at the top of the Premier League.']);
  assert.match(asked, /YOURS: Arsenal are top of the Premier League/);
  assert.match(asked, /Listed already: Arsenal beat Fulham(;|\n|$)/, 'and is not given the scores to repeat');
  assert.doesNotMatch(asked, /\[today\] Today/, 'one point is a sentence already');
  await r.recap(PREFS, { user: 'u', tz: IST, now: NOW + 60000 });
  assert.equal(calls, 1, 'looking again costs nothing');
  await r.recap(PREFS, { tz: IST, now: NOW });
  assert.equal(calls, 1, 'nor does a phone this server does not know');
  for (const wrong of ['Arsenal beat Fulham 2–1 and are top.', 'Liverpool are 3 points clear of Arsenal.', 'Arsenal lost to Fulham.', 'Arsenal have won three in a row thanks to Saka.']) {
    says = '[week] ' + wrong;
    const w = (await fresh().recap(PREFS, { user: 'u', tz: IST, now: NOW })).parts.find(p => p.id === 'week');
    assert.equal(w.by, 'app', wrong);
  }
});

test('a sentence that is wrong goes, and the rest of the part stays', async () => {
  const notes = [], ai = { on: true, recap: async () => ({ ahead: 'Arsenal go to Brentford. Arsenal drew 4–4 there last year.', week: 'Arsenal are top, 3 points clear of Liverpool. Liverpool are unbeaten in 40.' }) };
  const got = await make(ai, { season, note: w => notes.push(w) }).recap(PREFS, { user: 'u', tz: IST, now: NOW });
  const week = got.parts.find(p => p.id === 'week');
  assert.deepEqual([week.by, week.text], ['ai', 'Arsenal are top, 3 points clear of Liverpool.']);
  assert.deepEqual(notes, ['the AI said more than it was given: says #40 unbeaten'], 'and why is kept, without who');
});

test('a hyphen that will not break is still a hyphen', async () => {
  const said = '[week] Arsenal\u202fhave won three in a row and are 3\u00a0points clear of Liverpool.\n[ahead] Arsenal beat Brentford 2\u20110 when they met in December, and Arsenal are first\u2011placed.';
  const ai = createAi({ key: 'k', keepFew: few, now: () => NOW, fetcher: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: said } }] }) }) });
  const got = await ai.recap([{ id: 'week', title: 'W', facts: '3 points' }, { id: 'ahead', title: 'A', facts: 'Arsenal beat Brentford 2–0' }]);
  assert.deepEqual(got, { week: 'Arsenal have won three in a row and are 3 points clear of Liverpool.', ahead: 'Arsenal beat Brentford 2–0 when they met in December, and Arsenal are first-placed.' });
});

test('what the points have been judged on is not judged again by less', () => {
  const met = [{ text: '', r: { won: 'Arsenal', lost: 'Fulham' } }, { text: '', r: { won: 'Chelsea', lost: 'Arsenal' } }];
  for (const ok of ['Fulham have won 3 in a row.', 'If Fulham beat Arsenal, they go third.', 'Arsenal beat Fulham in December.']) assert.equal(rightWayRound(ok, met, true), true, ok);
  assert.equal(rightWayRound('Fulham beat Arsenal in December.', met, true), false);
  const facts = 'India won the 3-match T20I series. Barcelona are top of LaLiga.';
  for (const ok of ['That means India won the T20 series.', 'They keep Barcelona top of La Liga.', 'It is Saturday’s match for Barcelona.']) assert.equal(namesKnown(ok, facts), true, ok);
  for (const no of ['That means Kohli won it.', 'It keeps Real Madrid second.']) assert.equal(namesKnown(no, facts), false, no);
});

test('a slow AI does not hold the page up', async () => {
  let done;
  const ai = { on: true, recap: () => new Promise(r => { done = r; }) }, r = make(ai, { season });
  const first = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW, wait: 20 }), week = got => got.parts.find(p => p.id === 'week');
  assert.deepEqual([first.pending, week(first).by], [true, 'app']);
  done({ week: 'Arsenal are top of the Premier League and have won 3 in a row.' });
  const next = await r.recap(PREFS, { user: 'u', tz: IST, now: NOW + 5000 });
  assert.deepEqual([next.pending, week(next).by, week(next).text], [false, 'ai', 'Arsenal are top of the Premier League and have won 3 in a row.']);
});
