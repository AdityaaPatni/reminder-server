'use strict';
/**
 * Live cricket and football updates over Web Push.
 *
 * Two tiers of data:
 *   1. Scoreboard (one request per league) — who is playing, the score, and the
 *      pre -> live -> finished transitions.
 *   2. Detail feed (one request per live match, see sportsDetail.js) — the
 *      moments inside a match: goals with scorers, red cards, substitutions,
 *      wickets, batting milestones.
 *
 * Tier 2 is preferred; if it fails the scoreboard still produces goal/wicket
 * alerts on its own, so a bad request degrades instead of going silent.
 *
 * Polling speeds up to every 20s while a followed match is live and drops back
 * to every 3 minutes when nothing is on.
 */

const crypto = require('node:crypto');
const webpush = require('web-push');
const detail = require('./sportsDetail');
const { createDiscovery, readDay } = require('./discover');
const { createTeams } = require('./teams.js');
const { createSeason } = require('./season.js');
const { cleanPicks, pickLine } = require('./picks.js');
const { createCup } = require('./cup.js');
const { calendar } = require('./calendar.js');
const { createAnalysis } = require('./analysis.js');
const { createAi } = require('./ai.js');
const { clip, createRecap } = require('./recap.js');
const { createCricketSeries, cricketSaid, footballSeries, seriesAfter, sideNamed, winnerOf } = require('./series.js');
const { createDiag } = require('./diag');

/* What is going wrong, as the app itself sees it. Module-scoped because the
   scoreboard fetchers below are too, and because there is one of this app. */
const diag = createDiag();

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';

const LEAGUES = [
  { id: 'soccer/eng.1',            group: 'Football',        label: 'Premier League' },
  { id: 'soccer/esp.1',            group: 'Football',        label: 'LaLiga' },
  { id: 'soccer/ita.1',            group: 'Football',        label: 'Serie A' },
  { id: 'soccer/ger.1',            group: 'Football',        label: 'Bundesliga' },
  { id: 'soccer/fra.1',            group: 'Football',        label: 'Ligue 1' },
  { id: 'soccer/ned.1',            group: 'Football',        label: 'Eredivisie' },
  { id: 'soccer/por.1',            group: 'Football',        label: 'Primeira Liga' },
  { id: 'soccer/eng.2',            group: 'Football',        label: 'Championship (ENG)' },
  { id: 'soccer/eng.fa',           group: 'Football',        label: 'FA Cup' },
  { id: 'soccer/eng.league_cup',   group: 'Football',        label: 'Carabao Cup' },
  { id: 'soccer/uefa.champions',   group: 'Football',        label: 'Champions League' },
  { id: 'soccer/uefa.europa',      group: 'Football',        label: 'Europa League' },
  { id: 'soccer/uefa.europa.conf', group: 'Football',        label: 'Conference League' },
  { id: 'soccer/uefa.nations',     group: 'Football',        label: 'Nations League' },
  { id: 'soccer/fifa.world',       group: 'Football',        label: 'FIFA World Cup' },
  { id: 'soccer/fifa.worldq.uefa', group: 'Football',        label: 'World Cup Qualifying (UEFA)' },
  { id: 'soccer/caf.nations',      group: 'Football',        label: 'Africa Cup of Nations' },
  { id: 'soccer/ind.1',            group: 'Football',        label: 'Indian Super League' },
  { id: 'soccer/usa.1',            group: 'Football',        label: 'MLS' },
  { id: 'soccer/mex.1',            group: 'Football',        label: 'Liga MX' },

  { id: 'cricket/8048',            group: 'Cricket',         label: 'IPL' },
  { id: 'cricket/8039',            group: 'Cricket',         label: 'ICC Cricket World Cup' },
  { id: 'cricket/8037',            group: 'Cricket',         label: 'ICC Champions Trophy' },
  { id: 'cricket/8044',            group: 'Cricket',         label: 'Big Bash League' },
  { id: 'cricket/8043',            group: 'Cricket',         label: 'Sheffield Shield' },
  { id: 'cricket/8050',            group: 'Cricket',         label: 'Ranji Trophy' },
  { id: 'cricket/8052',            group: 'Cricket',         label: 'County Championship' },
  { id: 'cricket/8053',            group: 'Cricket',         label: 'T20 Blast (ENG)' },

];

const LEAGUE_BY_ID = new Map(LEAGUES.map(l => [l.id, l]));
/*
 * What a competition outside the built-in list is called.
 *
 * These names are learned, not configured: a tour, a cup or a domestic season
 * gets its own ESPN id as it is created, and the name comes back with the
 * first answer about it. Learning it is easy; the mistake was holding it in
 * memory. A free-tier restart emptied the map, and a competition with no match
 * in the next fortnight — a tour between legs, a league out of season — is in
 * no answer to re-learn it from, so its chip read as a bare id until its next
 * match. That is why it kept coming back.
 *
 * So names live in the store, which is written to disk and, when a remote
 * store is configured, off the box as well.
 */
// What ESPN calls a competition is a fact about ESPN, not about any one
// subscriber, so the in-memory half is shared by everything in the process and
// seeded from the store at startup. The store is the half that has to last.
const DISCOVERED_LABELS = new Map();
let labelStore = null;                          // the running service's store
function rememberLabel(id, label) {
  const name = String(label || '').trim();
  if (!id || !name || name === id) return false;
  DISCOVERED_LABELS.set(id, name);
  if (!labelStore || labelStore[id] === name) return false;
  labelStore[id] = name;
  return true;                                  // caller decides when to write
}
const labelFor = id =>
  (LEAGUE_BY_ID.get(id) || {}).label || DISCOVERED_LABELS.get(id)
  || (labelStore && labelStore[id]) || id;
const sportOf = leagueId => {
  const s = String(leagueId);
  if (s.startsWith('cricket/')) return 'cricket';
  return 'football';
};

// "2026-27 English Premier League" and "Premier League" are the same thing to a
// reader, so discovered football labels are folded onto the catalogue's.
const normLeagueName = n => String(n || '')
  .toLowerCase()
  .replace(/^\d{4}(-\d{2})?\s+/, '')
  .replace(/^(english|spanish|italian|german|french|dutch|portuguese|indian|mexican|uefa)\s+/, '')
  .replace(/[^a-z]/g, '');

const FOOTBALL_KINDS = ['lineup', 'start', 'goal', 'red', 'yellow', 'sub', 'break', 'other', 'final'];
const CRICKET_KINDS = ['toss', 'start', 'close', 'wicket', 'batterMilestone', 'teamMilestone', 'bowlerMilestone', 'boundary', 'innings', 'final'];

// When several moments land in the same poll cycle, the most important one gets
// the notification title; the rest go in a second, quieter one.
const PRIORITY = {
  goal: 100, red: 90, final: 85, wicket: 80, close: 75, batterMilestone: 70, bowlerMilestone: 65,
  teamMilestone: 60, other: 55, lead: 52, start: 50, toss: 49, lineup: 49, soon: 48, innings: 45, sub: 40, break: 35,
  boundary: 20, yellow: 15,
};

/* ---------------------------------------------------------- delivery ---- */

// Which tab of the match sheet an alert came from, so a tap lands on it.
const SHEET_TAB = {
  batterMilestone: 'card', bowlerMilestone: 'card', teamMilestone: 'card', final: 'card',
};
function tabFor(ev, kind) {
  // Nothing has happened yet, so the only tab with anything in it is the one
  // that says who is playing and where.
  if (kind === 'lineup') return 'lineups';
  if (ev.state === 'pre') return 'preview';
  if (ev.sport === 'cricket') return SHEET_TAB[kind] || 'comm';
  return 'timeline';
}
const matchUrl = (ev, kind) => '/sports.html?i=' + encodeURIComponent(ev.id) +
  '&m=' + encodeURIComponent(ev.league) + '&t=' + tabFor(ev, kind);

// RFC 8030. Urgency decides how hard the push service works to wake a sleeping
// phone; TTL is how long an update is still worth delivering at all. A goal
// that arrives an hour late is worse than one that never arrives.
const URGENT = new Set(['goal', 'red', 'final', 'wicket', 'lead', 'start', 'close']);
// Shown, but without a buzz: these are worth a glance, not an interruption.
const LOWKEY = new Set(['yellow', 'boundary', 'sub']);
const deliveryFor = kind => ({
  urgency: URGENT.has(kind) ? 'high' : 'normal',
  // A reminder that the match is about to start is worthless once it has, so
  // it is the one update better dropped than delivered late.
  TTL: kind === 'final' ? 3600 : kind === 'soon' || kind === 'close' ? 300 : kind === 'lineup' || kind === 'toss' ? 1800 : URGENT.has(kind) ? 900 : 600,
});
// Topic lets the push service replace an update for this match that it has not
// managed to deliver yet, rather than queue both and buzz twice.
const topicFor = ev => Buffer.from(String(ev.id)).toString('base64url').slice(0, 32);

const clampHour = (v, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(23, Math.max(0, n)) : fallback;
};

