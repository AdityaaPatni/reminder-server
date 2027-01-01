'use strict';
/* What the match page says about people: how a batter got out, who won the
   match, and what each footballer on the sheet did. */
const { test } = require('node:test');
const assert = require('node:assert');
const { howOut, bestOf, footballLineups } = require('../backend/sportsDetail');

test('a dismissal names who did it', () => {
  const out = text => howOut({ type: 'caught', text });
  assert.equal(out('Abhishek Sharma c Shanaka b Ratnayake 6 (16m 4b 0x4 1x6) SR: 150'), 'c Shanaka b Ratnayake');
  assert.equal(out('V Sooryavanshi lbw b Viyaskanth 66 (37m 25b 5x4 7x6) SR: 264'), 'lbw b Viyaskanth');
  assert.equal(out('MDKJ Perera c &dagger;Ishan Kishan b Dube 2 (4m 4b) SR: 50'), 'c Ishan Kishan b Dube');
  assert.equal(out('Jayawardena c sub (Shahbaz Ahmed) b Varun 41 (24b)'), 'c sub (Shahbaz Ahmed) b Varun');
  assert.equal(out('P Nissanka b Siraj 1 (4b)'), 'b Siraj');
  assert.equal(out('E Malinga run out (Patel/&dagger;Kishan) 0 (0b)'), 'run out (Patel/Kishan)');
  assert.equal(out(''), 'caught', 'the plain word when there is no more');
});

const bat = (id, name, runs, balls, notOut) => ({ id, name, runs: String(runs), balls: String(balls), notOut: !!notOut });
const bowl = (id, name, wickets, conceded) => ({ id, name, wickets: String(wickets), conceded: String(conceded) });
const innings = [
  { id: 'A', batting: { rows: [bat('1', 'Opener', 66, 25), bat('2', 'Finisher', 30, 15, true)] }, bowling: { rows: [bowl('9', 'Rival', 1, 23)] } },
  { id: 'B', batting: { rows: [bat('9', 'Rival', 76, 29)] }, bowling: { rows: [bowl('2', 'Finisher', 2, 35), bowl('3', 'Spinner', 2, 52)] } }];
const picked = id => ({ header: { competitions: [{ status: { featuredAthletes: [{ name: 'playerOfTheMatch', playerId: id }] } }] } });

test('a finished match says who won it, with bat and ball together', () => {
  assert.deepEqual(bestOf(picked(1), innings).map(b => [b.label, b.name, b.team, b.said]), [
    ['Player of the match', 'Opener', 'A', '66 (25)'],
    ['Most runs', 'Rival', 'B', '76 (29) · 1/23'],
    ['Best bowling', 'Finisher', 'A', '30* (15) · 2/35']]);
});

test('nobody is listed twice, and no scorecard lists nobody', () => {
  assert.deepEqual(bestOf(picked(9), innings).map(b => b.name), ['Rival', 'Finisher']);
  assert.deepEqual(bestOf({}, [{ id: 'A', batting: null, bowling: null }]), []);
  // A card with an innings still to be filled in cannot say who got the most.
  const part = [...innings, { id: 'A', runs: 428, batting: null, bowling: null }];
  assert.deepEqual(bestOf({}, part), []);
  assert.deepEqual(bestOf(picked(1), part).map(b => b.label), ['Player of the match']);
});

test('a line-up says what each player did', () => {
  const play = (at, more) => ({ clock: { displayValue: at }, ...more });
  const [side] = footballLineups({ rosters: [{ team: { id: '1' }, roster: [
    { athlete: { displayName: 'Scorer' }, starter: true, subbedOut: true, plays: [play("2'", { scoringPlay: true }), play("25'", { penaltyKick: true }),
      play("40'", { scoringPlay: true }), play("66'", { substitution: true })] },
    { athlete: { displayName: 'Unlucky' }, starter: true, plays: [play("9'", { scoringPlay: true, ownGoal: true }), play("50'", { yellowCard: true })] },
    { athlete: { displayName: 'Fresh' }, subbedIn: true, subbedInFor: { athlete: { displayName: 'Scorer' } }, plays: [play("66'", { substitution: true })] },
    { athlete: { displayName: 'Spare' } }] }] });
  const [scorer, unlucky] = side.starters, [fresh, spare] = side.bench;
  assert.deepEqual([scorer.goals, scorer.at, scorer.own], [2, "66'", undefined]);
  assert.deepEqual([unlucky.goals, unlucky.own, unlucky.yellow], [undefined, 1, true]);
  assert.deepEqual([fresh.at, fresh.for], ["66'", 'Scorer']);
  assert.deepEqual([spare.at, spare.goals], [undefined, undefined]);
});
