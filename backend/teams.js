'use strict';
/**
 * One team at a time: what it did last and what it plays next.
 *
 * The board is built from scoreboards, and a scoreboard is one matchday. It
 * moves on to the next one within a day or so, which is how a side could win
 * on Wednesday and by Friday the app had no trace of it anywhere.
 *
 * Football has a feed per team. Cricket does not, so a cricket side's
 * matches are picked out of the day-by-day header feed instead: the fortnight
 * ahead is what discovery already holds, and the fortnight behind is read here.
 */
const { parseHeader, getJson: fetchJson } = require('./discover.js');

const { cricketSaid, winnerOf } = require('./series.js');

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams';
const HEADER = 'https://site.web.api.espn.com/apis/v2/scoreboard/header';
const PAST = 6, NEXT = 8;
const DAYS_BACK = 14;
const TEAM_MS = 10 * 60 * 1000, PAST_MS = 60 * 60 * 1000;

const yyyymmdd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const hex6 = v => (/^[0-9a-f]{6}$/i.test(v || '') ? String(v).toLowerCase() : '');
const byDate = (a, b) => String(a.date).localeCompare(String(b.date));

/**
 * "India won by 17 runs", read from one side's point of view. The feed says
 * "Thunder" for Sydney Thunder, so the name is matched between the two sides,
 * and a name that fits neither is nobody's win and nobody's defeat.
 */
