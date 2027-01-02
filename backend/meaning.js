'use strict';
/**
 * What the scores do not say: what a result did to the table, a run it began
 * or ended, and what the next match would change.
 *
 * All of it is counted from a league's own results, so there is nothing here
 * that is not so. Every point is { who, text, claims }: a sentence, and the
 * things it says about each side, which is what the AI's wording is held to.
 */
const ORD = n => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const points = n => `${n} ${n === 1 ? 'point' : 'points'}`;
// Where sides level on points are told apart by goal difference. Elsewhere it
// is by their own two meetings, and then a tie here is left untold.
const BY_GOALS = new Set(['eng.1', 'eng.2', 'ger.1', 'fra.1', 'ned.1'].map(x => 'soccer/' + x));

/** "Championship (ENG)" is the Championship, and LaLiga takes no "the". */
const nameOf = label => String(label || 'league').replace(/^English (?=Premier)/, '').replace(/\s*\(.*?\)/g, '').trim();
const the = comp => (/^(la ?liga|serie|ligue|liga)\b/i.test(comp) ? comp : 'the ' + comp);

/** A season as [side, side, for, against, day]; a T20's are 1-0, 0-1 or 0-0. */
const storyOf = s => s.story || s.past || null;

/** Points and places from some of a season's results. A place is null where a tie leaves it open. */
function tableFrom(s, story) {
  const cricket = s.sport === 'cricket', win = cricket ? 2 : 3;
  const add = list => { const t = s.teams.map(() => ({ pts: 0, gd: 0, gf: 0, played: 0 }));
    for (const [h, a, x, y] of list) for (const [i, f, g] of [[h, x, y], [a, y, x]]) { const r = t[i]; r.played++; r.gd += f - g; r.gf += f; r.pts += f > g ? win : f === g ? 1 : 0; }
    return t; };
  const whole = add(storyOf(s)), t = add(story);
  // Points docked are the season's to say, and hold throughout it.
  t.forEach((r, i) => { r.pts += s.teams[i].pts - whole[i].pts; });
  const goals = BY_GOALS.has(s.league);
  const over = (p, q) => p.pts - q.pts || (goals ? p.gd - q.gd || p.gf - q.gf : 0);
  return t.map((r, i) => {
    const above = t.filter(q => over(q, r) > 0).length, level = t.filter((q, j) => j !== i && over(q, r) === 0).length;
    return { ...r, place: level ? null : above + 1 };
  });
}

/** How a side's last matches went, latest first: 'W', 'D' or 'L'. */
const formOf = (story, i) => story.filter(m => m[0] === i || m[1] === i).reverse().map(m => { const d = m[0] === i ? m[2] - m[3] : m[3] - m[2]; return d > 0 ? 'W' : d < 0 ? 'L' : 'D'; });
const run = (form, ok) => { const n = form.findIndex(x => !ok(x)); return n < 0 ? form.length : n; };

/** The one thing worth saying of a run, or null. */
function streak(name, form, comp) {
  const say = text => ({ who: [name], text: `${name} ${text}.`, claims: [{ who: name, text }] });
  const after = form.slice(1), won = run(form, x => x === 'W'), lost = run(form, x => x === 'L');
  if (form[0] === 'L' && run(after, x => x !== 'L') >= 5) return say(`lost for the first time in ${run(after, x => x !== 'L') + 1} ${comp} matches`);
  if (form[0] === 'W' && run(after, x => x !== 'W') >= 4) return say(`won for the first time in ${run(after, x => x !== 'W') + 1} ${comp} matches`);
  if (won >= 3) return say(`have won ${won} in a row in ${the(comp)}`);
  if (lost >= 3) return say(`have lost ${lost} in a row in ${the(comp)}`);
  if (run(form, x => x !== 'L') >= 6) return say(`are unbeaten in ${run(form, x => x !== 'L')} ${comp} matches`);
  if (run(form, x => x !== 'W') >= 5) return say(`are without a win in ${run(form, x => x !== 'W')} ${comp} matches`);
  return null;
}

