'use strict';
/* What lies behind a score: the build-up to a goal, who was pressing, the
   chance of winning. And the words written from it, which may not say
   anything the match did not. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAnalysis, footballAnalysis, cricketAnalysis, winChance, whoOf } = require('../backend/analysis');
const { createAi, holdsUp, factsOf } = require('../backend/ai');
const { keepFew } = require('../backend/sports');
const { cricketAllBalls } = require('../backend/sportsDetail');

/* ------------------------------------------------------------- football -- */
const play = (type, team, at, x, y, more = {}) => ({ id: type + at, type: { text: type }, shortText: (more.who || 'Ann Smith') + ' ' + type,
  team: { $ref: 'http://x/teams/' + team + '?lang=en' }, clock: { displayValue: at }, period: { number: more.half || 1 },
  fieldPositionX: x, fieldPositionY: y, fieldPosition2X: more.x2 ?? 100, fieldPosition2Y: more.y2 ?? 50, ...(more.xg === undefined ? {} : { expectedGoals: more.xg }), ...more.raw });
const football = (state = 'post', score = ['1', '2']) => ({ id: '9', league: 'soccer/eng.1', sport: 'football', state, date: '2026-12-01T15:00Z',
  teams: [{ id: '1', name: 'Home', home: true, score: score[0] }, { id: '2', name: 'Away', score: score[1] }] });

const MOVE = [
  play('Pass', 2, "9'", 20, 20, { who: 'Lost Ball' }),
  play('Pass', 1, "10'", 30, 50, { who: 'Back One' }),
  play('Foul', 1, "10'", 31, 50),
  play('Take On', 1, "10'", 60, 40, { who: 'Wide Two' }),
  play('Cross', 1, "11'", 88, 10, { who: 'Wide Two', x2: 92, y2: 50 }),
  play('Goal - Header', 1, "11'", 92, 50, { who: 'Nine Three', xg: 0.4, y2: 47 }),
  play('Pass', 2, "45'+2'", 85, 50, { x2: 90 }),
  play('Shot On Target', 2, "46'", 80, 50, { half: 2, xg: 0.1, who: 'Away Four' }),
  play('Penalty - Scored', 2, "60'", 88.5, 50, { half: 2, xg: 0.79, who: 'Away Four' }),
  play('Pass', 2, "88'", 50, 50, { half: 2, who: 'Away Five' }),
  play('Goal', 2, "89'", 95, 40, { half: 2, xg: 0.3, who: 'Away Four' }),
  play('Goal', 2, "120'", 88, 50, { half: 5, raw: { shootout: true } }),
];

test('a goal is walked back to where its side won the ball', () => {
  const a = footballAnalysis(MOVE, football());
  assert.deepEqual(a.goals.map(g => [g.who, g.steps.map(s => s.who)]), [
    ['Nine Three', ['Back One', 'Wide Two', 'Wide Two', 'Nine Three']],
    ['Away Four', ['Away Four']],
    ['Away Four', ['Away Five', 'Away Four']]], 'a penalty has no build-up, and a shoot-out is not the match');
  assert.deepEqual(a.goals[0].end, { x: 100, y: 47 });
  assert.equal(a.goals[0].clock, '11′');
});

test('stoppage time does not land on top of the second half', () => {
  const { pressure, xg } = footballAnalysis(MOVE, football());
  assert.deepEqual(pressure.halves, [47], 'a first half of 47 minutes');
  assert.equal(pressure.bars.length, 47 + 44);
  assert.ok(pressure.bars[10] > 0 && pressure.bars[47] < 0, 'up for home, down for away');
  assert.deepEqual(xg, [0.4, 1.2]);
});

test('a name survives ESPN cutting its line short', () => {
  assert.equal(whoOf({ type: { text: 'Goal - Header' }, shortText: 'Michael Gregoritsch Goal - Heade' }), 'Michael Gregoritsch');
  assert.equal(whoOf({ type: { text: 'Pass' }, shortText: 'Son Pass' }), 'Son');
  assert.equal(whoOf({ type: { text: 'Pass' }, shortText: 'Pass' }), '');
});

test('a late comeback is worth more than a stroll, and a live match is not marked', () => {
  const drama = footballAnalysis(MOVE, football()).worth;
  const stroll = footballAnalysis([play('Goal', 1, "5'", 90, 50, { xg: 0.2 }), play('Pass', 2, "90'", 20, 50, { half: 2 })], football()).worth;
  assert.ok(drama.score > stroll.score + 2, drama.score + ' v ' + stroll.score);
  assert.deepEqual(drama.why, ['late drama', 'a comeback']);
  assert.ok(!/home|away|nine|\d/i.test(drama.why.join()), 'and it gives nothing away');
  assert.equal(footballAnalysis(MOVE, football('in')).worth, null);
});

