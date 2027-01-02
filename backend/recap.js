'use strict';
/**
 * Up to speed: what happened today and this week, and what tomorrow and the
 * week after it hold, in the competitions and for the teams a phone follows.
 *
 * Two things are said of each part. `said` is the results and fixtures as
 * sentences, "Arsenal beat Fulham 2–1", for an alert, which has nothing under
 * it. `text` is for the page, where the scores are listed already: it is what
 * they do not say, from meaning.js, and it is empty when there is nothing.
 * The language model only puts those points into words. What it writes is held
 * to them, and a part that fails is told in the points' own sentences.
 */
const { cricketSaid, winnerOf } = require('./series.js');
const { pointsOf, check } = require('./meaning.js');

const HOUR = 3600000, DAY = 24 * HOUR;
/** A match at half past one in the morning belongs to the evening before it. */
const DAWN = 6 * HOUR;
const STATE = { in: 0, post: 1, pre: 2 };
const MOST = 12, KEEP_ROWS = 3;
const PARTS = [['yesterday', 'Yesterday'], ['today', 'Today'], ['tomorrow', 'Tomorrow'], ['week', 'The last 7 days'], ['ahead', 'Later this week']];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const list = a => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

/** tz is minutes behind UTC, as a phone says it: India is -330. */
const dayStart = (now, tz) => Math.floor((now - tz * 60000 - DAWN) / DAY) * DAY + DAWN + tz * 60000;
function windows(now, tz) {
  const d = dayStart(now, tz);
  return { yesterday: [d - DAY, d], today: [d, d + DAY], tomorrow: [d + DAY, d + 2 * DAY], week: [d - 7 * DAY, d + DAY], ahead: [d + 2 * DAY, d + 8 * DAY] };
}

function clock(ms, tz) {
  const d = new Date(ms - tz * 60000), h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
}
/** "at 8:30 pm", "tonight at 1:30 am", and by its own date where the day is not understood. */
function when(ev, tz, part) {
  const ms = Date.parse(ev.date), day = new Date(ms - tz * 60000), late = day.getUTCHours() < 6, at = `at ${clock(ms, tz)}`;
  if (part === 'today') return (late ? 'tonight ' : '') + at;
  if (part === 'tomorrow') return at + (late ? ` on ${WEEKDAYS[day.getUTCDay()]}` : '');
  return `on ${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${at}`;
}

/** One result as a sentence, and who won it: { text, won, lost }. Null if it cannot be told. */
function result(ev) {
  const [a, b] = ev.teams;
  if (ev.sport === 'cricket') {
    const { name, team } = winnerOf(ev.summary, ev.teams), loser = team && ev.teams.find(t => t !== team);
    const said = String(ev.summary || '').replace(/\s*\([^)]*\brem\)/, '').replace(/\bwkt(s?)\b/g, 'wicket$1').trim();
    if (team) return { text: said.replace(name, team.name) + ` against ${loser.name}`, won: team.name, lost: loser.name };
    return /\b(drawn|tied|no result|abandon\w*)\b/i.test(said) ? { text: `${a.name} v ${b.name}: ${said.charAt(0).toLowerCase() + said.slice(1)}` } : null;
  }
  if (!/^\d+$/.test(a.score) || !/^\d+$/.test(b.score)) return null;
  const x = Number(a.score), y = Number(b.score), side = x > y ? a : x < y ? b : ev.teams.find(t => t.winner);
  if (!side) return { text: `${a.name} and ${b.name} drew ${x}–${y}` };
  const other = side === a ? b : a;
  return { text: x === y ? `${side.name} beat ${other.name} on penalties after it finished ${x}–${y}` : `${side.name} beat ${other.name} ${Math.max(x, y)}–${Math.min(x, y)}`,
    won: side.name, lost: other.name };
}

/** Each of your teams once before any of them twice. */
function onceEach(all, team) {
  const met = new Set(), first = all.filter(x => !met.has(team(x)) && met.add(team(x)));
  return [...first, ...all.filter(x => !first.includes(x))];
}

/** Live, then finished with the latest first, then to come. */
const inOrder = (p, q) => STATE[p.state] - STATE[q.state] || (p.state === 'post' ? -1 : 1) * String(p.date).localeCompare(String(q.date));

