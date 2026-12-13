'use strict';
/**
 * Detail feeds — the per-match sources that carry the moments a scoreboard
 * summary cannot show.
 *
 *   Football: /summary?event=<id> -> keyEvents (kick-off, goals with scorer,
 *             yellow/red cards, substitutions, half-time, full-time, penalties)
 *   Cricket:  /playbyplay?event=<id>&page=<last> -> ball-by-ball, which carries
 *             wickets, every batter's running total (for 50/100/150/200),
 *             bowler wickets and the team score after each ball
 *
 * Both are diffed against a small persisted cursor, so a restart or a mid-match
 * subscribe never replays old events as fresh notifications.
 */

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';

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

/* ========================================================== FOOTBALL ===== */

// ESPN keyEvent type.text -> our alert kind. Unlisted types are ignored.
function classifyFootball(text = '') {
  const t = text.toLowerCase();
  if (/delay/.test(t)) return null;                      // VAR check noise
  if (/kickoff|start 1st half|first half begins/.test(t)) return null;  // scoreboard owns kick-off
  if (/own goal/.test(t)) return 'goal';
  if (/penalty\s*-\s*(missed|saved)/.test(t)) return 'other';
  if (/goal|penalty\s*-\s*scored/.test(t)) return 'goal';
  if (/second yellow|yellow red|red card/.test(t)) return 'red';
  if (/yellow card/.test(t)) return 'yellow';
  if (/substitut/.test(t)) return 'sub';
  // The final whistle reaches this feed before the scoreboard flips to "post".
  if (/end regular time|match ends|full-?time|end of (extra time|match)/.test(t)) return 'final';
  if (/halftime|half-time|start 2nd half|second half begins|extra time|shootout/.test(t)) return 'break';
  if (/penalty/.test(t)) return 'other';
  return null;
}

/**
 * ESPN writes the running score into the goal commentary:
 * "Goal! Crystal Palace 0, Liverpool 1. Alexis Mac Allister (Liverpool) header..."
 * Use that rather than the scoreboard, which can lag a goal by a poll cycle.
 */
function scoreFromGoalText(ev, text) {
  const m = /goal!\s*(.+?)\s+(\d+),\s*(.+?)\s+(\d+)\./i.exec(text || '');
  if (!m) return null;
  const [, n1, s1, n2, s2] = m;
  const abbr = name => {
    const hit = ev.teams.find(t => t.name.toLowerCase() === name.trim().toLowerCase())
             || ev.teams.find(t => name.trim().toLowerCase().includes(t.name.toLowerCase()))
             || ev.teams.find(t => t.name.toLowerCase().includes(name.trim().toLowerCase()));
    return hit ? hit.abbr : name.trim();
  };
  return `${abbr(n1)} ${s1}-${s2} ${abbr(n2)}`;
}

// "Assisted by Bradley Barcola with a cross." -> "Bradley Barcola"
const assistFrom = text => {
  const raw = (/assisted by ([^.,]+)/i.exec(text || '') || [])[1];
  return raw ? raw.split(/\s+(?:with|following|after)\s+/i)[0].trim() : undefined;
};

const EMOJI = { start: '🔴', goal: '⚽', red: '🟥', yellow: '🟨', sub: '🔄', break: '⏸', other: '⚠️' };

async function footballKeyEvents(leagueId, eventId) {
  return keyEventsFrom(await matchSummary(leagueId, eventId));
}

// Split out so an open match sheet, which wants the timeline *and* the lineups
// and the stats, pays for one /summary rather than two.
function keyEventsFrom(json) {
  return ((json || {}).keyEvents || []).map(k => ({
    id: String(k.id),
    typeText: (k.type || {}).text || '',
    text: k.text || '',
    shortText: k.shortText || '',
    clock: ((k.clock || {}).displayValue || '').trim(),
    teamId: String((k.team || {}).id || ''),
    teamName: (k.team || {}).displayName || '',
    players: (k.participants || []).map(p => (p.athlete || {}).displayName).filter(Boolean),
  }));
}

/**
 * @param ev    normalised scoreboard event (for the score line)
 * @param state persisted cursor: { seen: [keyEvent ids] }
 * @returns { alerts, state, seeded }
 */
