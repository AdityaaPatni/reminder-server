'use strict';
/** What somebody said a match would finish, and what that came to. */

const MAX = 200;

/** Only what a prediction is made of, and the newest of them. */
function cleanPicks(raw) {
  const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.min(99, Math.round(Number(v)))));
  const text = (v, n) => String(v === null || v === undefined ? '' : v).slice(0, n);
  const pair = v => (Array.isArray(v) && v.length === 2 && v.every(x => num(x) !== null) ? v.map(num) : null);
  const one = p => {
    if (!p || typeof p !== 'object' || !/^(soccer|cricket)\/[\w.-]+$/.test(p.l || '') || !Number.isFinite(Date.parse(p.d))) return null;
    const said = pair(p.s), who = text(p.w, 12);
    if (!said && !who) return null;
    const out = { l: p.l, d: new Date(p.d).toISOString(), n: (Array.isArray(p.n) ? p.n : []).slice(0, 2).map(x => text(x, 60)),
      g: (Array.isArray(p.g) ? p.g : []).slice(0, 2).map(x => (/^https:\/\/[\w./-]+$/.test(x) ? text(x, 200) : '')) };
    if (said) out.s = said; else out.w = who;
    if (Array.isArray(p.c) && p.c.length === 3 && p.c.every(x => num(x) !== null)) out.c = p.c.map(num);
    if (pair(p.r)) out.r = pair(p.r);
    else if (p.r !== null && p.r !== undefined && !Array.isArray(p.r)) out.r = text(p.r, 12);
    return out;
  };
  return Object.fromEntries(Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})
    .filter(([id]) => /^\d{1,15}$/.test(id)).map(([id, p]) => [id, one(p)]).filter(([, p]) => p)
    .sort(([, a], [, b]) => b.d.localeCompare(a.d)).slice(0, MAX));
}

const way = ([h, a]) => Math.sign(h - a);
/** Three for the score, one for the winner. */
const pointsFor = (said, was) => (said[0] === was[0] && said[1] === was[1] ? 3 : way(said) === way(was) ? 1 : 0);

/** The line under a full-time alert, or ''. `winner` is the side that won, when that is all there is. */
function pickLine(pick, ev, winner = '') {
  if (!pick || ev.state !== 'post') return '';
  const points = n => n + ' point' + (n === 1 ? '' : 's');
  if (pick.s) {
    const [h, a] = [ev.teams.find(t => t.home), ev.teams.find(t => !t.home)];
    if (!h || !a || h.score === '' || a.score === '' || !Number.isFinite(Number(h.score) + Number(a.score))) return '';
    const n = pointsFor(pick.s, [Number(h.score), Number(a.score)]);
    return `You said ${pick.s.join('\u2013')}: ` + (n === 3 ? 'exactly right, ' : n ? 'right result, ' : 'no ') + (n ? points(n) : 'points');
  }
  const said = ev.teams.find(t => t.id === pick.w);
  return !said || !winner ? '' : `You said ${said.name}: ` + (winner === pick.w ? 'right, 1 point' : 'no points');
}

module.exports = { cleanPicks, pointsFor, pickLine };