/** Nobody wants a wicket at 3am. */
function inQuietHours(prefs, now = new Date()) {
  const q = prefs.quiet || {};
  if (!q.on) return false;
  // Number(null) is 0, which would quietly treat an unknown phone as UTC and
  // silence the wrong eight hours.
  const off = prefs.tz === null || prefs.tz === undefined || prefs.tz === '' ? NaN : Number(prefs.tz);
  if (!Number.isFinite(off)) return false;          // no idea what time it is there
  const from = Number(q.from), to = Number(q.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return false;
  const hour = new Date(now.getTime() - off * 60000).getUTCHours();
  return from < to ? (hour >= from && hour < to) : (hour >= from || hour < to);
}

const DEFAULT_PREFS = {
  leagues: [],
  teams: {},
  football: { lineup: true, start: true, goal: true, red: true, yellow: false, sub: true, break: true, other: true, final: true },
  cricket: { toss: true, close: true, start: true, wicket: true, batterMilestone: true, teamMilestone: true, bowlerMilestone: true, boundary: false, innings: true, final: true },
  teamMode: {},                              // league -> 'all' | 'only' | 'except'
  follow: { cricket: [], football: [] },     // team ids followed across every competition
  matches: [],                               // one-off { id, league, at } follows
  digestMinutes: 0,
  quiet: { on: false, from: 23, to: 7 },     // local hours, inclusive of `from`
  morning: { on: true, at: 8 },              // today's matches, at that hour
  evening: { on: true, at: 21 },             // how today went, and tomorrow; on a Sunday, the week
  tz: null,                                  // minutes, as getTimezoneOffset reports
  enabled: true,
};

// v1 stored one flat { start, score, period, final } block.
function migratePrefs(p = {}) {
  const out = {
    ...DEFAULT_PREFS,
    ...p,
    football: { ...DEFAULT_PREFS.football, ...(p.football || {}) },
    cricket: { ...DEFAULT_PREFS.cricket, ...(p.cricket || {}) },
    teamMode: { ...(p.teamMode || {}) },
    follow: {
      cricket: [...((p.follow || {}).cricket || [])].map(String),
      football: [...((p.follow || {}).football || [])].map(String),
    },
    // A single match followed from a row. The league rides along because the
    // poller has to know which scoreboard to ask, and the timestamp is a
    // backstop so an abandoned follow cannot keep a league warm for ever.
    quiet: {
      on: !!((p.quiet || {}).on),
      from: clampHour((p.quiet || {}).from, 23),
      to: clampHour((p.quiet || {}).to, 7),
    },
    morning: { on: (p.morning || {}).on !== false, at: clampHour((p.morning || {}).at === undefined ? 8 : p.morning.at, 8) },
    evening: { on: (p.evening || {}).on !== false, at: clampHour((p.evening || {}).at === undefined ? 21 : p.evening.at, 21) },
    hideScores: p.hideScores === true,
    tz: Number.isFinite(Number(p.tz)) ? Number(p.tz) : null,
    matches: (p.matches || [])
      .map(m => (m && typeof m === 'object'
        ? { id: String(m.id || ''), league: String(m.league || ''), at: Number(m.at || 0) }
        : null))
      .filter(m => m && m.id && /^(soccer|cricket)\//.test(m.league))
      .filter(m => !m.at || Date.now() - m.at < 7 * 24 * 60 * 60 * 1000)
      .slice(0, 50),
  };
  if (p.events && !p.football && !p.cricket) {
    const e = p.events;
    out.football = { ...out.football, start: e.start !== false, goal: e.score !== false, red: e.score !== false, break: e.period !== false, final: e.final !== false };
    out.cricket = { ...out.cricket, start: e.start !== false, wicket: e.score !== false, innings: e.period !== false, final: e.final !== false };
  }
  delete out.events;
  delete out.f1;
  out.picks = cleanPicks(p.picks);
  // Drop leagues from sports no longer covered (NBA, NFL, Formula 1, ...), and
  // the per-league team filters that went with them.
  out.leagues = (out.leagues || []).filter(id => /^(soccer|cricket)\//.test(id));
  for (const key of ['teams', 'teamMode']) {
    out[key] = Object.fromEntries(Object.entries(out[key] || {})
      .filter(([league]) => /^(soccer|cricket)\//.test(league)));
  }
  return out;
}

/* --------------------------------------------------- what is worth showing */

/**
 * ESPN's scoreboard only carries about a day, but fixture discovery reaches
 * much further, and a competition's unplayed rounds come back as placeholders —
 * "TBA v TBA", both sides the same id, two years out. Neither a result from
 * last week nor a fixture nobody has qualified for belongs on a board you
 * glance at over breakfast.
 */
const RESULT_HOURS = Number(process.env.SPORTS_RESULT_HOURS || 30);
const CRICKET_RESULT_HOURS = Number(process.env.SPORTS_CRICKET_RESULT_HOURS || 24 * 6);
const FIXTURE_DAYS = Number(process.env.SPORTS_FIXTURE_DAYS || 16);

function tooOld(ev, now = Date.now()) {
  const at = ev && ev.date ? Date.parse(ev.date) : NaN;
  if (!Number.isFinite(at)) return false;          // undated: leave it alone
  if (ev.state === 'post') {
    // A Test is dated from its first morning, so its result is still fresh four
    // days later. A football result from the day before yesterday is not.
    const hours = ev.sport === 'cricket' ? CRICKET_RESULT_HOURS : RESULT_HOURS;
    return now - at > hours * 3600 * 1000;
  }
  if (ev.state === 'pre') return at - now > FIXTURE_DAYS * 86400000;
  return false;                                    // never hide a live match
}

/** Both sides still to be decided: a bracket slot, not a match. */
const unplayable = ev => {
  const teams = (ev && ev.teams) || [];
  if (!teams.length) return true;
  const named = teams.filter(t => String((t || {}).name || '').trim()
    && !/^(tba|tbc|tbd)$/i.test(String(t.name).trim()));
  return named.length < 2;
};

const worthShowing = (ev, now = Date.now()) => !tooOld(ev, now) && !unplayable(ev);

/* ------------------------------------------------------------ HTTP helper */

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

/* ----------------------------------------------------------- scoreboard */

/** "Arsenal v AFC Bournemouth", home side first where there is one. */
function fixtureOf(teams) {
  if (!teams || teams.length < 2) return '';
  const home = teams.find(t => t.home) || teams[0];
  const away = teams.find(t => t !== home) || teams[1];
  return `${home.name} v ${away.name}`;
}

/**
 * Where the match is being played, as one line: "The MKM Stadium · Hull,
 * England".
 *
 * ESPN often writes the town into the ground's own name ("Namibia Cricket
 * Ground, Windhoek"), so a city or a region the name has already given is not
 * repeated. The country always stays: it is the part that says where in the
 * world this is, and a ground called after its country still reads correctly
 * with it.
 */
/**
 * Just the town, for the list.
 *
 * The full venue is three facts -- "Emirates Stadium, London, England" -- and
 * on a list of twenty matches that is twenty lines of mostly England. The
 * match sheet still says all of it; a row says where in the world this is
 * and no more. Falls back to the state and then the country, because some
 * grounds have no city on record and "somewhere in Australia" beats nothing.
 */
function cityOf(comp) {
  const a = (comp.venue || {}).address || {};
  return String(a.city || a.state || a.country || '').trim();
}

function venueOf(comp) {
  const v = comp.venue || {};
  const ground = String(v.fullName || v.shortName || '').trim();
  const a = v.address || {};
  const clean = x => String(x || '').trim();
  const said = ground.toLowerCase();
  const country = clean(a.country);
  const place = [clean(a.city), clean(a.state)]
    .filter(Boolean)
    .filter(x => !said.includes(x.toLowerCase()))
    .concat(country && country.toLowerCase() !== clean(a.city).toLowerCase() ? [country] : [])
    .filter((x, i, all) => all.indexOf(x) === i);
  return [ground, place.join(', ')].filter(Boolean).join(' · ');
}

/**
 * Six hex digits, lower case, or ''.
 *
 * ESPN writes a colour as bare hex, sometimes with a hash, sometimes in
 * capitals, sometimes as the empty string, and once in a while as something
 * that is not a colour at all. Anything that is not six hex digits is
 * dropped here rather than being sent to a phone to puzzle over.
 */
function hex6(v) {
  const s = String(v == null ? '' : v).trim().replace(/^#/, '').toLowerCase();
  return /^[0-9a-f]{6}$/.test(s) ? s : '';
}

const batted = l => l.isBatting === true || Number(l.runs) > 0;
function normalizeEvent(leagueId, ev) {
  const sport = sportOf(leagueId);
  const comp = (ev.competitions || [])[0] || {};
  const st = comp.status || ev.status || {};
  const type = st.type || {};

  const live = (type.state || 'pre') === 'in';

  const teams = (comp.competitors || []).map(c => {
    const t = c.team || {};
    const lines = Array.isArray(c.linescores) ? c.linescores : [];
    const cur = lines.find(l => l.isCurrent) || lines[lines.length - 1] || null;
    return {
      id: String(t.id || c.id || ''),
      abbr: t.abbreviation || t.shortDisplayName || t.displayName || '?',
      // "Strikers" where the full name is "Adelaide Strikers" and the
      // abbreviation is "ADS": what a title falls back to before initials.
      short: t.shortDisplayName || t.abbreviation || t.displayName || '?',
      name: t.displayName || t.name || '?',
      // The scoreboard says logo, a match summary says logos[]. Both are fed
      // through here, because a match that has left the board is rebuilt from
      // its summary.
      logo: t.logo || (((t.logos || [])[0] || {}).href) || '',
      // The club's own colours, as six hex digits with no hash. Both, because
      // neither is dependable on its own: Newcastle's primary is 000000 and
      // Leeds' is ffffff, so whichever one the phone can actually see
      // against the theme it is in gets used, and the app decides that.
      colour: hex6(t.color),
      colour2: hex6(t.alternateColor),
      home: c.homeAway === 'home',
      score: c.score === undefined || c.score === null ? '' : String(c.score).trim(),
      wickets: cur && cur.isBatting ? Number(cur.wickets || 0) : null,
      // ESPN leaves isBatting set on whichever innings came last, so a
      // finished match reported a side as still at the crease and the board
      // drew it a live green dot beside the team that had lost.
      batting: live && !!(cur && cur.isBatting),
      // How long the innings took, which the score of the side that batted
      // first never says. Only where there was one innings to say it of.
      ...(sport === 'cricket' && lines.filter(batted).length === 1 ? { overs: detail.oversSaid(lines.find(batted).overs) } : {}),
    };
  });

  const said = sport === 'cricket' ? cricketSaid(plain(st.summary), teams, type.state) : plain(st.summary);

  return {
    id: String(ev.id),
    league: leagueId,
    leagueLabel: labelFor(leagueId),
    sport,
    title: comp.description || comp.shortDescription || '',
    name: ev.shortName || ev.name || teams.map(t => t.abbr).join(' v '),
    // ESPN's own shortName is "BOU @ ARS". Notifications say the whole thing
    // instead: a phone on a lock screen is the one place where there is no
    // crest, no league and no second line to work the abbreviation out from.
    fixture: fixtureOf(teams),
    date: ev.date || comp.date || null,
    state: type.state || 'pre',
    desc: plain(type.description),
    detail: plain(type.shortDetail || type.detail || type.description),
    clock: st.displayClock && st.displayClock !== "0'" ? st.displayClock : '',
    period: Number(st.period || 0),
    summary: said,
    venue: venueOf(comp),
    city: cityOf(comp),
    teams,
  };
}

/* ---------------------------------------------------- two ways in -------
 *
 * Everything this app knows about a match comes from one undocumented ESPN
 * endpoint. Undocumented means nobody owes us the shape it answers in, and
 * the dangerous failure is not the one where it stops answering -- that is
 * loud, and the app already says so. It is the one where it answers 200 with
 * JSON we no longer understand, because an empty board and a board with no
 * matches on it look exactly alike.
 *
 * So: a second door, and a way to tell the two apart.
 *
 * The mirror is ESPN's own CDN, on a different host, with no key. Compared
 * against the primary over twenty football competitions it was identical,
 * match for match. For cricket each match it carries is right but it often
 * carries only some of them, and has been seen to leave out one in play, so
 * a cricket answer from it is topped up from the last full one.
 *
 * If ESPN reshapes both at once this buys nothing; one host being down or one
 * path being retired is the likelier day.
 */
const ESPN_MIRROR = 'https://cdn.espn.com/core';

/** The mirror wants the sport and the competition as separate arguments. */
function mirrorUrl(leagueId, base = ESPN_MIRROR) {
  const cut = leagueId.indexOf('/');
  if (cut < 1) return null;
  return `${base}/${leagueId.slice(0, cut)}/scoreboard` +
    `?xhr=1&league=${encodeURIComponent(leagueId.slice(cut + 1))}`;
}

/**
 * What a scoreboard gave us, and whether we understood it.
 *
 * `events` missing altogether, or present with matches in it that none of
 * our parsing can make sense of, means the shape moved under us. An `events`
 * array that is simply empty does not: most competitions have no match on
 * most days, and treating a quiet Tuesday as a failure would cry wolf every
 * week until nobody believed it.
 */
/** A competition's badge, and the one drawn for a dark page where there is one. */
function logosOf(league) {
  const all = ((league || {}).logos || []).filter(l => l && l.href);
  const dark = all.find(l => (l.rel || []).includes('dark'));
  return all.length ? { logo: all[0].href, dark: (dark || all[0]).href } : null;
}
function readScoreboard(leagueId, body) {
  if (!body || !Array.isArray(body.events)) return { ok: false, why: 'no events array' };
  const raw = body.events;
  const named = raw.filter(ev => ev && ev.id);
  const events = named.map(ev => normalizeEvent(leagueId, ev)).filter(ev => ev.teams.length >= 2);
  if (named.length && !events.length) {
    return { ok: false, why: `${named.length} matches, none parsed` };
  }
  return { ok: true, events, label: ((body.leagues || [])[0] || {}).name,
    logo: logosOf((body.leagues || [])[0]) };
}

/* The two bases are arguments so a test can stand a fake ESPN in front of
   this and shut either door on purpose. Nothing else passes them. */
async function fetchLeague(leagueId, apiBase = ESPN, mirrorBase = ESPN_MIRROR) {
  const trouble = [];
  const attempt = async (door, url, pick) => {
    try {
      const json = await getJson(url);
      const got = readScoreboard(leagueId, pick(json));
      if (got.ok) return got;
      trouble.push(`${door}: ${got.why}`);
    } catch (e) { trouble.push(`${door}: ${e.message}`); }
    return null;
  };

  const first = await attempt('primary', `${apiBase}/${leagueId}/scoreboard`, j => j);
  if (first) {
    diag.clear('feed', leagueId);
    lastFull.set(leagueId, { at: Date.now(), events: first.events });
    return finish(leagueId, first);
  }

  const url = mirrorUrl(leagueId, mirrorBase);
  const second = url && await attempt('mirror', url, j => ((j || {}).content || {}).sbData);
  if (second) {
    // Worth recording even though the app is fine: it is the warning that
    // comes before both doors shut.
    feedTrouble(leagueId, trouble.join('; '), 'mirror answered');
    if (sportOf(leagueId) === 'cricket') {
      const have = new Set(second.events.map(ev => ev.id));
      second.events.push(...recentFull(leagueId).filter(ev => !have.has(ev.id)));
    } else {
      lastFull.set(leagueId, { at: Date.now(), events: second.events });
    }
    return finish(leagueId, second);
  }

  feedTrouble(leagueId, trouble.join('; '), 'both doors shut');
  throw new Error(trouble.join('; '));
}

const leagueLogos = new Map();
function finish(leagueId, got) {
  if (got.logo) leagueLogos.set(leagueId, got.logo);
  // A scoreboard names itself. Without this, a discovered series shows as its
  // raw id ("cricket/21320") until some other call happens to sweep discovery.
  if (got.label && !LEAGUE_BY_ID.has(leagueId)) rememberLabel(leagueId, got.label);
  return got.events;
}

/** One league's scoreboard is misbehaving. Same fault twice is one entry. */
function feedTrouble(leagueId, why, outcome) {
  diag.note('feed', leagueId, why || 'unreadable', outcome);
}

/**
 * A cache that forgets: `max` entries, and the one untouched longest goes.
 *
 * For anything big that is keyed by what somebody happened to open. A plain
 * Map never lets go, and one cricket match is five or six megabytes of balls.
 */
function keepFew(max) {
  const kept = new Map();
  return {
    get(key) {
      const hit = kept.get(key);
      if (hit) { kept.delete(key); kept.set(key, hit); }
      return hit;
    },
    set(key, value) {
      kept.delete(key);
      kept.set(key, value);
      while (kept.size > max) kept.delete(kept.keys().next().value);
    },
    get size() { return kept.size; },
  };
}

const liveCache = new Map();

/* How long a board that can no longer be refreshed is still worth showing.
   A score from twenty minutes ago is a score; one from this morning is a lie
   with a timestamp. */
const STALE_GRACE_MS = 20 * 60 * 1000;

/* The last complete answer for each competition, stamped when ESPN gave it.
   Apart from liveCache on purpose: that one is re-stamped by whoever reads
   it, and an old board must never be able to renew its own age. */
const lastFull = new Map();
/** Competitions whose old board is being shown because no new one can be had. */
const staleBoards = new Set();

function recentFull(leagueId) {
  const good = lastFull.get(leagueId);
  return good && Date.now() - good.at < STALE_GRACE_MS ? good.events : [];
}

/**
 * One competition's matches, cached for up to `maxAgeMs`.
 *
 * With both doors shut a screen gets the last board that was understood,
 * because an empty one looks exactly like a day with no matches. An age of
 * zero is the poller, and it gets the error instead: the poller decides
 * whether the feed is working, and handing it an old board would have it
 * report a dead feed as a healthy one for ever.
 */
async function leagueEvents(leagueId, maxAgeMs = 20000) {
  const hit = liveCache.get(leagueId);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.events;
  try {
    const events = await fetchLeague(leagueId);
    liveCache.set(leagueId, { at: Date.now(), events });
    staleBoards.delete(leagueId);
    return events;
  } catch (e) {
    const old = maxAgeMs > 0 ? recentFull(leagueId) : [];
    if (!old.length) { staleBoards.delete(leagueId); throw e; }
    staleBoards.add(leagueId);
    return old;
  }
}

/* -------------------------------------------------------------- wording */

/**
 * The score in one line. Short by default, which is what a board row wants —
 * the row prints both teams in full underneath it anyway. Notifications ask for
 * `full`, because a lock screen shows the line and nothing else.
 */
function scoreline(ev, { full = false, short = false } = {}) {
  const t = ev.teams;
  if (t.length < 2) return (full && ev.fixture) || ev.name;
  const who = x => (short ? (x.short || x.abbr) : full ? x.name : x.abbr);
  if (ev.sport === 'cricket') {
    // Before a ball is bowled there is no score to show, just the fixture.
    if (t.every(x => !x.score)) return t.map(who).join(' v ');
    return t.map(x => `${who(x)} ${x.score || 'yet to bat'}`.trim()).join(full || short ? ' · ' : '  |  ');
  }
  const home = t.find(x => x.home) || t[0];
  const away = t.find(x => !x.home) || t[1];
  // Nobody has scored, so "0–0" reads as a goalless draw rather than as a
  // match still to be played.
  if (ev.state === 'pre') return `${who(home)} v ${who(away)}`;
  // An en dash. A score is a span between two numbers, not a hyphenated word,
  // and the difference is visible at a glance on a lock screen.
  return `${who(home)} ${home.score || 0}–${away.score || 0} ${who(away)}`;
}
const fullLine = ev => scoreline(ev, { full: true });
const named = ev => ev.fixture || ev.name;

/* ------------------------------------------------- how it reads ------- */

/**
 * ESPN writes a minute as "27'" or "90'+3'". A match report writes it with one
 * prime, at the end.
 */
const minute = clock => {
  const t = String(clock || '').trim().replace(/'/g, '');
  return t ? t + '′' : '';
};

const DOT = ' · ';
const joinDot = (...parts) => parts.filter(Boolean).join(DOT);

/** "Bukayo Saka (Arsenal)" — who did it, and for whom. */
const nameAndTeam = (player, team) =>
  player ? (team ? `${player} (${team})` : player) : (team || '');

/* No emoji, anywhere.
 *
 * A row of them down the lock screen is the look of an app shouting, and the
 * crest beside the alert already says which sport and which club -- it is a
 * picture of the thing itself rather than a cartoon of the category. Dropping
 * the emoji also hands its width back to the title, which is where the names
 * were being abbreviated. What is left is a scoreline and a sentence.
 */

/* ----------------------------------------------- one line, not two ----

   A notification body wraps, and a wrapped line is what turns a tidy alert
   into a paragraph with one orphaned word on the second row. Counting
   characters does not predict the wrap: "WW" is as wide as six "i"s. So
   measure, roughly, in ems.

   The widths below were measured in a browser, rounded to a tenth of an em;
   they are a stand-in for SF Pro, close enough to call the wrap but not the
   font iOS actually draws, which is why the budget keeps a little room. The
   budget itself is from a real lock screen: the text column is about 273pt
   and the body is set at 15pt, so eighteen ems is a line. */
const CHAR_EM = new Map();
for (const [em, chars] of [
  [0.2, 'ijl\u2032'],
  [0.3, " !',.:;I`t|\u00b7"],
  [0.4, '1()/[]fr{}\\'],
  [0.5, '"*-?^_ksx\u2013'],
  [0.7, '+<=>ABCDGHKUVXY~\u00d7'],
  [0.8, 'NOQw'],
  [0.9, 'Mm\u2026'],
  [1.0, '%@W'],
]) for (const ch of chars) CHAR_EM.set(ch, em);
const EM = 0.6;                            // digits and most lowercase
const WIDE = 1.3;                          // an emoji, which is square
// What one row holds. An iPhone 15 fitted 19.3 ems of the alert in the report
// that prompted all this and broke before the next word, so the row is a
// little wider than this; the rest is margin for the font being a stand-in.
const LINE = 19;
// A title is bold, so the same row holds a little less of it. iOS never wraps
// one: it cuts it, which on a result would lose the side that won.
const TITLE = 18;

const width = s => [...String(s || '')].reduce(
  (w, ch) => w + (CHAR_EM.get(ch) ?? (ch.codePointAt(0) > 0x2fff ? WIDE : EM)), 0);
const oneLine = s => width(s) <= LINE;

/** Last resort, when no shorter wording was offered: cut at a word boundary. */
function fit(text) {
  const s = String(text || '').trim();
  if (oneLine(s)) return s;
  let cut = s;
  while (cut && !oneLine(cut + '\u2026')) cut = cut.slice(0, -1);
  const space = cut.lastIndexOf(' ');
  if (space > 0 && width(cut.slice(space)) < 4) cut = cut.slice(0, space);
  return cut.replace(/[\s\u00b7,]+$/, '') + '\u2026';
}

/**
 * One alert as one line. An alert may offer shorter wordings of itself, in
 * order; the first that fits wins, because scorecard shorthand says more than
 * an ellipsis does — "P Rathnayake 8 (7)" names a batter, "Pavan Rathnay…"
 * names nobody.
 */
/**
 * The minute, in front.
 *
 * "67\u2032 Saka, assist D Rice" is how a person says it and how a scoreboard
 * writes it: when, then what. The feed appends the minute to the player
 * instead, which reads like a footnote and buries the one number that says
 * how much of the match is left. Moving it is the last thing done to a line,
 * after the wording has been chosen, so it cannot change what fits.
 */
const MINUTE_LAST = /^(.*?)[\s,]+(\d{1,3}(?:\+\d{1,2})?\u2032)(.*)$/;
function minuteFirst(line) {
  const at = MINUTE_LAST.exec(String(line || ''));
  if (!at) return line;
  const rest = (at[1] + at[3]).replace(/\s+([,.])/g, '$1').trim();
  return rest ? at[2] + ' ' + rest : at[2];
}

function alertLine(a) {
  const tries = [a.who, ...(a.whoAlts || [])].filter(Boolean);
  // The label can give way too, but only after the wording has: "Wicket" is
  // the point of a wicket alert, and the name is what makes it worth reading.
  const labels = [a.what, ...(a.whatAlts || [])];
  if (!tries.length) return fit(a.what || '');
  for (const what of labels) {
    for (const who of tries) {
      const line = joinDot(what, who);
      if (oneLine(line)) return line;
    }
  }
  return fit(joinDot(labels[labels.length - 1], tries[tries.length - 1]));
}

/**
 * Feed prose, as prose.
 *
 * ESPN serves its text HTML-escaped -- "Mizoram won by an inns &amp;amp; 29
 * runs" -- and both the app and a notification render text, not markup, so
 * the escape shows up as itself. The news side has always undone this; the
 * scores side used to carry it straight through to the screen.
 */
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const plain = s => String(s == null ? '' : s)
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&([a-z]+|#39);/gi, (whole, name) => {
    const hit = ENTITY[String(name).toLowerCase()];
    return hit === undefined ? whole : hit;
  })
  .replace(/\s+/g, ' ')
  .trim();

const words = s => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
// A season tells you nothing during a live match, and it is what pushes the
// line over: "Sri Lanka tour of India 2026/27".
const SEASON = /\b(19|20)\d{2}\s*(?:[/-]\s*\d{2,4})?\b/g;
// Words that carry no competition of their own once the sides are known.
const FILLER = new Set(['tour', 'tours', 'series', 'of', 'in', 'at', 'the', 'v', 'vs', 'and']);

/**
 * The competition, unless the fixture has already said it.
 *
 * Cricket names a tour after the two sides playing it, so "India v Sri Lanka ·
 * Sri Lanka tour of India 2026/27" is the same fact twice and takes two rows
 * to say it. Where every word of the competition is either a side's name or
 * joining language, the competition is dropped. A name of its own —
 * Border-Gavaskar Trophy, Premier League — has words the fixture does not,
 * and stays.
 */
function competition(ev) {
  const label = String(ev.leagueLabel || '').replace(SEASON, ' ').replace(/\s+/g, ' ').trim();
  // Not learned yet, it is still ESPN's own number for it.
  if (!label || /^(soccer|cricket)\//.test(label)) return '';
  const said = new Set(words(named(ev)));
  return words(label).some(w => !said.has(w) && !FILLER.has(w)) ? label : '';
}

// A cricket score arrives as "205/8 (20 ov, target 224)". The overs and the
// target are the first thing a title can do without.
const noAside = s => String(s || '').replace(/\s*\([^)]*\)/g, '').trim();

/**
 * The same line with a side's name cut to the one it is known by: the longer
 * name first, and the second only if that was not enough, so "Manchester
 * United 2–1 Spurs" is tried before "Man United 2–1 Spurs".
 */
function shortened(ev, line) {
  const out = [];
  let now = line;
  for (const t of [...ev.teams].sort((a, b) => width(b.name) - width(a.name))) {
    if (!t.name || !t.short || !now.includes(t.name)) continue;
    now = now.split(t.name).join(t.short);
    out.push(now);
  }
  return out;
}

/**
 * The title: what happened, then the score.
 *
 * The phone writes its own line straight under the title, so the title has to
 * stand on its own: "Goal · Arsenal 2–1 Chelsea". iOS cuts a title rather than
 * wrapping it, so it is shortened here until it fits: the overs go first, then
 * the longer name, then the other. With a label on, nothing is abbreviated
 * past that; `null` says the label belongs in the body instead.
 */
function titleLine(ev, given, label = '') {
  const base = given || fullLine(ev);
  const tries = [base, noAside(base), ...shortened(ev, noAside(base))];
  // "MR 50/0" is not worth the label: the name is, and the label has a row.
  const initials = ev.sport === 'cricket' && ev.teams.filter(t => /^[A-Z]{1,4}$/.test(t.short || '') && !base.includes(t.short)).map(t => t.short + ' ');
  if (label) return tries.filter(t => !(initials || []).some(i => t.includes(i))).map(t => label + DOT + t).find(t => width(t) <= TITLE) || null;
  if (!given) tries.push(noAside(scoreline(ev, { short: true })), noAside(scoreline(ev)));
  return tries.find(t => width(t) <= TITLE) || fit(tries[tries.length - 1]);
}

/**
 * The sentence a chase is judged by, if the feed has offered one.
 *
 * ESPN files it on the match status: "Strikers require 9 runs", "India need 24
 * runs from 18 balls". It is only true while the match is being played, and
 * only worth a row when it is about what is still needed -- the same field
 * carries "Starts at 11:00 local time" before the toss and the margin
 * afterwards, and both of those are said better elsewhere.
 */
const NEEDS = /\b(requires?|needs?)\b/i;
function requirement(ev) {
  if (!ev || ev.state !== 'in' || ev.sport !== 'cricket') return '';
  const said = plain(ev.summary);
  return NEEDS.test(said) ? fit(said) : '';
}

const { surname } = detail;

/** "Saka 9′, 71′ · Palmer 33′": home side first, and only if it adds up. */
function scorersOf(ev, keyEvents) {
  const goals = keyEvents.filter(k => detail.classifyFootball(k.typeText) === 'goal' && !/shootout/i.test(k.typeText));
  const sides = [...ev.teams].sort((a, b) => (b.home ? 1 : 0) - (a.home ? 1 : 0));
  const by = sides.map(t => goals.filter(k => k.teamId === String(t.id)));
  if (!goals.length || by.some((g, i) => g.length !== Number(sides[i].score || 0))) return '';
  const say = when => by.filter(g => g.length).map(g => {
    const who = new Map();
    for (const k of g) { const n = surname(k.players[0]) || 'Goal'; who.set(n, [...(who.get(n) || []), minute(k.clock)]); }
    return [...who].map(([n, at]) => (when ? `${n} ${at.join(', ')}` : n + (at.length > 1 ? ' ' + at.length : ''))).join(', ');
  }).join(DOT);
  return [say(true), say(false)].find(oneLine) || '';
}

/**
 * Where a cricket innings stands: the runs, the overs they took, and what is
 * left to get from how many balls. The ball that made the alert says it best.
 * Without one it is read off the board, and only when the board agrees with
 * the title: one is often a few balls ahead of the other, and then the overs
 * belong to neither.
 */
const ON_BOARD = /^(?:\d+(?:\/\d+)?d? & )?(\d+)((?:\/\d+)?)d?\s*\((\d+(?:\.\d)?)(?:\/(\d+))? ov(?:, target (\d+))?/;
function boardStanding(ev, line = '') {
  const t = (line && ev.teams.find(x => line.startsWith(x.name + ' '))) || (!line && (ev.teams.find(x => x.batting) || ev.teams.find(x => /target/.test(x.score || ''))));
  const m = t && ON_BOARD.exec(t.score || '');
  if (!m || (line && noAside(line) !== `${t.name} ${noAside(t.score)}`)) return null;
  const of = Number(m[4]) || 0, target = Number(m[5]) || 0;
  return { team: t, score: m[1] + m[2], overs: detail.oversSaid(m[3]), of, target, need: target ? Math.max(0, target - Number(m[1])) : 0,
    balls: target && of ? Math.max(0, of * 6 - ballsIn(m[3])) : 0, lead: 0, trail: 0 };
}
const ballsIn = overs => { const [o, b = 0] = String(overs).split('.').map(Number); return o * 6 + b; };
const balls = n => `${n} ball${n === 1 ? '' : 's'}`;
/** The same, as rows: "142/4 in 16.2 of 20 overs", "38 needed from 22 balls". */
function standingRows(ev, top) {
  if (ev.sport !== 'cricket' || ev.state !== 'in' || ['soon', 'toss', 'start', 'final'].includes(top.kind)) return [];
  const at = top.at || boardStanding(ev, top.line);
  const asked = requirement(ev);
  if (!at || !at.overs) return asked ? [[asked]] : [];
  // With both sides in the title, or neither, the runs have to say whose.
  const whose = top.line || !at.team ? [''] : [at.team.name + ' ', (at.team.short || at.team.abbr) + ' '];
  if (/\/10$/.test(at.score)) return [whose.map(w => `${w}All out for ${at.score.slice(0, -3)} in ${at.overs} overs`)];
  const rows = [whose.flatMap(w => (at.of ? [`${w}${at.score} in ${at.overs} of ${at.of} overs`] : [`${w}${at.score} in ${at.overs} over${at.overs === '1' ? '' : 's'}`]))];
  if (at.need) rows.push(at.balls ? [`${at.need} needed from ${balls(at.balls)}`] : at.of ? (asked ? [asked] : []) : [`${at.need} needed to win`]);
  else if (at.lead) rows.push([`Lead by ${at.lead} run${at.lead === 1 ? '' : 's'}`]);
  else if (at.trail) rows.push([`Trail by ${at.trail} run${at.trail === 1 ? '' : 's'}`]);
  return rows.filter(r => r.length);
}
/** One match on one row of a list. */
function brief(ev) {
  const at = ev.sport === 'cricket' && ev.state === 'in' && boardStanding(ev);
  if (!at) return scoreline(ev);
  const who = at.team.abbr + ' ' + at.score;
  return [at.need && at.balls && `${who}, need ${at.need} from ${balls(at.balls)}`, at.need && at.balls && `${who}, need ${at.need} from ${at.balls}`, `${who} in ${at.overs} overs`]
    .filter(Boolean).find(oneLine) || who;
}

/** Every side's innings, a row each with the overs, or on one row where nobody says them. */
function inningsRows(ev) {
  // In the order they batted: a target is only ever set for the second.
  const second = t => (/target/.test(t.score) ? 1 : 0);
  const sides = ev.teams.filter(t => t.score).sort((a, b) => second(a) - second(b));
  const took = t => (/\((\d+(?:\.\d)?)(?:\/\d+)? ov/.exec(t.score) || [])[1] || t.overs || '';
  const all = sides.map(t => `${t.name} ${noAside(t.score)}`).join(DOT);
  if (oneLine(all) && !sides.some(took)) return [[all]];
  return sides.map(t => [took(t) && `${t.name} ${noAside(t.score)} in ${took(t)} overs`, took(t) && `${t.name} ${noAside(t.score)} (${took(t)} ov)`,
    `${t.name} ${noAside(t.score)}`, `${t.short || t.abbr} ${noAside(t.score)}`]);
}

/** The row at the foot: who they are playing, how far in, and which competition. */
function footer(ev, top, title) {
  const comp = competition(ev);
  if (top.kind === 'soon') {
    return [comp && joinDot(comp, ev.city), comp, ev.city && 'Played in ' + ev.city, String(ev.leagueLabel || '').replace(SEASON, ' ').replace(/^(soccer|cricket)\/.*/, '').trim()].filter(Boolean);
  }
  const batting = ev.sport === 'cricket' && top.line && ev.teams.find(t => top.line.startsWith(t.name + ' '));
  const other = batting && ev.teams.find(t => t !== batting);
  if (!other || title.includes(other.name)) return [comp].filter(Boolean);
  const v = 'v ' + other.name;
  return [joinDot(v, comp), v];
}

const ONCE = new Set(['start', 'final', 'soon']);
const ROWS = 4;                            // what a lock screen shows unopened

/**
 * Turn the moments of one poll cycle into one notification.
 *
 * Every alert has the same shape, so the eye learns where to look:
 *
 *   What happened · the score
 *   who did it
 *   the one detail worth having
 *   who they are playing, or the competition
 *
 * Each fact is said once and every row fits on a row. A cricket result is the
 * exception: "India won by 6 wickets" is the news, so it is the title.
 */
function compose(ev, ranked) {
  const top = ranked[0] || {};
  const label = top.label || top.what || '';
  const pick = alts => alts.filter(Boolean).find(oneLine) || fit(alts.filter(Boolean).pop() || '');
  let own = top.rows || (top.who ? [[top.who, ...(top.whoAlts || [])]] : []);
  // A chase has just begun, and this is what it is a chase of.
  if (top.kind === 'innings' && top.at && top.at.target) own = [[top.at.of && `Target ${top.at.target} from ${top.at.of} overs`, `Target ${top.at.target}`].filter(Boolean), ...own];
  let title = null;
  if (top.kind === 'final' && ev.sport === 'cricket' && top.who) {
    const plainly = noAside(top.who), { name, team } = winnerOf(plainly, ev.teams);
    const spelt = (team ? plainly.replace(name, team.name) : plainly)
      .replace(/\bwkt(s?)\b/gi, (_, s) => 'wicket' + s).replace(/\binns\b/gi, 'innings');
    title = [spelt, shortResult(spelt), plainly, shortResult(plainly), ...shortened(ev, shortResult(spelt))].find(t => width(t) <= TITLE) || null;
    // A result too long for a title goes under the score instead, which is
    // then already in the title and need not be listed.
    if (title) own = inningsRows(ev); else title = titleLine(ev);
  } else {
    // The score has said who won. Only how, when the score cannot.
    if (top.kind === 'final') own = own.filter(([w]) => /pen|aggregate|extra time|walkover|award/i.test(w));
    title = label && titleLine(ev, top.kind === 'start' ? named(ev) : top.line, label);
    if (!title) {
      title = titleLine(ev, top.line);
      if (label) own = own.length ? [own[0].map(w => joinDot(label, w)), ...own.slice(1)] : [[label]];
    }
  }
  const lines = own.map(pick).map(minuteFirst);
  lines.push(...(top.more || []).map(l => pick([l, ...shortened(ev, l)])));
  // Who starts, who scored, where the series stands. A result has more to say
  // than whatever else landed in the same few seconds.
  const extra = (top.extra || []).filter(oneLine);
  if (extra.length) lines.push(...extra);
  else {
    lines.push(...ranked.slice(1, 3)
      .filter(a => !(ONCE.has(a.kind) && ONCE.has(top.kind)))
      .map(a => minuteFirst(alertLine(a))));
  }
  const body = [...new Set(lines.filter(Boolean))];
  // What the chase needs, in the feed's own words -- "Strikers require 9 runs".
  // It is the one sentence that says where a limited-overs match stands, and
  // no score can say it: 150/4 is a rout or a thriller depending on the target.
  // So the runs, the overs and what is left keep their rows, whatever else
  // happened, and the foot has whatever row is over.
  const stands = standingRows(ev, top).map(pick).filter(l => !body.includes(l));
  const keep = [...body.slice(0, ROWS - stands.length), ...stands];
  const foot = footer(ev, top, title).filter(l => !stands.length || /^v /.test(l));
  if (foot.length && keep.length < ROWS) keep.push(pick(foot));
  return { title, body: keep.join('\n') };
}

/* How a scorecard writes a margin. A result is one sentence from the feed, so
   there are no names in it to shorten — only the words cricket already
   abbreviates. */
const SHORTER = [
  [/\bwickets\b/gi, 'wkts'], [/\bwicket\b/gi, 'wkt'],
  [/\ban innings and\b/gi, 'an inns &'], [/\bovers\b/gi, 'ov'],
];
const shortResult = s => SHORTER.reduce((t, [re, to]) => t.replace(re, to), String(s || ''));

const BREAK_RE = /half|break|innings|interval|delay|suspend|rain|postpon|extra time|shootout/i;
const isBreak = d => !!d && !/^in progress$/i.test(d) && BREAK_RE.test(d);

/**
 * How long before the first ball the reminder goes out.
 *
 * Fifteen minutes is long enough to put the kettle on and short enough that
 * the fixture is still the next thing happening rather than something later
 * today. The floor stops a match whose start ESPN has quietly let slip from
 * reminding anyone about a kick-off that has already been and gone.
 */
const SOON_MS = 15 * 60 * 1000;
const SOON_FLOOR_MS = -2 * 60 * 1000;

function startsSoon(ev, now = Date.now()) {
  if (ev.state !== 'pre') return false;
  const at = Date.parse(ev.date || ev.at || '');
  if (!Number.isFinite(at)) return false;
  const away = at - now;
  return away <= SOON_MS && away > SOON_FLOOR_MS;
}

/** "Sixers won toss & batted", as "Sydney Sixers won and bat first". */
function tossOf(ev) {
  if (ev.sport !== 'cricket' || ev.state === 'post') return '';
  const [, who, did] = /^(.+?) won (?:the )?toss (?:&|and) (bat|field|bowl)/i.exec(plain(ev.summary)) || [];
  if (!who) return '';
  return `${(sideNamed(who, ev.teams) || { name: who }).name} won and ${/bat/i.test(did) ? 'bat' : 'bowl'} first`;
}

/**
 * A chase that could go either way with a few overs left, read off the score:
 * "151/6 (18.3/20 ov, target 169)". Four overs out, and between a run every
 * other ball and two and a half a ball: under that it is won, over it lost.
 */
function tightFinish(ev) {
  if (ev.sport !== 'cricket' || ev.state !== 'in') return '';
  for (const t of ev.teams) {
    const m = /^(\d+)(?:\/(\d+))?\s*\((\d+)(?:\.(\d))?\/(\d+) ov, target (\d+)/.exec(String(t.score || ''));
    if (!m || Number(m[2]) >= 10) continue;
    const need = Number(m[6]) - Number(m[1]), balls = Number(m[5]) * 6 - Number(m[3]) * 6 - Number(m[4] || 0);
    if (balls > 0 && balls <= 24 && need > 0 && need >= balls * 0.5 && need <= balls * 2.5) {
      return `${need} needed from ${balls} ball${balls === 1 ? '' : 's'}`;
    }
  }
  return '';
}

function snapshotOf(ev, prev) {
  const snap = {
    state: ev.state,
    desc: ev.desc,
    period: ev.period,
    scores: ev.teams.map(t => t.score),
    wickets: ev.teams.map(t => t.wickets),
    // Sticky: a fixture sits inside the window for several poll cycles, and
    // the reminder is worth exactly one of them.
    soon: !!((prev && prev.soon) || startsSoon(ev)),
    toss: !!((prev && prev.toss) || tossOf(ev)),
    close: !!((prev && prev.close) || tightFinish(ev)),
    lineups: (prev && prev.lineups) || '',
  };
  return snap;
}

/** Which side's score went up. Not the scorer: the detail feed gives that. */
function whoScored(prev, ev) {
  for (let i = 0; i < ev.teams.length; i++) {
    const before = Number(prev.scores[i]);
    const after = Number(ev.teams[i].score);
    if (Number.isFinite(before) && Number.isFinite(after) && after > before) return ev.teams[i];
  }
  return null;
}

/** Which side just lost a wicket: the one batting, for crest purposes. */
function whoLostAWicket(prev, ev) {
  for (let i = 0; i < ev.teams.length; i++) {
    const before = prev.wickets ? prev.wickets[i] : null;
    const after = ev.teams[i].wickets;
    if (after !== null && before !== null && before !== undefined && after > before) return ev.teams[i];
  }
  return null;
}

function diffEvent(prev, ev, enriched) {
  const out = [];

  if (!prev.soon && startsSoon(ev)) {
    const mins = Math.max(1, Math.round((Date.parse(ev.date || ev.at) - Date.now()) / 60000));
    out.push({
      kind: 'soon',
      what: `${ev.sport === 'cricket' ? 'Play starts' : 'Kick-off'} in ${mins} min`,
      label: `In ${mins} min`,
      // There is no score to put in the title yet, only the fixture.
      line: named(ev),
    });
  }

  // Told only when the last look had not seen it. A match first met half way
  // through has had its toss, and a record from before this existed cannot say.
  if (prev.toss === false && tossOf(ev)) out.push({ kind: 'toss', what: 'Toss', who: tossOf(ev), line: named(ev) });
  if (prev.close === false && tightFinish(ev)) {
    const chasing = ev.teams.find(t => /target/.test(t.score || ''));
    out.push({ kind: 'close', what: 'Tight finish', who: tightFinish(ev), crest: detail.crestOf(chasing),
      line: `${chasing.name} ${noAside(chasing.score)}` });
  }

  if (prev.state === 'pre' && ev.state === 'in') {
    out.push({ kind: 'start', what: ev.sport === 'cricket' ? 'Under way' : 'Kick-off' });
  }

  if (!enriched && prev.state === 'in' && ev.state === 'in') {
    if (ev.sport === 'football' && ev.teams.map(t => t.score).join('|') !== prev.scores.join('|')) {
      const side = whoScored(prev, ev);
      out.push({
        kind: 'goal',
        what: 'Goal',
        who: `${side ? side.name : ''} ${minute(ev.clock)}`.trim(),
        crest: detail.crestOf(side),
      });
    }
    if (ev.sport === 'cricket') {
      const batting = whoLostAWicket(prev, ev);
      if (batting) {
        out.push({
          kind: 'wicket',
          what: 'Wicket',
          line: batting.score ? `${batting.name} ${noAside(batting.score)}` : '',
          crest: detail.crestOf(batting),
        });
      }
      else if (ev.period !== prev.period && ev.period > 0) out.push({ kind: 'innings', what: `Innings ${ev.period}` });
    }
    const flagged = out.some(a => a.kind === 'innings' || a.kind === 'break');
    if (!flagged && ev.desc !== prev.desc && isBreak(ev.desc)) {
      out.push({ kind: ev.sport === 'cricket' ? 'innings' : 'break', what: ev.desc });
    }
  }

  if (prev.state !== 'post' && ev.state === 'post') {
    const result = ev.summary || ev.detail || '';
    out.push({
      kind: 'final',
      what: ev.sport === 'cricket' ? 'Match over' : 'Full time',
      who: result,
      whoAlts: [shortResult(result)],
      // The flag in the title has already said the match is over.
      whatAlts: ev.sport === 'cricket' ? ['Result'] : [],
    });
  }

  return out;
}

/* ----------------------------------------------------------- team lists */

const teamCache = new Map();

async function leagueTeams(leagueId) {
  const hit = teamCache.get(leagueId);
  if (hit && Date.now() - hit.at < 12 * 60 * 60 * 1000) return hit.teams;

  let teams = [];
  try {
    const json = await getJson(`${ESPN}/${leagueId}/teams`);
    const list = (((json.sports || [])[0] || {}).leagues || [])[0] || {};
    teams = (list.teams || []).map(w => w.team || w)
      // /teams spells the crest logos[], the same way a match summary does.
      .map(t => ({
        id: String(t.id),
        abbr: t.abbreviation || t.shortDisplayName || '',
        name: t.displayName || t.name,
        short: t.shortDisplayName || '',
        logo: t.logo || (((t.logos || [])[0] || {}).href) || '',
        colour: hex6(t.color),
        colour2: hex6(t.alternateColor),
      }));
  } catch { teams = []; }

  if (!teams.length) {
    // Cricket has no /teams endpoint — use whoever is on the current scoreboard.
    try {
      const events = await leagueEvents(leagueId, 60 * 60 * 1000);
      const seen = new Map();
      events.forEach(e => e.teams.forEach(t => { if (t.id && !seen.has(t.id)) seen.set(t.id, { id: t.id, abbr: t.abbr, name: t.name, logo: t.logo }); }));
      teams = [...seen.values()];
    } catch { /* leave empty */ }
  }

  teams.sort((a, b) => a.name.localeCompare(b.name));
  teamCache.set(leagueId, { at: Date.now(), teams });
  return teams;
}

/**
 * A match further off than its own league's scoreboard comes from a feed that
 * has no short names and no colours, so "Brighton & Hove Albion" had to be cut
 * off where the match beside it said "Leeds". The league's own list has both.
 * Waited for briefly: the board is not late for the sake of a colour.
 */
async function dressTeams(events, { teamsOf = leagueTeams, wait = 1200 } = {}) {
  const bare = e => e.sport === 'football' && (e.teams || []).some(t => t.id && !t.short);
  const leagues = [...new Set(events.filter(bare).map(e => e.league))].slice(0, 8);
  if (!leagues.length) return events;
  const looks = new Map();
  let timer;
  await Promise.race([new Promise(r => { timer = setTimeout(r, wait); }), Promise.all(leagues.map(l => teamsOf(l).catch(() => [])
    .then(ts => ts.forEach(t => looks.set(l + '|' + t.id, t)))))]);
  clearTimeout(timer);
  return events.map(e => (!bare(e) ? e : { ...e, teams: e.teams.map(t => {
    const look = looks.get(e.league + '|' + t.id);
    return !look ? t : { ...t, short: t.short || look.short, colour: t.colour || look.colour, colour2: t.colour2 || look.colour2 };
  }) }));
}

/* ------------------------------------------------------------- service */

function createSportsService({ store, persist, livePollSeconds = 20, idlePollSeconds = 180,
                               keenPollSeconds = 8, maxDetailPerCycle = 10,
                               // Passed in by the tests, so a check of what the
                               // server does with ESPN's answers never depends
                               // on what ESPN is serving that afternoon.
                               discovery: suppliedDiscovery = null,
                               teams: suppliedTeams = null,
                               summaryOf = detail.matchSummary,
                               seriesOf: suppliedSeries = null,
                               analysisOf: suppliedAnalysis = null,
                               ai: suppliedAi = null,
                               season: suppliedSeason = null,
                               cup: suppliedCup = null,
                               dayFeed = readDay,
                               leagueEvents: suppliedLeagueEvents = null }) {
  // Every route reads the scoreboard through this, so a test can put known
  // matches behind it and leave the network out of it.
  const eventsIn = suppliedLeagueEvents || leagueEvents;
  store.sportsSubs = store.sportsSubs || {};
  store.sportsSnap = store.sportsSnap || {};
  store.sportsDetail = store.sportsDetail || {};   // eventId -> { sport, at, state }
  store.sportsLabels = store.sportsLabels || {};  // leagueId -> what it is called
  labelStore = store.sportsLabels;
  for (const [id, name] of Object.entries(labelStore)) DISCOVERED_LABELS.set(id, name);
  // slug -> the header number a football competition used to be followed
  // under, so a follow saved before the slug fix still matches the events it
  // asked for. Per service, not per module: it is this server's own state.
  const formerLeagueId = new Map();
  const discovery = suppliedDiscovery || createDiscovery({
    store, persist,
    events: id => eventsIn(id, 60000),
    report: (sport, why) => (why ? diag.note('discovery', sport, why) : diag.clear('discovery', sport)),
  });

  const teams = suppliedTeams || createTeams({
    normalize: normalizeEvent, keepFew,
    fixtures: sport => discovery.fixtures(sport),
    labelFor,
    known: (sport, id) => ((store.sportsDirectory || {})[sport] || {})[id],
    learn: (id, name) => { if (!LEAGUE_BY_ID.has(id)) rememberLabel(id, name); },
  });
  const ai = suppliedAi || createAi({ keepFew });
  const season = suppliedSeason || createSeason({ keepFew, standings: detail.standings });
  const recaps = createRecap({ dayFeed, onBoard, keenly: keenlyFollowed, unplayable, ai, keepFew, season,
    labelFor: (id, name) => { const l = labelFor(id); return l !== id ? l : name || ''; },
    live: () => [...liveCache.values()].flatMap(c => c.events || []),
    note: why => diag.note('discovery', 'recap', why) });
  /* Gone, except for the address of its calendar. A phone whose app was deleted
     and added again comes back under the same id, and the calendar on it is
     still asking the old address. */
  function forget(userId) {
    const { calendar: at } = store.sportsSubs[userId] || {};
    if (at) {
      const all = { ...store.sportsCalendars };
      delete all[userId];
      store.sportsCalendars = Object.fromEntries([...Object.entries(all), [userId, at]].slice(-50));
    }
    delete store.sportsSubs[userId];
  }
  const cups = suppliedCup || createCup({ keepFew });
  const cricketSeries = suppliedSeries || createCricketSeries({ keepFew });
  const teamKey = s => {
    const m = /^(football|cricket):(\d{1,10})$/.exec(s);
    return m && [m[1], m[2]];
  };

  /* Silence is the failure mode nobody notices: a quiet afternoon and a
     broken server look identical from the outside. These are what tell them
     apart — when ESPN was last answered, when an alert last got through, and
     what went wrong if neither has happened lately. */
  const health = {
    lastPollOkAt: null,      // a poll that fetched at least one scoreboard
    lastPollTryAt: null,
    failedSweeps: 0,         // in a row, with nothing answering
    failingSince: null,      // when that run began
    lastSweepAt: null,
    lastPollError: null,
    lastAlertAt: null,       // a push the push service accepted
    lastSendError: null,
    sendFailures: 0,         // consecutive, across everyone
    nothingToPoll: false,    // no subscriber follows anything
    leaguesWatched: 0,       // competitions the last poll actually asked about
    followsLeagues: 0,       // competitions followed outright, before discovery
    followsTeams: 0,         // teams followed, which discovery turns into more
    discoveryError: null,    // why turning a team into competitions failed
  };

  let lastLiveCount = 0;
  // Live matches somebody follows by hand or by team — the ones a person is
  // actually watching, as opposed to everything in a competition they follow.
  let lastKeenCount = 0;
  let detailCursor = 0;                            // round-robin when many matches are live

  const activeSubs = () => Object.entries(store.sportsSubs)
    .filter(([, r]) => r && r.subscription && (r.prefs || {}).enabled !== false)
    .map(([id, r]) => [id, migratePrefs(r.prefs || {}), r]);

  function followedTeamIds(sport) {
    const set = new Set();
    for (const [, prefs] of activeSubs()) ((prefs.follow || {})[sport] || []).forEach(id => set.add(String(id)));
    return [...set];
  }

  /**
   * Move a football follow off a header id the scoreboard will not answer to.
   *
   * Following a competition from the discovered list saved ESPN's header
   * number for it ("soccer/3951"), and the scoreboard rejects that number: the
   * follow produced no matches, ever, and the chip read "soccer/3951" because
   * nothing could be fetched to learn its name from. The slug is what the
   * scoreboard takes, and the header gives both, so a saved number is looked
   * up and rewritten the first time it is seen.
   *
   * A number the header no longer lists is left alone. It belongs to a
   * competition that has finished, and quietly deleting what somebody chose to
   * follow is worse than leaving it there.
   *
   * @returns the repaired list, or null when there was nothing to repair.
   */
  async function repairFootballLeagues(leagues) {
    const saved = leagues || [];
    if (!saved.some(id => /^soccer\/\d+$/.test(id))) return null;

    let comps;
    try { comps = await discovery.competitions('soccer'); } catch { return null; }
    const slugFor = new Map();
    for (const c of comps) if (c.wasId && c.wasId !== c.id) slugFor.set(c.wasId, c.id);

    const moved = [];
    const next = saved.map(id => {
      const to = slugFor.get(id);
      if (!to) return id;
      moved.push(`${id} -> ${to}`);
      formerLeagueId.set(to, id);
      return to;
    });
    if (!moved.length) return null;
    console.log('[sports] repaired football follows:', moved.join(', '));
    return [...new Set(next)];
  }

  async function followedLeagues() {
    const set = new Set();
    for (const [, prefs] of activeSubs()) {
      (prefs.leagues || []).forEach(l => set.add(l));
      (prefs.matches || []).forEach(m => set.add(m.league));
    }
    // What the subscribers asked for, before discovery turns teams into
    // competitions. When the poller ends up with nothing, this says whether
    // nothing was asked of it or something went wrong working it out.
    health.followsLeagues = set.size;
    health.followsTeams = followedTeamIds('cricket').length + followedTeamIds('football').length;
    health.discoveryError = null;

    // Teams are followed across every competition.
    const cricketIds = followedTeamIds('cricket');
    if (cricketIds.length) {
      try {
        let learned = false;
        for (const comp of await discovery.competitions('cricket')) learned = rememberLabel(comp.id, comp.label) || learned;
        if (learned) persist();
        (await discovery.leaguesForTeams('cricket', cricketIds)).forEach(l => set.add(l));
      } catch (e) {
        health.discoveryError = 'cricket: ' + e.message;
        console.error('[sports] cricket discovery failed', e.message);
      }
    }

    // Football's header ids are display-only (the scoreboard API rejects them),
    // so find the team by scanning the league slugs that do work.
    const footballIds = followedTeamIds('football');
    if (footballIds.length) {
      try {
        const slugs = LEAGUES.filter(l => l.group === 'Football').map(l => l.id);
        (await discovery.scanLeagues(slugs, footballIds)).forEach(l => set.add(l));
      } catch (e) {
        health.discoveryError = 'football: ' + e.message;
        console.error('[sports] football scan failed', e.message);
      }
    }
    // The board writes the repair back the next time the app is opened; this
    // keeps the poller off the dead ids in the meantime.
    return (await repairFootballLeagues([...set])) || [...set];
  }

  /** Followed outright: by hand, by team, or by the competition it is in. */
  function onBoard(prefs, ev) {
    if ((prefs.matches || []).some(m => String(m.id) === String(ev.id))) return true;
    // Compared as text on both sides: a phone that stored its follows before
    // they were strings would otherwise match nothing, silently.
    const byTeam = ((prefs.follow || {})[ev.sport] || []).map(String);
    if (byTeam.length && (ev.teams || []).some(t => byTeam.includes(String(t.id)))) return true;
    const leagues = prefs.leagues || [];
    if (leagues.includes(ev.league)) return true;
    // A follow still saved under ESPN's header number for a football
    // competition, before the board has had a chance to write the slug back.
    const was = formerLeagueId.get(ev.league);
    return !!was && leagues.includes(was);
  }

  /**
   * Whether a match is allowed to interrupt you, which is a narrower question
   * than whether it belongs on your board. Following a competition puts every
   * one of its matches on the board; a team filter inside that competition
   * decides which of them are worth a buzz, and silences the rest without
   * hiding them.
   */
  function notifies(prefs, ev) {
    if (!onBoard(prefs, ev)) return false;
    // Followed by hand, or a team you follow everywhere: always worth a buzz.
    if ((prefs.matches || []).some(m => String(m.id) === String(ev.id))) return true;
    const byTeam = ((prefs.follow || {})[ev.sport] || []).map(String);
    if (byTeam.length && (ev.teams || []).some(t => byTeam.includes(String(t.id)))) return true;
    const picked = ((prefs.teams || {})[ev.league] || []).map(String);
    if (!picked.length) return true;
    const mode = (prefs.teamMode || {})[ev.league] || 'only';
    if (mode === 'all') return true;
    const hit = (ev.teams || []).some(t => picked.includes(String(t.id)));
    return mode === 'except' ? !hit : hit;
  }

  // A league is worth polling if the match is on anyone's board, muted or not:
  // a score you can see has to be a score that is kept up to date.
  const anyoneFollows = ev => activeSubs().some(([, prefs]) => onBoard(prefs, ev));

  /**
   * Picked out personally: this match by hand, or one of its teams followed
   * everywhere. Following a whole competition does not count — a Tuesday night
   * fixture you have no stake in should not make the server poll twice as hard.
   */
  function keenlyFollowed(prefs, ev) {
    if ((prefs.matches || []).some(m => String(m.id) === String(ev.id))) return true;
    const byTeam = ((prefs.follow || {})[ev.sport] || []).map(String);
    return byTeam.length > 0 && (ev.teams || []).some(t => byTeam.includes(String(t.id)));
  }
  /* ------------------------------------------- watching one match ----
   *
   * A sheet left open on a live match used to run a timer of its own, every
   * twenty seconds, unaware of when the server last asked ESPN anything. The
   * two cadences did not line up, so a goal could sit on the server for most
   * of a minute before the screen in front of you knew. A phone with a sheet
   * open now holds a stream instead, and every change the poller sees goes
   * down it as it is found.
   *
   * A match somebody is watching is also a match somebody cares about, so it
   * joins the fastest polling tier for as long as the sheet is open.
   */
  const watchers = new Map();                  // "league|id" -> Set of responses
  const streamed = new Map();                  // the same key -> what was last sent
  const STREAM_MAX = 24;                       // one person, a handful of tabs
  const watchKey = (league, id) => String(league) + '|' + String(id);
  let streaming = 0;

  function streamOut(ev) {
    const key = watchKey(ev.league, ev.id);
    const set = watchers.get(key);
    if (!set || !set.size) return;
    const payload = { ...ev, line: scoreline(ev) };
    // Only what the sheet reads, so a field ESPN reshuffles cannot pass for a
    // change and make the screen redraw itself for nothing.
    const stamp = JSON.stringify([payload.line, ev.state, ev.clock, ev.detail, ev.summary]);
    if (streamed.get(key) === stamp) return;
    streamed.set(key, stamp);
    const frame = 'data: ' + JSON.stringify(payload) + '\n\n';
    for (const res of set) { try { res.write(frame); } catch (_) { /* it is going */ } }
  }

  const anyoneIsKeen = ev => watchers.has(watchKey(ev.league, ev.id))
    || activeSubs().some(([, prefs]) => keenlyFollowed(prefs, ev));

  /** Does this subscriber want this particular alert? */
  function wants(prefs, ev, alert) {
    const block = prefs[ev.sport] || {};
    // The reminder has no switch of its own: it is the kick-off alert, early.
    const key = alert.kind === 'soon' ? 'start' : alert.kind;
    if (block[key] === false) return false;
    // Who starts for a side you have no stake in is not worth a buzz.
    if (alert.kind === 'lineup' && !keenlyFollowed(prefs, ev)) return false;
    return true;
  }

  async function send(userId, payload, opts = {}) {
    const rec = store.sportsSubs[userId];
    if (!rec || !rec.subscription) return false;
    const body = JSON.stringify(payload);
    const ok = () => {
      health.lastAlertAt = Date.now();
      health.sendFailures = 0;
      health.lastSendError = null;
      rec.lastAlertAt = health.lastAlertAt;
      return true;
    };
    try {
      await webpush.sendNotification(rec.subscription, body, opts);
      return ok();
    } catch (e) {
      // A push service that dislikes one of the RFC 8030 headers rejects the
      // whole message. The alert matters more than the header, so try plain.
      if (e.statusCode === 400 && Object.keys(opts).length) {
        try {
          await webpush.sendNotification(rec.subscription, body);
          return ok();
        } catch (_) { /* fall through to the log below */ }
      }
      console.error('[sports] push failed', e.statusCode || e.message, userId);
      health.sendFailures += 1;
      health.lastSendError = String(e.statusCode || e.message);
      // 404 and 410 are the push service saying this subscription is dead.
      // That is not a fault to report: the phone re-registers when it opens.
      if (e.statusCode === 404 || e.statusCode === 410) {
        forget(userId);
        persist();
        health.sendFailures = Math.max(0, health.sendFailures - 1);
      }
      return false;
    }
  }

  /* ------------------------------------------------------- the watchdog --
   *
   * When nothing has got through for long enough that alerts are certainly
   * being missed, say so on the phone that is missing them.
   *
   * It is deliberately hard to set off, because a false alarm teaches the
   * reader to distrust the notifications that matter:
   *   - sweeps must have failed back to back for twenty minutes, counted from
   *     the first failure and not from the last success, so a server that has
   *     simply been asleep does not wake up and announce an outage;
   *   - only a phone that follows something is told;
   *   - at most once in six hours, remembered across a deploy;
   *   - never in quiet hours. It is said when they end, if still true.
   */
  const BROKEN_FOR_MS = 20 * 60 * 1000;
  const REMIND_EVERY_MS = 6 * 60 * 60 * 1000;
  const RETRY_TELL_MS = 10 * 60 * 1000;
  const SLEPT_MS = 15 * 60 * 1000;

  /** Note how a sweep went. */
  function sweepDone(ok, nowMs = Date.now()) {
    const slept = nowMs - (health.lastSweepAt || nowMs) > SLEPT_MS;
    health.lastSweepAt = nowMs;
    if (ok) { health.failedSweeps = 0; health.failingSince = null; return; }
    if (slept || !health.failingSince) { health.failedSweeps = 0; health.failingSince = nowMs; }
    health.failedSweeps += 1;
  }

  const followsAnything = prefs => !!((prefs.leagues || []).length || (prefs.matches || []).length ||
    ['cricket', 'football'].some(k => ((prefs.follow || {})[k] || []).length));

  async function watchdog(nowMs = Date.now()) {
    // userId -> { at, ok }: who has been told, when, and whether it got there.
    const told = store.sportsWatch = store.sportsWatch || {};
    const word = (userId, title, body) => send(userId, {
      kind: 'health', title, body, tag: 'health', url: '/sports.html', ts: nowMs, quiet: true,
    }, { urgency: 'normal', TTL: 3600 });

    if (!health.failingSince) {
      for (const userId of Object.keys(told)) {
        const rec = store.sportsSubs[userId];
        if (rec && inQuietHours(rec.prefs || {}, new Date(nowMs))) continue;
        const heard = told[userId].ok;
        delete told[userId];
        if (rec && heard) await word(userId, 'Scores are back', 'The scoreboard is updating again.');
      }
      return;
    }

    const brokenFor = nowMs - health.failingSince;
    if (health.failedSweeps < 3 || brokenFor < BROKEN_FOR_MS) return;
    for (const [userId, prefs] of activeSubs()) {
      const last = told[userId];
      if (last && nowMs - last.at < (last.ok ? REMIND_EVERY_MS : RETRY_TELL_MS)) continue;
      if (!followsAnything(prefs) || inQuietHours(prefs, new Date(nowMs))) continue;
      const ok = await word(userId, 'Scores are not updating',
        `Nothing has come through for ${Math.round(brokenFor / 60000)} minutes. ` +
        'Alerts may be missed until it is back.');
      told[userId] = { at: nowMs, ok };
    }
  }

  /* The fault list is uploaded whenever it changes, and a count ticks up on
     every failed poll, so it is saved when the set of problems changes and
     otherwise only now and then. The free store has a monthly allowance. */
  let savedSignature = '', savedDiagAt = 0;
  function saveDiag(nowMs = Date.now()) {
    const sig = diag.signature();
    const age = nowMs - savedDiagAt;
    if (sig === savedSignature ? (!sig || age < 60 * 60 * 1000) : age < 5 * 60 * 1000) return;
    savedSignature = sig; savedDiagAt = nowMs;
    store.sportsDiag = diag.dump();
  }

  /** Fetch a live match's detail feed and turn it into alerts. */
  async function enrich(ev) {
    const key = ev.id;
    const saved = store.sportsDetail[key];
    const prevState = saved && saved.state;
    try {
      if (ev.sport === 'football') {
        const keyEvents = await detail.footballKeyEvents(ev.league, ev.id);
        const r = detail.diffFootball(ev, prevState, fullLine(ev), keyEvents);
        store.sportsDetail[key] = {
          sport: 'football', at: Date.now(), state: r.state,
          finalAnnounced: (saved && saved.finalAnnounced) || r.alerts.some(a => a.kind === 'final'),
        };
        diag.clear('detail', ev.league);
        return r.alerts;
      }
      const { items, pageCount } = await detail.cricketBalls(ev.league, ev.id, prevState && prevState.page);
      const r = detail.diffCricket(ev, prevState, items, pageCount);
      store.sportsDetail[key] = { sport: 'cricket', at: Date.now(), state: r.state };
      diag.clear('detail', ev.league);
      return r.alerts;
    } catch (e) {
      console.error('[sports] detail failed', ev.league, ev.id, e.message);
      diag.note('detail', ev.league, e.message, 'using the scoreboard instead');
      return null;                                 // null = fall back to scoreboard diffing
    }
  }

  /* ------------------------------------------- what the board cannot say -- */

  const soonest = (work, ms) => Promise.race([work, new Promise(r => { const t = setTimeout(r, ms, null); if (t.unref) t.unref(); })]);

  /** The lines under a result: the series or the tie, and who did it. */
  async function moreAbout(ev) {
    const quietly = p => soonest(Promise.resolve(p).catch(() => null), 6000);
    const summary = await quietly(summaryOf(ev.league, ev.id));
    if (ev.sport === 'cricket') {
      const said = seriesAfter(await quietly(cricketSeries(ev.league, ev.id)), ev);
      const best = ((summary && detail.cricketScorecard(summary)) || {}).best || [];
      const star = best.find(b => /^player/i.test(b.label));
      const did = star ? joinDot(star.name, star.said)
        : best.slice(0, 2).map(b => `${surname(b.name)} ${b.said}`).join(', ');
      return [said, star && oneLine('Player of the match: ' + star.name) ? 'Player of the match: ' + star.name : did].filter(Boolean);
    }
    if (!summary) return [];
    const tie = (footballSeries(summary, ev) || {}).tie;
    return [tie && !/^Level/.test(tie.lead) ? aggregate(ev, tie.lead) : '', scorersOf(ev, detail.keyEventsFrom(summary))].filter(Boolean);
  }

  const aggregate = (ev, lead) => [lead, ...shortened(ev, lead)].flatMap(l => [l, l.replace('on aggregate', 'on agg')]).find(oneLine) || '';
  const noTie = new Set();                     // matches already known to be one leg
  /**
   * What the score on its own leaves out of a football alert: who scored, at
   * half-time, and how the tie stands, when it is over two legs. Only cups
   * have those, and a goal does not wait long to hear about it.
   */
  async function footballMore(ev, alerts) {
    const half = alerts.find(a => a.what === 'Half-time');
    const told = /uefa|cup|copa|concacaf|conmebol|libertadores|afc|caf\./i.test(ev.league) && !noTie.has(ev.id)
      ? alerts.filter(a => ['goal', 'soon', 'start'].includes(a.kind) || a === half) : [];
    if (ev.sport !== 'football' || !(half || told.length)) return;
    const summary = await soonest(Promise.resolve(summaryOf(ev.league, ev.id)).catch(() => null), half || ev.state === 'pre' ? 6000 : 2500);
    if (!summary) return;
    if (half) half.more = [scorersOf(ev, detail.keyEventsFrom(summary))].filter(Boolean);
    for (const a of told) {
      // The alert can be a goal ahead of the board, and its own score is right.
      const [, h, w] = /(\d+)–(\d+)/.exec(a.line || '') || [];
      const now = h === undefined ? ev : { ...ev, teams: ev.teams.map((t, i) => ({ ...t, score: (ev.teams.some(x => x.home) ? t.home : !i) ? h : w })) };
      const tie = (footballSeries(summary, now) || {}).tie;
      if (!tie || tie.leg === 1) { noTie.add(ev.id); if (noTie.size > 300) noTie.delete([...noTie][0]); return; }
      const said = tie.lead && aggregate(ev, tie.lead);
      if (said) a.more = [...(a.more || []), said];
    }
  }

  const LINEUPS_FROM_MS = 80 * 60 * 1000, LINEUPS_EVERY_MS = 150 * 1000;
  const lookedAt = new Map();                  // event id -> when its line-ups were last asked for
  /** Line-ups come out an hour or so before kick-off, on no board. */
  async function lineupsOut(ev, snap) {
    const away = Date.parse(ev.date || '') - Date.now();
    if (ev.sport !== 'football' || ev.state !== 'pre' || snap.lineups === 'out' || !(away > 0 && away < LINEUPS_FROM_MS)) return null;
    if (Date.now() - (lookedAt.get(ev.id) || 0) < LINEUPS_EVERY_MS) return null;
    if (!activeSubs().some(([, prefs]) => keenlyFollowed(prefs, ev))) return null;
    lookedAt.set(ev.id, Date.now());
    if (lookedAt.size > 200) lookedAt.delete(lookedAt.keys().next().value);
    const summary = await soonest(Promise.resolve(summaryOf(ev.league, ev.id)).catch(() => null), 6000);
    if (!summary) return null;
    const sides = detail.footballLineups(summary);
    const before = snap.lineups;
    snap.lineups = sides ? 'out' : 'none';
    // Out already the first time of asking: no telling for how long.
    if (!sides || before !== 'none') return null;
    return { kind: 'lineup', what: 'Line-ups out', line: named(ev),
      extra: sides.filter(s => s.formation).map(s => `${s.name} ${s.formation}`) };
  }

  /* ------------------------------------------------- the morning list -- */

  /** Today's matches for the teams somebody follows, earliest first. */
  async function todaysMatches(prefs, now) {
    const found = new Map();
    for (const { events = [] } of liveCache.values()) for (const ev of events) found.set(String(ev.id), ev);
    for (const [sport, feed] of [['cricket', 'cricket'], ['football', 'soccer']]) {
      if (!((prefs.follow || {})[sport] || []).length) continue;
      for (const fx of await discovery.fixtures(feed)) if (!found.has(String(fx.id))) found.set(String(fx.id), { ...fx, fixture: fixtureOf(fx.teams) });
    }
    return [...found.values()]
      .filter(ev => ev.state === 'pre' && !unplayable(ev) && keenlyFollowed(prefs, ev))
      .filter(ev => { const away = Date.parse(ev.date || '') - now; return away > 0 && away < 24 * 60 * 60 * 1000; })
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }

  function morningList(list, tz, now) {
    const local = ms => new Date(ms - tz * 60000);
    // A European night is tomorrow's date in India, and nobody calls it that.
    const day = ev => {
      const d = local(Date.parse(ev.date));
      return d.getUTCDate() === local(now).getUTCDate() ? 'Today' : d.getUTCHours() < 6 ? 'Tonight' : 'Tomorrow';
    };
    const at = ev => {
      const d = local(Date.parse(ev.date)), h = d.getUTCHours(), m = d.getUTCMinutes();
      return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
    };
    if (list.length === 1) return { title: fit(named(list[0])), body: [`${day(list[0])} at ${at(list[0])}`, competition(list[0])].filter(Boolean).map(fit).join('\n') };
    const rows = list.slice(0, list.length > 4 ? 3 : 4).map(ev => fit(`${at(ev)}  ${named(ev)}`));
    if (list.length > 4) rows.push(`and ${list.length - 3} more`);
    const days = [...new Set(list.map(day))];
    return { title: `${list.length} matches ${(days[0] === 'Tonight' ? 'tonight' : days.length > 1 ? 'today and ' + days[days.length - 1].toLowerCase() : days[0].toLowerCase())}`, body: rows.join('\n') };
  }

  /* `wait` is how long to hold on for the AI. The poller holds on for nothing,
     because a goal would be waiting behind it: told null, it comes back round. */
  async function sendMorning(userId, prefs, now, wait = 20000) {
    const list = await todaysMatches(prefs, now);
    // How yesterday went, in a line under it. The list does not wait on it.
    const got = await recaps.recap(prefs, { user: userId, tz: prefs.tz, now, wait }).catch(() => null);
    if (got && got.pending && !wait) return null;
    const was = ((got || {}).parts || []).find(p => p.id === 'yesterday' && p.yours);
    if (!list.length && !was) return 0;
    const one = list.length === 1 ? list[0] : null;
    const said = list.length ? morningList(list, prefs.tz, now) : { title: 'How yesterday went', body: '' };
    if (was) said.body = [said.body, (said.body ? 'Yesterday: ' : '') + clip(was.said, 120), clip(was.text, 130)].filter(Boolean).join('\n');
    const ok = await send(userId, { kind: 'sports', ...said, tag: 'sports:morning', ts: now,
      id: one ? String(one.id) : null, league: one ? one.league : null, tab: one ? 'preview' : 'recap',
      url: one ? matchUrl(one, 'soon') : '/sports.html?t=recap' }, { urgency: 'normal', TTL: 3 * 3600 });
    return ok ? list.length || 1 : 0;
  }

  /** The evening's: today and tomorrow, or on a Sunday the week gone and the week coming. */
  async function sendEvening(userId, prefs, now, wait = 20000) {
    const { parts, pending } = await recaps.recap(prefs, { user: userId, tz: prefs.tz, now, wait });
    if (pending && !wait) return null;
    const sunday = new Date(now - prefs.tz * 60000).getUTCDay() === 0, at = id => parts.find(p => p.id === id);
    const was = at(sunday ? 'week' : 'today'), next = at('tomorrow'), later = sunday && at('ahead');
    if (!was && !next && !later) return 0;
    // Each in a line, and under how it went what that changed.
    const line = (p, a, b) => [clip(p.said, a), clip(p.text, b)].filter(Boolean);
    const body = [...(was ? line(was, 130, 150) : []), next && `Tomorrow: ${line(next, 100, 110).join(' ')}`, later && `Later this week: ${clip(later.said, 130)}`].filter(Boolean).join('\n');
    const ok = await send(userId, { kind: 'sports', title: sunday ? 'Your week in sport' : was ? 'Today in sport' : 'Tomorrow in sport', body: was || sunday ? body : body.replace(/^Tomorrow: /, ''),
      tag: 'sports:evening', ts: now, id: null, league: null, tab: 'recap', url: '/sports.html?t=recap' }, { urgency: 'normal', TTL: 3 * 3600 });
    return ok ? 1 : 0;
  }

  /** Once a day, at the hour asked for on that phone's own clock. */
  async function morning(now = Date.now()) {
    for (const [userId, prefs, rec] of activeSubs()) {
      if (prefs.tz === null || inQuietHours(prefs, new Date(now))) continue;
      const local = new Date(now - prefs.tz * 60000), day = local.toISOString().slice(0, 10);
      for (const [which, last, go] of [['morning', 'lastMorning', sendMorning], ['evening', 'lastEvening', sendEvening]]) {
        const late = local.getUTCHours() - prefs[which].at;
        if (!prefs[which].on || rec[last] === day || late < 0 || late > 2) continue;
        try { if (await go(userId, prefs, now, 0) !== null) rec[last] = day; }
        catch (e) { diag.note('discovery', which, e.message); }   // and again next time round
      }
    }
  }

  let running = false;

  async function poll() {
    if (running) return { live: lastLiveCount };
    running = true;
    health.lastPollTryAt = Date.now();
    let fetched = 0;
    let outcome = null;                            // null: nothing was asked
    try {
      const leagues = await followedLeagues();
      if (!leagues.length) {
        // Nobody follows anything, so there is nothing to ask ESPN for. That is
        // an idle server, not a broken one, and it must not raise the flag.
        lastLiveCount = lastKeenCount = 0;
        health.leaguesWatched = 0;
        health.nothingToPoll = true;
        // Unless a team is followed and the lookup for it is what failed.
        if (health.followsTeams && health.discoveryError) outcome = false;
        return { live: 0 };
      }
      health.nothingToPoll = false;
      health.leaguesWatched = leagues.length;

      const byLeague = {};
      for (const leagueId of leagues) {
        try {
          // Through the same door every route uses, so a test can put known
          // matches behind the poller too. A maximum age of zero is what the
          // poller has always done -- never read a cached answer, always ask --
          // and the answer still goes into the cache for everything else.
          const events = await eventsIn(leagueId, 0);
          liveCache.set(leagueId, { at: Date.now(), events });
          byLeague[leagueId] = events;
          fetched += 1;
        } catch (e) {
          console.error('[sports] scoreboard failed', leagueId, e.message);
          health.lastPollError = `${leagueId}: ${e.message}`;
        }
      }
      // One league out of six failing is ESPN being ESPN; none of them
      // answering is the server having lost its feed.
      outcome = fetched > 0;
      const lastSaw = health.lastPollOkAt;
      if (fetched) { health.lastPollOkAt = Date.now(); if (fetched === leagues.length) health.lastPollError = null; }
      /* How far behind play an alert from this cycle can be.
       *
       * Nothing here watches a match: it asks ESPN, compares the answer with
       * the last one, and anything that changed happened at some point in
       * between. So the gap since the previous answer is the honest worst case
       * for how stale a moment is by the time it is noticed -- the phone adds
       * only the push service's own leg on top. Reporting it turns "it felt
       * slow" into a number, and a number can be argued with.
       */
      const behind = lastSaw && health.lastPollOkAt
        ? Math.round((health.lastPollOkAt - lastSaw) / 1000) : 0;

      // Anything a sheet is open on, to that sheet, before anything else is
      // worked out: a score on the screen in front of someone is the one thing
      // worth being first.
      for (const events of Object.values(byLeague)) for (const ev of events) streamOut(ev);

      // Which live matches does anybody actually follow?
      const liveFollowed = [];
      for (const events of Object.values(byLeague)) {
        for (const ev of events) if (ev.state === 'in' && anyoneFollows(ev)) liveFollowed.push(ev);
      }
      lastLiveCount = liveFollowed.length;
      lastKeenCount = liveFollowed.filter(anyoneIsKeen).length;

      // Detail feeds, capped per cycle and rotated so nothing starves.
      const enrichedAlerts = new Map();            // eventId -> alerts[]
      if (liveFollowed.length) {
        const order = [];
        for (let i = 0; i < liveFollowed.length; i++) order.push(liveFollowed[(detailCursor + i) % liveFollowed.length]);
        detailCursor = (detailCursor + Math.min(maxDetailPerCycle, liveFollowed.length)) % Math.max(1, liveFollowed.length);
        for (const ev of order.slice(0, maxDetailPerCycle)) {
          const alerts = await enrich(ev);
          if (alerts !== null) enrichedAlerts.set(ev.id, alerts);
        }
      }

      // Scoreboard-level diffing (start / final always, mid-match as fallback).
      const perEvent = [];                         // { ev, alerts }
      for (const [leagueId, events] of Object.entries(byLeague)) {
        const seeded = !!store.sportsSnap[leagueId];
        const prevSnaps = store.sportsSnap[leagueId] || {};
        const nextSnaps = {};
        for (const ev of events) {
          const prev = prevSnaps[ev.id];
          nextSnaps[ev.id] = snapshotOf(ev, prev);
          const fromDetail = enrichedAlerts.get(ev.id) || [];
          let fromBoard = seeded && prev ? diffEvent(prev, ev, enrichedAlerts.has(ev.id)) : [];
          if ((store.sportsDetail[ev.id] || {}).finalAnnounced) {
            fromBoard = fromBoard.filter(a => a.kind !== 'final');
          }
          const alerts = [...fromBoard, ...fromDetail];
          const named11 = prev && await lineupsOut(ev, nextSnaps[ev.id]);
          if (named11) alerts.push(named11);
          if (alerts.length && anyoneFollows(ev)) { try { await footballMore(ev, alerts); } catch { /* the alert is enough */ } }
          const end = alerts.find(a => a.kind === 'final');
          if (end && anyoneFollows(ev)) { try { end.extra = await moreAbout(ev); } catch { /* the result is enough */ } }
          if (alerts.length) perEvent.push({ ev, alerts });
        }
        store.sportsSnap[leagueId] = nextSnaps;
      }

      // Fan out.
      for (const [userId, prefs, rec] of activeSubs()) {
        const mine = [];
        for (const { ev, alerts } of perEvent) {
          if (!notifies(prefs, ev)) continue;
          const keep = alerts.filter(a => wants(prefs, ev, a));
          if (keep.length) mine.push({ ev, alerts: keep });
        }

        if (inQuietHours(prefs)) continue;

        // How many of this subscriber's matches are on right now. It rides
        // along on every push so the icon badge can say it while the app is
        // shut — the one thing a web app can show on the Home Screen.
        const liveNow = liveFollowed.filter(ev => notifies(prefs, ev)).length;

        const now = Date.now();
        for (const { ev, alerts } of mine.slice(0, 6)) {
          const ranked = [...alerts].sort((x, y) => (PRIORITY[y.kind] || 0) - (PRIORITY[x.kind] || 0));
          const top = ranked[0];
          // One notification per match per cycle. Everything else that just
          // happened goes in the body, so a busy minute is one buzz, not five.
          const { title, body: said } = compose(ev, ranked);
          // What you said it would finish, when it has. The last row gives way.
          const yours = top.kind === 'final' && pickLine((prefs.picks || {})[ev.id], ev, String((winnerOf(ev.summary, ev.teams).team || {}).id || ''));
          const body = yours ? [...said.split('\n').filter(Boolean).slice(0, ROWS - 1), yours].join('\n') : said;
          await send(userId, {
            kind: 'sports',
            title,
            body,
            tag: 'match:' + ev.id,
            id: String(ev.id),
            league: ev.league,
            tab: tabFor(ev, top.kind),
            url: matchUrl(ev, top.kind),
            // The crest of whoever the alert is about, so a glance at the lock
            // screen says which match before a word is read. The badge stays
            // the app icon: it is a 24px monochrome stamp, not a picture.
            icon: top.crest || undefined,
            ts: now,
            // Seconds between the answer that did not have this and the one
            // that did. The phone turns it into how far behind play it was.
            saw: behind || undefined,
            live: liveNow,
            quiet: LOWKEY.has(top.kind),
          }, { ...deliveryFor(top.kind), topic: topicFor(ev) });
        }
        if (mine.length > 6) {
          await send(userId, {
            kind: 'sports',
            title: `${mine.length - 6} more matches`,
            body: mine.slice(6).map(({ ev, alerts }) =>
              fit(joinDot(brief(ev), alerts[alerts.length - 1].what))).join('\n'),
            tag: 'sports:overflow',
            url: '/sports.html',
            ts: now,
            live: liveNow,
          }, { urgency: 'normal', TTL: 600 });
        }

        const every = Number(prefs.digestMinutes || 0);
        if (every > 0 && (!rec.lastDigest || Date.now() - rec.lastDigest >= every * 60 * 1000)) {
          const live = liveFollowed.filter(ev => notifies(prefs, ev));
          if (live.length) {
            const one = live.length === 1 ? live[0] : null;
            const at = one && one.sport === 'cricket' && boardStanding(one);
            const now = at && compose(one, [{ kind: 'digest', line: `${at.team.name} ${noAside(at.team.score)}` }]);
            const ok = await send(userId, {
              kind: 'sports',
              title: now ? now.title : one ? titleLine(one) : `${live.length} matches live`,
              body: now ? now.body : one
                ? fit(joinDot(one.detail, competition(one)))
                : live.slice(0, 5).map(ev => fit(joinDot(brief(ev), ev.sport === 'football' && minute(ev.clock)))).join('\n'),
              tag: 'sports:digest',
              id: one ? String(one.id) : null,
              league: one ? one.league : null,
              tab: one ? tabFor(one, 'digest') : null,
              url: one ? matchUrl(one, 'digest') : '/sports.html',
              ts: Date.now(),
              live: live.length,
              quiet: true,                       // a scheduled catch-up, not news
            }, { urgency: 'normal', TTL: Math.max(300, every * 60) });
            if (ok) rec.lastDigest = Date.now();
          }
        }
      }

      // Housekeeping: forget unfollowed leagues and finished matches.
      for (const leagueId of Object.keys(store.sportsSnap)) {
        if (!leagues.includes(leagueId)) delete store.sportsSnap[leagueId];
      }
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const [id, d] of Object.entries(store.sportsDetail)) {
        if (!d || !d.at || d.at < cutoff) delete store.sportsDetail[id];
      }
      diag.clear('poll', 'sweep');
      return { live: lastLiveCount };
    } catch (e) {
      console.error('[sports] poll error', e.message);
      health.lastPollError = e.message;
      diag.note('poll', 'sweep', e.message);
      outcome = false;
      return { live: lastLiveCount };
    } finally {
      try {
        if (outcome !== null) { sweepDone(outcome); await watchdog(); }
        await morning();
        saveDiag();
        persist();
      } catch (err) {
        // A watchdog that can break the poller is a liability, not a safeguard.
        console.error('[sports] watchdog', err && err.message);
      } finally { running = false; }
    }
  }

  /**
   * Three speeds: a match somebody picked themselves, any live match on a
   * board, and nothing on. The fastest tier only runs while someone is
   * genuinely watching, so an idle server still asks ESPN once every 3 minutes.
   * The floor is there so a bad env var cannot turn this into a hot loop.
   */
  const age = at => (at ? Math.round((Date.now() - at) / 1000) : null);

  /**
   * Is the feed behaving? A poll that has not succeeded in several times its
   * own interval means something is wrong — a sleeping instance, a DNS
   * failure, ESPN refusing us — and the app says so rather than showing a
   * frozen score as though it were current.
   */
  function feedOk() {
    if (!health.lastPollTryAt) return true;            // nothing has run yet
    // Nothing to ask for -- or no way to find out what to ask for, which
    // looks the same from the poller and is not the same at all.
    if (health.nothingToPoll) return !(health.discoveryError && health.failedSweeps >= 3);
    const since = age(health.lastPollOkAt);
    // Never worked yet. Half a minute into the first sweep that is a server
    // just woken, not a broken one, and the phone that woke it was being told
    // its scores were out of date every time.
    if (since === null) return !health.lastPollError && !health.discoveryError && age(health.lastPollTryAt) < 45;
    return since <= cadenceSeconds() * 4 + 60;
  }

  function cadenceSeconds(keen = lastKeenCount, live = lastLiveCount) {
    const seconds = keen > 0 ? keenPollSeconds : live > 0 ? livePollSeconds : idlePollSeconds;
    return Math.max(5, seconds);
  }

  let timer = null;
  function loop() {
    const wait = cadenceSeconds() * 1000;
    timer = setTimeout(async () => { await poll(); loop(); }, wait);
    if (timer.unref) timer.unref();
  }

  function start() {
    // Here and not when the service is built: the server reads the off-box
    // store in between, and before that there is nothing to load.
    diag.load(store.sportsDiag);
    savedSignature = diag.signature();
    setTimeout(async () => { await poll(); loop(); }, 4000);
    console.log(`[sports] polling every ${keenPollSeconds}s on a followed match, ` +
      `${livePollSeconds}s while anything is live, ${idlePollSeconds}s otherwise`);
  }

  /* ---------------------------------------------------------- routes */

  function register(app) {
    /**
     * What is wrong with this app, as the app sees it. Open to anyone with
     * the URL: it holds the app's own faults and no subscription, id or key.
     */
    app.get('/sports/diagnostics', (_req, res) => {
      const items = diag.list();
      res.json({
        ok: items.length === 0,
        problems: items.length,
        dropped: diag.dropped,
        feedOk: feedOk(),
        pollOkAgo: age(health.lastPollOkAt),
        lastPollError: health.lastPollError,
        items,
      });
    });

    /**
     * The page reporting its own faults, which otherwise never leave the
     * phone. Anyone can post here, so it is rationed: sixty an hour, short
     * strings, and a small share of the fault list (see AREA_MAX in diag.js).
     */
    let clientHour = 0, clientCount = 0;
    app.post('/sports/client-error', (req, res) => {
      const { where, message } = req.body || {};
      if (typeof message !== 'string' || !message) return res.status(400).json({ ok: false });
      const hour = Math.floor(Date.now() / 3600000);
      if (hour !== clientHour) { clientHour = hour; clientCount = 0; }
      if (++clientCount > 60) return res.status(429).json({ ok: false });
      const at = typeof where === 'string' && where ? where.slice(0, 60) : 'page';
      // Two different errors from one place are two problems.
      diag.note('client', `${at}: ${message.slice(0, 50)}`, message.slice(0, 300));
      res.json({ ok: true });
    });

    /**
     * The match in front of you, as it changes.
     *
     * One open sheet, one connection, and every change the poller sees goes
     * down it the moment it is seen -- so the screen is as current as the
     * server is, instead of a timer's worth behind it. The events are the
     * same shape the board sends, so the page has nothing new to learn.
     *
     * If this fails, or the browser has no EventSource, nothing breaks: the
     * sheet's own refresh is still there underneath, just slower.
     */
    app.get('/sports/stream', (req, res) => {
      const league = String(req.query.league || '');
      const id = String(req.query.id || '');
      if (!league || !id) return res.status(400).json({ error: 'missing league or id' });
      if (streaming >= STREAM_MAX) return res.status(503).json({ error: 'too many streams' });

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        // no-transform matters as much as no-cache: a proxy that gzips this
        // buffers it, and a buffered stream is a stream that never arrives.
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      // Retry slowly. A reconnect storm is how a free instance is spent, and
      // the sheet's own refresh covers the gap anyway.
      res.write('retry: 10000\n\n');

      const key = watchKey(league, id);
      if (!watchers.has(key)) watchers.set(key, new Set());
      watchers.get(key).add(res);
      streaming += 1;

      // Whatever is already known, at once -- a sheet opened mid-over should
      // not wait for the next poll to agree with the board behind it.
      const cached = liveCache.get(league);
      const known = cached && (cached.events || []).find(e => String(e.id) === id);
      if (known) {
        streamed.delete(key);
        streamOut(known);
      }

      // Something has to cross the wire now and then or the connection is
      // collected as dead, by iOS as much as by anything in between.
      const beat = setInterval(() => { try { res.write(': beat\n\n'); } catch (_) {} }, 25000);
      if (beat.unref) beat.unref();

      const done = () => {
        clearInterval(beat);
        const set = watchers.get(key);
        if (set) {
          set.delete(res);
          if (!set.size) { watchers.delete(key); streamed.delete(key); }
        }
        streaming = Math.max(0, streaming - 1);
      };
      req.on('close', done);
      req.on('error', done);
    });

    app.get('/sports/leagues', (_req, res) => res.json({
      leagues: LEAGUES,
      kinds: { football: FOOTBALL_KINDS, cricket: CRICKET_KINDS },
    }));

    app.get('/sports/teams', async (req, res) => {
      const league = String(req.query.league || '');
      if (!league) return res.status(400).json({ error: 'missing league' });
      if (!/^(soccer|cricket)\//.test(league)) {
        return res.status(400).json({ error: 'expected soccer/<slug> or cricket/<id>' });
      }
      try { res.json({ league, teams: await leagueTeams(league) }); }
      catch (e) { res.status(502).json({ error: e.message }); }
    });

    app.get('/sports/live', async (req, res) => {
      const ids = String(req.query.leagues || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 12);
      if (!ids.length) return res.json({ events: [] });
      const out = [];
      await Promise.all(ids.map(async id => { try { out.push(...(await eventsIn(id))); } catch { /* skip */ } }));
      const rank = { in: 0, pre: 1, post: 2 };
      out.sort((a, b) => (rank[a.state] - rank[b.state]) || String(a.date).localeCompare(String(b.date)));
      res.json({
        events: out.map(ev => ({ ...ev, line: scoreline(ev) })),
        at: new Date().toISOString(),
        livePolling: lastLiveCount > 0,
        keenPolling: lastKeenCount > 0,
      });
    });

    app.get('/sports/validate', async (req, res) => {
      const league = String(req.query.league || '').replace(/^\/+|\/+$/g, '');
      if (!/^(soccer|cricket)\/[a-z0-9._-]+$/i.test(league)) {
        return res.status(400).json({ ok: false, error: 'expected soccer/<slug> or cricket/<id>' });
      }
      try {
        const json = await getJson(`${ESPN}/${league}/scoreboard`);
        const name = ((json.leagues || [])[0] || {}).name;
        if (!name) return res.status(404).json({ ok: false, error: 'no such league' });
        const group = sportOf(league) === 'cricket' ? 'Cricket' : 'Football';
        res.json({ ok: true, league, label: name, group });
      } catch (e) { res.status(404).json({ ok: false, error: e.message }); }
    });

    /**
     * Merge what a phone sent over what is stored, without letting it erase
     * what it follows.
     *
     * Re-registering sends the phone's whole prefs object, and a phone that
     * has lost its own copy sends empty lists. Spreading that over a good
     * record wipes it: the server then follows nothing, polls nothing and goes
     * silent, and the phone cannot put it back because it has nothing to put.
     * Clearing a follow list is something you do in the app, through
     * /sports/prefs, one change at a time — never a side effect of saying
     * hello. So an empty list from a registration leaves the stored one alone.
     */
    function keepFollows(stored, sent) {
      const was = stored || {};
      const now = { ...was, ...(sent || {}) };
      if (!(sent && (sent.leagues || []).length) && (was.leagues || []).length) {
        now.leagues = was.leagues;
      }
      if (!Object.keys((sent || {}).picks || {}).length && was.picks) now.picks = was.picks;
      const sentTeams = (sent || {}).follow || {};
      const wasTeams = was.follow || {};
      const follow = { ...wasTeams, ...sentTeams };
      for (const sport of ['football', 'cricket']) {
        if (!(sentTeams[sport] || []).length && (wasTeams[sport] || []).length) {
          follow[sport] = wasTeams[sport];
        }
      }
      now.follow = follow;
      if (!((sent || {}).matches || []).length && (was.matches || []).length) {
        now.matches = was.matches;
      }
      return now;
    }

    app.post('/sports/subscribe', (req, res) => {
      const { userId, subscription, prefs } = req.body || {};
      if (!userId || !subscription) return res.status(400).json({ error: 'missing fields' });
      const existing = store.sportsSubs[userId] || {};
      const kept = (store.sportsCalendars || {})[userId];
      store.sportsSubs[userId] = {
        ...(kept ? { calendar: kept } : {}),
        ...existing,
        subscription,
        prefs: migratePrefs(keepFollows(existing.prefs, prefs)),
      };
      persist();
      res.json({ ok: true, prefs: store.sportsSubs[userId].prefs });
    });

    app.post('/sports/prefs', (req, res) => {
      const { userId, prefs } = req.body || {};
      if (!userId) return res.status(400).json({ error: 'missing userId' });
      const rec = store.sportsSubs[userId];
      if (!rec) return res.status(404).json({ error: 'not subscribed' });
      const merged = { ...(rec.prefs || {}), ...(prefs || {}) };
      if (prefs && prefs.football) merged.football = { ...((rec.prefs || {}).football || {}), ...prefs.football };
      if (prefs && prefs.cricket) merged.cricket = { ...((rec.prefs || {}).cricket || {}), ...prefs.cricket };
      rec.prefs = migratePrefs(merged);
      persist();
      res.json({ ok: true, prefs: rec.prefs });
    });

    app.get('/sports/prefs', (req, res) => {
      const rec = store.sportsSubs[String(req.query.userId || '')];
      res.json({
        // Whether this phone can be SENT anything, which is not the same as
        // whether the server has heard of it. A record holding choices but no
        // push subscription used to answer yes here, so the app believed it
        // was registered, both of its repair paths stayed shut, and it sat
        // showing "updates are on" while the poller skipped it entirely.
        subscribed: !!(rec && rec.subscription),
        prefs: rec ? migratePrefs(rec.prefs || {}) : DEFAULT_PREFS,
      });
    });

    app.post('/sports/unsubscribe', (req, res) => {
      const { userId } = req.body || {};
      if (userId && store.sportsSubs[userId]) { forget(userId); persist(); }
      res.json({ ok: true });
    });

    // The morning list, now: to see what it looks like without waiting for one.
    app.post('/sports/morning', async (req, res) => {
      const rec = store.sportsSubs[String((req.body || {}).userId || '')];
      if (!rec || !rec.subscription) return res.status(404).json({ error: 'not subscribed' });
      const prefs = migratePrefs(rec.prefs || {});
      const go = req.body.which === 'evening' ? sendEvening : sendMorning;
      try { res.json({ matches: await go(String(req.body.userId), { ...prefs, tz: prefs.tz || 0 }, Date.now()) }); }
      catch { res.status(502).json({ error: 'the fixtures could not be fetched' }); }
    });

    app.post('/sports/test', async (req, res) => {
      const { userId } = req.body || {};
      if (!userId || !store.sportsSubs[userId]) return res.status(404).json({ error: 'not subscribed' });
      const ok = await send(userId, {
        kind: 'sports',
        title: 'Notifications are on',
        body: 'Goals, wickets and cards, app closed.\nTap one to open that match.',
        ts: Date.now(),
        tag: 'sports:test',
        url: '/sports.html',
      });
      res.json({ ok });
    });

    // Search the team directory (built from every competition seen recently).
    app.get('/sports/search-teams', async (req, res) => {
      const asked = String(req.query.sport || 'cricket');
      const sport = asked === 'football' || asked === 'all' ? asked : 'cricket';
      const feeds = sport === 'all' ? ['soccer', 'cricket'] : [sport === 'cricket' ? 'cricket' : 'soccer'];
      await Promise.allSettled(feeds.map(f => discovery.competitions(f)));   // failing that, what we have
      res.json({ sport, teams: discovery.directory(sport, req.query.q || '', Number(req.query.limit) || 60) });
    });

    // Every competition with matches in the next couple of weeks — tours and
    // one-off series included.
    app.get('/sports/series', async (req, res) => {
      const sport = String(req.query.sport || 'cricket') === 'football' ? 'football' : 'cricket';
      const espnSport = sport === 'cricket' ? 'cricket' : 'soccer';
      try {
        const comps = await discovery.competitions(espnSport);
        let learned = false;
        comps.forEach(c => { learned = rememberLabel(c.id, c.label) || learned; });
        if (learned) persist();
        res.json({
          sport,
          series: comps
            .map(c => ({
              id: c.id, label: c.label, matches: c.events.length,
              live: c.events.filter(e => e.state === 'in').length,
              teams: [...new Set(c.events.flatMap(e => e.teams.map(t => t.abbr)))].slice(0, 6),
            }))
            .sort((a, b) => b.live - a.live || b.matches - a.matches),
        });
      } catch (e) { res.status(502).json({ error: e.message }); }
    });

    // Everything one subscriber follows, by league or by team.
    /**
     * Everything a phone's board shows, for one subscriber: their matches in
     * the order they should be read, and the names of the competitions they
     * follow. The app and the Home Screen widget are two views of this, so it
     * lives in one place rather than being assembled twice.
     */
    async function buildBoard(userId, rawPrefs) {
      const rec = store.sportsSubs[userId];
      // A phone may send both: its id, and the leagues and teams it has cached
      // locally. If the server no longer has a record of that id — a redeploy
      // wiped the disk, say — the request would otherwise be answered with an
      // empty board, which looks to the user like "nothing is on today". Fall
      // back to what the phone sent instead, and tell it that it is a stranger
      // so it can register itself again.
      const supplied = (() => {
        try { return JSON.parse(String(rawPrefs || '{}')); } catch { return {}; }
      })();
      // A record can exist and still hold nothing: a phone that re-registered
      // after a redeploy, before its own list had been read off disk, leaves
      // one. Every board request after that was answered from the empty
      // record and the phone's list ignored, so the board stayed empty, the
      // poller had nothing to watch, and no alert could ever fire — while
      // /health reported a healthy subscriber with push working.
      const stored = rec ? migratePrefs(rec.prefs || {}) : null;
      const nothingIn = p => !p || (!(p.leagues || []).length &&
        !((p.follow || {}).football || []).length &&
        !((p.follow || {}).cricket || []).length &&
        !(p.matches || []).length);
      let prefs;
      if (stored && !nothingIn(stored)) {
        prefs = stored;
      } else if (!nothingIn(supplied)) {
        prefs = migratePrefs(supplied);
        // Write it back, or only this one request is fixed: the poller reads
        // the record, not the query string.
        if (rec) {
          rec.prefs = { ...(rec.prefs || {}), leagues: prefs.leagues, follow: prefs.follow, matches: prefs.matches };
          persist();
        }
      } else {
        prefs = stored || migratePrefs(supplied);
      }

      // A football follow saved under ESPN's header number can never be
      // fetched. Put it right here, where discovery is at hand, and write it
      // back so the phone and the poller both stop asking for the dead id.
      const repaired = await repairFootballLeagues(prefs.leagues);
      if (repaired) {
        prefs.leagues = repaired;
        if (rec) { rec.prefs = { ...(rec.prefs || {}), leagues: repaired }; persist(); }
      }

      const ids = new Set(prefs.leagues || []);
      const upcoming = [];

      const cricketTeams = (prefs.follow || {}).cricket || [];
      if (cricketTeams.length) {
        try {
          let learned = false;
          for (const comp of await discovery.competitions('cricket')) learned = rememberLabel(comp.id, comp.label) || learned;
          if (learned) persist();
          (await discovery.leaguesForTeams('cricket', cricketTeams)).forEach(l => ids.add(l));
        } catch { /* skip */ }
      }
      const footballTeams = (prefs.follow || {}).football || [];
      if (footballTeams.length) {
        try {
          const slugs = LEAGUES.filter(l => l.group === 'Football').map(l => l.id);
          (await discovery.scanLeagues(slugs, footballTeams)).forEach(l => ids.add(l));
        } catch { /* skip */ }
      }
      // Only cricket's names were ever learned from discovery, so a football
      // competition outside the catalogue had nothing to be called but its id.
      if ([...ids].some(id => id.startsWith('soccer/') && !LEAGUE_BY_ID.has(id))) {
        try {
          let learned = false;
          for (const c of await discovery.competitions('soccer')) learned = rememberLabel(c.id, c.label) || learned;
          if (learned) persist();
        } catch { /* the id will have to do */ }
      }

      // Fixtures further out than today's scoreboards reach.
      for (const [sport, espnSport, teams] of [['cricket', 'cricket', cricketTeams], ['football', 'soccer', footballTeams]]) {
        if (!teams.length) continue;
        try {
          const want = new Set(teams.map(String));
          for (const fx of await discovery.fixtures(espnSport)) {
            if (fx.teams.some(t => want.has(t.id))) upcoming.push(fx);
          }
        } catch { /* skip */ }
      }

      const out = [];
      await Promise.all([...ids].slice(0, 20).map(async id => {
        try { out.push(...(await eventsIn(id))); } catch { /* skip */ }
      }));

      const catalogByName = new Map(LEAGUES.filter(l => l.group === 'Football')
        .map(l => [normLeagueName(l.label), l]));

      const seen = new Set(out.map(e => e.id));
      for (const fx of upcoming) {
        if (seen.has(fx.id)) continue;
        seen.add(fx.id);
        const known = fx.sport === 'football' ? catalogByName.get(normLeagueName(fx.leagueLabel)) : null;
        out.push({
          ...fx,
          league: known ? known.id : fx.league,
          leagueLabel: known ? known.label : fx.leagueLabel,
          detail: fx.summary || '',
          clock: '',
          period: 0,
          teams: fx.teams.map(t => ({ ...t, score: t.score || '' })),
        });
      }

      const mine = out.filter(ev => onBoard(prefs, ev) && worthShowing(ev));
      const rank = { in: 0, pre: 1, post: 2 };
      mine.sort((a, b) => (rank[a.state] - rank[b.state]) || String(a.date).localeCompare(String(b.date)));
      // The phone learns a competition's name off the matches it is sent, so a
      // competition with nothing on today taught it nothing and showed as its
      // own id. Send the names of everything followed, match or no match.
      const names = {};
      for (const id of new Set([...(prefs.leagues || []), ...ids])) {
        const name = labelFor(id);
        if (name !== id) names[id] = name;
      }

      // When each competition is next on, from everything and not from the
      // forty matches that fit on the board: the list of what you follow says
      // it beside each one.
      const comps = {};
      for (const id of prefs.leagues || []) comps[id] = { ...leagueLogos.get(id) };
      for (const ev of mine) {
        const c = comps[ev.league];
        if (!c) continue;
        if (ev.state === 'in') c.live = (c.live || 0) + 1;
        else if (ev.state === 'pre' && ev.date && !(c.at <= ev.date)) c.at = ev.date;
      }

      // Same question as /sports/prefs answers: can this phone be reached?
      // The choices in the record are still used above either way.
      return { mine, names, comps, knowsYou: userId ? !!(rec && rec.subscription) : undefined,
        stale: [...ids].some(id => staleBoards.has(id)) };
    }

    /* Yesterday, today, tomorrow and a week either way, in words. */
    app.get('/sports/recap', async (req, res) => {
      const user = String(req.query.userId || ''), rec = store.sportsSubs[user], tz = Number(req.query.tz);
      let sent = {};
      try { sent = JSON.parse(String(req.query.prefs || '{}')) || {}; } catch { /* none, then */ }
      const has = p => !!p && ((p.leagues || []).length || Object.values(p.follow || {}).some(l => (l || []).length) || (p.matches || []).length);
      const prefs = migratePrefs(rec && has(rec.prefs) ? { ...rec.prefs, hideScores: sent.hideScores === true } : sent);
      if (!has(prefs)) return res.json({ parts: [] });
      // Only a phone this server sends alerts to may spend the day's allowance.
      try {
        const got = await recaps.recap(prefs, { user: rec && rec.subscription ? user : '', tz: Math.abs(tz) <= 900 ? tz : 0 });
        res.json({ ...got, parts: await Promise.all(got.parts.map(async p => ({ ...p, rows: (await dressTeams(p.rows)).map(ev => ({ ...ev, line: scoreline(ev) })) }))) });
      } catch { res.status(502).json({ error: 'the fixtures could not be fetched' }); }
    });

    app.get('/sports/my-board', async (req, res) => {
      const { mine, names, comps, knowsYou, stale } =
        await buildBoard(String(req.query.userId || ''), req.query.prefs);
      res.json({
        events: (await dressTeams(mine.slice(0, 40))).map(ev => ({ ...ev, line: scoreline(ev) })),
        leagueNames: names,
        comps,
        at: new Date().toISOString(),
        knowsYou,
        // Enough for the phone to tell a quiet afternoon from a broken server.
        // Only the two states worth interrupting someone over are sent.
        feedOk: feedOk() && !stale,
        pushFailing: health.sendFailures >= 3,
      });
    });

    /* Your teams, each with its last match and its next: the row of badges
       across the top. One that will not answer is left out, not waited for. */
    app.get('/sports/my-teams', async (req, res) => {
      const asked = [...new Set(String(req.query.ids || '').split(','))].map(teamKey).filter(Boolean).slice(0, 16);
      const got = await Promise.all(asked.map(([sport, id]) => teams.get(sport, id)
        .then(t => ({ ...t, last: t.last.slice(0, 1), next: t.next.slice(0, 1) })).catch(() => null)));
      res.json({ teams: got.filter(Boolean) });
    });
    app.get('/sports/team', async (req, res) => {
      const key = teamKey(String(req.query.id || ''));
      if (!key) return res.status(400).json({ error: 'which team?' });
      try { res.json(await teams.get(...key)); }
      catch { res.status(502).json({ error: 'the fixtures could not be fetched' }); }
    });

    /**
     * The same board, small enough for a Home Screen widget.
     *
     * A widget redraws on iOS's schedule, not on ours, and it has no script
     * running between redraws — so it gets flat, finished strings rather than
     * anything it would have to work out, and only the handful of matches that
     * will fit on a tile.
     */
    app.get('/sports/widget', async (req, res) => {
      const userId = String(req.query.user || req.query.userId || '');
      if (!userId) return res.status(400).json({ error: 'which phone? pass ?user=<your code>' });
      const n = Math.min(8, Math.max(1, Number(req.query.n) || 6));

      let board;
      try { board = await buildBoard(userId, req.query.prefs); }
      catch { return res.status(502).json({ error: 'the scores could not be fetched' }); }

      // ESPN scores a football match 0-0 from the moment it is listed, hours
      // before anyone kicks anything. On a tile with no other context that
      // reads as a goalless draw in progress, so a match that has not started
      // carries no score at all.
      const side = (t, started, live) => ({
        abbr: t.abbr || '?',
        name: t.name || t.abbr || '?',
        score: !started || t.score === '' || t.score === undefined || t.score === null
          ? '' : String(t.score),
        logo: t.logo || '',
        // ESPN leaves isBatting set on whichever innings came last, so a
        // finished match would keep a side marked as still at the crease.
        batting: !!t.batting && !!live,
      });

      const matches = board.mine.slice(0, n).map(ev => {
        const [a, b] = ev.sport === 'cricket'
          ? ev.teams
          : [ev.teams.find(t => t.home) || ev.teams[0], ev.teams.find(t => !t.home) || ev.teams[1]];
        const started = ev.state !== 'pre';
        return {
          id: ev.id,
          sport: ev.sport,
          league: ev.leagueLabel || ev.league,
          live: ev.state === 'in',
          done: ev.state === 'post',
          // One short string for the corner of the tile: the clock while it is
          // live, the result once it is over, the kick-off before it starts.
          when: ev.state === 'in' ? (ev.clock || ev.detail || 'Live')
            : ev.state === 'post' ? (ev.detail || 'Final')
              : (ev.date || ''),
          note: ev.state === 'pre' ? (ev.title || '') : (ev.summary || ev.title || ''),
          a: side(a || {}, started, ev.state === 'in'),
          b: side(b || {}, started, ev.state === 'in'),
          url: matchUrl(ev),
        };
      });

      res.json({
        at: new Date().toISOString(),
        knowsYou: board.knowsYou,
        live: matches.filter(m => m.live).length,
        feedOk: feedOk(),
        matches,
      });
    });

    // One match in full: the scoreboard entry plus whatever detail its sport has.
    // A full innings is twenty-odd pages of ball-by-ball, so it is cached:
    // briefly while the match is live, longer once it cannot change again.
    const ballCache = keepFew(4);
    async function ballsFor(league, id, live) {
      const key = league + '|' + id;
      const hit = ballCache.get(key);
      if (hit && Date.now() - hit.at < (live ? 20 * 1000 : 10 * 60 * 1000)) return hit.items;
      const got = await detail.cricketAllBalls(league, id, { had: hit });
      ballCache.set(key, { at: Date.now(), ...got });
      return got.items;
    }

    /* A cricket series: who leads it, and every match of it. Asked for apart
       from the match, which should not wait for a week of other days. */
    app.get('/sports/cricket-series', async (req, res) => {
      try { res.json({ series: await cricketSeries(String(req.query.league || ''), String(req.query.id || '')) }); }
      catch { res.status(502).json({ error: 'the series could not be fetched' }); }
    });

    // Football gets the key-event timeline, cricket the most recent balls.
    async function matchDetail(league, id) {
      let ev = (await eventsIn(league)).find(e => String(e.id) === id);

      // One /summary carries the timeline, the lineups, the stats, the form and
      // the cricket card, so the sheet costs ESPN a single request.
      let summary = null;
      try { summary = await detail.matchSummary(league, ev ? ev.id : id); } catch { summary = null; }

      // Yesterday's match has dropped off the scoreboard, but its summary is
      // still there and carries the same header the board would have given
      // us. That is what makes an old notification, or a result you scrolled
      // past at midnight, still open.
      if (!ev && summary && summary.header) {
        try { ev = normalizeEvent(league, summary.header); } catch { ev = null; }
      }
      if (!ev) return null;
      // A summary files the ground under gameInfo rather than on the
      // competition, so a match rebuilt from one has to be told where it was
      // played.
      if (!ev.venue && summary && summary.gameInfo) {
        try { ev.venue = venueOf(summary.gameInfo); } catch { /* leave it blank */ }
      }
      const out = { event: { ...ev, line: scoreline(ev) }, at: new Date().toISOString() };
      // "Sixers won by 27 runs" names a side the way nobody else does.
      if (ev.sport === 'cricket' && ev.state === 'post') out.event.winner = String((winnerOf(ev.summary, ev.teams).team || {}).id || '');

      if (ev.sport === 'football' && summary) {
        try { out.lineups = detail.footballLineups(summary); } catch { out.lineups = null; }
        try { out.series = footballSeries(summary, ev); } catch { out.series = null; }
        try { out.form = detail.footballForm(summary); } catch { out.form = null; }
        try { out.stats = ev.state === 'pre' ? null : detail.footballTeamStats(summary); } catch { out.stats = null; }
      }

      if (ev.sport === 'football' && summary && ev.state === 'pre') {
        try { out.chances = detail.footballChances(summary); } catch { out.chances = null; }
        try { out.scorers = detail.footballScorers(summary); } catch { out.scorers = null; }
      }
      // A finished match still carries what it was given beforehand, which is
      // what a prediction is measured against.
      if (ev.sport === 'football' && summary && ev.state === 'post') {
        try { out.chances = detail.footballChances(summary); } catch { out.chances = null; }
      }

      if (ev.sport === 'football' && summary && ev.state !== 'pre') {
        try {
          // classifyFootball answers "does this deserve a push?", which is not
          // quite "is this worth a line on screen": kick-off belongs here, and
          // injury-delay pairs are noise either way.
          const shown = k => {
            const t = (k.typeText || '').toLowerCase();
            if (/delay/.test(t)) return null;
            if (/kickoff|start 1st half|first half begins/.test(t)) return 'start';
            return detail.classifyFootball(k.typeText) || 'other';
          };
          out.timeline = detail.keyEventsFrom(summary)
            .map(k => ({
              id: k.id,
              kind: shown(k),
              typeText: k.typeText,
              text: k.shortText || k.text,
              clock: k.clock,
              teamId: k.teamId,
              players: k.players,
              // "Goal! Arsenal 2, Chelsea 1." -- what each goal made it.
              score: (/^Goal!.*? (\d+), .*? (\d+)\./.exec(k.text) || /^Own Goal.*? (\d+), .*? (\d+)\./i.exec(k.text) || []).slice(1).join('–'),
            }))
            .filter(k => k.kind)
            .reverse();
        } catch { out.timeline = null; }
        // The whole account of the match, not only its highlights. Cricket
        // has had ball-by-ball from the start; this is football's.
        try {
          const said = detail.footballCommentary(summary);
          // A long match is a hundred and forty lines, and the ones worth
          // scrolling to are at the top. Enough to read, not enough to make
          // the sheet's first paint wait for it.
          out.commentary = said ? said.slice(0, 90).map(c => ({
            clock: c.clock,
            text: plain(c.text),
            kind: c.kind,
            teamName: c.teamName,
            players: c.players,
          })) : null;
        } catch { out.commentary = null; }
      }

      // One full read of the ball feed serves both the scorecard and the
      // commentary, so the sheet pays for it once.
      let allBalls = null;
      if (ev.sport === 'cricket' && ev.state !== 'pre') {
        try { allBalls = await ballsFor(league, ev.id, ev.state === 'in'); } catch { allBalls = null; }
      }

      if (ev.sport === 'cricket' && summary) {
        try {
          out.card = detail.cricketScorecard(summary, { live: ev.state === 'in', balls: allBalls });
        } catch { out.card = null; }
      }

      if (ev.sport === 'cricket' && ev.state !== 'pre') {
        try {
          const items = allBalls || (await detail.cricketBalls(league, ev.id)).items;
          out.balls = items.slice(-30).reverse().map(b => ({
            seq: Number(b.sequence || 0),
            over: (b.over || {}).overs || (b.over || {}).displayValue || '',
            runs: b.scoreValue === undefined || b.scoreValue === null ? null : Number(b.scoreValue),
            play: ((b.playType || {}).description || ''),
            wicket: /^out$|wicket/i.test((b.playType || {}).description || ''),
            text: b.shortText || b.text || '',
            score: detail.battingScore(b),
            team: (b.team || {}).abbreviation || (b.team || {}).displayName || '',
            innings: b.periodText || '',
            batter: ((b.batsman || {}).athlete || {}).displayName || '',
            batterRuns: (b.batsman || {}).totalRuns,
            batterBalls: (b.batsman || {}).faced,
            bowler: ((b.bowler || {}).athlete || {}).displayName || '',
          }));
        } catch { out.balls = null; }
      }

      return out;
    }

    const askedFor = (req, res) => {
      const from = req.method === 'POST' ? req.body || {} : req.query;
      const league = String(from.league || ''), id = String(from.id || '');
      if (league && id) return [league, id];
      res.status(400).json({ error: 'missing league or id' });
      return null;
    };
    app.get('/sports/match', async (req, res) => {
      const at = askedFor(req, res);
      if (!at) return;
      try {
        const out = await matchDetail(...at);
        if (!out) return res.status(404).json({ error: 'that match could not be found' });
        res.json(out);
      } catch (e) { res.status(502).json({ error: e.message }); }
    });

    /* What lies behind the score (analysis.js) and three lines on what was
       missed (ai.js). Asked for after the match itself, which never waits. */
    const analysisOf = suppliedAnalysis || createAnalysis({ keepFew, ballsOf: ballsFor });
    const details = keepFew(12);
    async function matchKept(league, id) {
      const key = league + '|' + id, hit = details.get(key);
      if (hit && Date.now() - hit.at < 20 * 1000) return hit.out;
      const out = await matchDetail(league, id);
      if (out) details.set(key, { at: Date.now(), out });
      return out;
    }
    // ESPN says who won a cricket match in words alone.
    const withWinner = ev => {
      const { team } = ev.sport === 'cricket' && ev.state === 'post' ? winnerOf(ev.summary, ev.teams) : {};
      return team ? { ...ev, teams: ev.teams.map(t => ({ ...t, winner: t === team })) } : ev;
    };
    app.get('/sports/analysis', async (req, res) => {
      const at = askedFor(req, res);
      if (!at) return;
      try {
        const d = await matchKept(...at);
        if (!d) return res.status(404).json({ error: 'that match could not be found' });
        const analysis = await analysisOf(withWinner(d.event)).catch(() => null);
        res.json({ analysis, catchUp: d.event.state === 'pre' ? null : ai.own(d, analysis), ask: ai.on });
      } catch { res.status(502).json({ error: 'the analysis could not be fetched' }); }
    });
    // Asked for when the tab is opened and not with every match, and apart from
    // the charts, which should not wait for somebody to finish writing.
    app.get('/sports/catch-up', async (req, res) => {
      const at = askedFor(req, res);
      if (!at) return;
      try {
        const d = await matchKept(...at);
        if (!d || d.event.state === 'pre') return res.json({ catchUp: null });
        const a = await analysisOf(withWinner(d.event)).catch(() => null);
        res.json({ catchUp: store.sportsSubs[String(req.query.userId || '')] ? await ai.catchUp(d, a) : ai.own(d, a) });
      } catch { res.status(502).json({ error: 'the match could not be fetched' }); }
    });
    // Only a phone this server sends alerts to may spend the day's allowance.
    app.post('/sports/ask', async (req, res) => {
      const at = askedFor(req, res);
      if (!at) return;
      if (!ai.on) return res.status(404).json({ error: 'the AI is not set up' });
      if (!store.sportsSubs[String(req.body.userId || '')]) return res.status(403).json({ error: 'turn on live updates first' });
      try {
        const d = await matchKept(...at);
        if (!d) return res.status(404).json({ error: 'that match could not be found' });
        res.json(await ai.ask(d, await analysisOf(withWinner(d.event)).catch(() => null), req.body.question));
      } catch { res.status(502).json({ error: 'the match could not be fetched' }); }
    });
    // How good finished matches were to watch, for the board. Never who won.
    app.get('/sports/worth', async (req, res) => {
      const ids = String(req.query.ids || '').split(',').map(x => x.split('|')).filter(x => /^(soccer|cricket)\//.test(x[0]) && /^\d{1,12}$/.test(x[1] || '')).slice(0, 8);
      const worth = {};
      for (const [league, id] of ids) {
        try {
          const ev = (await eventsIn(league)).find(e => String(e.id) === id);
          const a = ev && ev.state === 'post' ? await analysisOf(withWinner(ev)) : null;
          if (a && a.worth) worth[id] = a.worth;
        } catch { /* it is a nicety */ }
      }
      res.json({ worth });
    });

    // Tables move once a match, not once a minute.
    const tableCache = new Map();
    app.get('/sports/standings', async (req, res) => {
      const league = String(req.query.league || '');
      if (!league) return res.status(400).json({ error: 'missing league' });
      const hit = tableCache.get(league);
      if (hit && Date.now() - hit.at < 5 * 60 * 1000) return res.json(hit.body);
      try {
        const body = { table: await detail.standings(league), at: new Date().toISOString() };
        tableCache.set(league, { at: Date.now(), body });
        res.json(body);
      } catch (e) { res.status(502).json({ error: e.message }); }
    });

    /* A league's sides and what they have left, for the phone to play out. */
    app.get('/sports/season', async (req, res) => {
      const league = String(req.query.league || '');
      if (!season.offers(league)) return res.json({ season: null });
      try { res.json({ season: await season.get(league) }); }
      catch { res.status(502).json({ error: 'the season could not be fetched' }); }
    });

    /* A cup's rounds, ties and who is through. null for what has none. */
    app.get('/sports/cup', async (req, res) => {
      const league = String(req.query.league || '');
      if (season.offers(league)) return res.json({ cup: null });
      try { res.json({ cup: await cups.get(league) }); }
      catch { res.status(502).json({ error: 'the draw could not be fetched' }); }
    });

    /* Your matches, for the calendar on the phone to subscribe to. A calendar
       cannot sign in, so the address is the secret, and it is one that opens
       the calendar and nothing else: not the phone's own id, which changes
       what it follows. */
    app.post('/sports/calendar', (req, res) => {
      const rec = store.sportsSubs[String((req.body || {}).userId || '')];
      if (!rec) return res.status(404).json({ error: 'not subscribed' });
      if (!rec.calendar) { rec.calendar = crypto.randomBytes(18).toString('base64url'); persist(); }
      res.json({ path: '/sports/calendar/' + rec.calendar + '.ics' });
    });
    const calendars = keepFew(20);
    app.get('/sports/calendar/:key', async (req, res) => {
      const key = String(req.params.key || '').replace(/\.ics$/, '');
      const [userId, rec] = Object.entries(store.sportsSubs).find(([, r]) => key.length > 20 && r.calendar === key) || [];
      if (!rec) return res.status(404).type('text/plain').send('No such calendar');
      const hit = calendars.get(key);
      const send = text => { res.set('Cache-Control', 'private, max-age=1800'); res.type('text/calendar; charset=utf-8').send(text); };
      if (hit && Date.now() - hit.at < 20 * 60000) return send(hit.text);
      const prefs = migratePrefs(rec.prefs || {}), found = new Map();
      const ids = ['football', 'cricket'].flatMap(s => prefs.follow[s].map(id => [s, id])).slice(0, 30);
      const got = await Promise.allSettled([...ids.map(([s, id]) => teams.get(s, id, { all: true }).then(t => t.events)),
        buildBoard(userId).then(b => b.mine.filter(ev => prefs.matches.some(m => m.id === String(ev.id)) || ev.teams.some(t => (prefs.follow[ev.sport] || []).includes(String(t.id)))))]);
      // Half a calendar would take the other half off the phone.
      if (got.some(g => g.status === 'rejected')) return hit ? send(hit.text) : res.status(503).type('text/plain').send('Try again shortly');
      // The board's copy comes last and knows more.
      for (const g of got) for (const ev of g.value) if (Date.parse(ev.date) > Date.now() - 30 * 86400000) found.set(String(ev.id), { ...found.get(String(ev.id)), ...ev });
      const list = (await dressTeams([...found.values()])).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const text = calendar(list, { origin: process.env.RENDER_EXTERNAL_URL || '', linkTo: ev => matchUrl(ev, '') });
      calendars.set(key, { at: Date.now(), text });
      send(text);
    });

    /* Every match between two moments, which are somebody's midnight and the
       one after. ESPN files matches by the day in New York, so a day anywhere
       else is parts of two of its days. */
    const days = keepFew(24);
    const newYork = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(t).replace(/-/g, '');
    app.get('/sports/day', async (req, res) => {
      const from = Number(req.query.from), to = Number(req.query.to);
      if (!(from > 0) || !(to > from) || to - from > 36 * 3600000 || Math.abs(from - Date.now()) > 800 * 86400000) return res.status(400).json({ error: 'which day?' });
      const wanted = [...new Set([newYork(from), newYork(to - 1)])];
      const read = async (sport, day) => {
        const key = sport + day, hit = days.get(key), over = Date.parse(day.replace(/(....)(..)(..)/, '$1-$2-$3')) < Date.now() - 3 * 86400000;
        if (hit && Date.now() - hit.at < (over ? 6 * 3600000 : 60000)) return hit.comps;
        try {
          const comps = await dayFeed(sport, day);
          days.set(key, { at: Date.now(), comps });
          return comps;
        } catch (e) { if (hit) return hit.comps; throw e; }
      };
      const labels = new Map(LEAGUES.map(l => [l.id, l.label])), events = new Map(), missing = [];
      await Promise.all(['soccer', 'cricket'].map(async sport => {
        const got = await Promise.allSettled(wanted.map(d => read(sport, d)));
        if (got.some(g => g.status === 'rejected')) missing.push(sport === 'soccer' ? 'football' : sport);
        // A Test is filed under each of its days and dated by the first.
        got.forEach((g, i) => (g.value || []).forEach(c => c.events.forEach(e => {
          const at = Date.parse(e.date), on = at >= from && at < to;
          // A final nobody has reached yet.
          if (e.teams.every(t => /^tb[acd]$/i.test(t.abbr))) return;
          if (!on && !(sport === 'cricket' && at < from && (e.state === 'in' || /\btest\b|\bday\b/i.test(e.title + ' ' + e.summary)) && i === wanted.length - 1)) return;
          events.set(e.id, { ...e, leagueLabel: labels.get(e.league) || [labelFor(e.league), e.leagueLabel].find(n => n && n !== e.league) || e.league, detail: e.summary || '', clock: '', period: 0, teams: e.teams.map(t => ({ ...t, score: t.score || '' })) });
          const put = events.get(e.id);
          put.summary = sport === 'cricket' ? cricketSaid(e.outcome || '', put.teams, e.state) : '';
        })));
      }));
      if (missing.length === 2 && !events.size) return res.status(502).json({ error: 'that day could not be fetched' });
      const list = [...events.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      res.json({ events: (await dressTeams(list)).map(ev => ({ ...ev, line: scoreline(ev) })), missing });
    });

    app.post('/sports/poll-now', async (_req, res) => res.json({ ok: true, ...(await poll()) }));
  }

  return {
    register, start, poll, leagueEvents, leagueTeams, footballMore,
    status: () => ({
      ai: ai.status(),
      live: lastLiveCount,
      keen: lastKeenCount,
      // Ages in seconds read better than timestamps when you are squinting at
      // /health on a phone, and they do not need a clock to interpret.
      pollOkAgo: age(health.lastPollOkAt),
      pollTriedAgo: age(health.lastPollTryAt),
      pollError: health.lastPollError,
      lastAlertAgo: age(health.lastAlertAt),
      sendFailures: health.sendFailures,
      sendError: health.lastSendError,
      feedOk: feedOk(),
      nothingToPoll: health.nothingToPoll,
      // "One subscriber" is a count of records, which is not the same as one
      // phone that will actually be sent anything. These three say where a
      // silent server has stopped: a record with no push subscription, a
      // subscription with updates switched off, or an account following
      // nothing. Counts only — whose, and what they follow, stays private.
      withPush: Object.values(store.sportsSubs).filter(r => r && r.subscription).length,
      active: activeSubs().length,
      leaguesWatched: health.leaguesWatched,
      followsLeagues: health.followsLeagues,
      followsTeams: health.followsTeams,
      discoveryError: health.discoveryError,
      // Sheets held open on a live match. Each one pulls its match into the
      // fastest polling tier, so this is also why a cadence is what it is.
      streams: streaming,
    }),
    __health: health,
    __diag: diag, __watchdog: watchdog, __sweepDone: sweepDone, __saveDiag: saveDiag,
    __onBoard: onBoard, __notifies: notifies, __wants: wants,
    __keenlyFollowed: keenlyFollowed, __cadenceSeconds: cadenceSeconds,
    __repairFootballLeagues: repairFootballLeagues, __formerLeagueId: formerLeagueId,
    __labelFor: labelFor,
    __learnNames: async sport => {
      let learned = false;
      for (const c of await discovery.competitions(sport)) learned = rememberLabel(c.id, c.label) || learned;
      if (learned) persist();
      return learned;
    },
  };
}

module.exports = {
  createSportsService, LEAGUES, DISCOVERED_LABELS, FOOTBALL_KINDS, CRICKET_KINDS,
  tooOld, unplayable, worthShowing,
  normalizeEvent, diffEvent, snapshotOf, startsSoon, scoreline, migratePrefs, DEFAULT_PREFS,
  tossOf, tightFinish, scorersOf, surname, brief,
  inQuietHours, tabFor, matchUrl, deliveryFor, compose, minute, venueOf,
  keepFew, dressTeams, mirrorUrl, readScoreboard, diag, __fetchLeagueFrom: fetchLeague, __lastFull: lastFull, __liveCache: liveCache,
  width, oneLine, fit, alertLine, competition, titleLine, plain, requirement, minuteFirst,
};
