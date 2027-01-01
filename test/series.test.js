'use strict';
/* Who leads a series, and the matches that made it so. */
const { test } = require('node:test');
const assert = require('node:assert');
const { createCricketSeries, cricketSeriesFrom, footballSeries, formatOf, nowLeads } = require('../backend/series');

const T = (id, score) => ({ id, name: id === '6' ? 'India' : 'Sri Lanka', abbr: id === '6' ? 'IND' : 'SL', score });
const match = (id, day, title, note, state = 'post') => ({ id, league: 'cricket/9', sport: 'cricket', title, date: `2026-12-${day}T13:30Z`, state,
  summary: 'Result', outcome: state === 'post' ? 'India won by 30 runs' : '', note, teams: [T('6', state === 'post' ? '169/5 (16.3/20 ov, target 169)' : ''), T('8', '')] });
const TOUR = [
  match('1', 13, '1st ODI (D/N)', 'Sri Lanka led the 2-match series 1-0'), match('2', 16, '2nd ODI', '2-match series level 1-1'),
  match('4', 24, '2nd T20I (D/N)', 'India led the 3-match series 2-0'), match('3', 22, '1st T20I (D/N)', 'India led the 3-match series 1-0'),
  match('5', 27, '3rd T20I (D/N)', '', 'pre')];

test('a match is filed by its format, and the note is said as it stands now', () => {
  assert.equal(formatOf('3rd T20I (D/N)'), 'T20I');
  assert.equal(formatOf('1st Unofficial Test'), 'Unofficial Test');
  assert.equal(nowLeads('India led the 3-match series 1-0'), 'India lead the 3-match series 1–0');
  assert.equal(nowLeads('India won the 3-match series 3-0'), 'India won the 3-match series 3–0');
  assert.equal(nowLeads(undefined), '');
});

test('the third match says who leads after two, and shows both of them in order', () => {
  const s = cricketSeriesFrom(TOUR, '5');
  assert.equal(s.title, 'T20I series');
  assert.equal(s.lead, 'India lead the 3-match series 2–0');
  assert.deepEqual(s.matches.map(m => m.id), ['3', '4', '5']);
  assert.equal(s.matches[0].teams[0].score, '169/5', 'the score, without the overs');
  assert.equal(s.matches[2].summary, '');
  assert.deepEqual(s.others, [{ kind: 'ODI', lead: '2-match series level 1–1' }]);
});

test('a one-off, or a match not in the list, is not a series', () => {
  assert.equal(cricketSeriesFrom([TOUR[0]], '1'), null);
  assert.equal(cricketSeriesFrom(TOUR, '99'), null);
});

const keepFew = () => new Map();
const feed = (events, { dates = ['2026-12-22', '2026-12-24'], fail } = {}) => {
  const asked = [];
  return { asked, getJson: async url => {
    asked.push(url);
    if (/scoreboard$/.test(url)) return { leagues: [{ calendar: dates.map(d => d + 'T00:00:00Z') }] };
    const d = /dates=(\d+)/.exec(url)[1];
    if (d === fail) throw new Error('HTTP 500');
    return { sports: [{ leagues: [{ id: '9', name: 'Tour', events: events.filter(e => e.date.slice(0, 10).replace(/-/g, '') === d).map(e => ({
      id: e.id, title: e.title, name: 'India v Sri Lanka', date: e.date, status: e.state, fullStatus: { summary: e.outcome },
      notes: [{ type: 'toss', text: 'x' }, { type: 'seriesnote', text: e.note }],
      competitors: e.teams.map(t => ({ id: t.id, displayName: t.name, abbreviation: t.abbr, score: t.score })) })) }] }] };
  } };
};

test('a series is read off its own playing days, once', async () => {
  const f = feed(TOUR), of = createCricketSeries({ getJson: f.getJson, keepFew });
  assert.equal((await of('cricket/9', '4')).lead, 'India lead the 3-match series 2–0');
  const n = f.asked.length;
  await of('cricket/9', '3');
  assert.equal(f.asked.length, n, 'the other matches of it ask nothing');
});

test('a league season is not walked day by day, and half a series says nothing', async () => {
  const long = feed(TOUR, { dates: Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10)) });
  assert.equal(await createCricketSeries({ getJson: long.getJson, keepFew })('cricket/9', '4'), null);
  assert.equal(long.asked.length, 1);
  const torn = feed(TOUR, { fail: '20261222' });
  assert.equal(await createCricketSeries({ getJson: torn.getJson, keepFew })('cricket/9', '4'), null);
  assert.equal(await createCricketSeries({ getJson: torn.getJson, keepFew })('soccer/eng.1', '4'), null);
});

const side = (id, score, home, winner) => ({ homeAway: home ? 'home' : 'away', winner, score: String(score), team: { id, displayName: id === 'B' ? 'Bayern' : 'Madrid', abbreviation: id } });
const met = (id, date, b, m, more = {}) => ({ id, date, status: 'post', statusType: { state: 'post' }, competitors: [side('B', b, true, b > m), side('M', m, false, m > b)],
  links: [{ href: 'x://showGame?leagueAbbrev=uefa.champions&gameId=' + id }], ...more });
const now = (b, m, state = 'in') => ({ id: '50', state, teams: [{ id: 'B', name: 'Bayern', score: String(b) }, { id: 'M', name: 'Madrid', score: String(m) }] });
const page = (events, series) => ({ seasonseries: [{ events }], header: { competitions: [{ series }] } });
const tie = (leg, winner) => [{ title: 'Quarterfinals', leg, totalCompetitions: 2, events: [{ id: '49' }, { id: '50' }], competitors: [{ id: 'B', winner: winner === 'B' }, { id: 'M', winner: winner === 'M' }] }];

test('a second leg adds the first one on, from the score on the board', () => {
  const at = (b, m, state, w) => footballSeries(page([met('49', '2026-04-07', 2, 1), met('40', '2024-05-08', 1, 2)], tie(2, w)), now(b, m, state)).tie.lead;
  assert.equal(at(0, 0, 'pre'), 'Bayern lead 2–1 on aggregate');
  assert.equal(at(0, 1, 'in'), 'Level at 2–2 on aggregate');
  assert.equal(at(0, 3, 'in'), 'Madrid lead 4–2 on aggregate');
  assert.equal(at(4, 3, 'post', 'B'), 'Bayern win 6–4 on aggregate');
  assert.equal(at(0, 1, 'post', 'M'), 'Madrid go through, 2–2 on aggregate', 'on penalties');
});

test('the earlier meetings are counted, newest first, without this match or its first leg', () => {
  const s = footballSeries(page([met('40', '2024-05-08', 1, 2), met('49', '2026-04-07', 2, 1), met('50', '2026-04-15', 9, 0), met('41', '2025-01-01', 3, 0), met('42', '2023-01-01', 2, 0), met('43', '2022-01-01', 1, 1)], tie(2)), now(0, 0));
  assert.deepEqual(s.meetings.matches.map(m => m.id), ['41', '40', '42', '43']);
  assert.deepEqual([s.meetings.title, s.meetings.lead], ['Last 4 meetings', 'Bayern lead 2–1, 1 drawn']);
  assert.equal(s.meetings.matches[0].league, 'soccer/uefa.champions');
  const league = footballSeries(page([met('40', '2024-05-08', 1, 2), met('41', '2025-01-01', 3, 0)]), now(0, 0));
  assert.equal(league.tie, null);
  assert.equal(league.meetings.lead, '1 win each');
  assert.equal(footballSeries({}, now(0, 0)), null);
});