function diffFootball(ev, state, scoreline, keyEvents) {
  const seen = new Set(state && state.seen ? state.seen : []);
  const fresh = keyEvents.filter(k => !seen.has(k.id));
  const nextState = { seen: keyEvents.map(k => k.id).slice(-120) };

  // First look at this match: record what already happened, announce nothing.
  if (!state || !state.seen) return { alerts: [], state: nextState, seeded: true };

  const alerts = [];
  for (const k of fresh) {
    const kind = classifyFootball(k.typeText);
    if (!kind) continue;
    const when = k.clock ? ' ' + k.clock : '';
    const league = ev.leagueLabel;

    if (kind === 'goal') {
      const own = /own goal/i.test(k.typeText);
      const pen = /penalty/i.test(k.typeText);
      const who = k.players[0] || '';
      const tag = own ? 'Own goal' : pen ? 'Penalty' : 'Goal';
      const assist = assistFrom(k.text);
      alerts.push({
        kind: 'goal',
        head: `⚽ ${tag}! ${scoreFromGoalText(ev, k.text) || scoreline}`,
        sub: `${who ? who + ' ' : ''}${when.trim()}${assist ? ' (assist: ' + assist.trim() + ')' : ''}${k.teamName ? ' · ' + k.teamName : ''} · ${league}`.trim(),
      });
    } else if (kind === 'final') {
      const word = /end regular time|full-?time|match ends/i.test(k.typeText) ? 'Full time' : k.typeText;
      alerts.push({ kind: 'final', head: `🏁 ${word}: ${scoreline}`, sub: `${ev.name} · ${league}` });
    } else if (kind === 'red') {
      alerts.push({
        kind: 'red',
        head: `🟥 Red card: ${k.players[0] || k.teamName || 'player'}`,
        sub: `${k.teamName}${when} · ${scoreline} · ${league}`,
      });
    } else if (kind === 'yellow') {
      alerts.push({
        kind: 'yellow',
        head: `🟨 ${k.players[0] || 'Booking'} booked`,
        sub: `${k.teamName}${when} · ${scoreline} · ${league}`,
      });
    } else if (kind === 'sub') {
      const [on, off] = k.players;
      alerts.push({
        kind: 'sub',
        head: `🔄 ${k.teamName || 'Substitution'}${when}`,
        sub: on && off ? `${on} replaces ${off} · ${league}` : (k.text || k.shortText || league),
      });
    } else if (kind === 'start') {
      alerts.push({ kind: 'start', head: `🔴 Kick-off: ${ev.name}`, sub: `${scoreline} · ${league}` });
    } else if (kind === 'break') {
      alerts.push({ kind: 'break', head: `⏸ ${k.typeText}: ${scoreline}`, sub: league });
    } else {
      alerts.push({
        kind: 'other',
        head: `${EMOJI.other} ${k.typeText}${when}`,
        sub: `${(k.text || k.shortText || '').slice(0, 120) || scoreline} · ${league}`,
      });
    }
  }
  return { alerts, state: nextState, seeded: false };
}

/* =========================================================== CRICKET ===== */

const BATTER_MARKS = [50, 100, 150, 200, 250, 300];
const TEAM_MARKS = [50, 100, 150, 200, 250, 300, 350, 400, 450, 500];
const BOWLER_MARKS = [3, 5, 7, 10];

const crossed = (marks, before, after) => marks.filter(m => before < m && after >= m).pop();

/**
 * A ball carries homeScore and awayScore, but they do NOT follow the
 * scoreboard's home/away: in a live Pakistan home Test, Pakistan's "121/3" sits
 * in awayScore while homeScore reads "0". So pick the side that actually holds
 * an innings in progress ("121/3") rather than trusting the field name.
 */
function battingScore(ball) {
  const a = String(ball.homeScore == null ? '' : ball.homeScore).trim();
  const b = String(ball.awayScore == null ? '' : ball.awayScore).trim();
  const inProgress = v => /\d+\s*\/\s*\d+/.test(v);
  const hasRuns = v => /[1-9]/.test(v);
  if (inProgress(a) !== inProgress(b)) return inProgress(a) ? a : b;
  if (hasRuns(a) !== hasRuns(b)) return hasRuns(a) ? a : b;
  return a.length >= b.length ? a : b;
}
const parseRuns = s => {
  const m = String(s || '').match(/(\d+)/);
  return m ? Number(m[1]) : null;
};

async function cricketBalls(leagueId, eventId, pageHint) {
  const url = p => `${ESPN}/${leagueId}/playbyplay?event=${encodeURIComponent(eventId)}&page=${p}`;
  const fresh = !pageHint;                      // first contact with this match
  const page = Math.max(1, Number(pageHint) || 1);

  let json = await getJson(url(page));
  let c = json.commentary || {};
  const pageCount = Number(c.pageCount || 1);
  let items = c.items || [];

  if (pageCount > page) {
    if (fresh) {
      // Seeding: only the newest page matters. Taking page 1 as the baseline
      // would make the whole innings look unseen on the next poll.
      try {
        const last = await getJson(url(pageCount));
        items = (last.commentary || {}).items || items;
      } catch { /* keep page 1 */ }
    } else {
      // Balls land on the last page; pick up any boundary we rolled past.
      for (let p = page + 1; p <= Math.min(pageCount, page + 2); p++) {
        try {
          const more = await getJson(url(p));
          items = items.concat((more.commentary || {}).items || []);
        } catch { /* keep what we have */ }
      }
    }
  }
  return { items, pageCount };
}

