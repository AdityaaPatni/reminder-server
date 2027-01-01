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
// A tour has ten to twenty-odd playing days. A league has forty or more, and
// nobody leads it.
const MAX_DAYS = 30;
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
    // A league brings two sides together twice as well, and that is no series.
    tour: events.filter(e => formatOf(e.title) === kind).every(e => between.includes(e)),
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
            // One day in twenty not answering is common, and asking again works.
            try { for (const e of await day(league, d).catch(() => day(league, d))) found.set(e.id, e); } catch { missed += 1; }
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

/**
 * Which side a name in a feed sentence means: "Sixers", "IND Women" and "NZ
 * Women" are Sydney Sixers, India Women and New Zealand Women. Every word has
 * to be the start of one of the side's own, or its initials, and it has to fit
 * one side alone. Anything less certain is nobody.
 */
function sideNamed(said, teams) {
  const split = s => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
  const asked = split(said);
  if (!asked.length) return null;
  const fits = t => {
    const has = split(t.name), first = has.map(w => w[0]).join('');
    return asked.every(w => has.some(h => h.startsWith(w)) || (w.length > 1 && first.includes(w)));
  };
  const exact = teams.filter(t => [t.name, t.short, t.abbr].some(n => split(n).join() === asked.join()));
  const hit = exact.length ? exact : teams.filter(fits);
  return hit.length === 1 ? hit[0] : null;
}
/** "IND Women won by 5 wkts (15b rem)" gives the side and "IND Women". */
function winnerOf(said, teams) {
  const [, name] = /(?:^|\()([^()]+?) won\b/i.exec(String(said || '')) || [];
  return { name: name || '', team: name ? sideNamed(name, teams) : null };
}

/**
 * What the feed says of a cricket match, finished off. "Heat require 17 runs"
 * leaves out the half that says whether they will, and both numbers are in
 * the score, so they agree with it. And whoever it says has won is marked.
 */
function cricketSaid(said, teams, state) {
  if (state === 'post') {
    const { team } = winnerOf(said, teams);
    if (team) teams.forEach(t => { t.winner = t === team; });
  }
  const [, who] = (state === 'in' && /^(.+?) (?:requires?|needs?) (?:another )?\d+ runs?\b/i.exec(said)) || [];
  const m = who && teams.map(t => /(\d+)(?:\/\d+)?\s*\((\d+)(?:\.(\d))?\/(\d+) ov, target (\d+)/.exec(t.score || '')).find(Boolean);
  const need = m ? m[5] - m[1] : 0, left = m ? m[4] * 6 - m[2] * 6 - (m[3] || 0) : 0;
  return need > 0 && left > 0 ? `${who} need ${need} from ${left} ball${left === 1 ? '' : 's'}` : said;
}

/**
 * Where the series stands now that `ev` has finished.
 *
 * Counted from the results and not read from ESPN's note, which is written a
 * while after the match: for those minutes it still says what was true this
 * morning. If any finished match cannot be read, nothing is said.
 */
function seriesAfter(series, ev) {
  if (!series || !series.tour || ev.teams.length !== 2) return '';
  const list = series.matches.map(m => (m.id === String(ev.id) ? { ...m, state: 'post', summary: ev.summary } : m));
  if (!list.some(m => m.id === String(ev.id)) || list.length < 2) return '';
  const won = [0, 0];
  let left = 0;
  for (const m of list) {
    if (m.state !== 'post') { left += 1; continue; }
    const { team } = winnerOf(m.summary, ev.teams);
    if (team) won[ev.teams.indexOf(team)] += 1;
    // A draw, a tie or a washout moves nobody on. Anything else is unread.
    else if (!/^[^()]*\b(drawn|tied|no result|abandon\w*|cancel\w*)\b[^()]*$/i.test(m.summary || '')) return '';
  }
  const top = won[0] >= won[1] ? 0 : 1, [hi, lo] = [won[top], won[1 - top]], name = ev.teams[top].name;
  if (hi === lo) return left ? `Series level ${hi}–${lo}` : `Series drawn ${hi}–${lo}`;
  return left === 0 || hi > lo + left ? `${name} win the series ${hi}–${lo}` : `${name} lead the series ${hi}–${lo}`;
}

module.exports = { cricketSaid, seriesAfter, sideNamed, winnerOf, createCricketSeries, cricketSeriesFrom, footballSeries, formatOf, nowLeads };