/** What a side's results in a stretch did to the table. `before` leaves those matches out. */
function moved(s, i, now, before, comp) {
  const name = s.teams[i].name, me = now[i], was = before[i].place;
  // The side it is measured against is named, and nothing is said of it.
  const say = (text, than) => ({ who: [name], text: `${name} ${text}.`, claims: [{ who: name, text }, ...(than ? [{ who: than, text: '' }] : [])] });
  if (!me.place || me.played < 3) return null;
  const at = (t, p) => t.findIndex(r => r.place === p);
  if (me.place === 1) {
    const second = at(now, 2), gap = second < 0 ? 0 : me.pts - now[second].pts;
    const top = was && was !== 1 ? `went top of ${the(comp)}` : `are top of ${the(comp)}`;
    return say(gap > 0 ? `${top}, ${points(gap)} clear of ${s.teams[second].name}` : top, gap > 0 && s.teams[second].name);
  }
  if (was && was !== me.place) {
    const text = `went ${me.place < was ? 'up' : 'down'} from ${ORD(was)} to ${ORD(me.place)} in ${the(comp)}`, n = now.length;
    return { who: [name], text: `${name} ${text}.`, claims: [{ who: name, text: `${text} ${Math.abs(was - me.place)} places ${was === n || me.place === n ? 'bottom' : ''}` }] };
  }
  const next = at(now, me.place - 1), gap = next < 0 ? 0 : now[next].pts - me.pts;
  const text = `stay ${ORD(me.place)} in ${the(comp)}` + (gap > 0 ? `, ${points(gap)} behind ${s.teams[next].name}` : '');
  return was ? say(text, gap > 0 && s.teams[next].name) : null;
}

/** What winning the next one would do, as the table stands. */
function atStake(s, i, now, comp) {
  const name = s.teams[i].name, me = now[i];
  if (!me.place || me.played < 3) return null;
  // A win is at least one goal better, so a side level on points is passed
  // only where goals decide it and they already are.
  const win = me.pts + (s.sport === 'cricket' ? 2 : 3), goals = BY_GOALS.has(s.league);
  const over = now.filter((r, j) => j !== i && (r.pts > win || (r.pts === win && !(goals && me.gd + 1 > r.gd)))).length + 1;
  const say = text => ({ who: [name], text: `As the table stands, a win would ${text}.`, claims: [{ who: name, text: 'a win would move up ' + text }, { who: name, text: `are ${ORD(me.place)}${me.place === now.length ? ' bottom' : ''}` }] });
  if (me.place === 1) {
    const best = Math.max(...now.filter((r, j) => j !== i).map(r => r.pts));
    return win - best >= 2 ? say(`put ${name} ${points(win - best)} clear at the top of ${the(comp)}`) : null;
  }
  if (over === 1) return say(`take ${name} top of ${the(comp)}`);
  return over < me.place ? say(`take ${name} from ${ORD(me.place)} to ${ORD(over)} in ${the(comp)}`) : null;
}

/** When the two have already met this season. */
function metBefore(s, story, i, j) {
  const m = story.filter(x => (x[0] === i && x[1] === j) || (x[0] === j && x[1] === i)).pop();
  if (!m) return null;
  const month = MONTH[Number(m[4].slice(5, 7)) - 1], [h, a] = [s.teams[m[0]].name, s.teams[m[1]].name];
  if (m[2] === m[3]) return s.sport === 'cricket' ? null : { who: [h, a], text: `${h} and ${a} drew ${m[2]}–${m[3]} when they met in ${month}.`, claims: [h, a].map(who => ({ who, text: `drew ${m[2]}–${m[3]} when they met in ${month}` })) };
  const home = m[2] > m[3], [w, l] = home ? [h, a] : [a, h], score = s.sport === 'cricket' ? '' : ` ${Math.max(m[2], m[3])}–${Math.min(m[2], m[3])}`;
  return { who: [w, l], r: { won: w, lost: l }, text: `${w} beat ${l}${score} when they met in ${month}.`, claims: [{ who: w, text: `beat${score} when they met in ${month}` }, { who: l, text: `lost${score} when they met in ${month}` }] };
}