/** Everything one part has to go on, yours first. */
function partOf(id, span, events, { tz, now, yours, team, rank, labelFor, hide }) {
  const inside = events.filter(ev => { const t = Date.parse(ev.date); return (t >= span[0] && t < span[1]) || (id === 'today' && ev.state === 'in'); });
  const order = (p, q) => yours(q) - yours(p) || rank(p) - rank(q) || String(p.date).localeCompare(String(q.date));
  // "1st ODI, India tour of Zimbabwe": a tour's matches are told apart by it.
  const label = ev => [ev.sport === 'cricket' && /\b(ODI|T20I?|Test|Final|Semi)/i.test(ev.title || '') ? ev.title : '', labelFor(ev.league, ev.leagueLabel)].filter(Boolean).join(', ');
  const done = id === 'tomorrow' || id === 'ahead' ? [] : inside.filter(ev => ev.state === 'post').map(ev => ({ ev, r: result(ev) })).filter(x => x.r)
    .sort((p, q) => yours(q.ev) - yours(p.ev) || (id === 'week' ? 0 : rank(p.ev) - rank(q.ev)) || String(q.ev.date).localeCompare(String(p.ev.date)));
  const live = id === 'today' ? inside.filter(ev => ev.state === 'in').sort(order) : [];
  const next = id === 'yesterday' || id === 'week' ? [] : inside.filter(ev => ev.state === 'pre' && Date.parse(ev.date) > now - 2 * HOUR).sort(order);
  const shown = hide ? [] : done;
  const vs = ev => { const us = ev.teams.find(t => String(t.id) === String(team(ev))) || ev.teams[0]; return { us: us.name, them: ev.teams.find(t => t !== us).name }; };
  const facts = [
    ...shown.slice(0, MOST).map(({ ev, r }) => ({ ev, comp: labelFor(ev.league, ev.leagueLabel), own: yours(ev), team: team(ev), kind: 'done', text: r.text, tail: label(ev), r })),
    ...live.slice(0, 4).map(ev => ({ own: yours(ev), kind: 'live', text: `${ev.teams.map(t => t.name).join(' v ')} is being played now`, tail: label(ev) })),
    ...next.slice(0, MOST).map(ev => ({ ev, comp: labelFor(ev.league, ev.leagueLabel), own: yours(ev), team: team(ev), ...vs(ev), when: when(ev, tz, id), kind: 'next', text: `${ev.teams.map(t => t.name).join(' v ')} ${when(ev, tz, id)}`, tail: label(ev), at: ev.date }))];
  return { id, facts, counts: { done: hide ? 0 : done.length, live: live.length, next: next.length },
    // Yours are chosen first, each team once before any twice, and then told
    // in the order they are played.
    rows: onceEach([...live, ...shown.map(x => x.ev), ...next].filter(yours), team).concat([...live, ...shown.map(x => x.ev), ...next].filter(ev => !yours(ev))).slice(0, KEEP_ROWS)
      .sort(inOrder)
      .map(ev => ({ ...ev, leagueLabel: labelFor(ev.league, ev.leagueLabel) })) };
}

/* ------------------------------------------------------- its own words -- */
function plainWords(part) {
  const { facts, counts } = part, out = [];
  const pick = kind => { const all = facts.filter(f => f.kind === kind), own = onceEach(all.filter(f => f.own), f => f.team);
    return (own.length ? own : all).slice(0, kind === 'done' ? 4 : 3); };
  const done = pick('done'), live = pick('live'), next = pick('next').sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (done.length) {
    out.push(...done.map(f => f.text + '.'));
    const more = counts.done - done.length;
    if (more > 0) out.push(`${more} other ${more === 1 ? 'match' : 'matches'} finished in the competitions you follow.`);
  }
  if (live.length) out.push(live[0].text + '.');
  if (next.length) {
    // The matches themselves are listed underneath, so this says who is on and
    // when it starts, and does not read the fixture list out.
    const first = next[0], own = first.own, sides = [...new Set(facts.filter(f => f.kind === 'next' && f.own).map(f => f.us))].slice(0, 4);
    const still = part.id === 'today' && (done.length || live.length);
    if (own && sides.length === 1) out.push(`${first.us} ${still ? 'still have to play' : 'play'} ${first.them} ${first.when}.`);
    else if (own) out.push(`${list(sides)} ${still ? 'are still to play' : 'play'}. First up is ${first.text}.`);
    else out.push(`${counts.next === 1 ? 'One match' : counts.next + ' matches'} ${still ? 'still to come' : 'to come'} in the competitions you follow, ${counts.next === 1 ? '' : 'starting with '}${first.text}.`);
  }
  return out.join(' ');
}