/**
 * @param state persisted cursor:
 *   { lastSeq, page, batters: {athleteId:period -> runs}, teams: {teamId:period -> runs}, bowlers: {...} }
 */
function diffCricket(ev, state, balls, pageCount) {
  const st = {
    lastSeq: state ? state.lastSeq : null,
    page: pageCount || (state && state.page) || 1,
    batters: { ...((state && state.batters) || {}) },
    teams: { ...((state && state.teams) || {}) },
    bowlers: { ...((state && state.bowlers) || {}) },
    period: state ? state.period : null,
  };
  const seeding = !state || state.lastSeq === null || state.lastSeq === undefined;

  const sorted = [...balls].sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0));
  const fresh = seeding ? sorted : sorted.filter(b => Number(b.sequence || 0) > Number(st.lastSeq));
  if (sorted.length) st.lastSeq = Number(sorted[sorted.length - 1].sequence || 0);

  const league = ev.leagueLabel;
  const alerts = [];

  for (const b of fresh) {
    const period = Number(b.period || 1);
    const battingId = String((b.team || {}).id || '');
    const battingAbbr = (b.team || {}).abbreviation || (b.team || {}).displayName || '';
    const teamScore = battingScore(b);
    const line = `${battingAbbr} ${teamScore || ''}`.trim();
    const play = ((b.playType || {}).description || '').toLowerCase();
    const bat = b.batsman || {};
    const batName = (bat.athlete || {}).displayName || '';
    const bowl = b.bowler || {};
    const bowlName = (bowl.athlete || {}).displayName || '';

    // Innings change
    if (b.periodText && st.period && b.periodText !== st.period && !seeding) {
      alerts.push({ kind: 'innings', head: `🏏 ${b.periodText}: ${line}`, sub: `${ev.name} · ${league}` });
    }
    if (b.periodText) st.period = b.periodText;

    // Wicket
    if (!seeding && /^out$|wicket/.test(play)) {
      alerts.push({
        kind: 'wicket',
        head: `🏏 WICKET: ${batName || 'batter'} ${bat.totalRuns ?? ''}${bat.faced ? ' (' + bat.faced + ')' : ''}`.trim(),
        sub: `${line}${bowlName ? ' · ' + bowlName : ''} · ${league}`,
      });
    }

    // Batter milestones (50 / 100 / 150 / 200 ...)
    if (bat.athlete && bat.athlete.id && bat.totalRuns !== undefined && bat.totalRuns !== null) {
      const key = bat.athlete.id + ':' + period;
      const before = st.batters[key];
      const after = Number(bat.totalRuns);
      const mark = before === undefined ? null : crossed(BATTER_MARKS, Number(before), after);
      st.batters[key] = after;
      if (!seeding && mark) {
        const emoji = mark >= 200 ? '🔥' : mark >= 100 ? '💯' : '🏏';
        const word = mark === 50 ? 'FIFTY' : mark === 100 ? 'HUNDRED' : `${mark}`;
        alerts.push({
          kind: 'batterMilestone',
          head: `${emoji} ${word}: ${batName}`,
          sub: `${after} off ${bat.faced || '?'}${bat.fours || bat.sixes ? ` (${bat.fours || 0}x4, ${bat.sixes || 0}x6)` : ''} · ${line} · ${league}`,
        });
      }
    }

    // Team total milestones, tracked per innings
    const runs = parseRuns(teamScore);
    if (battingId && runs !== null) {
      const key = battingId + ':' + period;
      const before = st.teams[key];
      const mark = before === undefined ? null : crossed(TEAM_MARKS, Number(before), runs);
      st.teams[key] = runs;
      if (!seeding && mark) {
        alerts.push({ kind: 'teamMilestone', head: `🏏 ${battingAbbr} past ${mark}`, sub: `${line} · ${ev.name} · ${league}` });
      }
    }

    // Bowler hauls
    if (bowl.athlete && bowl.athlete.id && bowl.wickets !== undefined) {
      const key = bowl.athlete.id + ':' + period;
      const before = st.bowlers[key];
      const after = Number(bowl.wickets);
      const mark = before === undefined ? null : crossed(BOWLER_MARKS, Number(before), after);
      st.bowlers[key] = after;
      if (!seeding && mark) {
        alerts.push({
          kind: 'bowlerMilestone',
          head: `🎯 ${bowlName}: ${mark} wickets`,
          sub: `${after}/${bowl.conceded ?? '?'} in ${bowl.overs ?? '?'} ov · ${line} · ${league}`,
        });
      }
    }

    // Boundaries (off by default — a T20 would buzz 30 times)
    if (!seeding && (play === 'six' || play === 'four')) {
      alerts.push({
        kind: 'boundary',
        head: `${play === 'six' ? '💥 SIX' : '4️⃣ FOUR'}: ${batName}`,
        sub: `${b.shortText || ''} · ${line} · ${league}`,
      });
    }
  }

  // Keep the cursor small.
  const trim = obj => Object.fromEntries(Object.entries(obj).slice(-60));
  st.batters = trim(st.batters);
  st.teams = trim(st.teams);
  st.bowlers = trim(st.bowlers);

  return { alerts, state: st, seeded: seeding };
}


