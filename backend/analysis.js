'use strict';
/**
 * What a match looked like, beyond its score.
 *
 * Football: ESPN's core feed records some fourteen hundred moments a match,
 * each with a place on the pitch. From those come the build-up to every goal,
 * which side was pressing in every minute, and where every shot came from.
 *
 * Cricket: every ball carries the innings as it stood, so the race between two
 * innings and the chance of winning after each over can both be worked out.
 * The chances come from winmodel.json, learned from 3,158 twenty and fifty
 * over matches since 2019 (data: cricsheet.org). Trained on those before mid-2025 and
 * asked about the 788 after it, the same method named the eventual winner on
 * about 80% of the balls of a chase, and 56 to 69% of a first innings.
 */
const { getJson: fetchJson } = require('./discover.js');
const MODEL = require('./winmodel.json');

const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues';
const num = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const r1 = v => Math.round(v * 10) / 10;
const idIn = ref => (/\/teams\/(\d+)/.exec(String((ref || {}).$ref || '')) || [])[1] || '';
const clamp10 = v => Math.max(1, Math.min(10, Math.round(v * 10) / 10));

/* ------------------------------------------------------------- football -- */

const SHOT = /^(shot (on|off|blocked|hit)|goal( - |$)|penalty - |own goal)/i;
const GOAL = /^(goal( - |$)|penalty - scored|own goal)/i;
// Moments where the ball is at somebody's feet, which is what a build-up is.
const TOUCH = /^(pass|cross|throw in|free kick|take on|corner|goal kick)/i;
// "Cole Palmer Pass", and ESPN cuts a long one short: "… Goal - Heade".
const whoOf = p => {
  const said = String(p.shortText || ''), type = String((p.type || {}).text || '');
  for (let n = type.length; n > 2; n--) if (said.endsWith(' ' + type.slice(0, n))) return said.slice(0, -n - 1).trim();
  return /^[A-Z]/.test(said) && said !== type ? said : '';
};

/** Where in the match, counted so that 45+3 does not land on top of 48. */
function minuteOf(p) {
  const [, m, plus] = /(\d+)'(?:\+(\d+)')?/.exec(String((p.clock || {}).displayValue || '')) || [];
  const half = Number((p.period || {}).number || 1), from = [0, 0, 45, 90, 105][half] || 0;
  return { half, at: Math.max(0, (m ? Number(m) - 1 : from) - from) + Number(plus || 0) };
}