/** How the other side come into it. */
function rival(s, i, j, now, story, comp) {
  const us = s.teams[i].name, name = s.teams[j].name, place = now[j].place, form = formOf(story, j);
  if (!place || form.length < 3) return null;
  const last = streak(name, form, comp), more = last && / in a row|unbeaten|without/.test(last.claims[0].text) ? last.claims[0].text.replace(/ in the .*$/, '').replace(new RegExp(` ${comp} matches$`), ' matches') : '';
  const text = `are ${ORD(place)} in ${the(comp)}`;
  return { who: [name], text: `${us}’s opponents ${name} ${text}${more ? ' and ' + more : ''}.`, claims: [{ who: name, text: text + (place === now.length ? ' bottom' : '') }, ...(more ? [{ who: name, text: more }] : []), { who: us, text: '' }] };
}

/* A series of matches between two countries says where it stands itself. */
const standing = note => String(note || '').replace(/\bled\b/, 'lead').replace(/\bwas (level|tied)\b/, 'is $1').replace(/(\d+)-(\d+)(?=\D*$)/, '$1–$2').trim();
const kindOf = title => String(title || '').replace(/\s*\(.*?\)/g, '').replace(/^\s*(\d+(st|nd|rd|th)|only|final)\s+/i, '').trim();
function tour(ev, all) {
  const pair = e => e.teams.map(t => t.id).sort().join(), before = ev.state === 'post' ? ev
    : all.filter(e => e.league === ev.league && e.state === 'post' && e.note && pair(e) === pair(ev) && kindOf(e.title) === kindOf(ev.title)).sort((p, q) => String(p.date).localeCompare(String(q.date))).pop();
  const said = standing(before && before.note), names = ev.teams.map(t => t.name);
  if (!said || !/series/i.test(said)) return null;
  const m = /(\d+)-match\b.*?(\d+)–(\d+)/.exec(said), kind = kindOf(ev.title).replace(/^match$/i, '');
  const line = said.replace(/\bseries\b/, (kind && !said.includes(kind) ? kind + ' ' : '') + 'series');
  const extra = ev.state === 'pre' && m && Math.max(m[2], m[3]) === Math.floor(m[1] / 2) && Number(m[2]) !== Number(m[3]) && names.find(n => line.startsWith(n));
  return { who: names, text: `${line}.${extra ? ` ${extra} would win the series by winning this one.` : ''}`, claims: [...names.map(who => ({ who, text: line })), ...(extra ? [{ who: extra, text: 'would win the series by winning this one' }] : [])] };
}

/**
 * The points for one part.
 * @param part    what recap.partOf made, with the matches behind its facts
 * @param all     every match read, followed or not
 * @param seasons league id -> season, for those that could be had
 * @param said    what an earlier part has already told, so nothing is told twice
 */
