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

/* -- the stands, from the balls -- */
const { standsOf } = require('../backend/sportsDetail');
const { cricketSaid } = require('../backend/series');
const who = (id, totalRuns) => ({ athlete: { id, displayName: 'Batter ' + id }, totalRuns });
const ballAt = (overs, score, a, b, out) => ({ over: { overs }, homeScore: score, awayScore: '0', batsman: a, otherBatsman: b, dismissal: { dismissal: !!out } });

test('a stand is counted from the balls, each batter\u2019s share and all', () => {
  const balls = [ballAt(0.1, '4/0', who('1', 4), who('2', 0)), ballAt(0.2, '5/0', who('1', 5), who('2', 0)), ballAt(0.3, '5/1', who('2', 0), who('1', 5), true),
    ballAt(0.4, '11/1', who('3', 6), who('1', 5)), ballAt(0.6, '13/1', who('1', 7), who('3', 6))];
  const short = s => s.map(p => [p.out, p.runs, p.balls, p.a.name, p.a.runs, p.b.name, p.b.runs]);
  assert.deepEqual(short(standsOf(balls)), [['1st', '5', 3, 'Batter 1', '5', 'Batter 2', '0'], ['', '8', 3, 'Batter 3', '6', 'Batter 1', '2']]);
  assert.equal(standsOf(balls.slice(2)), null, 'not from half an innings');
  // Batter 1 goes off hurt at 5/1: two stands for the second wicket, and then the third.
  const hurt = [...balls.slice(0, 3), ballAt(0.4, '5/1', who('1', 5), who('3', 0), true), ballAt(0.5, '9/1', who('4', 4), who('3', 0)), ballAt(0.6, '9/2', who('4', 4), who('3', 0), true), ballAt(1.1, '10/2', who('5', 1), who('3', 0))];
  assert.deepEqual(standsOf(hurt).map(p => [p.out, p.runs]), [['1st', '5'], ['2nd', '0'], ['2nd', '4'], ['', '1']]);
  assert.equal(standsOf([]), null);
});

test('a chase is said with the balls left, and the winner is marked', () => {
  const teams = [{ name: 'Brisbane Heat', score: '139/2 (16.2/20 ov, target 156)' }, { name: 'Hobart Hurricanes', score: '155/7' }];
  assert.equal(cricketSaid('Heat require 18 runs', teams, 'in'), 'Heat need 17 from 22 balls', 'by the score, which is fresher');
  assert.equal(cricketSaid('India need 120 runs', [{ name: 'India', score: '80/2 (30 ov, target 200)' }], 'in'), 'India need 120 runs', 'a Test has no last ball');
  assert.equal(cricketSaid('Heat won by 8 wkts', teams, 'post'), 'Heat won by 8 wkts');
  assert.deepEqual(teams.map(t => t.winner), [true, false]);
});

