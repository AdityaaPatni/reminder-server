'use strict';
/* One team's last match and its next. A scoreboard forgets a round within a
   day or two, so a win on Wednesday was nowhere in the app by Friday. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTeams, cricketResult, footballResult } = require('../backend/teams.js');
const { normalizeEvent, keepFew } = require('../backend/sports.js');

const side = (id, name, home, score, winner) => ({ id, homeAway: home ? 'home' : 'away', winner,
  score: score === undefined ? undefined : { value: Number(score), displayValue: score },
  team: { id, displayName: name, shortDisplayName: name.split(' ')[0], abbreviation: name.slice(0, 3).toUpperCase() } });
const game = (id, date, state, sides, over = {}) => ({ id, date, shortName: id,
  league: { slug: 'eng.1', name: 'English Premier League' },
  competitions: [{ status: { type: { state, completed: state === 'post', ...over } }, competitors: sides }] });

const UTD = { id: '360', displayName: 'Manchester United', abbreviation: 'MAN', color: 'DA020E', standingSummary: '15th in English Premier League' };
const PLAYED = { team: UTD, events: [
  game('old', '2026-12-20T14:00Z', 'post', [side('359', 'Arsenal', true, '3', true), side('360', 'Manchester United', false, '2', false)]),
  game('new', '2026-12-30T19:30Z', 'post', [side('360', 'Manchester United', true, '2', true), side('366', 'Sunderland', false, '0', false)]),
  game('off', '2026-12-31T19:30Z', 'post', [side('360', 'Manchester United', true, '0'), side('1', 'Nobody', false, '0')], { completed: false }),
] };
const COMING = { team: UTD, events: [
  game('later', '2027-01-07T20:00Z', 'pre', [side('360', 'Manchester United', true), side('361', 'Newcastle United', false)]),
  game('sooner', '2027-01-02T12:30Z', 'pre', [side('331', 'Brighton', true), side('360', 'Manchester United', false)]),
] };
const make = (over = {}) => createTeams({ normalize: normalizeEvent, keepFew, fixtures: async () => [],
  labelFor: id => (id === 'soccer/eng.1' ? 'Premier League' : id),
  getJson: async url => (/fixture=true/.test(url) ? COMING : PLAYED), ...over });

test('a football side: newest result first, next match first, its own result', async () => {
  const t = await make().get('football', '360');
  assert.deepEqual(t.last.map(e => [e.id, e.res]), [['new', 'W'], ['old', 'L']], 'and one called off is not a 0-0');
  assert.deepEqual(t.last[0].teams.map(x => x.score), ['2', '0'], 'the figure, not the object it came in');
  assert.deepEqual(t.next.map(e => e.id), ['sooner', 'later']);
  assert.deepEqual([t.team.name, t.team.short, t.team.colour, t.team.league, t.team.standing],
    ['Manchester United', 'Manchester', 'da020e', 'soccer/eng.1', '15th · Premier League']);
});

test('asked once, kept ten minutes, and an old answer beats an error', async () => {
  let asked = 0, at = 0, down = false;
  const t = make({ now: () => at, getJson: async url => { asked += 1; if (down) throw new Error('HTTP 503'); return /fixture/.test(url) ? COMING : PLAYED; } });
  await Promise.all([t.get('football', '360'), t.get('football', '360')]);
  await t.get('football', '360');
  assert.equal(asked, 2, 'played and coming, once each');
  at = 11 * 60 * 1000; down = true;
  assert.equal((await t.get('football', '360')).last[0].id, 'new');
  await assert.rejects(t.get('football', '999'));
});

test('a cricket side is picked out of the days either side of today', async () => {
  const ev = (id, date, status, said) => ({ id, date, status, summary: 'Result', fullStatus: { summary: said },
    competitors: [{ id: '6', displayName: 'India', abbreviation: 'IND', score: '259/6' }, { id: '8', displayName: 'Sri Lanka', abbreviation: 'SL', score: '242' }] });
  const other = { ...ev('z', '2026-12-28T08:00:00Z', 'post', 'x'), competitors: [{ id: '1' }, { id: '2' }] };
  let days = 0;
  const t = make({
    getJson: async () => { days += 1; if (days === 3) throw new Error('one bad day');
      return { sports: [{ leagues: [{ id: '24286', name: 'Sri Lanka tour of India', events: [ev('t20', '2026-12-27T13:30:00Z', 'post', 'India won by 17 runs'), other] }] }] }; },
    fixtures: async () => [{ id: 'odi', league: 'cricket/24283', leagueLabel: 'Zimbabwe tour', sport: 'cricket', state: 'pre', date: '2027-01-03T08:30:00Z', teams: [{ id: '6', name: 'India' }, { id: '9', name: 'Zimbabwe' }] }],
  });
  const got = await t.get('cricket', '6');
  assert.deepEqual(got.last.map(e => [e.id, e.res, e.summary]), [['t20', 'W', 'India won by 17 runs']]);
  assert.deepEqual(got.next.map(e => e.id), ['odi']);
  assert.equal((await t.get('cricket', '8')).last[0].res, 'L', 'the same match from the other side');
  assert.equal(days, 14, 'and the fortnight is not read twice');
});

test('results that are not simply won or lost', () => {
  const india = { name: 'India' };
  assert.equal(cricketResult('Match drawn', india), 'D');
  assert.equal(cricketResult('Match tied (India won the one-over eliminator)', india), 'W');
  assert.equal(cricketResult('India A won by 3 wkts', india), 'L', 'another side whose name starts the same');
  assert.equal(cricketResult('No result', india), '');
  // A club is known by half its name, and every win of theirs was a defeat.
  const thunder = { id: '1', name: 'Sydney Thunder' }, scorchers = { id: '2', name: 'Perth Scorchers' };
  assert.equal(cricketResult('Thunder won by 83 runs', thunder, [thunder, scorchers]), 'W');
  assert.equal(cricketResult('Thunder won by 83 runs', scorchers, [thunder, scorchers]), 'L');
  assert.equal(cricketResult('Strikers won by 4 wkts', thunder, [thunder, scorchers]), '', 'a name that is neither is left unsaid');
  assert.equal(cricketResult('India A won by 3 wkts', { name: 'India A' }), 'W');
  const pens = { competitors: [side('1', 'One', true, '1', false), side('2', 'Two', false, '1', true)] };
  assert.deepEqual([footballResult(pens, '1'), footballResult(pens, '2')], ['L', 'W'], 'a shoot-out has a winner');
});
