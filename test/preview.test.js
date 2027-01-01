'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const detail = require('../backend/sportsDetail.js');
const { dressTeams } = require('../backend/sports.js');

const price = (h, d, a) => ({ homeTeamOdds: { moneyLine: h }, drawOdds: { moneyLine: d }, awayTeamOdds: { moneyLine: a } });

test('prices become three chances that add up to a hundred', () => {
  // Brighton v Manchester United, 2 January 2027, as the feed had it.
  assert.deepEqual(detail.footballChances({ pickcenter: [price(-120, 300, 295)] }), { home: 52, draw: 24, away: 24 });
  const lop = detail.footballChances({ pickcenter: [price(1300, 700, -600)] });
  assert.equal(lop.home + lop.draw + lop.away, 100);
  assert.ok(lop.away > 75 && lop.home < 10);
  assert.ok(detail.footballChances({ odds: [price('EVEN', 240, 260)] }).home > 40);
});

test('a bookmaker with a price missing is passed over, and no prices is no answer', () => {
  assert.deepEqual(detail.footballChances({ pickcenter: [price(null, null, null), price(-120, 300, 295)] }), { home: 52, draw: 24, away: 24 });
  for (const s of [null, {}, { pickcenter: [price(-120, null, 295)] }, { pickcenter: [price(0, 0, 0)] }, { pickcenter: [price(-900, -900, -900)] }, { odds: [{}] }]) {
    assert.equal(detail.footballChances(s), null);
  }
});

test('top scorers are read from the season so far, and a side without one is left out', () => {
  const lead = (id, name, said) => ({ team: { id, displayName: 'Team ' + id, abbreviation: 'T' + id },
    leaders: [{ name: 'assistsLeaders', leaders: [] }, { name: 'goalsLeaders', leaders: said ? [{ athlete: { displayName: name }, shortDisplayValue: said }] : [] }] });
  const got = detail.footballScorers({ leaders: [lead('1', 'Pascal Gross', 'M: 18, G: 6: A: 5'), lead('2', '', '')] });
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].id, got[0].player, got[0].played, got[0].goals, got[0].assists], ['1', 'Pascal Gross', 18, 6, 5]);
  assert.equal(detail.footballScorers({}), null);
});

test('a match from a feed without short names borrows them, and is never held up for them', async () => {
  const bare = { sport: 'football', league: 'soccer/eng.1', teams: [{ id: '331', name: 'Brighton & Hove Albion' }, { id: '9', name: 'Who' }] };
  const full = { sport: 'football', league: 'soccer/eng.2', teams: [{ id: '1', short: 'Leeds', colour: 'ffffff' }] };
  const asked = [], teamsOf = async l => { asked.push(l); return [{ id: '331', short: 'Brighton', colour: '0606fa', colour2: '005f60' }]; };
  const got = await dressTeams([bare, full], { teamsOf });
  assert.deepEqual(asked, ['soccer/eng.1'], 'only where something is missing');
  assert.deepEqual([got[0].teams[0].short, got[0].teams[0].colour], ['Brighton', '0606fa']);
  assert.deepEqual(got[0].teams[1], bare.teams[1]);
  assert.equal(got[1], full);
  assert.equal(bare.teams[0].short, undefined, 'the kept copy is not written on');
  const late = await dressTeams([bare], { wait: 20, teamsOf: () => new Promise(() => {}) });
  assert.equal(late[0].teams[0].name, 'Brighton & Hove Albion');
  assert.equal((await dressTeams([bare], { teamsOf: async () => { throw new Error('down'); } }))[0].teams.length, 2);
});