function pointsOf(part, all, seasons, span, said) {
  const out = [], inside = all.filter(e => { const t = Date.parse(e.date); return t >= span[0] && t < span[1]; });
  /* `of` is the side of yours it is about, and '' for somebody else's match. */
  const put = (of, comp, ...list) => { for (const p of list) if (p && !said.has(p.text)) { said.add(p.text); out.push({ of, own: !!of, comp: comp && the(comp), ...p }); } };
  const seen = new Set(), views = new Map();
  const view = league => {
    if (views.has(league)) return views.get(league);
    const s = seasons.get(league), story = s && storyOf(s);
    let v = null;
    if (story) {
      const at = new Map(s.teams.map((t, i) => [String(t.id), i]));
      // Everybody meets once at each ground, so the two sides and the day name a match.
      const key = (i, j) => i + '|' + j, near = (d, e) => Math.abs(Date.parse(d) - Date.parse(e.date)) < 2 * 86400000;
      const here = inside.filter(e => e.league === league && e.state === 'post');
      const isHere = m => here.some(e => { const [p, q] = e.teams.map(t => at.get(String(t.id))); return (key(p, q) === key(m[0], m[1]) || key(q, p) === key(m[0], m[1])) && near(m[4], e); });
      v = { s, story, at, isHere, now: tableFrom(s, story), before: tableFrom(s, story.filter(m => !isHere(m))) };
    }
    views.set(league, v);
    return v;
  };
  const own = part.facts.some(f => f.own && f.ev);
  for (const f of part.facts) {
    if (!f.ev || (own && !f.own)) continue;
    const ev = f.ev, v = view(ev.league), comp = nameOf(f.comp);
    const ids = ev.teams.map(t => String(t.id)), us = f.own ? String(f.team) : null;
    if (us) { if (seen.has(us + f.kind)) continue; seen.add(us + f.kind); }
    if (!v) { if (ev.sport === 'cricket' && f.own) put(us, '', tour(ev, all)); continue; }
    const [p, q] = ids.map(id => v.at.get(id));
    if (p === undefined || q === undefined) continue;
    const i = us ? v.at.get(us) : p, j = i === p ? q : p;
    if (i === undefined) continue;
    if (f.kind === 'done' && f.own) {
      // A result the season has not heard of yet has changed nothing in it.
      if (!v.story.some(m => v.isHere(m) && m.includes(i) && (m[0] === i || m[1] === i))) continue;
      put(us, comp, moved(v.s, i, v.now, v.before, comp), streak(v.s.teams[i].name, formOf(v.story, i), comp));
    } else if (f.kind === 'next' && f.own) {
      // Nor while an earlier one is being played, which will have moved the table first.
      const stake = said.has('next' + us) || all.some(e => e.state === 'in' && e.league === ev.league && e.teams.some(t => String(t.id) === us)) ? null : atStake(v.s, i, v.now, comp);
      said.add('next' + us);
      put(us, comp, stake, rival(v.s, i, j, v.now, v.story, comp), metBefore(v.s, v.story, i, j));
    }
  }
  // And one match that is nobody's here but ought not to be missed.
  let upset = null, big = null;
  for (const f of part.facts) {
    const v = f.ev && !f.own && view(f.ev.league), comp = nameOf(f.comp);
    if (!v || v.s.sport === 'cricket') continue;
    const sides = f.ev.teams.map(t => { const i = v.at.get(String(t.id)); return i === undefined ? null : { name: v.s.teams[i].name, place: v.now[i].place, was: v.before[i].place, played: v.now[i].played }; });
    if (sides.some(x => !x || !x.place || x.played < 5)) continue;
    if (f.kind === 'done' && f.r && f.r.won) {
      const w = sides.find(x => x.name === f.r.won), l = sides.find(x => x !== w);
      if (w && w.was && l.was && l.was <= 6 && w.was - l.was >= 9 && (!upset || w.was - l.was > upset.by)) upset = { ev: f.ev, by: w.was - l.was, who: [w.name, l.name], r: f.r,
        text: `A surprise in ${the(comp)}: ${w.name}, who were ${ORD(w.was)}, beat ${l.name}, who were ${ORD(l.was)}.`, claims: [{ who: w.name, text: `surprise were ${ORD(w.was)} beat` }, { who: l.name, text: `surprise were ${ORD(l.was)} lost` }] };
    } else if (f.kind === 'next' && sides.every(x => x.place <= 6)) {
      const sum = sides[0].place + sides[1].place, [a, b] = sides;
      if (!big || sum < big.sum) big = { ev: f.ev, sum, who: [a.name, b.name], text: `The big one in ${the(comp)} is ${a.name}, ${ORD(a.place)}, against ${b.name}, ${ORD(b.place)}, ${f.when}.`, claims: [{ who: a.name, text: `${ORD(a.place)} ${f.when}` }, { who: b.name, text: `${ORD(b.place)} ${f.when}` }] };
    }
  }
  put('', '', upset, big);
  return out;
}