/* =========================================================== SUMMARY ===== */

/**
 * One /summary carries the lineups, the team stats, recent form and the
 * cricket scorecard, so callers fetch it once and hand it to the readers
 * below instead of asking ESPN the same question four times.
 */
async function matchSummary(leagueId, eventId) {
  return getJson(`${ESPN}/${leagueId}/summary?event=${encodeURIComponent(eventId)}`);
}

/** Tables live on a different base from every other feed here. */
const ESPN_V2 = 'https://site.api.espn.com/apis/v2/sports';

const statOf = (stats, ...names) => {
  for (const n of names) {
    const s = (stats || []).find(x => x.name === n);
    if (s && s.displayValue !== undefined && s.displayValue !== '') return String(s.displayValue);
  }
  return '';
};

/** Teams, drivers and table rows all describe themselves slightly differently. */
const teamBits = t => ({
  id: String((t || {}).id || ''),
  name: (t || {}).displayName || (t || {}).name || '',
  abbr: (t || {}).abbreviation || (t || {}).shortDisplayName || '',
  logo: (((t || {}).logos || [])[0] || {}).href || (t || {}).logo || ((t || {}).flag || {}).href || '',
});

/* ---------------------------------------------------------- lineups ----- */

function footballLineups(summary) {
  const sides = ((summary || {}).rosters || []).map(r => {
    const players = (r.roster || []).map(p => ({
      id: String((p.athlete || {}).id || ''),
      name: (p.athlete || {}).displayName || (p.athlete || {}).name || '',
      short: (p.athlete || {}).shortName || '',
      jersey: String(p.jersey || ''),
      pos: ((p.position || {}).abbreviation) || '',
      place: Number(p.formationPlace || 0),
      starter: !!p.starter,
      on: !!p.subbedIn,
      off: !!p.subbedOut,
    }));
    return {
      ...teamBits(r.team),
      homeAway: r.homeAway || '',
      formation: r.formation || '',
      starters: players.filter(p => p.starter).sort((a, b) => a.place - b.place),
      bench: players.filter(p => !p.starter),
    };
  });
  return sides.some(s => s.starters.length) ? sides : null;
}

/* ------------------------------------------------------- team stats ----- */

// The ten a match report actually leads with, in reading order. ESPN ships
// twenty-eight; the rest are noise on a phone.
const FOOTBALL_STATS = [
  ['possessionPct', 'Possession', '%'],
  ['totalShots', 'Shots', ''],
  ['shotsOnTarget', 'On target', ''],
  ['wonCorners', 'Corners', ''],
  ['saves', 'Saves', ''],
  ['passPct', 'Pass accuracy', '%'],
  ['foulsCommitted', 'Fouls', ''],
  ['offsides', 'Offsides', ''],
  ['yellowCards', 'Yellow cards', ''],
  ['redCards', 'Red cards', ''],
];

function footballTeamStats(summary) {
  const boxTeams = (((summary || {}).boxscore || {}).teams) || [];
  if (boxTeams.length < 2) return null;
  const comp = ((((summary || {}).header || {}).competitions) || [])[0] || {};
  const haOf = id => ((comp.competitors || []).find(c => String((c.team || {}).id) === String(id)) || {}).homeAway || '';
  const bySide = ha => boxTeams.find(t => haOf((t.team || {}).id) === ha);
  const home = bySide('home') || boxTeams[0];
  const away = bySide('away') || boxTeams[1];
  // ESPN rounds passPct to one decimal of a ratio (0.8), which reads as a flat
  // 80% for both sides; the raw counts are right there, so use them.
  const ratio = (t, top, bottom) => {
    const x = Number(statOf(t.statistics, top));
    const y = Number(statOf(t.statistics, bottom));
    return y > 0 ? String(Math.round(x * 1000 / y) / 10) : '';
  };
  const read = (t, name) => (name === 'passPct' && ratio(t, 'accuratePasses', 'totalPasses'))
    || statOf(t.statistics, name);

  const rows = FOOTBALL_STATS.map(([name, label, unit]) => {
    const h = read(home, name);
    const a = read(away, name);
    if (h === '' && a === '') return null;
    // possessionPct arrives as 52.5, passPct as 0.8. Anything at or under 1
    // on a percentage stat is a ratio wearing the wrong hat.
    const num = v => {
      const n = Number(String(v).replace(/[^\d.]/g, '')) || 0;
      return unit === '%' && n > 0 && n <= 1 ? n * 100 : n;
    };
    const hn = num(h);
    const an = num(a);
    const show = (v, n) => (unit === '%' ? String(Math.round(n * 10) / 10) : (v || '0'));
    return { name, label, unit, home: show(h, hn), away: show(a, an), homeNum: hn, awayNum: an };
  }).filter(Boolean);
  if (!rows.length) return null;
  return { home: teamBits(home.team), away: teamBits(away.team), rows };
}