function footballAnalysis(items, ev) {
  const ids = ev.teams.map(t => String(t.id));
  // After a shoot-out begins nobody is building up to anything.
  const plays = items.filter(p => p && p.type && !p.shootout && Number((p.period || {}).number || 1) < 5)
    .map(p => ({ id: String(p.id || ''), type: String(p.type.text || ''), team: idIn(p.team), who: whoOf(p), ...minuteOf(p),
      clock: String((p.clock || {}).displayValue || '').replace(/'/g, '') + '′',
      x: num(p.fieldPositionX), y: num(p.fieldPositionY), x2: num(p.fieldPosition2X), y2: num(p.fieldPosition2Y), xg: num(p.expectedGoals) }))
    .filter(p => ids.includes(p.team));
  if (!plays.length) return null;

  const halves = Math.max(...plays.map(p => p.half));
  const long = Array.from({ length: halves }, (_, i) => Math.max(i < 2 ? 1 : 0, ...plays.filter(p => p.half === i + 1).map(p => p.at + 1)));
  const starts = long.map((_, i) => long.slice(0, i).reduce((a, b) => a + b, 0));
  const slot = p => starts[p.half - 1] + p.at;

  /* Pressing: a shot says more than a cross, and a cross more than a pass into
     the last fifth of the pitch. Smoothed over five minutes. */
  const raw = Array(long.reduce((a, b) => a + b, 0)).fill(0);
  for (const p of plays) {
    const w = SHOT.test(p.type) ? 4 : /^(corner awarded|cross)/i.test(p.type) ? 2 : /^pass/i.test(p.type) && p.x2 > 80 ? 1 : 0;
    raw[slot(p)] += (p.team === ids[0] ? 1 : -1) * w;
  }
  const smooth = raw.map((_, i) => [-2, -1, 0, 1, 2].reduce((s, d) => s + (raw[i + d] || 0) * (3 - Math.abs(d)), 0) / 9);
  const most = Math.max(1, ...smooth.map(Math.abs));
  const pressure = { bars: smooth.map(v => Math.round(v / most * 100)), halves: starts.slice(1) };

  const shots = plays.filter(p => SHOT.test(p.type) && p.x !== null).map(p => ({
    team: p.team, who: p.who, clock: p.clock, x: p.x, y: p.y, xg: p.xg === null ? null : Math.round(p.xg * 100) / 100,
    goal: GOAL.test(p.type), own: /^own/i.test(p.type), on: GOAL.test(p.type) || /on target/i.test(p.type), at: slot(p) }));
  const xg = shots.some(s => s.xg !== null)
    ? ids.map(id => r1(shots.filter(s => s.team === id && !s.own).reduce((a, s) => a + (s.xg || 0), 0))) : null;

  const goals = [];
  plays.forEach((p, i) => {
    if (!GOAL.test(p.type) || p.x === null) return;
    const own = /^own/i.test(p.type), pen = /^penalty/i.test(p.type);
    const steps = [{ who: p.who, x: p.x, y: p.y, how: own ? 'own goal' : pen ? 'penalty' : 'goal' }];
    // Back through the move until the other side last had it.
    for (let j = i - 1; j >= 0 && steps.length < 12 && !pen; j--) {
      const q = plays[j];
      if (q.half !== p.half || q.team !== p.team) break;
      if (!TOUCH.test(q.type) || q.x === null || /awarded/i.test(q.type)) continue;
      steps.unshift({ who: q.who, x: q.x, y: q.y, how: q.type.toLowerCase() });
    }
    goals.push({ team: p.team, who: p.who, clock: p.clock, at: slot(p), own, xg: p.xg === null ? null : Math.round(p.xg * 100) / 100,
      steps, end: { x: p.x2 === null ? 100 : p.x2, y: p.y2 === null ? 50 : p.y2 } });
  });

  return { kind: 'football', sides: ids, goals, pressure, shots, xg, worth: ev.state === 'post' ? footballWorth(goals, shots, items, ids) : null };
}

/** How good it was to watch, out of ten, and why -- without saying who won. */
function footballWorth(goals, shots, items, ids) {
  let score = [0, 0], turned = 0, late = 0, behind = [0, 0], back = false;
  for (const g of goals) {
    const i = ids.indexOf(g.team), before = Math.sign(score[0] - score[1]);
    score[i] += 1;
    const after = Math.sign(score[0] - score[1]);
    if (before !== after) { turned += 1; if (Number.parseInt(g.clock, 10) >= 80) late += 1; }
    score.forEach((s, k) => { behind[k] = Math.max(behind[k], score[1 - k] - s); });
  }
  if (score.some((s, k) => behind[k] > 0 && s >= score[1 - k])) back = true;
  const chances = shots.reduce((a, s) => a + (s.xg === null ? 0.1 : s.xg), 0);
  const reds = items.filter(p => /red card/i.test((p.type || {}).text || '')).length;
  const close = Math.abs(score[0] - score[1]) <= 1;
  const v = 2 + Math.min(goals.length, 7) * 0.55 + Math.min(chances, 5) * 0.45 + Math.min(turned, 5) * 0.35
    + late * 1.1 + (back ? 1 : 0) + (close && goals.length ? 0.6 : 0) + Math.min(reds, 2) * 0.3;
  const why = [late && 'late drama', back && 'a comeback', goals.length >= 5 && 'plenty of goals', chances >= 3.5 && 'plenty of chances', reds && 'a red card',
    close && goals.length && 'close to the end'].filter(Boolean).slice(0, 2);
  return { score: clamp10(v), why };
}

/* -------------------------------------------------------------- cricket -- */

const sig = v => 1 / (1 + Math.exp(-v));
function lookup(table, step, balls, lost) {
  const row = table[lost], i = Math.min(Math.floor(balls / step), row.length - 2), f = balls / step - i;
  return row[i] * (1 - f) + row[i + 1] * f;
}

/**
 * The chance that the side batting wins.
 * @param left  balls still to come in this innings
 * @param need  runs to win, or null in the first innings
 */
function winChance(format, { left, lost, runs, need = null }) {
  const m = MODEL[format];
  if (!m) return null;
  const all = (m.left[0].length - 1) * (format.startsWith('20') ? 6 : 12), step = format.startsWith('20') ? 6 : 12;
  const b = Math.max(0, Math.min(all, left));
  if (need !== null) {
    if (need <= 0) return 1;
    if (b === 0 || lost >= 10) return 0;
    const [a, c, d] = m.chase;
    // A wicket never helps, whatever a thin corner of the table says.
    let p = 1;
    for (let w = 0; w <= lost; w++) {
      const z = (lookup(m.left, step, b, w) - need + 0.5) / lookup(m.sd, step, b, w);
      p = Math.min(p, sig(a + c * z + d * z * b / all));
    }
    return p;
  }
  const out = lost >= 10 || b === 0;
  const z = (runs + (out ? 0 : lookup(m.left, step, b, lost)) - m.par) / Math.hypot(out ? 0 : lookup(m.sd, step, b, lost), m.spread);
  const [a, c, d] = m.first;
  return sig(a + c * z + d * z * (1 - b / all));
}

const isWomen = ev => /\bwomen|\bW(BBL|PL)\b/i.test([ev.leagueLabel, ...ev.teams.map(t => t.name)].join(' '));

function cricketAnalysis(balls, ev) {
  const innings = [];
  for (const b of [...balls].sort((x, y) => Number(x.sequence || 0) - Number(y.sequence || 0))) {
    const i = b.innings || {}, n = Number(i.number || b.period || 0), runs = num(i.runs), at = num(i.balls);
    if (!n || runs === null || at === null) continue;
    let inn = innings.find(x => x.n === n);
    if (!inn) innings.push(inn = { n, team: String((b.team || {}).id || ''), limit: num(i.ballLimit) || 0, target: 0, balls: [] });
    inn.target = Math.max(inn.target, num(i.target) || 0);
    inn.balls.push({ at, runs, lost: num(i.wickets) || 0, over: Number((b.over || {}).number || 0),
      out: /^out$|wicket/i.test((b.playType || {}).description || '') ? String((((b.dismissal || {}).batsman || b.batsman || {}).athlete || {}).displayName || '') : '' });
  }
  if (!innings.length) return null;
  const teams = ev.teams.map(t => String(t.id));

  const race = innings.map(inn => {
    const overs = [];
    for (const b of inn.balls) {
      let o = overs[overs.length - 1];
      if (!o || o.over !== b.over) overs.push(o = { over: b.over, lost: 0, from: overs.length ? overs[overs.length - 1].lost : 0 });
      o.runs = b.runs; o.lost = b.lost;
    }
    return { n: inn.n, team: inn.team, overs: overs.map(o => [o.over, o.runs, Math.max(0, o.lost - o.from)]) };
  });

  // Only matches of the full length it has learned from. A rain-shortened one
  // has a different par, and guessing at it would look just as sure of itself.
  const limit = innings[0].limit, format = limit === 120 ? '20' : limit === 300 ? '50' : '';
  let win = null, turns = [];
  if (format && innings.length <= 2 && innings.every(x => x.limit === limit && teams.includes(x.team))) {
    const key = format + (isWomen(ev) ? 'w' : ''), home = teams[0], points = [];
    for (const inn of innings) {
      const second = inn === innings[1], need0 = second ? inn.target || innings[0].balls[innings[0].balls.length - 1].runs + 1 : null;
      const seen = new Map();
      for (const b of inn.balls) seen.set(b.over, { ...b, outs: [...((seen.get(b.over) || {}).outs || []), b.out].filter(Boolean) });
      let prev = null;
      for (const b of seen.values()) {
        const p = winChance(key, { left: limit - b.at, lost: b.lost, runs: b.runs, need: second ? need0 - b.runs : null });
        points.push({ inn: inn.n, over: b.over, p: inn.team === home ? p : 1 - p, runs: b.runs - (prev ? prev.runs : 0), outs: b.outs });
        prev = b;
      }
    }
    if (ev.state === 'post' && points.length) {
      const won = ev.teams.find(t => t.winner) || null;
      if (won) points[points.length - 1].p = String(won.id) === home ? 1 : 0;
    }
    points.forEach((q, i) => { q.move = i ? q.p - points[i - 1].p : q.p - 0.5; });
    turns = points.filter(q => Math.abs(q.move) >= 0.08).sort((a, b) => Math.abs(b.move) - Math.abs(a.move)).slice(0, 3);
    // Nobody has won, or lost, until it is over.
    const said = (q, i) => (ev.state === 'post' && i === points.length - 1 ? Math.round(q.p * 100) : Math.min(99, Math.max(1, Math.round(q.p * 100))));
    win = { team: home, overs: limit / 6, points: points.map((q, i) => [q.inn, q.over, said(q, i)]),
      turns: turns.map(q => ({ inn: q.inn, over: q.over, to: q.move > 0 ? home : teams[1], by: Math.round(Math.abs(q.move) * 100), runs: q.runs, outs: q.outs })) };
  }
  return { kind: 'cricket', sides: teams, race, win, worth: win && ev.state === 'post' ? cricketWorth(win) : null };
}

/* How far the chances travelled, over by over, and how long it stayed open. */
function cricketWorth(win) {
  const ps = win.points.map(q => q[2] / 100);
  const travel = ps.slice(1).reduce((s, p, i) => s + Math.abs(p - ps[i]), 0);
  const last = ps.slice(Math.floor(ps.length * 0.75), -1), open = last.reduce((s, p) => s + 4 * p * (1 - p), 0) / Math.max(1, last.length);
  const v = 2 + Math.min(travel, 3.6) * 1.35 + open * 3.4;
  const why = [open > 0.55 && 'open to the last overs', travel > 2.4 && 'it kept changing hands'].filter(Boolean);
  return { score: clamp10(v), why };
}

/* ------------------------------------------------------------- fetching -- */

function createAnalysis({ getJson = fetchJson, ballsOf, keepFew, now = Date.now }) {
  const kept = keepFew(40), asking = new Map();
  const LIVE_MS = 25 * 1000;

  async function playsOf(league, id) {
    const url = page => `${CORE}/${league.slice(7)}/events/${id}/competitions/${id}/plays?limit=1000&page=${page}`;
    const first = await getJson(url(1));
    const items = first.items || [];
    for (let p = 2; p <= Math.min(4, Number(first.pageCount) || 1); p++) items.push(...((await getJson(url(p))).items || []));
    return items;
  }

  return async function analysisOf(ev) {
    const key = ev.league + '|' + ev.id, hit = kept.get(key);
    if (ev.state === 'pre' || (ev.teams || []).length !== 2 || !/^\d{1,12}$/.test(String(ev.id))) return null;
    if (hit && (hit.final || now() - hit.at < (ev.state === 'in' ? LIVE_MS : 600000))) return hit.value;
    if (asking.has(key)) return asking.get(key);
    const work = (async () => {
      const value = ev.sport === 'football' ? footballAnalysis(await playsOf(ev.league, ev.id), ev)
        : cricketAnalysis((await ballsOf(ev.league, ev.id, ev.state === 'in')) || [], ev);
      // The feed is still tidying itself for a while after the whistle.
      const over = ev.state === 'post' && value && now() - Date.parse(ev.date || 0) > 4 * 3600 * 1000;
      kept.set(key, { at: now(), value, final: !!over });
      return value;
    })().finally(() => asking.delete(key));
    asking.set(key, work);
    return work;
  };
}

module.exports = { createAnalysis, footballAnalysis, cricketAnalysis, winChance, whoOf };