/* -------------------------------------------------------------- cricket -- */
test('a chance of winning moves the way a match does', () => {
  for (const [f, full] of [['20', 120], ['20w', 120], ['50', 300], ['50w', 300]]) {
    for (let left = 6; left < full; left += 6) {
      for (let lost = 0; lost < 9; lost++) {
        const p = winChance(f, { left, lost, runs: 0, need: 60 });
        assert.ok(p >= winChance(f, { left, lost: lost + 1, runs: 0, need: 60 }), `${f} ${left} ${lost}: a wicket never helps`);
        assert.ok(p >= winChance(f, { left, lost, runs: 0, need: 70 }), 'nor do more runs to get');
      }
    }
    assert.ok(Math.abs(winChance(f, { left: full, lost: 0, runs: 0 }) - 0.5) < 0.15, f + ' starts about level');
    assert.ok(winChance(f, { left: 60, lost: 2, runs: 0, need: 50 }) > 0.9);
    assert.ok(winChance(f, { left: 12, lost: 7, runs: 0, need: 50 }) < 0.05);
  }
  assert.equal(winChance('20', { left: 10, lost: 3, runs: 9, need: 0 }), 1);
  assert.equal(winChance('20', { left: 0, lost: 3, runs: 9, need: 1 }), 0);
});

const overs = (n, team, list, { limit = 120, target = 0 } = {}) => {
  let runs = 0, lost = 0;
  return list.flatMap(([r, w = 0], o) => Array.from({ length: 6 }, (_, b) => {
    if (b === 0) runs += r;
    const out = b < w; if (out) lost += 1;
    return { sequence: n * 100000 + o * 100 + b, period: n, team: { id: team }, over: { number: o + 1 }, playType: { description: out ? 'out' : 'run' },
      dismissal: out ? { batsman: { athlete: { displayName: 'Bat ' + lost } } } : {}, innings: { number: n, runs, wickets: lost, balls: o * 6 + b + 1, ballLimit: limit, target } };
  }));
};
const cricket = (state, more = {}) => ({ id: '5', league: 'cricket/1', leagueLabel: 'Cup', sport: 'cricket', state, date: '2026-12-01T15:00Z',
  teams: [{ id: 'A', name: 'Alpha', score: '180/2' }, { id: 'B', name: 'Beta', score: '40/5 (5/20 ov, target 181)' }], ...more });
const FIRST = Array(20).fill([9]);

test('the race is over by over, and the chances follow it', () => {
  const a = cricketAnalysis([...overs(2, 'B', [[10], [10], [2, 3], [3], [5]], { target: 181 }), ...overs(1, 'A', FIRST)], cricket('in'));
  assert.deepEqual(a.race.map(r => [r.team, r.overs.length]), [['A', 20], ['B', 5]], 'in order, however they arrive');
  assert.deepEqual(a.race[1].overs[2], [3, 22, 3]);
  assert.ok(a.win.points.at(-1)[2] > 65, 'Alpha ahead: ' + a.win.points.at(-1)[2]);
  assert.deepEqual([a.win.turns[0].over, a.win.turns[0].to, a.win.turns[0].outs], [3, 'A', ['Bat 1', 'Bat 2', 'Bat 3']]);
  assert.equal(a.worth, null);
});

test('a Test match and a shortened one get the race and no chances', () => {
  assert.equal(cricketAnalysis(overs(1, 'A', FIRST, { limit: 0 }), cricket('in')).win, null);
  assert.equal(cricketAnalysis([...overs(1, 'A', FIRST), ...overs(2, 'B', [[4]], { limit: 60 })], cricket('in')).win, null, 'rain in between');
});

test('a finished match ends with whoever won it', () => {
  const ev = cricket('post'); ev.teams[1].winner = true;
  const a = cricketAnalysis([...overs(1, 'A', FIRST), ...overs(2, 'B', FIRST, { target: 181 })], ev);
  assert.equal(a.win.points.at(-1)[2], 0);
  assert.ok(a.worth.score >= 1 && a.worth.score <= 10);
});

test('a long Test is read to the end, and a refresh reads only the end', async () => {
  const asked = [], real = global.fetch;
  let total = 100;
  global.fetch = async url => {
    const p = Number(/page=(\d+)/.exec(url)[1]); asked.push(p);
    return { ok: true, json: async () => ({ commentary: { pageCount: total, items: p > total ? [] : Array.from({ length: 25 }, (_, i) => ({ n: (p - 1) * 25 + i })) } }) };
  };
  try {
    const all = await cricketAllBalls('cricket/1', '5');
    assert.equal(all.items.length, 2500);
    asked.length = 0; total = 101;
    const next = await cricketAllBalls('cricket/1', '5', { had: all });
    assert.deepEqual(asked.sort((a, b) => a - b), [1, 99, 100, 101]);
    assert.deepEqual(next.items.map(b => b.n), Array.from({ length: 2525 }, (_, i) => i), 'every ball once, in order');
  } finally { global.fetch = real; }
});