/* -------------------------------------------------------- form / h2h ---- */

function footballForm(summary) {
  const form = (((summary || {}).lastFiveGames) || []).map(f => ({
    ...teamBits(f.team),
    games: (f.events || []).map(e => ({
      result: e.gameResult || '',
      score: e.score || '',
      home: e.atVs === 'vs',
      date: e.gameDate || '',
      opponent: (e.opponent || {}).displayName || '',
      opponentAbbr: (e.opponent || {}).abbreviation || '',
      competition: e.leagueAbbreviation || e.leagueName || '',
    })).filter(g => g.result),
  })).filter(f => f.games.length);

  const series = (((summary || {}).seasonseries) || [])[0];
  const head = series ? {
    summary: series.summary || '',
    label: series.shortSummary || series.seriesLabel || '',
  } : null;

  return form.length || (head && head.summary) ? { form, head } : null;
}

/* ------------------------------------------------- cricket scorecard ---- */

/** "48.3" is 48 overs and 3 balls, not 48.3 overs. */
function oversToDecimal(o) {
  const [whole, balls] = String(o === undefined || o === null ? '' : o).split('.');
  if (whole === '' || whole === undefined) return 0;
  return Number(whole || 0) + Number(balls || 0) / 6;
}

function cricketScorecard(summary, { live = false, balls = null } = {}) {
  const cards = ((summary || {}).matchcards) || [];
  const fromBalls = balls ? cardFromBalls(balls) : new Map();
  if (!cards.length && !fromBalls.size) return null;
  const comp = ((((summary || {}).header || {}).competitions) || [])[0] || {};
  const competitors = comp.competitors || [];

  const note = ((summary || {}).notes || []).find(n => /over match/i.test(n.text || ''));
  const allotted = note ? Number((String(note.text).match(/(\d+)\s*-?\s*over/i) || [])[1] || 0) : 0;

  const byInnings = new Map();
  for (const c of cards) {
    const n = Number(c.inningsNumber || 0) || 1;
    if (!byInnings.has(n)) byInnings.set(n, { innings: n, batting: null, bowling: null, partnerships: null });
    const slot = byInnings.get(n);
    const rows = c.playerDetails || [];
    // ESPN sends three cards an innings: batting (11), bowling (12) and
    // partnerships (13). Anything that is not clearly one of them is left
    // alone, because a card read as batting by mistake blanks the scorecard.
    const kind = String(c.typeID) === '11' || /bat/i.test(c.headline || '') ? 'bat'
      : String(c.typeID) === '12' || /bowl/i.test(c.headline || '') ? 'bowl'
      : String(c.typeID) === '13' || /partnership/i.test(c.headline || '') ? 'pship'
      : '';
    if (kind === 'pship') {
      slot.partnerships = rows.map(r => ({
        runs: String(r.partnershipRuns || '0'),
        overs: String(r.partnershipOvers || ''),
        // The wicket that ended it; the last stand of an innings has none.
        out: r.partnershipWicketName || '',
        how: r.fowType || '',
        // ESPN often leaves the two batters' individual runs blank, so they
        // stay blank rather than being reported as nought.
        a: { name: r.player1Name || '', runs: String(r.player1Runs || '') },
        b: { name: r.player2Name || '', runs: String(r.player2Runs || '') },
      })).filter(r => r.a.name || r.b.name);
    } else if (kind === 'bowl') {
      slot.bowling = {
        team: c.teamName || '',
        rows: rows.map(p => ({
          id: String(p.playerID || ''),
          name: p.playerName || '',
          overs: String(p.overs || ''),
          maidens: String(p.maidens || '0'),
          conceded: String(p.conceded || '0'),
          wickets: String(p.wickets || '0'),
          economy: String(p.economyRate || ''),
          extras: p.nbw || '',
        })),
      };
    } else if (kind === 'bat') {
      slot.batting = {
        team: c.teamName || '',
        runs: String(c.runs || ''),
        total: c.total || '',
        extras: c.extras || '',
        rows: rows.map(p => {
          const balls = Number(p.ballsFaced || 0);
          return {
            id: String(p.playerID || ''),
            name: p.playerName || '',
            out: p.dismissal || '',
            notOut: !p.dismissal || /not\s*out/i.test(p.dismissal),
            runs: String(p.runs || '0'),
            balls: String(p.ballsFaced || '0'),
            fours: String(p.fours || '0'),
            sixes: String(p.sixes || '0'),
            sr: balls ? (Number(p.runs || 0) * 100 / balls).toFixed(1) : '',
          };
        }),
      };
    }
  }

  // The linescores are the authority on who batted when: matchcards carry only
  // the innings ESPN calls current, so an innings with no card still earns its
  // summary line.
  const periods = new Set([...byInnings.keys(), ...fromBalls.keys()]);
  for (const c of competitors) for (const l of (c.linescores || [])) if (Number(l.period)) periods.add(Number(l.period));

  const innings = [...periods].sort((a, b) => a - b).map(n => {
    const lineOf = c => ((c.linescores || []).find(l => Number(l.period) === n) || {});
    const who = competitors.find(c => lineOf(c).isBatting)
      || competitors.slice().sort((a, b) => Number(lineOf(b).runs || 0) - Number(lineOf(a).runs || 0))[0]
      || {};
    const ls = lineOf(who);
    const i = byInnings.get(n) || { innings: n, batting: null, bowling: null, partnerships: null };
    // The ball feed is current and the match cards are not, so where both have
    // an innings the ball feed wins. The cards keep the partnerships, which
    // the ball feed has no equivalent for.
    const fb = fromBalls.get(n);
    if (fb && fb.batting) i.batting = { ...fb.batting, team: (i.batting || {}).team || '' };
    if (fb && fb.bowling) i.bowling = { ...fb.bowling, team: (i.bowling || {}).team || '' };
    const runs = Number(ls.runs || (i.batting || {}).runs || 0);
    const overs = oversToDecimal(ls.overs);
    const rate = overs > 0 ? runs / overs : 0;
    const current = !!ls.isBatting && !!ls.isCurrent && live;
    const target = Number(ls.target || 0);
    const left = allotted && overs ? allotted - overs : 0;
    // Extras are whatever the innings total has that the batters do not. The
    // ball feed gives no extras line of its own, and this is exact.
    const offBat = ((i.batting || {}).rows || []).reduce((t, r) => t + Number(r.runs || 0), 0);
    const extras = (i.batting || {}).rows && runs > 0 ? Math.max(0, runs - offBat) : null;

    return {
      innings: n,
      batting: i.batting,
      bowling: i.bowling,
      partnerships: i.partnerships,
      extras,
      ...teamBits(who.team),
      runs,
      wickets: Number(ls.wickets || 0),
      overs: ls.overs === undefined || ls.overs === null ? '' : String(ls.overs),
      target,
      note: ls.description || '',
      fours: Number(ls.fours || 0),
      sixes: Number(ls.sixes || 0),
      current,
      runRate: rate ? Number(rate.toFixed(2)) : 0,
      projected: current && allotted && rate ? Math.round(rate * allotted) : 0,
      required: current && target && left > 0 ? Number(((target - runs) / left).toFixed(2)) : 0,
      ballsLeft: current && allotted ? Math.max(0, Math.round((allotted - overs) * 6)) : 0,
    };
  });

  // Both sides carry a linescore for both innings from the first ball of the
  // match, so an innings nobody has batted in yet would otherwise show up as
  // an empty 0/0 panel.
  const real = innings.filter(i => i.runs > 0 || i.wickets > 0 || oversToDecimal(i.overs) > 0
    || (i.batting && i.batting.rows.length));
  return real.length ? { allotted, innings: real } : null;
}