/* ------------------------------------------------ holding the AI to them -- */
const WORDS = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th', sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th' };
const PLACE = `\\d+(?:st|nd|rd|th)|${Object.keys(WORDS).filter(w => typeof WORDS[w] === 'string').join('|')}|bottom`;
const MEANT = [['won', /\b(won|wins?|winning|beat\w*|victor\w+)\b/i], ['lost', /\b(lost|los(?:e|es|ing|s)|defeats?|defeated|beaten)\b/i], ['clear', /\b(clear|ahead|lead|leads|leading)\b/i], ['behind', /\b(behind|adrift|points? off)\b/i],
  ['unbeaten', /\bunbeaten\b/i], ['row', /\b(in a row|straight|consecutive|successive)\b/i], ['without', /\b(without a win|winless)\b/i], ['top', /\b(top|summit|leaders?|1st)\b/i], ['bottom', /\bbottom\b/i], ['up', /\b(up|climb\w*|r[io]se\w*|above|lift\w*)\b/i],
  ['down', /\b(down|drop\w*|f[ae]ll\w*|slip\w*|below)\b/i], ['drew', /\b(drew|draw\w*|level)\b/i], ['series', /\bseries\b/i], ['surprise', /\b(surpris\w*|upset|shock\w*)\b/i],
  ['bad', /\b(relegat\w*|title|champions?\b(?! League)|qualif\w*|record|best|worst|crisis|injur\w*|sacked|favourites?)\b/i]];
/** Other ways of saying the same, and small words that are no claim at all. */
const plain = text => text.replace(/[\u2010\u2011‒–—−]/g, '-').replace(/[\u00a0\u202f]/g, ' ').replace(/[’]/g, "'")
  .replace(/\b(?:(?:have|has|had)(?: not|n't) (?:yet )?(?:lost|been beaten)|without (?:defeat|losing|a (?:defeat|loss)))\b/gi, 'are unbeaten').replace(/\b(?:(?:have|has|had)(?: not|n't) (?:yet )?won|without winning|(?:are |still )?yet to win)\b/gi, 'are without a win')
  .replace(/\b(next up|up next|first up|up against|up for|(?:the|these|those) two|(?:last|past|next) (?:7|seven) days)\b/gi, 'then');
/** The things a stretch of words claims: its numbers, and which way they point. */
function tokens(text) {
  const t = text.replace(/\bfirst\b(?= (?:win|defeat|loss|time))/gi, 'FIRSTTIME').replace(/\b[a-z]+\b/gi, w => (WORDS[w.toLowerCase()] === undefined ? w : String(WORDS[w.toLowerCase()])));
  const out = new Set((t.match(/\d+(?:-\d+|:\d+)?(?:st|nd|rd|th)?/g) || []).map(x => '#' + x));
  if (/FIRSTTIME/.test(t)) out.add('firsttime');
  for (const [k, re] of MEANT) if (re.test(t)) out.add(k);
  out.delete('#1st');
  return out;
}
const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const IF = /\b(would|could|can|will|if|should|with (?:a|another) (?:win|victory))\b/i;

/**
 * Each sentence, and whether every thing it says of a side is known of it:
 * [{ text, ok, names, why }]. A clause belongs to the side named before its
 * first claim, or the one the sentence is about, and has to be covered by what
 * one point says of that side.
 */
