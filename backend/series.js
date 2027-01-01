'use strict';
/**
 * Who is leading, and how they got there.
 *
 * A tour is three matches or five, and the third one means nothing without
 * the first two. ESPN knows all of it and says it in scattered places: a
 * cricket series in a note on each match, with the matches themselves spread
 * over the days they were played; a two-legged football tie in the header of
 * either leg; and the last five meetings of any two clubs in the summary.
 */
const { parseHeader, getJson: fetchJson } = require('./discover.js');

const SITE = 'https://site.api.espn.com/apis/site/v2/sports';
const HEADER = 'https://site.web.api.espn.com/apis/v2/scoreboard/header?sport=cricket';
// A tour has ten or so playing days. A league has sixty, and nobody leads it.
const MAX_DAYS = 20;
const KEEP_MS = 5 * 60 * 1000, PAST_MS = 6 * 60 * 60 * 1000;

/** "3rd T20I (D/N)" is a T20I, and so are the other two. */
const formatOf = title => String(title || '').replace(/\s*\(.*?\)/g, '').replace(/^\s*(\d+(st|nd|rd|th)|only|final)\s+/i, '').trim();

/** ESPN writes each note once, in the past tense: "India led the 3-match series 1-0". */
const nowLeads = note => String(note || '').replace(/\bled\b/, 'lead').replace(/\bwas (level|tied)\b/, 'is $1')
  .replace(/(\d+)-(\d+)(?=\D*$)/, '$1–$2').trim();

function cricketSeriesFrom(events, id) {
  const me = events.find(e => e.id === String(id));
  if (!me) return null;
  const pair = me.teams.map(t => t.id).sort().join();
  const between = events.filter(e => e.teams.map(t => t.id).sort().join() === pair)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const kind = formatOf(me.title);
  // What a group of them stands at is what the last one finished was left at.
  const standing = list => nowLeads((list.filter(e => e.state === 'post' && e.note).pop() || {}).note);
  const ours = between.filter(e => formatOf(e.title) === kind);
  const others = [...new Set(between.map(e => formatOf(e.title)))].filter(k => k !== kind)
    .map(k => ({ kind: k, lead: standing(between.filter(e => formatOf(e.title) === k)) })).filter(x => x.lead);
  if (ours.length < 2 && !others.length) return null;
  return {
    title: /^match$/i.test(kind) || !kind ? 'Series' : kind + ' series',
    lead: standing(ours),
    matches: ours.map(({ note, outcome, ...e }) => ({ ...e, detail: e.summary || '', clock: '', period: 0,
      summary: e.state === 'pre' ? '' : outcome || '',
      teams: e.teams.map(t => ({ ...t, score: String(t.score || '').replace(/\s*\(.*?\)/g, '') })) })),
    others,
  };
}