/* --------------------------------------------------------- standings ---- */

async function standings(leagueId) {
  const json = await getJson(`${ESPN_V2}/${leagueId}/standings`);
  const groups = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    const entries = ((node.standings || {}).entries) || [];
    if (entries.length) {
      groups.push({
        name: node.name || (node.standings || {}).displayName || '',
        rows: entries.map((e, i) => {
          const who = e.team || e.athlete || {};
          const s = e.stats || [];
          return {
            rank: Number(statOf(s, 'rank')) || i + 1,
            ...teamBits(who),
            // Football says wins, cricket says matchesWon, F1 says championshipPts.
            played: statOf(s, 'gamesPlayed', 'matchesPlayed'),
            win: statOf(s, 'wins', 'matchesWon'),
            draw: statOf(s, 'ties', 'matchesTied'),
            loss: statOf(s, 'losses', 'matchesLost'),
            diff: statOf(s, 'pointDifferential'),
            nrr: statOf(s, 'netrr'),
            points: statOf(s, 'points', 'championshipPts', 'matchPoints'),
            note: ((e.note || {}).description) || '',
          };
        }).sort((a, b) => a.rank - b.rank),
      });
    }
    (node.children || []).forEach(walk);
  };
  walk(json);
  if (!groups.length) return null;
  return { name: json.name || '', groups };
}

/* ================================================== CRICKET SCORECARD ==== */