/* ------------------------------------------------------ holding it to them -- */
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WON = '(?:have |had |has |also |then |narrowly |comfortably )?(?:beat|beats|defeated|won|win|wins|edged|thrashed|overcame|saw off|claimed|took)\\b';
const LOST = '(?:have |had |has |also |then )?(?:lost|lose|loses|fell|slipped)\\b';
/**
 * Whether who won is who won. A side with no win among the facts may not be
 * followed by "beat", nor one with no defeat by "lost"; and "A beat B" has to
 * be a match A did win against B.
 */
function rightWayRound(text, facts, pairsOnly = false) {
  const rs = facts.map(f => f.r).filter(r => r && r.won), names = new Set(rs.flatMap(r => [r.won, r.lost]));
  const teams = new Set([...names, ...facts.filter(f => f.r && !f.r.won).flatMap(f => f.text.split(/ and | drew | v |: /).slice(0, 2))]);
  for (const t of teams) {
    // A run of wins is a win no fact here has, and meaning.js has judged it.
    if (!pairsOnly && !rs.some(r => r.won === t) && new RegExp(escape(t) + '\\s+' + WON, 'i').test(text)) return false;
    if (!pairsOnly && !rs.some(r => r.lost === t) && new RegExp(escape(t) + '\\s+' + LOST, 'i').test(text)) return false;
    for (const u of teams) {
      if (u !== t && new RegExp('(?<!\\b(?:if|should|when|were) )' + escape(t) + '\\s+(?:beat|defeated|edged|thrashed|overcame|saw off)\\s+' + escape(u), 'i').test(text) && !rs.some(r => r.won === t && r.lost === u)) return false;
    }
  }
  if (pairsOnly) return true;
  // A scoreline is said beside a side that was in that match.
  const flat = s => s.replace(/[‒–—−]/g, '-');
  for (const s of flat(text).split(/(?<=[.;!?])\s+/)) {
    for (const [score] of s.matchAll(/\b\d{1,2}-\d{1,2}\b/g)) {
      if (!facts.some(f => f.r && flat(f.text).includes(score) && f.text.split(/ beat | and | drew | on penalties| \d/).some(n => n.length > 2 && s.includes(n)))) return false;
    }
  }
  return true;
}
/** A name the facts have not got, or ''. The first word of a sentence may be any word. */
function strangerIn(text, facts) {
  // LaLiga is La Liga too, and a T20I a T20.
  const words = t => (t.replace(/\bLa ?Liga\b/gi, 'LaLiga').replace(/\bT20Is?\b/g, 'T20').match(/[\p{L}\d'’]+/gu) || []).map(w => w.replace(/['’]s?$/, ''));
  const known = new Set(words(facts).map(w => w.toLowerCase()));
  for (const s of text.split(/(?<=[.;:!?])\s+/)) {
    for (const w of words(s).slice(1)) {
      if (/^\p{Lu}/u.test(w) && w !== 'I' && !known.has(w.toLowerCase()) && !/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Your|AI|A|An|The|League|T20|ODI|Test)$/.test(w)) return w;
    }
  }
  return '';
}
const namesKnown = (text, facts) => !strangerIn(text, facts);

/** Whole sentences, as many as fit. */
function clip(text, most) {
  let out = '';
  for (const s of String(text || '').split(/(?<=[.!?])\s+(?=[\p{Lu}\d])/u)) {
    if (out && (out + ' ' + s).length > most) break;
    out = out ? out + ' ' + s : s;
  }
  return out;
}

/** The points a part is told in without the AI: each of your teams once before any twice, as they came. */
const pointed = part => { const few = onceEach(part.points, p => p.of).slice(0, 4); return part.points.filter(p => few.includes(p)); };
/** The points one after another. "As the table stands", and which table, are said once. */
function plainly(list) {
  let hedged = false, comp = '';
  return list.map(x => {
    let t = x.text;
    if (/^As the table stands, a /.test(t)) { if (hedged) t = t.replace(/^As the table stands, a /, 'A '); hedged = true; }
    if (x.comp && comp === x.comp) t = t.split(` in ${comp}`).join('').split(` of ${comp}`).join('');
    else if (x.comp && t.includes(x.comp)) comp = x.comp;
    return t;
  }).join(' ');
}
const noScore = s => s.replace(/\s*\b\d+[–-]\d+\b/g, '');
/** What is listed under a part says something of each side too. */
const listedIn = part => part.facts.flatMap(f => (f.kind === 'done' ? (f.r.won ? [{ who: f.r.won, text: 'beat' }, { who: f.r.lost, text: 'lost' }] : f.ev.teams.map(t => ({ who: t.name, text: 'drew' })))
  : f.kind === 'next' ? f.ev.teams.map(t => ({ who: t.name, text: f.when })) : []));

