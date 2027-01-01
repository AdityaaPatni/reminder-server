'use strict';
/**
 * Competition discovery.
 *
 * The fixed league list can never cover cricket: bilateral tours ("India tour
 * of New Zealand 2026/27"), A-team series, domestic and women's competitions
 * each get their own ESPN id as they are created. ESPN's scoreboard *header*
 * feed lists every competition with matches in a given window, so this module
 * reads that instead of hardcoding ids — which is also what makes "follow a
 * team and get all of its matches, whatever the series" possible.
 *
 * It also builds a team directory as a side effect: every side seen in the
 * window is remembered, so the picker fills out over time.
 */

const HEADER = 'https://site.web.api.espn.com/apis/v2/scoreboard/header';

// Every day for the next fortnight. Sampling every few days was missing
// football fixtures, which sit on one date rather than running for days.
const DAY_OFFSETS = Array.from({ length: 14 }, (_, i) => i);

async function getJson(url, timeoutMs = 12000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: { 'User-Agent': 'live-sports-push/1.0', Accept: 'application/json', 'Accept-Encoding': 'gzip' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const yyyymmdd = d => d.toISOString().slice(0, 10).replace(/-/g, '');

/**
 * The id the scoreboard API will actually answer to.
 *
 * The header numbers football's competitions ("3951") while the scoreboard
 * wants their slug ("esp.copa_del_rey") and rejects the number outright, so a
 * competition followed by its header id went quiet for good: no matches, and a
 * chip reading "soccer/3951". The header carries the slug alongside the
 * number; for cricket the slug is the number, or missing, so the number stays.
 */
function headerLeagueId(lg, sport) {
  if (sport === 'cricket') return `cricket/${lg.id}`;
  const slug = typeof lg.slug === 'string' ? lg.slug.trim() : '';
  return `soccer/${slug && !/^\d+$/.test(slug) ? slug : lg.id}`;
}

function parseHeader(json, sport) {
  const out = [];
  for (const s of json.sports || []) {
    for (const lg of s.leagues || []) {
      const leagueId = headerLeagueId(lg, sport);
      const events = (lg.events || []).map(ev => {
        const teams = (ev.competitors || []).map(c => ({
          id: String(c.id || ''),
          abbr: c.abbreviation || c.name || '',
          name: c.displayName || c.abbreviation || '',
          logo: c.logo || '',
          score: c.score == null ? '' : String(c.score).trim(),
          home: c.homeAway === 'home',
          national: c.isNational === true,
        })).filter(t => t.id);
        // The soccer feed puts the competition name in event.name, so build the
        // matchup from the sides instead when that is what we got.
        const raw = ev.shortName || ev.name || '';
        const looksLikeLeague = !raw || raw === (lg.name || '') || /league|cup|championship|series|trophy/i.test(raw) && !/ v | vs |@/i.test(raw);
        return {
        id: String(ev.id),
        league: leagueId,
        leagueLabel: lg.name || lg.shortName || leagueId,
        sport: sport === 'cricket' ? 'cricket' : 'football',
        name: looksLikeLeague && teams.length >= 2 ? teams.map(t => t.abbr).join(' v ') : raw,
        title: ev.title || '',
        date: ev.date || null,
        state: ev.status || ((ev.fullStatus || {}).type || {}).state || 'pre',
        summary: ev.summary || '',
        // "Result" is what the line above says of every finished match.
        outcome: (ev.fullStatus || {}).summary || '',
        // "India led the 3-match series 1-0", as it stood after this match.
        note: ((ev.notes || []).find(n => n && n.type === 'seriesnote') || {}).text || '',
        teams,
      };
      }).filter(ev => ev.teams.length >= 2);
      if (events.length) {
        out.push({
          id: leagueId,
          label: lg.name || lg.shortName || leagueId,
          // What this competition used to be called here, so a follow saved
          // under the old id can be moved across rather than quietly dropped.
          wasId: sport === 'cricket' ? null : `soccer/${lg.id}`,
          events,
        });
      }
    }
  }
  return out;
}

/** Every competition with a match on one of ESPN's days, "20270102". */
async function readDay(sport, day) {
  const json = await getJson(`${HEADER}?sport=${sport}&dates=${day}`);
  if (!json || !Array.isArray(json.sports)) throw new Error('no sports array');
  return parseHeader(json, sport);
}

/* How long an old list of competitions is still a usable one. They run for
   weeks, so yesterday's list is nearly right; no list at all means nobody who
   follows a team gets any scores. */
const STALE_LIST_MS = 24 * 60 * 60 * 1000;
const RETRY_LIST_MS = 60 * 1000;

// "soccer/eng.w.1", "soccer/fifa.friendly.w", "New Zealand Cricket Women's Twenty20"
const WOMENS = /\.w(\.|\s|$)|\bwom[ae]n|femen|f[ée]minin|\bliga f\b/i;

const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// What people type for a side, where it is not the start of any word in its name.
const SAID = { utd: 'united', spurs: 'tottenham', barca: 'barcelona', wolves: 'wolverhampton', juve: 'juventus' };

/**
 * How well a side answers what was typed; 9 is not at all.
 *
 * It used to be "contains", in the order the sides were last seen, so "man"
 * offered Oman, Alemannia Aachen and Le Mans before either Manchester club,
 * and "man utd" offered nothing.
 */
function matchRank(team, q) {
  const name = plain(team.name), needle = plain(q);
  if (!needle) return 0;
  if (name === needle) return 0;
  if (plain(team.abbr) === needle) return 1;
  if (name.startsWith(needle)) return 1;
  const words = name.split(/[^a-z0-9]+/).filter(Boolean);
  const asked = needle.split(/\s+/).map(w => SAID[w] || w);
  if (asked.every(w => words.some(x => x.startsWith(w)))) return words[0].startsWith(asked[0]) ? 1 : 2;
  return name.includes(needle) ? 3 : 9;
}

/**
 * @param report  told (sport, why) when a lookup is failing, (sport, null) when it works
 * @param events  how to read one competition's matches
 */
function createDiscovery({ store, persist, ttlMinutes = 15, report = () => {}, events }) {
  store.sportsDirectory = store.sportsDirectory || { cricket: {}, football: {} };
  const cache = new Map();   // sport -> { at, competitions }

  function remember(sport, teams, league = '') {
    const dir = store.sportsDirectory[sport] || (store.sportsDirectory[sport] = {});
    for (const t of teams) {
      const prev = dir[t.id] || {};
      dir[t.id] = {
        name: t.name || prev.name,
        abbr: t.abbr || prev.abbr,
        logo: t.logo || prev.logo,
        national: t.national || prev.national || false,
        // A club's men and women share a name and a crest, so a search for
        // Manchester City listed it twice with nothing to choose between.
        women: WOMENS.test(league) || prev.women || false,
        seen: Date.now(),
      };
    }
  }

  /** Every competition with matches in the next couple of weeks. */
  async function competitions(sport, maxAgeMs = ttlMinutes * 60 * 1000) {
    const hit = cache.get(sport);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.competitions;
    if (hit && hit.retryAt > Date.now()) return hit.competitions;

    const merged = new Map();
    let answered = 0, why = '';
    const now = new Date();
    for (const offset of DAY_OFFSETS) {
      const d = new Date(now.getTime() + offset * 86400000);
      const url = `${HEADER}?sport=${sport}${offset ? '&dates=' + yyyymmdd(d) : ''}`;
      let json;
      try { json = await getJson(url); } catch (e) { why = e.message; continue; }
      if (!json || !Array.isArray(json.sports)) { why = 'no sports array'; continue; }
      answered += 1;
      for (const comp of parseHeader(json, sport)) {
        const existing = merged.get(comp.id);
        if (!existing) { merged.set(comp.id, comp); continue; }
        const seen = new Set(existing.events.map(e => e.id));
        existing.events.push(...comp.events.filter(e => !seen.has(e.id)));
      }
    }

    /* Not one day answered. That used to come back as an empty list, which
       reads as "nothing is on" and left anybody following only teams with a
       server that polled nothing and called itself idle. */
    if (!answered) {
      report(sport, why);
      if (hit && Date.now() - hit.at < STALE_LIST_MS) {
        hit.retryAt = Date.now() + RETRY_LIST_MS;
        return hit.competitions;
      }
      throw new Error(why || 'no answer');
    }
    report(sport, null);

    const competitionsList = [...merged.values()];
    competitionsList.forEach(c => c.events.forEach(e => remember(sport === 'cricket' ? 'cricket' : 'football', e.teams, `${c.id} ${c.label}`)));
    if (competitionsList.length) {
      cache.set(sport, { at: Date.now(), competitions: competitionsList });
      persist();
    }
    return competitionsList;
  }

  /** Flat list of upcoming/live matches across every discovered competition. */
  async function fixtures(sport) {
    const comps = await competitions(sport);
    return comps.flatMap(c => c.events);
  }

  /** Leagues holding a match for any of these team ids. */
  async function leaguesForTeams(sport, teamIds) {
    if (!teamIds || !teamIds.length) return [];
    const want = new Set(teamIds.map(String));
    const hits = new Set();
    for (const ev of await fixtures(sport)) {
      if (ev.teams.some(t => want.has(t.id))) hits.add(ev.league);
    }
    return [...hits];
  }

  /**
   * Which of these scoreboard slugs currently hold a match for one of these
   * teams. Used for football, whose header ids the site API rejects, so the
   * fast poll only ever hits the one or two leagues that matter today.
   */
  const scanCache = new Map();
  async function scanLeagues(leagueIds, teamIds, maxAgeMs = 10 * 60 * 1000) {
    if (!teamIds || !teamIds.length) return [];
    const key = leagueIds.join(',') + '|' + [...teamIds].sort().join(',');
    const hit = scanCache.get(key);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.leagues;

    const want = new Set(teamIds.map(String));
    const found = [];
    let answered = 0, why = '';
    await Promise.all(leagueIds.map(async id => {
      try {
        if (events) {
          const list = await events(id);
          answered += 1;
          if (list.some(ev => ev.teams.some(t => want.has(String(t.id))))) found.push(id);
          return;
        }
        const json = await getJson(`https://site.api.espn.com/apis/site/v2/sports/${id}/scoreboard`);
        answered += 1;
        const hasTeam = (json.events || []).some(ev =>
          ((ev.competitions || [])[0] || {}).competitors?.some(c => want.has(String((c.team || {}).id))));
        if (hasTeam) found.push(id);
      } catch (e) { why = e.message; }              // skip this league
    }));
    // Remembering "found nowhere" because nothing answered would keep the
    // poller off this team's matches for ten minutes after the feed is back.
    if (leagueIds.length && !answered) {
      if (hit && Date.now() - hit.at < STALE_LIST_MS) return hit.leagues;
      throw new Error(why || 'no answer');
    }
    scanCache.set(key, { at: Date.now(), leagues: found });
    return found;
  }

  function directory(sport, q = '', limit = 60) {
    const sports = sport === 'all' ? ['football', 'cricket'] : [sport];
    const rows = [];
    for (const sp of sports) {
      for (const [id, t] of Object.entries(store.sportsDirectory[sp] || {})) {
        const rank = q ? matchRank(t, q) : 0;
        if (rank < 9) rows.push({ rank, row: { id, sport: sp, ...t } });
      }
    }
    // Best match first, then national sides, then the men's team that most
    // people mean by the name alone, then whoever was seen most recently.
    rows.sort((a, b) => a.rank - b.rank || (b.row.national - a.row.national) ||
      (Boolean(a.row.women) - Boolean(b.row.women)) ||
      (b.row.seen || 0) - (a.row.seen || 0) || String(a.row.name).localeCompare(String(b.row.name)));
    return rows.slice(0, limit).map(r => r.row);
  }

  return { competitions, fixtures, leaguesForTeams, scanLeagues, directory, remember };
}

module.exports = { createDiscovery, parseHeader, readDay, matchRank, getJson };