/**
 * ESPN's match cards lag badly and often cover only one innings: mid-match
 * they can be half an hour behind the scoreboard, which showed batters who
 * were already out as "not out" on nought while the header read 340 all out.
 *
 * The ball-by-ball feed is the same data the commentary comes from and it is
 * always current. Better still, every ball carries the batter's and bowler's
 * *running* totals, so a card can be rebuilt by remembering the latest figure
 * seen for each player rather than by adding anything up — no guessing about
 * whether a wide counts to the striker.
 */
async function cricketAllBalls(leagueId, eventId, { maxPages = 60 } = {}) {
  const url = p => `${ESPN}/${leagueId}/playbyplay?event=${encodeURIComponent(eventId)}&page=${p}`;
  const first = await getJson(url(1));
  const total = Number(((first || {}).commentary || {}).pageCount || 1);
  const pages = Math.min(total, maxPages);
  const rest = await pooled(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2), 6,
    // A page that will not load is skipped rather than failing the sheet: a
    // card missing one over still beats no card at all.
    async p => { try { return await getJson(url(p)); } catch (_) { return null; } },
  );
  const items = [first, ...rest].flatMap(j => ((j || {}).commentary || {}).items || []);
  return { items, pages, total, truncated: total > pages };
}

/** Innings number -> { batting, bowling }, rebuilt from those running totals. */
function cardFromBalls(items) {
  const inn = new Map();
  const slot = n => {
    if (!inn.has(n)) inn.set(n, { bat: new Map(), bowl: new Map(), seq: 0 });
    return inn.get(n);
  };

  for (const b of items || []) {
    const n = Number(b.period || 0);
    if (!n) continue;
    const s = slot(n);

    // Both ends are named on every ball, so a batter is on the card from the
    // moment they walk out, not from the first ball they happen to face.
    for (const side of [b.batsman, b.otherBatsman]) {
      const a = side && side.athlete;
      if (!a || !a.id) continue;
      const id = String(a.id);
      const cur = s.bat.get(id) ||
        { id, name: a.displayName || a.name || '', seen: s.seq++, runs: 0, balls: -1, fours: 0, sixes: 0, out: '' };
      const faced = Number(side.faced || 0);
      if (faced >= cur.balls) {
        cur.runs = Number(side.totalRuns || 0);
        cur.balls = faced;
        cur.fours = Number(side.fours || 0);
        cur.sixes = Number(side.sixes || 0);
      }
      s.bat.set(id, cur);
    }

    // A run-out can take the non-striker, so the dismissal names its own
    // batter and that is the one to mark, not whoever faced the ball.
    const d = b.dismissal || {};
    if (d.dismissal === true) {
      const a = (d.batsman || {}).athlete;
      const row = a && a.id && s.bat.get(String(a.id));
      if (row) row.out = d.type || d.text || 'out';
    }

    const bw = b.bowler && b.bowler.athlete;
    if (bw && bw.id) {
      const id = String(bw.id);
      const cur = s.bowl.get(id) || { id, name: bw.displayName || bw.name || '', seen: s.seq++, balls: -1 };
      const balls = Number(b.bowler.balls || 0);
      if (balls >= cur.balls) {
        cur.balls = balls;
        cur.overs = String(b.bowler.overs === undefined ? '' : b.bowler.overs);
        cur.maidens = String(b.bowler.maidens || '0');
        cur.conceded = String(b.bowler.conceded || '0');
        cur.wickets = String(b.bowler.wickets || '0');
      }
      s.bowl.set(id, cur);
    }
  }

  const out = new Map();
  for (const [n, s] of inn) {
    const bats = [...s.bat.values()].sort((a, b) => a.seen - b.seen).map(r => ({
      id: r.id,
      name: r.name,
      out: r.out,
      notOut: !r.out,
      runs: String(r.runs),
      balls: String(Math.max(0, r.balls)),
      fours: String(r.fours),
      sixes: String(r.sixes),
      sr: r.balls > 0 ? (r.runs * 100 / r.balls).toFixed(1) : '',
    }));
    const bowls = [...s.bowl.values()].sort((a, b) => a.seen - b.seen).map(r => ({
      id: r.id,
      name: r.name,
      overs: r.overs,
      maidens: r.maidens,
      conceded: r.conceded,
      wickets: r.wickets,
      economy: Number(r.balls) > 0 ? (Number(r.conceded) * 6 / Number(r.balls)).toFixed(2) : '',
      extras: '',
    }));
    out.set(n, {
      batting: bats.length ? { team: '', runs: '', total: '', extras: '', rows: bats } : null,
      bowling: bowls.length ? { team: '', rows: bowls } : null,
      fromBalls: true,
    });
  }
  return out;
}

/* ================================================================ F1 ===== */

/**
 * Formula 1 is the odd one out. There is no /summary for it on the site API,
 * which is why a session used to show nothing but the finishing order. The
 * core API does have the detail, but one request per car: a list of the
 * competitors, then each car's statistics behind its own $ref.
 */
const ESPN_CORE = 'https://sports.core.api.espn.com/v2/sports/racing/leagues';