function check(text, points, listed = []) {
  const claims = [...points.flatMap(p => p.claims), ...listed.map(c => ({ ...c, listed: true }))].map(c => { const t = plain(c.text); return { ...c, has: tokens(t), maybe: /\bwould\b/.test(t) }; });
  const names = [...new Set(claims.map(c => c.who))].sort((a, b) => b.length - a.length);
  // Each name becomes a mark, so that nothing in it is read as a claim: "Six", "Town".
  const mark = i => `\u0001${String.fromCharCode(0x4e00 + i)}\u0001`, firsts = names.map(n => n.split(' ')[0]);
  const marked = s => names.reduce((t, n, i) => t.replace(new RegExp(literal(n), 'g'), mark(i)), s);
  // "Brighton" is Brighton & Hove Albion, where nobody else here begins with it.
  const shorter = s => names.reduce((t, n, i) => (n.includes(' ') && firsts[i].length > 4 && firsts.filter(f => f === firsts[i]).length === 1 ? t.replace(new RegExp(`\\b${literal(firsts[i])}\\b`, 'g'), mark(i)) : t), s);
  const named = s => [...s.matchAll(/\u0001(.)\u0001/g)].map(m => [m.index, names[m[1].charCodeAt(0) - 0x4e00]]);
  let about = null, last = null, subject = null, lost = false;
  return text.split(/(?<=[.;!?])\s+/).map(raw => {
    let s = shorter(marked(plain(raw)));
    // "Third-placed Brighton" and "Brighton (3rd)" are Brighton being third.
    s = s.replace(new RegExp(`\\b(${PLACE})(?:[- ]placed)?(?: side| club)? (\u0001.\u0001)`, 'gi'), '$2, who are $1,').replace(/\s*\(([^)]*)\)/g, ', who are $1,');
    const maybe = IF.test(s), here = named(s).map(x => x[1]);
    let first = true, why = '';
    // What follows a side that was not let through may be about that side.
    if (here.length) subject = here[0];
    if (lost && !here.length) why = 'after one that failed';
    for (const clause of s.split(/[,;]\s+(?:(?:and|but|while|as|though)\s+)?|\s+(?:and|but|while|after|as|though)\s+|\s+(?=(?:with|who|which|when)\s)|\s+-+\s+/)) {
      const spots = named(clause), real = [...tokens(clause)];
      const start = clause.trim(), ifWon = /^(?:(?:a|another|one more) )?(?:win|victory|winning|beating)\b/i.test(start);
      // "A win at Brighton would take Arsenal clear" is about who is taken.
      const taken = ifWon && /\b(?:would|could|will|can) \w+ (?=\u0001)/i.exec(clause);
      const near = (taken && spots.find(([k]) => k === taken.index + taken[0].length))
        || spots.filter(([k]) => !tokens(clause.slice(0, k)).size).pop()
        // "With a win over Chelsea" is still the side before.
        || (first || !about ? spots[0] : null);
      const who = near ? near[1]
        // ", who are 3rd", ", 3rd in the table" and ", the league's bottom club" are of the side just named.
        : last && (/^(who|which|the league)\b/i.test(start) || new RegExp(`^(the )?(${PLACE})\\b`, 'i').test(start)) ? last
        // "And a win would lift them" is the side the sentence began with.
        : ifWon && subject ? subject : about, own = claims.filter(c => c.who === who);
      // "Beat Fulham to go six clear" is a result and a point in one. A run is not made up that way.
      const added = real.some(t => ['row', 'without', 'unbeaten', 'firsttime'].includes(t)) ? [null] : [null, ...own.filter(c => c.listed)];
      // What a win would do is not what has happened.
      const fits = own.some(c => (maybe || !c.maybe) && added.some(x => real.every(t => c.has.has(t) || (x && x.has.has(t)))));
      if (real.length && !fits && !why) why = 'says ' + real.join(' ');
      if (who) about = who;
      if (spots.length) last = spots[spots.length - 1][1];
      first = false;
    }
    lost = !!why;
    return { text: raw, ok: !why, why, names: here };
  });
}
const keepsTo = (...a) => check(...a).every(x => x.ok);

module.exports = { pointsOf, check, keepsTo, tableFrom, streak, tokens, storyOf };