function createCricketSeries({ getJson = fetchJson, keepFew, now = Date.now }) {
  const kept = keepFew(20), days = keepFew(120);

  async function day(league, d) {
    const key = league + d, hit = days.get(key);
    if (hit && now() - hit.at < hit.ms) return hit.events;
    const json = await getJson(`${HEADER}&league=${encodeURIComponent(league)}&dates=${d}`);
    const events = parseHeader(json, 'cricket').filter(c => c.id === 'cricket/' + league).flatMap(c => c.events);
    // A day that is over and settled does not change again.
    const done = events.length && events.every(e => e.state === 'post');
    days.set(key, { at: now(), ms: done ? PAST_MS : KEEP_MS, events });
    return events;
  }

  return async function seriesOf(leagueId, id) {
    const [, league] = /^cricket\/(\d{1,10})$/.exec(leagueId) || [];
    if (!league) return null;
    const hit = kept.get(league);
    let all = hit && now() - hit.at < KEEP_MS ? hit.events : null;
    if (!all) {
      const board = await getJson(`${SITE}/cricket/${league}/scoreboard`);
      const dates = [...new Set((((board.leagues || [])[0] || {}).calendar || [])
        .filter(x => typeof x === 'string').map(x => x.slice(0, 10).replace(/-/g, '')))].filter(x => /^\d{8}$/.test(x));
      all = [];
      if (dates.length && dates.length <= MAX_DAYS) {
        const found = new Map(), queue = dates.slice();
        let missed = 0;
        const worker = async () => {
          for (let d = queue.shift(); d; d = queue.shift()) {
            try { for (const e of await day(league, d)) found.set(e.id, e); } catch { missed += 1; }
          }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        // Half a series is a wrong series: say nothing, and ask again next time.
        if (missed) return null;
        all = [...found.values()];
      }
      kept.set(league, { at: now(), events: all });
    }
    return cricketSeriesFrom(all, id);
  };
}

/* ---------------------------------------------------------- football ---- */

function footballSeries(summary, ev) {
  const comp = ((((summary || {}).header || {}).competitions) || [])[0] || {};
  const past = ((((summary || {}).seasonseries) || [])[0] || {}).events || [];
  const meeting = raw => {
    const type = raw.statusType || {};
    const [, league] = /leagueAbbrev=([\w.]+)/.exec(JSON.stringify(raw.links || [])) || [];
    return { id: String(raw.id), league: league ? 'soccer/' + league : '', leagueLabel: '', sport: 'football',
      name: '', title: '', date: raw.date || null, state: type.state || raw.status || 'post', detail: type.shortDetail || 'FT', clock: '', period: 0, summary: '',
      teams: (raw.competitors || []).map(c => ({ id: String((c.team || {}).id || ''), name: (c.team || {}).displayName || '',
        abbr: (c.team || {}).abbreviation || '', short: '', logo: (c.team || {}).logo || '', home: c.homeAway === 'home',
        score: String(c.score === undefined ? '' : c.score), winner: c.winner === true })) };
  };
  const all = past.map(meeting).filter(m => m.teams.length === 2 && m.id !== String(ev.id) && m.state === 'post')
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const sides = ev.teams.map(t => ({ id: String(t.id), name: t.name }));
  const goals = (m, id) => Number((m.teams.find(t => String(t.id) === id) || {}).score || 0);

  // Two legs. The running total is added up here from the score on the board,
  // because the summary's own can be a goal behind it.
  const tie = (comp.series || []).find(s => s.totalCompetitions === 2);
  const leg = tie && Number(tie.leg || (comp.leg || {}).value || 0);
  let two = null;
  if (leg) {
    const ids = (tie.events || []).map(x => String(x.id)), first = all.find(m => ids.includes(m.id));
    if (leg === 1) two = { title: tie.title, lead: '', leg, matches: [] };
    else if (first) {
      const [a, b] = sides.map(s => ({ ...s, n: goals(first, s.id) + (ev.state === 'pre' ? 0 : goals(ev, s.id)) }));
      const top = a.n >= b.n ? a : b, low = top === a ? b : a;
      const won = ev.state === 'post' && (tie.competitors || []).find(c => c.winner === true);
      const through = won && sides.find(s => s.id === String(won.id));
      const score = a.n === b.n ? a.n + '–' + b.n : top.n + '–' + low.n;
      two = { title: tie.title, leg, matches: [first],
        lead: through ? (a.n === b.n ? `${through.name} go through, ${score} on aggregate` : `${through.name} win ${score} on aggregate`)
          : a.n === b.n ? `Level at ${score} on aggregate` : `${top.name} lead ${score} on aggregate` };
    }
  }

  const old = all.filter(m => !(two && two.matches.includes(m)));
  let meetings = null;
  if (old.length) {
    const wins = sides.map(s => old.filter(m => {
      const them = sides.find(x => x !== s), won = m.teams.find(t => t.winner);
      return won ? won.id === s.id : goals(m, s.id) > goals(m, them.id);
    }).length);
    const drawn = old.length - wins[0] - wins[1], top = wins[0] >= wins[1] ? 0 : 1;
    const tail = drawn ? `, ${drawn} drawn` : '';
    meetings = { title: old.length === 1 ? 'Last meeting' : `Last ${old.length} meetings`, matches: old,
      lead: old.length === 1 ? '' : drawn === old.length ? 'All drawn'
        : wins[0] === wins[1] ? `${wins[0]} wins each${tail}`.replace(/^1 wins/, '1 win')
        : `${sides[top].name} lead ${wins[top]}–${wins[1 - top]}${tail}` };
  }
  return two || meetings ? { tie: two, meetings } : null;
}

module.exports = { createCricketSeries, cricketSeriesFrom, footballSeries, formatOf, nowLeads };