/** Runs the jobs a few at a time, so a 22-car grid is not 22 sockets at once. */
async function pooled(items, width, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i], i);
  }));
  return out;
}

const F1_FIELDS = [
  'place', 'totalTime', 'behindTime', 'behindLaps', 'lapsCompleted', 'lapsLead', 'pitsTaken',
  'fastestLap', 'fastestLapNum', 'championshipPts',
  'qual1TimeMS', 'qual2TimeMS', 'qual3TimeMS',
];

// A qualifying time of exactly 0.000 means the car never set one in that
// segment, not that it went round in no time.
const lapTime = v => (!v || /^0?[.:]?0+(\.0+)?$/.test(String(v).trim()) ? '' : String(v));

/**
 * The classification for one session: gap, laps, pit stops and the fastest
 * lap after a race; Q1, Q2 and Q3 after qualifying; the best lap after
 * practice. Keyed by competitor id, which is what the scoreboard's driver
 * rows carry, so the caller can join the two without guessing.
 */
async function f1Session(leagueId, eventId, compId) {
  const base = `${ESPN_CORE}/${leagueId.split('/')[1] || 'f1'}/events/` +
    `${encodeURIComponent(eventId)}/competitions/${encodeURIComponent(compId)}/competitors`;
  const list = await getJson(`${base}?limit=40`);
  const items = (list || {}).items || [];
  if (!items.length) return null;

  const rows = await pooled(items, 8, async it => {
    const ref = String(it.$ref || '').split('?')[0] || `${base}/${it.id}`;
    const stat = {};
    try {
      const js = await getJson(ref + '/statistics');
      for (const c of (((js || {}).splits || {}).categories || [])) {
        for (const x of (c.stats || [])) if (F1_FIELDS.includes(x.name)) stat[x.name] = x.displayValue;
      }
    } catch (_) { /* a car with no statistics is still on the grid */ }

    const laps = Number(stat.lapsCompleted || 0);
    return {
      ref,
      id: String(it.id || ''),
      order: Number(it.order || 0),
      car: String((it.vehicle || {}).number || ''),
      make: (it.vehicle || {}).manufacturer || '',
      colour: (it.vehicle || {}).teamColor || '',
      winner: it.winner === true,
      laps,
      time: lapTime(stat.totalTime),
      gap: stat.behindTime || '',
      led: Number(stat.lapsLead || 0),
      down: Number(stat.behindLaps || 0),
      pits: stat.pitsTaken === undefined ? null : Number(stat.pitsTaken),
      fastest: lapTime(stat.fastestLap),
      fastestLap: Number(stat.fastestLapNum || 0),
      points: stat.championshipPts === undefined ? null : Number(stat.championshipPts),
      q1: lapTime(stat.qual1TimeMS),
      q2: lapTime(stat.qual2TimeMS),
      q3: lapTime(stat.qual3TimeMS),
    };
  });

  rows.sort((a, b) => (a.order || 99) - (b.order || 99));

  const kind = rows.some(r => r.q1 || r.q2 || r.q3) ? 'quali'
    : rows.some(r => r.pits !== null) ? 'race'
    : 'practice';

  // Only in a race does a lap count mean distance covered. In qualifying and
  // practice it is laps run, so a driver who did nine is not nine laps down.
  const full = kind === 'race' ? Math.max(0, ...rows.map(r => r.laps)) : 0;

  // behindLaps is set for anyone off the lead lap, and that covers both a car
  // still running a lap down and a car that stopped on lap three, so it cannot
  // tell them apart. Only the status says which, and it costs a request a car,
  // so it is asked for exactly the cars in question — often none at all.
  const off = kind === 'race' ? rows.filter(r => r.down > 0 || (!r.time && r.laps < full)) : [];
  await pooled(off, 8, async r => {
    try {
      const js = await getJson(r.ref + '/status');
      r.status = ((js || {}).type || {}).description || '';
    } catch (_) { r.status = ''; }
  });

  for (const r of rows) {
    delete r.ref;
    const gone = /retir|accident|collis|withdraw|dns|dnf|disqual/i.test(r.status || '');
    r.out = kind === 'race' && (gone || (!r.status && !r.time && !!full && r.laps < full));
    r.lapped = kind === 'race' && !r.out ? (r.down || (r.time && r.laps < full ? full - r.laps : 0)) : 0;
    if (kind !== 'race') { r.points = null; r.pits = null; r.led = 0; r.down = 0; r.status = ''; }
  }

  return { kind, laps: full, rows };
}

module.exports = {
  footballKeyEvents, keyEventsFrom, diffFootball, classifyFootball, scoreFromGoalText, battingScore,
  cricketBalls, diffCricket,
  matchSummary, footballLineups, footballTeamStats, footballForm, cricketScorecard, standings,
  oversToDecimal, f1Session, cricketAllBalls, cardFromBalls,
};