test('a finished match is fetched once, and two readers share one request', async () => {
  let asked = 0, t = Date.parse('2026-12-02T15:00Z');
  const of = createAnalysis({ keepFew, now: () => t, ballsOf: async () => [], getJson: async () => { asked += 1; return { items: MOVE, pageCount: 1 }; } });
  await Promise.all([of(football()), of(football())]);
  t += 7 * 86400000;
  await of(football());
  assert.equal(asked, 1);
  assert.equal(await of(football('pre')), null);
});

/* ------------------------------------------------------------ the words -- */
const detail = { event: { ...football(), leagueLabel: 'Premier League', detail: 'FT' }, timeline: [
  { kind: 'goal', typeText: 'Goal', clock: "89'", teamId: '2', players: ['Away Four'], score: '1–2' }], stats: null, lineups: null };
const study = footballAnalysis(MOVE, football());
const answering = (texts, seen = []) => async (url, o) => {
  seen.push({ url, ...JSON.parse(o.body), auth: o.headers.Authorization });
  const t = texts.length > 1 ? texts.shift() : texts[0];
  return typeof t === 'number' ? { ok: false, status: t } : { ok: true, json: async () => ({ choices: [{ message: { content: t } }] }) };
};

test('without a key the app writes its own three lines, from the match', async () => {
  const ai = createAi({ key: '', keepFew, fetcher: () => assert.fail('nobody is asked') });
  const c = await ai.catchUp(detail, study);
  assert.deepEqual(c, { by: 'app', lines: ['Away won 2–1.', 'Goals: Nine Three 11′; Away Four 60′, 89′.', 'Away had the better chances, with 3 shots to 1.'] });
  assert.equal(ai.on, false);
});

test('the key goes in the header and nowhere else, and is asked for one text a turn', async () => {
  const seen = [], ai = createAi({ key: 'sekrit', keepFew, fetcher: answering(['Away won 2–1.\nAway Four scored at 89 minutes.\nA late goal decided it.'], seen) });
  const c = await ai.catchUp(detail, study);
  assert.equal(c.by, 'ai'); assert.equal(c.lines.length, 3);
  await ai.catchUp(detail, study);
  assert.equal(seen.length, 1, 'written once, read twice');
  assert.equal(seen[0].auth, 'Bearer sekrit');
  assert.ok(!JSON.stringify([c, ai.status(), seen[0].messages]).includes('sekrit'));
});

test('a number the match does not have throws the text away', async () => {
  const facts = factsOf(detail, study);
  assert.ok(holdsUp('Away won 2–1 with a goal at 89.', facts));
  assert.ok(!holdsUp('Away won 3–1.', facts), 'not the score it was');
  assert.ok(!holdsUp('They had 67% of the ball.', facts));
  const ai = createAi({ key: 'k', keepFew, fetcher: answering(['Away won 2–1.\nThey had 67% of the ball.\nIt was deserved.']) });
  assert.equal((await ai.catchUp(detail, study)).by, 'app');
  assert.match((await ai.ask(detail, study, 'Who had the ball?')).answer, /don’t have that/);
});

test('catch-ups leave some of the day for questions', async () => {
  const seen = [], ai = createAi({ key: 'k', keepFew, perDay: 3, keptForAsking: 2, fetcher: answering(['Away won 2–1.\nA late goal at 89 decided it.'], seen) });
  const at = id => ({ ...detail, event: { ...detail.event, id } });
  assert.equal((await ai.catchUp(at('1'), study)).by, 'ai');
  assert.equal((await ai.catchUp(at('2'), study)).by, 'app', 'the app writes the rest itself');
  assert.match((await ai.ask(detail, study, 'Who won?')).answer, /Away won/);
  assert.equal(seen.length, 2);
});

test('a busy model gives way to the next, a refused key does not, and the day has a limit', async () => {
  let seen = [];
  let ai = createAi({ key: 'k', keepFew, fetcher: answering([429, 'Away Four scored twice.'], seen) });
  assert.equal((await ai.ask(detail, study, 'Who scored?')).answer, 'Away Four scored twice.');
  assert.notEqual(seen[0].model, seen[1].model);
  seen = []; ai = createAi({ key: 'k', keepFew, fetcher: answering([401], seen) });
  assert.match((await ai.ask(detail, study, 'Who scored?')).error, /did not answer/);
  assert.equal(seen.length, 1); assert.equal(ai.status().lastError, 'HTTP 401');
  ai = createAi({ key: 'k', keepFew, perDay: 1, fetcher: answering(['Away Four.']) });
  await ai.ask(detail, study, 'Who?');
  assert.match((await ai.ask(detail, study, 'Who?')).error, /used up/);
});