function createRecap({ dayFeed, live = () => [], onBoard, keenly, labelFor, unplayable, ai, keepFew, season = null, note = () => {} }) {
  const days = keepFew(48), written = keepFew(60), asking = new Map(), asked = keepFew(20);
  const REST = 40 * 60000;
  const newYork = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(t).replace(/-/g, '');

  /** Every match on one of ESPN's days, without what nobody here reads. */
  async function read(sport, day, now) {
    const key = sport + day, hit = days.get(key), today = newYork(now);
    const good = day < newYork(now - DAY) ? 6 * HOUR : day > today ? HOUR : 3 * 60000;
    if (hit && now - hit.at < good) return hit.events;
    try {
      const events = (await dayFeed(sport, day)).flatMap(c => c.events).map(e => {
        const teams = e.teams.map(t => ({ ...t, score: t.score || '' }));
        if (sport === 'soccer') teams.sort((a, b) => !!b.home - !!a.home);      // the home side is said first
        return { ...e, teams, summary: sport === 'cricket' ? cricketSaid(e.outcome || '', teams, e.state) : '', detail: e.summary || '', clock: '', period: 0 };
      });
      days.set(key, { at: now, events });
      return events;
    } catch (e) { note(e.message); if (hit) return hit.events; throw e; }
  }

  /** The parts, in facts. A part whose days could not all be read is left out, not guessed at. */
  async function gather(prefs, tz, now) {
    const spans = windows(now, tz), jobs = [], got = new Map();
    for (let t = spans.week[0]; t < spans.ahead[1] + DAY; t += DAY) {
      const d = newYork(Math.min(t, spans.ahead[1] - 1));
      for (const sport of ['soccer', 'cricket']) if (!got.has(sport + d)) { got.set(sport + d, null); jobs.push([sport, d]); }
    }
    const work = async () => { for (let j; (j = jobs.shift());) { try { got.set(j[0] + j[1], await read(j[0], j[1], now)); } catch { /* stays null */ } } };
    await Promise.all([work(), work(), work(), work()]);
    if ([...got.values()].every(v => !v)) throw new Error('no day could be read');

    const all = new Map();
    for (const events of got.values()) for (const ev of events || []) all.set(String(ev.id), ev);
    // The scoreboards are seconds old and the day lists are minutes.
    for (const ev of live()) if (all.has(String(ev.id))) all.set(String(ev.id), { ...all.get(String(ev.id)), ...ev });
    const mine = [...all.values()].filter(ev => ev.teams.length === 2 && !unplayable(ev) && onBoard(prefs, ev));
    const at = new Map((prefs.leagues || []).map((l, i) => [l, i]));
    const o = { tz, now, hide: !!prefs.hideScores, labelFor, yours: ev => (keenly(prefs, ev) ? 1 : 0),
      team: ev => (ev.teams.find(t => ((prefs.follow || {})[ev.sport] || []).map(String).includes(String(t.id))) || {}).id, rank: ev => (at.has(ev.league) ? at.get(ev.league) : 99) };
    const parts = PARTS.map(([id, title]) => {
      const [from, to] = spans[id], need = [];
      for (let t = from; t < to + DAY; t += DAY) for (const s of ['soccer', 'cricket']) need.push(s + newYork(Math.min(t, to - 1)));
      // Yesterday is news in the morning. By the afternoon it is in the week.
      if (id === 'yesterday' && now - spans.today[0] > 8 * HOUR) return null;
      if (need.some(k => !got.get(k))) return null;
      return { title, points: [], ...partOf(id, spans[id], mine, o) };
    }).filter(p => p && p.facts.length);
    return { parts, spans, all: [...all.values()] };
  }

  /** What each part's matches mean. Hidden scores are not to be guessed from a table either. */
  async function explain({ parts, spans, all }, prefs) {
    if (!season || prefs.hideScores) return;
    const facts = parts.flatMap(p => p.facts).filter(f => f.ev && season.offers(f.ev.league));
    // A season is a few megabytes before it is cut down, so a few and in turn.
    const leagues = [...new Set([...facts.filter(f => f.own), ...facts].map(f => f.ev.league))].slice(0, 5), got = new Map();
    for (const l of leagues) await season.get(l).then(s => s && got.set(l, s), e => note(`${l}: ${e.message}`));
    const said = new Set();
    for (const p of parts) {
      p.points = pointsOf(p, all, got, spans[p.id], said);
      // A match the words pick out is one of those under them, in place of the last that is not yours.
      const own = new Set(p.facts.filter(f => f.own && f.ev).map(f => f.ev.id));
      for (const { ev } of pointed(p)) {
        if (!ev || p.rows.some(r => r.id === ev.id)) continue;
        const out = p.rows.length < KEEP_ROWS ? null : p.rows.filter(r => !own.has(r.id) && !p.points.some(x => x.ev && x.ev.id === r.id)).pop();
        if (out || p.rows.length < KEEP_ROWS) p.rows = [...p.rows.filter(r => r !== out), { ...ev, leagueLabel: labelFor(ev.league, ev.leagueLabel) }].sort(inOrder);
      }
    }
  }

  const factsText = p => p.points.map(x => (x.own ? 'YOURS: ' : '') + x.text).join('\n')
    + '\nListed already: ' + p.facts.slice(0, 6).map(f => noScore(f.text)).join('; ');

  async function write(parts, user, now) {
    if (!ai || !ai.on || !ai.recap) return;
    // Today changes with every result. The rest is written once.
    // One point is a sentence already and gains nothing from being rewritten.
    const due = parts.filter(p => p.points.length > 1 && !written.get(p.key) && now - (asked.get(user + p.id + p.day) || 0) > REST);
    if (!due.length) return;
    due.forEach(p => asked.set(user + p.id + p.day, now));
    const got = await ai.recap(due.map(p => ({ id: p.id, title: p.title, facts: factsText(p) }))).catch(() => null);
    // What is so of a side in one part is so of it in the next.
    const points = parts.flatMap(p => p.points), why = new Set();
    for (const p of due) {
      const text = got && got[p.id];
      if (!text) continue;
      const known = [factsText(p), p.title, ...points.map(x => x.text)].join(' '), met = [...p.facts.map(f => ({ ...f, text: noScore(f.text) })), ...points.filter(x => x.r)];
      const all = check(text, points, listedIn(p)).map(x => ({ ...x, why: x.why || (!rightWayRound(x.text, met, true) ? 'who won' : strangerIn(x.text, known) ? 'the name ' + strangerIn(x.text, known) : '') }));
      // A sentence that says too much goes, and the points for the sides it was
      // about are told in their own words after the rest.
      const kept = all.filter(x => !x.why), told = new Set(kept.flatMap(x => x.names));
      for (const x of all) if (x.why) why.add(x.why);
      if (kept.length) written.set(p.key, [...kept.map(x => x.text), plainly(pointed(p).filter(x => !x.who.some(n => told.has(n))))].filter(Boolean).join(' '));
    }
    if (why.size) note('the AI said more than it was given: ' + [...why].join('; '));
  }

  /**
   * @param user  whose allowance it is; '' writes without the AI
   * @param wait  how long to hold on for the AI, before the app's own words will do
   */
  async function recap(prefs, { user = '', tz = 0, now = Date.now(), wait = 2500 } = {}) {
    const read = await gather(prefs, tz, now), { parts } = read, day = dayStart(now, tz);
    let pending = false;
    if (season || ai) {
      const job = explain(read, prefs).catch(e => note(e.message)).then(() => {
        for (const p of parts) { p.day = day; p.key = [p.id, day, factsText(p)].join('|'); }
        if (!user || !ai || !ai.on) return null;
        if (!asking.has(user)) asking.set(user, write(parts, user, now).finally(() => asking.delete(user)));
        return asking.get(user);
      });
      let timer;
      pending = await Promise.race([job.then(() => false), new Promise(r => { timer = setTimeout(r, wait, true); })]);
      clearTimeout(timer);
    }
    return { at: new Date(now).toISOString(), day: new Date(day).toISOString(), pending,
      parts: parts.map(p => { const text = p.key && user && written.get(p.key); return { id: p.id, title: p.title, said: plainWords(p), text: text || plainly(pointed(p)), by: text ? 'ai' : 'app', yours: p.facts.some(f => f.own), rows: p.rows }; }) };
  }
  return { recap };
}

module.exports = { createRecap, windows, result, plainWords, partOf, rightWayRound, namesKnown, clip, when };
