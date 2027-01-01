'use strict';
/**
 * A knockout, from its first round to its final.
 *
 * ESPN has no bracket to give. What it has is every match of a competition
 * with the name of the round it belongs to, so the two legs of a tie are put
 * together here and the rounds are put in order. Who meets whom next is then
 * read off the matches themselves: whoever won a tie turns up in the next.
 */
const { getJson: fetchJson } = require('./discover.js');

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const FRESH_MS = 5 * 60 * 1000, PAST_MS = 12 * 60 * 60 * 1000;
const ORDER = [/^(extra-)?prelim/, /^qualifying-round/, /^first-round/, /^second-round/, /^third-round/, /^fourth-round/, /^fifth-round/, /^sixth-round/,
  /^knockout-round-playoffs/, /^round-of-64/, /^round-of-32/, /^round-of-16/, /^quarter-?finals?/, /^semi-?finals?/, /^3rd-place/, /^final$/];
const place = slug => ORDER.findIndex(re => re.test(slug));
const NAMES = { 'knockout-round-playoffs': 'Play-offs', quarterfinals: 'Quarter-finals', semifinals: 'Semi-finals', final: 'Final', '3rd-place-match': 'Third place' };
const nameOf = slug => NAMES[slug] || slug.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
const num = v => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** One match as it is wanted here, or null for one that belongs to no round. */
function readMatch(e) {
  const comp = (e.competitions || [])[0] || {}, slug = String((e.season || {}).slug || ''), type = (comp.status || e.status || {}).type || {};
  const sides = (comp.competitors || []).slice().sort(a => (a.homeAway === 'home' ? -1 : 1));
  if (place(slug) < 0 || sides.length !== 2) return null;
  const over = type.state === 'post' && type.completed !== false;
  return { id: String(e.id), slug, season: Number((e.season || {}).year), date: e.date, state: type.state || 'pre', over,
    teams: sides.map(c => { const t = c.team || {}; return { id: String(t.id || ''), name: t.displayName || t.name || '', short: t.shortDisplayName || t.displayName || '', abbr: t.abbreviation || '',
      logo: t.logo || '', score: type.state === 'pre' ? null : num(c.score), pens: num(c.shootoutScore), total: num(c.aggregateScore), won: over && c.winner === true, through: c.advance === true }; }) };
}

/** The ties of one round. Two matches between the same two sides are its two legs. */
function tiesOf(matches) {
  const ties = new Map();
  for (const m of matches.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    const key = m.teams.map(t => t.id).sort().join();
    if (!ties.has(key)) ties.set(key, []);
    ties.get(key).push(m);
  }
  return [...ties.values()].map(legs => {
    const last = legs[legs.length - 1], on = legs.find(m => m.state === 'in'), side = id => legs.map(m => m.teams.find(t => t.id === id));
    const teams = legs[0].teams.map(({ id, name, short, abbr, logo }) => {
      const mine = side(id), known = mine.filter(t => t.score !== null);
      return { id, name, short, abbr, logo, legs: mine.map(t => t.score), score: known.length ? known.reduce((n, t) => n + t.score, 0) : null, pens: mine[mine.length - 1].pens };
    });
    // Two legs listed and one played settles nothing, whoever won it.
    const end = last.over ? last.teams.find(t => t.through) || (legs.length === 1 ? last.teams.find(t => t.won) : null) : null;
    const [a, b] = teams, ahead = last.over && !end ? (a.score !== b.score ? (a.score > b.score ? a : b) : a.pens !== b.pens ? (a.pens > b.pens ? a : b) : null) : null;
    const next = on || legs.find(m => m.state === 'pre') || last;
    return { id: next.id, date: next.date, state: on ? 'in' : last.over ? 'post' : legs.some(m => m.over) ? 'mid' : 'pre',
      legs: legs.map(m => m.id), teams, winner: String((end || ahead || {}).id || '') };
  });
}

/** Rounds in order, each one's ties in the order the round after has them. */
function roundsOf(matches) {
  const by = new Map();
  for (const m of matches) { if (!by.has(m.slug)) by.set(m.slug, []); by.get(m.slug).push(m); }
  const rounds = [...by].sort((a, b) => place(a[0]) - place(b[0])).map(([slug, list]) => ({ slug, name: nameOf(slug), ties: tiesOf(list) }));
  const tree = rounds.filter(r => !r.slug.startsWith('3rd'));
  for (let i = tree.length - 2; i >= 0; i--) {
    const spot = new Map(tree[i + 1].ties.flatMap((t, at) => t.teams.map((x, side) => [x.id, at * 2 + side])));
    const at = t => { const s = t.teams.map(x => spot.get(x.id)).filter(x => x !== undefined); return s.length ? s[0] : 999; };
    tree[i].ties = tree[i].ties.map((t, n) => [t, at(t), n]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map(x => x[0]);
  }
  return rounds;
}

function createCup({ keepFew, getJson = fetchJson, now = Date.now }) {
  const years = keepFew(16), asking = new Map();

  async function year(league, y) {
    const key = league + '|' + y, hit = years.get(key), past = y < new Date(now()).getUTCFullYear();
    if (hit && now() - hit.at < (past ? PAST_MS : FRESH_MS)) return hit.list;
    try {
      const json = await getJson(`${SITE}/${league}/scoreboard?dates=${y}&limit=900`, 30000);
      const every = (json || {}).events || [], list = every.map(readMatch).filter(Boolean);
      // A season can be under way with its knockout still to be drawn.
      list.newest = Math.max(0, ...every.map(e => Number((e.season || {}).year) || 0));
      years.set(key, { at: now(), list });
      return list;
    } catch (e) { if (hit) return hit.list; throw e; }
  }

  async function build(league) {
    const y = new Date(now()).getUTCFullYear(), here = await year(league, y), before = await year(league, y - 1);
    const next = new Date(now()).getUTCMonth() > 7 ? await year(league, y + 1).catch(() => []) : [];
    const all = [...before, ...here, ...next], seasons = [...new Set(all.map(m => m.season))].filter(Number.isFinite).sort((a, b) => b - a);
    const newest = Math.max(before.newest || 0, here.newest || 0, next.newest || 0);
    for (const season of seasons) {
      const rounds = roundsOf(all.filter(m => m.season === season));
      // Qualifying on its own, a hundred small clubs in August, is no bracket.
      if (!rounds.some(r => r.ties.length <= 32 && place(r.slug) > 3)) continue;
      const end = rounds.find(r => r.slug === 'final'), won = end && end.ties[0].winner;
      return { league, season, old: season < newest, over: !!won, winner: won || '', rounds };
    }
    return null;
  }

  return { async get(league) {
    if (!/^soccer\/[\w.-]{1,40}$/.test(league)) return null;
    if (!asking.has(league)) asking.set(league, build(league).finally(() => asking.delete(league)));
    return asking.get(league);
  } };
}

module.exports = { createCup, readMatch, tiesOf, roundsOf };