function cricketResult(said, team, teams) {
  // Also "Match tied (India won the one-over eliminator)".
  const s = String(said || '').toLowerCase(), [, winner] = /(?:^|\()([^()]+?) won\b/.exec(s) || [];
  if (!winner) return /\b(drawn|tied)\b/.test(s) ? 'D' : '';
  if (teams && teams.length === 2) {
    const won = winnerOf(said, teams).team;
    return won ? (won === team ? 'W' : 'L') : '';
  }
  const name = String((team || {}).name || '').toLowerCase();
  return !name ? '' : winner === name ? 'W' : 'L';
}

/** A shoot-out is level on goals, so the winner is asked for before the score is. */
function footballResult(comp, id) {
  const sides = comp.competitors || [];
  const us = sides.find(c => String((c.team || {}).id || c.id) === id), them = sides.find(c => c !== us);
  if (!us || !them) return '';
  if (us.winner === true) return 'W';
  if (them.winner === true) return 'L';
  return 'D';
}

/**
 * @param normalize  (leagueId, rawEvent) => the event shape the phone draws
 * @param keepFew    a cache that forgets
 * @param fixtures   sport => everything discovery knows is coming up
 * @param learn      told (leagueId, name) so a cup outside the catalogue has one
 * @param labelFor   leagueId => what the app calls it
 * @param known      (sport, id) => what the team directory has, for a side with nothing on
 */
function createTeams({ normalize, keepFew, fixtures, learn = () => {}, labelFor = id => id,
                       known = () => null, getJson = fetchJson, now = Date.now }) {
  const kept = keepFew(40);
  const asking = new Map();
  let past = null, pastAsk = null;

  async function football(id) {
    const [done, soon] = await Promise.all([
      getJson(`${SITE}/${id}/schedule`), getJson(`${SITE}/${id}/schedule?fixture=true`)]);
    const t = done.team || soon.team;
    if (!t) throw new Error('no such team');
    const read = raw => {
      const comp = (raw.competitions || [])[0] || {};
      const type = ((comp.status || {}).type) || {};
      // Postponed and abandoned count as over, with a score of nothing.
      if (type.state === 'post' && type.completed === false) return null;
      const league = 'soccer/' + ((raw.league || {}).slug || 'all');
      learn(league, (raw.league || {}).name);
      const ev = normalize(league, { ...raw, competitions: [{ ...comp,
        // Here a score is an object; everywhere else it is the figure.
        competitors: (comp.competitors || []).map(c => ({ ...c,
          score: c.score && typeof c.score === 'object' ? c.score.displayValue : c.score })) }] });
      if (ev.teams.length < 2) return null;
      if (ev.state === 'post') ev.res = footballResult(comp, id);
      // The day is settled and the kick-off is not: what it carries is a guess.
      if ((raw.timeValid ?? comp.timeValid) === false) ev.noTime = true;
      return ev;
    };
    const seen = new Set(), events = [];
    for (const raw of [...(done.events || []), ...(soon.events || [])]) {
      const ev = seen.has(String(raw.id)) ? null : read(raw);
      if (ev) { seen.add(ev.id); events.push(ev); }
    }
    const inEvent = events.flatMap(e => e.teams).find(x => x.id === id) || {};
    // "15th in English Premier League" names the league it means. Ours is the
    // id behind that name, so the page can offer the table and say it our way.
    const [, place, where] = /^(\S+) in (.+)$/.exec(t.standingSummary || '') || [];
    const raw = [...(done.events || []), ...(soon.events || [])].map(e => e.league || {})
      .find(l => l.slug && where && l.name === where);
    const league = raw ? 'soccer/' + raw.slug : '';
    return { team: { sport: 'football', id, name: t.displayName || t.name || inEvent.name || '',
      short: inEvent.short || t.displayName || '', abbr: t.abbreviation || '', logo: t.logo || inEvent.logo || '',
      colour: hex6(t.color), league,
      standing: place ? place + ' \u00b7 ' + (league ? labelFor(league) : where) : '' }, events };
  }

  /** The last fortnight of cricket, all of it, read once an hour at most. */
  async function lately() {
    if (past && now() - past.at < PAST_MS) return past.events;
    if (!pastAsk) pastAsk = (async () => {
      const days = Array.from({ length: DAYS_BACK }, (_, i) => i + 1), found = new Map();
      let answered = 0;
      const worker = async () => {
        for (let d = days.shift(); d; d = days.shift()) {
          try {
            const json = await getJson(`${HEADER}?sport=cricket&dates=${yyyymmdd(now() - d * 86400000)}`);
            answered += 1;
            for (const c of parseHeader(json, 'cricket')) for (const e of c.events) if (!found.has(e.id)) found.set(e.id, e);
          } catch { /* a day short is still most of a fortnight */ }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (!answered) { if (past) return past.events; throw new Error('no answer'); }
      past = { at: now(), events: [...found.values()] };
      return past.events;
    })().finally(() => { pastAsk = null; });
    return pastAsk;
  }

  async function cricket(id) {
    const [ahead, behind] = await Promise.all([
      fixtures('cricket').catch(() => null), lately().catch(() => null)]);
    if (!ahead && !behind) throw new Error('no answer');
    const seen = new Set(), events = [];
    for (const e of [...(ahead || []), ...(behind || [])]) {
      if (seen.has(e.id) || !e.teams.some(t => t.id === id)) continue;
      seen.add(e.id);
      learn(e.league, e.leagueLabel);
      const ev = { ...e, detail: e.summary || '', clock: '', period: 0, summary: e.outcome || '',
        teams: e.teams.map(t => ({ ...t, score: t.score || '' })) };
      ev.summary = cricketSaid(ev.summary, ev.teams, ev.state);
      if (ev.state === 'post') ev.res = cricketResult(e.outcome, ev.teams.find(t => t.id === id), ev.teams);
      events.push(ev);
    }
    const t = events.flatMap(e => e.teams).find(x => x.id === id) || known('cricket', id) || {};
    return { team: { sport: 'cricket', id, name: t.name || '', short: t.name || '', abbr: t.abbr || '',
      logo: t.logo || '', colour: '', league: '', standing: '' }, events };
  }

  /** { team, last: newest first, next: soonest first }, or with `all`, { team, events } and nothing left off. */
  async function get(sport, id, { all = false } = {}) {
    const key = sport + ':' + id, hit = kept.get(key);
    if (hit && now() - hit.at < TEAM_MS) return all ? hit.every : hit.value;
    if (!asking.has(key)) asking.set(key, (async () => {
      try {
        const { team, events } = await (sport === 'cricket' ? cricket : football)(id);
        const value = { team,
          last: events.filter(e => e.state === 'post').sort(byDate).reverse().slice(0, PAST),
          next: events.filter(e => e.state !== 'post').sort(byDate).slice(0, NEXT) };
        const every = { team, events: events.slice().sort(byDate) };
        kept.set(key, { at: now(), value, every });
        return { value, every };
      } catch (e) {
        if (hit) return hit;                    // yesterday's list beats none
        throw e;
      } finally { asking.delete(key); }
    })());
    const got = await asking.get(key);
    return all ? got.every : got.value;
  }
  return { get };
}

module.exports = { createTeams, cricketResult, footballResult };
