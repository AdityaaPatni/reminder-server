'use strict';
/**
 * How good each side in a league is, and what it has left to play.
 *
 * The phone plays the rest of the season out a few thousand times from this
 * and counts how often each side finishes where, so that "what if they win on
 * Saturday" is answered without asking anybody.
 *
 * A side is two numbers, how much it scores and how much it lets in, against
 * an average side. They are fitted to this season's results, and start from
 * most of what last season said: after four matches a table is mostly luck.
 * The constants were chosen on the 2023-24 season in eight leagues and tried
 * on the two after it, from a quarter, a half and three quarters of the way
 * in. Of the sides it gave about four chances in five of a top-four finish,
 * 79% got one. Only those eight leagues are offered: the rest are untried, or
 * settle things by play-offs this knows nothing of.
 */
const { getJson: fetchJson } = require('./discover.js');

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const TRIED = new Set(['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'eng.2', 'ned.1', 'por.1'].map(x => 'soccer/' + x));
const OLD = { own: 16, keep: .85, newAttack: .88, newDefence: 1.12 };
const SPREAD = .08;                          // how far a side's form may drift by the end
const HOME = 1.5, AWAY = 1.2;                // goals, before a league has shown its own
/* Twenty overs a side. One match is close to a coin toss -- over five seasons
   of the IPL and the Big Bash the better side by net run rate won barely more
   than half -- so what decides these is the table and what is left to play,
   and the ratings are kept weak on purpose. From the start, a quarter, a half
   and three quarters of the way through those seasons: given 20%, 23% made
   the top four; given 41%, 40%; given 79%, 86%. */
const T20 = { leagues: new Set(['cricket/8044', 'cricket/8048']), own: 12, pull: .3, spread: .35, top: 4 };
const FRESH_MS = 3 * 60 * 60 * 1000, PAST_MS = 7 * 24 * 60 * 60 * 1000;

/** Results are [home id, away id, goals, goals]; `start` is what each side was thought to be. */
function strengths(results, ids, start, own = OLD.own) {
  const at = new Map(ids.map((t, i) => [t, i])), n = ids.length;
  const ms = results.filter(m => at.has(m[0]) && at.has(m[1])).map(m => [at.get(m[0]), at.get(m[1]), m[2], m[3]]);
  let attack = start.attack.slice(), defence = start.defence.slice(), home = HOME, away = AWAY;
  for (let turn = 0; turn < 25; turn++) {
    let gh = 30 * HOME, ga = 30 * AWAY, eh = 30, ea = 30;
    for (const [h, a, x, y] of ms) { gh += x; ga += y; eh += attack[h] * defence[a]; ea += attack[a] * defence[h]; }
    home = gh / eh; away = ga / ea;
    let got = start.attack.map(v => own * v), due = new Array(n).fill(own);
    for (const [h, a, x, y] of ms) { got[h] += x; due[h] += home * defence[a]; got[a] += y; due[a] += away * defence[h]; }
    attack = got.map((g, i) => g / due[i]);
    got = start.defence.map(v => own * v); due = new Array(n).fill(own);
    for (const [h, a, x, y] of ms) { got[h] += y; due[h] += away * attack[a]; got[a] += x; due[a] += home * attack[h]; }
    defence = got.map((g, i) => g / due[i]);
    const mean = attack.reduce((t, v) => t + v, 0) / n;
    attack = attack.map(v => v / mean);
  }
  return { attack, defence, home, away };
}

/** What to think of this season's sides before a ball is kicked. */
function startingFrom(last, ids) {
  const old = [...new Set(last.flatMap(m => [m[0], m[1]]))], even = { attack: old.map(() => 1), defence: old.map(() => 1) };
  const was = old.length ? strengths(last, old, even, 3) : null, at = new Map(old.map((t, i) => [t, i]));
  const from = (what, fresh) => ids.map(t => (!was ? 1 : at.has(t) ? 1 + OLD.keep * (was[what][at.get(t)] - 1) : fresh));
  return { attack: from('attack', OLD.newAttack), defence: from('defence', OLD.newDefence) };
}

/** How many at the top are rewarded and how many at the bottom go, as the table itself marks them. */
function zonesOf(rows) {
  const said = rows.map(r => String(r.note || '')), run = re => { let n = 0; while (n < said.length && re.test(said[n])) n++; return n; };
  const up = /promotion/i.test(said[0]), top = up ? run(/^promotion$/i) : run(/champions league(?! qual)/i);
  const wide = top < 2 ? run(up ? /promotion/i : /champions league/i) : top;
  return { up, top: wide > 1 && wide < rows.length / 2 ? wide : 0, down: said.filter(s => /^relegat(ion|ed)$/i.test(s)).length };
}

function createSeason({ keepFew, standings, getJson = fetchJson, now = Date.now }) {
  const years = keepFew(40), kept = keepFew(10), asking = new Map();

  /** One calendar year of a league, cut down to what is wanted of it before the next is read. */
  async function year(league, y) {
    const key = league + '|' + y, hit = years.get(key), past = y < new Date(now()).getUTCFullYear();
    if (hit && now() - hit.at < (past ? PAST_MS : FRESH_MS)) return hit.list;
    try {
      const json = await getJson(`${SITE}/${league}/scoreboard?dates=${y}&limit=900`, 30000);
      const list = ((json || {}).events || []).map(e => {
        const comp = (e.competitions || [])[0] || {}, side = k => (comp.competitors || []).find(c => c.homeAway === k) || {};
        const type = (comp.status || e.status || {}).type || {}, slug = String((e.season || {}).slug || '');
        const [h, a] = [side('home'), side('away')], id = c => String((c.team || {}).id || '');
        // Play-offs are filed with the league and are not part of it.
        if (!id(h) || !id(a) || !(slug.includes('regular') || /^\d{4}-\d{2}/.test(slug))) return null;
        const done = type.state === 'post' && type.completed === true && h.score !== undefined && a.score !== undefined;
        return { id: String(e.id), season: Number((e.season || {}).year), date: e.date, home: id(h), away: id(a), score: done ? [Number(h.score), Number(a.score)] : null };
      }).filter(Boolean);
      years.set(key, { at: now(), list });
      return list;
    } catch (e) {
      if (hit) return hit.list;
      throw e;
    }
  }

  async function build(league) {
    const y = new Date(now()).getUTCFullYear();
    // One after another: a year is four megabytes before it is cut down.
    const here = await year(league, y), before = await year(league, y - 1);
    const season = Math.max(...[...here, ...before].map(m => m.season).filter(Number.isFinite));
    if (!Number.isFinite(season)) return null;
    const more = season === y ? await year(league, y + 1).catch(() => []) : await year(league, y - 2).catch(() => []);
    const all = [...before, ...here, ...more];
    const table = await standings(league), rows = ((table && table.groups) || []).length === 1 ? table.groups[0].rows : [];
    if (rows.length < 10) return null;
    const ids = rows.map(r => String(r.id)), known = new Set(ids);
    const mine = all.filter(m => m.season === season && known.has(m.home) && known.has(m.away));
    const flat = list => list.filter(m => m.score).map(m => [m.home, m.away, ...m.score]);
    const results = flat(mine), s = strengths(results, ids, startingFrom(flat(all.filter(m => m.season === season - 1)), ids));

    // Everybody plays everybody twice, so what is left is every pairing that
    // has not been played, whether or not a postponed one has a date yet.
    const played = new Set(results.map(m => m[0] + '|' + m[1])), listed = new Map(mine.map(m => [m.home + '|' + m.away, m]));
    const left = [];
    ids.forEach((h, i) => ids.forEach((a, j) => {
      const key = h + '|' + a, m = listed.get(key);
      if (i !== j && !played.has(key)) left.push([i, j, m ? m.id : '', m ? m.date : '']);
    }));
    left.sort((p, q) => String(p[3] || '9').localeCompare(String(q[3] || '9')));

    // Counted from the results and not read off the table, which can be a
    // match ahead of them or behind. Only the points a side has been docked
    // are the table's to say.
    const sum = new Map(ids.map(t => [t, { pts: 0, gd: 0, played: 0 }]));
    for (const [h, a, x, z] of results) for (const [t, f, g] of [[h, x, z], [a, z, x]]) {
      const r = sum.get(t); r.played++; r.gd += f - g; r.pts += f > g ? 3 : f === g ? 1 : 0;
    }
    // How it got here, for the chart of the race and the home and away tables.
    const spot = new Map(ids.map((t, i) => [t, i]));
    const story = mine.filter(m => m.score).sort((a, b) => String(a.date).localeCompare(String(b.date)))
      .map(m => [spot.get(m.home), spot.get(m.away), ...m.score, String(m.date).slice(0, 10)]);
    const round = v => Math.round(v * 1000) / 1000;
    return { league, season, story, spread: SPREAD, home: round(s.home), away: round(s.away), zones: zonesOf(rows), left,
      teams: rows.map((r, i) => {
        const [pts, win, draw] = [r.points, r.win, r.draw].map(Number), docked = pts - (3 * win + draw), t = sum.get(ids[i]);
        return { id: ids[i], name: r.name, short: r.short, abbr: r.abbr, logo: r.logo, played: t.played, gd: t.gd,
          pts: t.pts + (docked < 0 ? docked : 0), attack: round(s.attack[i]), defence: round(s.defence[i]) };
      }) };
  }

  async function cricketYear(league, y) {
    const json = await getJson(`${SITE}/${league}/scoreboard?dates=${y}&limit=400`, 30000);
    return (json || {}).events || [];
  }
  async function cricket(league) {
    const y = new Date(now()).getUTCFullYear(), all = new Map();
    for (const e of (await Promise.all([y - 1, y, y + 1].map(x => cricketYear(league, x)))).flat()) all.set(String(e.id), e);
    const season = Math.max(...[...all.values()].map(e => Number((e.season || {}).year)).filter(Number.isFinite));
    if (!Number.isFinite(season)) return null;
    const table = await standings(league), rows = ((table && table.groups) || []).length === 1 ? table.groups[0].rows : [];
    if (rows.length < 6) return null;
    const at = new Map(rows.map((r, i) => [String(r.id), i])), sum = rows.map(() => ({ pts: 0, played: 0 })), left = [], finals = [], past = [];
    for (const e of all.values()) {
      if (Number((e.season || {}).year) !== season) continue;
      const comp = (e.competitions || [])[0] || {}, type = (comp.status || {}).type || {}, sides = comp.competitors || [];
      const [i, j] = sides.map(c => at.get(String((c.team || {}).id)));
      if (!/^\d+\w\w match/i.test(comp.description || e.description || '')) { finals.push(e); continue; }
      if (i === undefined || j === undefined) continue;
      if (type.state !== 'post') { left.push([i, j, String(e.id), e.date]); continue; }
      const won = sides.findIndex(c => String(c.winner) === 'true');
      past.push([i, j, won === 0 ? 1 : 0, won === 1 ? 1 : 0, String(e.date)]);
      [i, j].forEach((t, k) => { sum[t].played++; sum[t].pts += won < 0 ? 1 : won === k ? 2 : 0; });
    }
    // Who is in the finals is known once the last league match is over, and by then there is nothing to play out.
    if (!left.length) return null;
    left.sort((p, q) => String(p[3]).localeCompare(String(q[3])));
    const round = v => Math.round(v * 1000) / 1000;
    past.sort((p, q) => p[4].localeCompare(q[4]));
    return { league, sport: 'cricket', season, past, spread: T20.spread, zones: { up: false, top: T20.top, second: 2, down: 0 }, left,
      teams: rows.map((r, i) => { const n = sum[i].played, nrr = Number(r.nrr) || 0;
        return { id: String(r.id), name: r.name, short: r.short, abbr: r.abbr, logo: r.logo, ...sum[i], gd: nrr, rate: round(T20.pull * nrr * n / (n + T20.own)) }; }) };
  }

  return { offers: league => TRIED.has(league) || T20.leagues.has(league), async get(league) {
    if (!TRIED.has(league) && !T20.leagues.has(league)) return null;
    const hit = kept.get(league);
    if (hit && now() - hit.at < 10 * 60 * 1000) return hit.value;
    if (!asking.has(league)) asking.set(league, (T20.leagues.has(league) ? cricket : build)(league).then(value => { kept.set(league, { at: now(), value }); return value; })
      .catch(e => { if (hit) return hit.value; throw e; }).finally(() => asking.delete(league)));
    return asking.get(league);
  } };
}

module.exports = { createSeason, strengths, startingFrom, zonesOf, TRIED };
