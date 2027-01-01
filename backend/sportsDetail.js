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
/**
 * ESPN's goal commentary carries the new score: "Goal! Arsenal 2, Chelsea 1."
 * It is the quickest thing on the feed, which is why it is preferred over the
 * scoreboard. The names are matched against the event's own so that whatever
 * the commentary calls a side, the notification calls it what the rest of the
 * app does.
 */
function scoreFromGoalText(ev, text) {
  const m = /goal!\s*(.+?)\s+(\d+),\s*(.+?)\s+(\d+)\./i.exec(text || '');
  if (!m) return null;
  const [, n1, s1, n2, s2] = m;
  const known = name => {
    const hit = ev.teams.find(t => t.name.toLowerCase() === name.trim().toLowerCase())
             || ev.teams.find(t => name.trim().toLowerCase().includes(t.name.toLowerCase()))
             || ev.teams.find(t => t.name.toLowerCase().includes(name.trim().toLowerCase()));
    return hit ? hit.name : name.trim();
  };
  return `${known(n1)} ${s1}–${s2} ${known(n2)}`;
}

/**
 * ESPN's label for a stoppage, written the way a match report writes it — and
 * with the right sign, because a restart is not a pause.
 */
function breakWording(text) {
  const t = String(text || '').trim();
  if (/^end 1st half$|^halftime$|^half.?time$/i.test(t)) return { what: 'Half-time', emoji: '⏸' };
  if (/^end 2nd half$|^end regular time$/i.test(t)) return { what: 'Full time', emoji: '🏁' };
  if (/start.*(2nd|second) half/i.test(t)) return { what: 'Second half under way', emoji: '▶️' };
  if (/start.*extra time/i.test(t)) return { what: 'Extra time', emoji: '▶️' };
  if (/shootout/i.test(t)) return { what: 'Penalty shootout', emoji: '🎯' };
  return { what: t, emoji: /start|resum|under\s?way/i.test(t) ? '▶️' : '⏸' };
}

// "Assisted by Bradley Barcola with a cross." -> "Bradley Barcola"
const assistFrom = text => {
  const raw = (/assisted by ([^.,]+)/i.exec(text || '') || [])[1];
  return raw ? raw.split(/\s+(?:with|following|after)\s+/i)[0].trim() : undefined;
};

const DOT = ' · ';
const joinDot = (...parts) => parts.filter(Boolean).join(DOT);
/** "27'" and "90'+3'" both become "27′" / "90+3′". */
const minute = clock => {
  const t = String(clock || '').trim().replace(/'/g, '');
  return t ? t + '′' : '';
};
/** "Bukayo Saka (Arsenal)" — who did it, and for whom. */
const nameAndTeam = (player, team) =>
  player ? (team ? `${player} (${team})` : player) : (team || '');

// Surname particles stay with the surname: "AB de Villiers" is not "A D
// Villiers". Initials already written as initials stay as they are.
const PARTICLE = /^(de|del|della|van|von|der|den|du|da|di|le|la|al|bin|ibn|dos|das|el)$/i;
const asInitial = p => (/^[A-Z]{1,3}$/.test(p) ? p : p[0].toUpperCase());

/**
 * "Pavan Rathnayake" becomes "P Rathnayake", "Nitish Kumar Reddy" becomes
 * "N K Reddy". Scorecards have written names this way for a century, so it
 * reads as shorthand rather than as something that got cut off — which is
 * what matters on a lock screen, where the alternative is a wrapped line
 * with one orphaned word on it. A single word is left alone: a surname on
 * its own is already as short as a name goes.
 */
function shortName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts.join(' ');
  const last = [parts.pop()];
  while (parts.length > 1 && PARTICLE.test(parts[parts.length - 1])) last.unshift(parts.pop());
  return parts.map(asInitial).join(' ') + ' ' + last.join(' ');
}

/** "Nitish Kumar Reddy" becomes "Reddy". The last rung before facts start to go. */
function surname(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const last = [parts.pop()];
  while (parts.length && PARTICLE.test(parts[parts.length - 1])) last.unshift(parts.pop());
  return last.join(' ');
}

async function footballKeyEvents(leagueId, eventId) {
  return keyEventsFrom(await matchSummary(leagueId, eventId));
}

// Split out so an open match sheet, which wants the timeline *and* the lineups
// and the stats, pays for one /summary rather than two.
/**
 * Everything that was said about a football match, not only the highlights.
 *
 * Cricket has had ball-by-ball since the start; football had a timeline of
 * goals and cards, which is a summary of a match rather than an account of
 * one. The same feed carries the whole commentary -- a hundred and forty lines
 * for a league game, fouls and corners and all -- and each line names its own
 * kind, so the moments that matter can still stand out inside it instead of
 * living in a list of their own.
 *
 * Returns null when the feed has no commentary at all, which is different from
 * a match where nothing has been said yet: the first is "not available here",
 * the second is "not yet".
 */
function footballCommentary(json) {
  const said = (json || {}).commentary;
  if (!Array.isArray(said)) return null;
  const out = said.map(c => {
    const play = c.play || {};
    const typeText = ((play.type || {}).text || '').trim();
    return {
      seq: Number(c.sequence || 0),
      clock: (((c.time || {}).displayValue) || ((play.clock || {}).displayValue) || '').trim(),
      text: String(c.text || '').replace(/\s+/g, ' ').trim(),
      typeText,
      // The same classifier the alerts use, so a goal is a goal on both.
      kind: typeText ? classifyFootball(typeText) : null,
      // Commentary names the side but not its id, so the crest is found by
      // name. A line about nobody in particular names nobody.
      teamName: ((play.team || {}).displayName || '').trim(),
      players: (play.participants || [])
        .map(x => ((x.athlete || {}).displayName || '').trim()).filter(Boolean),
    };
  }).filter(x => x.text);
  // Newest first, the way the match is read while it is being played. ESPN's
  // own order is oldest first and its sequence numbers are the tiebreak.
  out.sort((a, b) => b.seq - a.seq);
  return out;
}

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
  const sentOff = k => keyEvents.slice(0, keyEvents.indexOf(k) + 1)
    .filter(x => x.teamName === k.teamName && classifyFootball(x.typeText) === 'red').length;
  for (const k of fresh) {
    const kind = classifyFootball(k.typeText);
    if (!kind) continue;
    const when = minute(k.clock);

    if (kind === 'goal') {
      const own = /own goal/i.test(k.typeText);
      const pen = /penalty/i.test(k.typeText);
      const assist = assistFrom(k.text);
      alerts.push({
        kind: 'goal',
        what: own ? 'Own goal' : pen ? 'Penalty' : 'Goal',
        // ESPN files an own goal under the side that gained by it, so naming
        // that side after the player would put them in the wrong shirt. The
        // word "own goal" already says whose mistake it was.
        who: `${own ? (k.players[0] || '') : nameAndTeam(k.players[0], k.teamName)}` +
          `${when ? ' ' + when : ''}` + (assist ? `, assist ${assist.trim()}` : ''),
        // Shorter wordings, longest first. The scorer's name shortens before
        // the assist is given up, because both facts fit that way.
        whoAlts: (() => {
          const scorer = own
            ? shortName(k.players[0] || '')
            : nameAndTeam(shortName(k.players[0]), k.teamName);
          const at = when ? ' ' + when : '';
          const full = own
            ? (k.players[0] || '')
            : nameAndTeam(k.players[0], k.teamName);
          return [
            assist ? `${scorer}${at}, assist ${shortName(assist.trim())}` : '',
            assist ? `${scorer}${at}, assist ${surname(assist.trim())}` : '',
            // Once the assist has to go there is room for the scorer's whole
            // name again, so give it back rather than keep the initials.
            `${full}${at}`,
            `${scorer}${at}`,
          ].filter(Boolean);
        })(),
        label: pen ? 'Penalty goal' : undefined,
        rows: [[own ? k.players[0] : nameAndTeam(k.players[0], k.teamName),
          own ? shortName(k.players[0]) : nameAndTeam(shortName(k.players[0]), k.teamName)]
          .map(w => [w, when].filter(Boolean).join(' ')),
        ...(assist ? [['Assist ' + assist.trim(), 'Assist ' + shortName(assist.trim())]] : [])],
        // The detail feed knows the new score before the scoreboard does.
        line: scoreFromGoalText(ev, k.text) || scoreline,
        crest: crestByName(ev, k.teamName),
      });
    } else if (kind === 'final') {
      const word = /end regular time|full-?time|match ends/i.test(k.typeText) ? 'Full time' : k.typeText;
      alerts.push({ kind: 'final', what: word, line: scoreline });
    } else if (kind === 'red') {
      alerts.push({
        kind: 'red',
        what: 'Red card',
        who: `${nameAndTeam(k.players[0], k.teamName) || 'player'}${when ? ' ' + when : ''}`,
        whoAlts: [`${nameAndTeam(shortName(k.players[0]), k.teamName) || 'player'}${when ? ' ' + when : ''}`],
        // What it costs them, counting any that went before.
        more: k.teamName ? [`${k.teamName} down to ${11 - sentOff(k)} players`] : [],
        line: scoreline,
        crest: crestByName(ev, k.teamName),
      });
    } else if (kind === 'yellow') {
      alerts.push({
        kind: 'yellow',
        what: 'Yellow card',
        who: `${nameAndTeam(k.players[0], k.teamName) || 'player'}${when ? ' ' + when : ''}`,
        whoAlts: [`${nameAndTeam(shortName(k.players[0]), k.teamName) || 'player'}${when ? ' ' + when : ''}`],
        line: scoreline,
        crest: crestByName(ev, k.teamName),
      });
    } else if (kind === 'sub') {
      const [on, off] = k.players;
      alerts.push({
        kind: 'sub',
        what: 'Substitution',
        rows: on && off ? [[`${on} on${when ? ' ' + when : ''}`, `${shortName(on)} on${when ? ' ' + when : ''}`],
          [`${off} off`, `${shortName(off)} off`]] : undefined,
        who: `${nameAndTeam(on && off ? `${on} on for ${off}` : (k.text || k.shortText || ''), k.teamName)}` +
          (when ? ' ' + when : ''),
        whoAlts: on && off ? [
          `${shortName(on)} on for ${shortName(off)}${when ? ' ' + when : ''}`,
          `${shortName(on)} on for ${shortName(off)}`,
        ] : [],
        line: scoreline,
        crest: crestByName(ev, k.teamName),
      });
    } else if (kind === 'start') {
      alerts.push({ kind: 'start', what: 'Kick-off', line: scoreline });
    } else if (kind === 'break') {
      alerts.push({ kind: 'break', ...breakWording(k.typeText), line: scoreline });
    } else {
      alerts.push({
        kind: 'other',
        what: k.typeText,
        who: joinDot((k.text || k.shortText || '').slice(0, 120), when),
        line: scoreline,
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
/** "12.6" is the end of the thirteenth over, which everybody else calls 13. */
const oversSaid = o => {
  const whole = Math.floor(Number(o) + 1e-6), balls = Math.round((Number(o) - whole) * 10);
  return !(Number(o) > 0) ? '' : balls >= 6 ? String(whole + 1) : balls ? whole + '.' + balls : String(whole);
};

/** Where the innings stands after this ball: the score, the overs it took, and what is left to get. */
function standingAt(b, score) {
  const i = b.innings || {}, o = b.over || {};
  const overs = oversSaid(o.overs);
  if (!overs || !/\d/.test(score || '')) return undefined;
  const target = Number(i.target) || 0;
  return { score, overs, of: Number(o.limit) || 0, target, need: target ? Math.max(0, target - Number(i.runs || 0)) : 0,
    balls: target && Number(i.ballLimit) ? Number(i.remainingBalls) || 0 : 0,
    lead: Number(i.leadBy) || 0, trail: Number(i.trailBy) || 0 };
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

  const alerts = [];

  for (const b of fresh) {
    const period = Number(b.period || 1);
    const battingId = String((b.team || {}).id || '');
    const batting = (b.team || {}).displayName || (b.team || {}).abbreviation || '';
    const teamScore = battingScore(b);
    const line = teamScore ? `${batting} ${teamScore}`.trim() : '';
    const at = standingAt(b, teamScore);
    const play = ((b.playType || {}).description || '').toLowerCase();
    const bat = b.batsman || {};
    const batName = (bat.athlete || {}).displayName || '';
    const bowl = b.bowler || {};
    const bowlName = (bowl.athlete || {}).displayName || '';

    // Innings change
    if (b.periodText && st.period && b.periodText !== st.period && !seeding) {
      alerts.push({ kind: 'innings', what: b.periodText, line, at, crest: crestById(ev, battingId) });
    }
    if (b.periodText) st.period = b.periodText;

    // Wicket
    if (!seeding && /^out$|wicket/.test(play)) {
      alerts.push({
        kind: 'wicket',
        what: 'Wicket',
        rows: [[batName, shortName(batName)].flatMap(n => [` off ${bat.faced} ball${Number(bat.faced) === 1 ? '' : 's'}`, ` off ${bat.faced}`].map(off =>
          `${n || 'Batter'} ${bat.totalRuns ?? ''}${bat.faced ? off : ''}`.trim())),
        ...(bowlName ? [['Bowler ' + bowlName, 'Bowler ' + shortName(bowlName)]] : [])],
        who: joinDot(
          `${batName || 'batter'} ${bat.totalRuns ?? ''}${bat.faced ? ' (' + bat.faced + ')' : ''}`.trim(),
          bowlName,
        ),
        // Longest first. The bowler shortens to a surname before being
        // dropped: a wicket is the batter's news, but it is the bowler's too.
        whoAlts: (() => {
          const out = `${shortName(batName) || 'batter'} ${bat.totalRuns ?? ''}`
            + `${bat.faced ? ' (' + bat.faced + ')' : ''}`;
          return [
            joinDot(out.trim(), shortName(bowlName)),
            joinDot(out.trim(), surname(bowlName)),
            out.trim(),
          ];
        })(),
        line, at,
        crest: crestById(ev, battingId),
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
        const word = mark === 50 ? 'Fifty' : mark === 100 ? 'Hundred' : `${mark} runs`;
        alerts.push({
          kind: 'batterMilestone',
          emoji,
          what: word,
          rows: [[batName, shortName(batName)].flatMap(n => (bat.faced ? [`${n} ${after} off ${bat.faced} balls`, `${n} ${after} off ${bat.faced}`] : [`${n} ${after}`])),
            ...(bat.fours || bat.sixes ? [[[[bat.fours, 'four'], [bat.sixes, 'six']].filter(([n]) => Number(n))
              .map(([n, w]) => `${n} ${w}${Number(n) === 1 ? '' : w === 'six' ? 'es' : 's'}`).join(', ')]] : [])],
          who: `${batName} ${after} off ${bat.faced || '?'}` +
            (bat.fours || bat.sixes ? ` (${bat.fours || 0}×4, ${bat.sixes || 0}×6)` : ''),
          whoAlts: [
            `${shortName(batName)} ${after} off ${bat.faced || '?'}` +
              (bat.fours || bat.sixes ? ` (${bat.fours || 0}\u00d74, ${bat.sixes || 0}\u00d76)` : ''),
            `${shortName(batName)} ${after} off ${bat.faced || '?'}`,
          ],
          line, at,
          crest: crestById(ev, battingId),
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
        alerts.push({ kind: 'teamMilestone', what: `${mark} up`, label: `${mark} reached`, line, at, crest: crestById(ev, battingId) });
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
          what: `${mark} wickets`,
          label: `${mark}-wicket haul`,
          who: `${bowlName} ${after}/${bowl.conceded ?? '?'} in ${oversSaid(bowl.overs) || '?'} overs`,
          whoAlts: [bowlName, shortName(bowlName)].map(n => `${n} ${after}/${bowl.conceded ?? '?'} in ${oversSaid(bowl.overs) || '?'} ov`),
          line, at,
          crest: crestOfOther(ev, battingId),
        });
      }
    }

    // Boundaries (off by default — a T20 would buzz 30 times)
    if (!seeding && (play === 'six' || play === 'four')) {
      alerts.push({
        kind: 'boundary',
        emoji: play === 'six' ? '💥' : '4️⃣',
        what: play === 'six' ? 'Six' : 'Four',
        who: joinDot(batName, b.shortText || ''),
        whoAlts: [joinDot(shortName(batName), b.shortText || ''), shortName(batName)],
        line, at,
        crest: crestById(ev, battingId),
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
  // "Spurs" rather than "TOT" where a panel has room for a word.
  short: (t || {}).shortDisplayName || (t || {}).abbreviation || '',
  abbr: (t || {}).abbreviation || (t || {}).shortDisplayName || '',
  logo: (((t || {}).logos || [])[0] || {}).href || (t || {}).logo || ((t || {}).flag || {}).href || '',
});

/* ---------------------------------------------------------- lineups ----- */

/** What one player did: goals, cards, and when they came on or went off. */
function deeds(p) {
  const out = {}, plays = p.plays || [];
  const count = f => plays.filter(f).length;
  const goals = count(x => x.scoringPlay && !x.ownGoal), own = count(x => x.ownGoal);
  if (goals) out.goals = goals;
  if (own) out.own = own;
  if (count(x => x.yellowCard)) out.yellow = true;
  if (count(x => x.redCard)) out.red = true;
  const swap = plays.find(x => x.substitution);
  if (swap && (p.subbedIn || p.subbedOut)) out.at = ((swap.clock || {}).displayValue || '').trim();
  const other = ((p.subbedInFor || {}).athlete || {}).displayName;
  if (p.subbedIn && other) out.for = other;
  return out;
}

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
      ...deeds(p),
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

/**
 * What the bookmakers make of a match that has not started, as three whole
 * percentages that add up to a hundred. Their prices come to more than that,
 * the rest being their cut, so each is its share of the total.
 */
function footballChances(summary) {
  const s = summary || {};
  // "-120" is staked to win 100; "300" is what 100 wins.
  const chance = o => {
    const raw = (o || {}).moneyLine, m = /^even$/i.test(String(raw)) ? 100 : Number(raw);
    return raw === null || raw === undefined || !(Math.abs(m) >= 100) ? NaN : m > 0 ? 100 / (m + 100) : -m / (100 - m);
  };
  for (const o of [...(s.pickcenter || []), ...(s.odds || [])]) {
    const raw = [o.homeTeamOdds, o.drawOdds, o.awayTeamOdds].map(chance), sum = raw.reduce((t, x) => t + x, 0);
    // Three prices that come to much less or more are not one market.
    if (!(sum > .97 && sum < 1.35)) continue;
    const [home, draw] = raw.map(x => Math.round(x / sum * 100));
    return { home, draw, away: 100 - home - draw };
  }
  return null;
}

/** Each side's top scorer this season, before a match in which they may add to it. */
function footballScorers(summary) {
  const out = (((summary || {}).leaders) || []).map(t => {
    const top = ((((t.leaders || []).find(l => l.name === 'goalsLeaders') || {}).leaders) || [])[0];
    const said = k => Number((new RegExp('\\b' + k + ': (\\d+)').exec((top || {}).shortDisplayValue || '') || [])[1] || 0);
    return { ...teamBits(t.team), player: ((top || {}).athlete || {}).displayName || '', played: said('M'), goals: said('G'), assists: said('A') };
  }).filter(x => x.player && x.goals);
  return out.length ? out : null;
}

/* ------------------------------------------------- cricket scorecard ---- */

/** "48.3" is 48 overs and 3 balls, not 48.3 overs. */
function oversToDecimal(o) {
  const [whole, balls] = String(o === undefined || o === null ? '' : o).split('.');
  if (whole === '' || whole === undefined) return 0;
  return Number(whole || 0) + Number(balls || 0) / 6;
}

/**
 * "c Shanaka b Ratnayake", out of "Abhishek Sharma c Shanaka b Ratnayake 6
 * (16m 4b 0x4 1x6) SR: 150". The feed's own word for it is only "caught".
 * Lower case throughout, so a player called C. B. Fry is not read as one.
 */
function howOut(d) {
  const m = /\s((?:c|st|b|lbw|run out|hit wicket|retired|handled|obstruct)\b.*?)\s+\d+\s*\(/.exec(String((d || {}).text || ''));
  // The dagger marks the wicketkeeper, and arrives spelt out.
  return (m && m[1].replace(/&dagger;|†/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()) || (d || {}).type || 'out';
}

/** Who won it: the player of the match, the most runs and the best bowling. */
function bestOf(summary, innings) {
  const status = ((((summary || {}).header || {}).competitions || [])[0] || {}).status || {};
  const pick = (status.featuredAthletes || []).find(f => f.name === 'playerOfTheMatch');
  const did = new Map();
  const who = (r, side) => did.get(r.id || r.name) || did.set(r.id || r.name, { id: r.id, name: r.name, side, bat: [], bowl: [] }).get(r.id || r.name);
  const sides = [...new Set(innings.map(i => i.id))];
  for (const i of innings) {
    const other = sides.find(x => x !== i.id) || '';
    for (const r of (i.batting || {}).rows || []) if (Number(r.balls) || Number(r.runs)) who(r, i.id).bat.push(r);
    for (const r of (i.bowling || {}).rows || []) who(r, other).bowl.push(r);
  }
  const said = p => [p.bat.map(r => r.runs + (r.notOut ? '*' : '') + ' (' + r.balls + ')').join(' & '),
    p.bowl.filter(r => Number(r.wickets)).map(r => r.wickets + '/' + r.conceded).join(' & ')].filter(Boolean).join(' · ');
  const all = [...did.values()], best = [];
  const add = (label, p) => {
    if (!p || !said(p)) return;
    const had = best.find(b => b.id === p.id && b.name === p.name);
    if (!had) best.push({ label, id: p.id, name: p.name, team: p.side, said: said(p) });
  };
  if (pick) add('Player of the match', all.find(p => p.id === String(pick.playerId)));
  // ESPN fills in the card an innings at a time. The most runs on the part it
  // has is not the most runs in the match.
  if (!innings.every(i => ((i.batting || {}).rows || []).length && ((i.bowling || {}).rows || []).length)) return best;
  const top = (list, score) => list.slice().sort((a, b) => score(b) - score(a))[0];
  const runs = p => Math.max(0, ...p.bat.map(r => Number(r.runs)));
  const wkts = p => Math.max(0, ...p.bowl.map(r => Number(r.wickets) * 1000 - Number(r.conceded)));
  add('Most runs', top(all, runs));
  add('Best bowling', top(all.filter(p => p.bowl.some(r => Number(r.wickets))), wkts));
  return best;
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
    // The cards' own stands give each batter the runs of another stand.
    if (fb && fb.stands) i.partnerships = fb.stands;
    else if (i.partnerships) i.partnerships = i.partnerships.map(p => ({ ...p, a: { ...p.a, runs: '' }, b: { ...p.b, runs: '' } }));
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
  return real.length ? { allotted, innings: real, best: live ? [] : bestOf(summary, real) } : null;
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
            // Football says wins, cricket says matchesWon.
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
/* Five full days are some 2,700 balls, or 108 pages. It used to stop at 60,
   which left the last innings of a long Test at 15 for none. A page already
   read in full does not change, so a refresh asks only for the newest two. */
async function cricketAllBalls(leagueId, eventId, { maxPages = 130, had = null } = {}) {
  const url = p => `${ESPN}/${leagueId}/playbyplay?event=${encodeURIComponent(eventId)}&page=${p}`;
  const first = await getJson(url(1));
  const total = Number(((first || {}).commentary || {}).pageCount || 1);
  const pages = Math.min(total, maxPages);
  const page1 = ((first || {}).commentary || {}).items || [], size = page1.length;
  const whole = had && size && !had.missed && had.items.length > size * 2 && pages >= had.pages ? had.pages - 2 : 0;
  let missed = false;
  const rest = await pooled(
    Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2).filter(p => p > whole), 6,
    // A page that will not load is skipped rather than failing the sheet: a
    // card missing one over still beats no card at all.
    async p => { try { return await getJson(url(p)); } catch (_) { missed = true; return null; } },
  );
  const items = (whole > 1 ? had.items.slice(0, whole * size) : page1).concat(rest.flatMap(j => ((j || {}).commentary || {}).items || []));
  return { items, pages, total, missed, truncated: total > pages };
}

const ORDINAL = n => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
/**
 * Each stand of one innings: who, how many together, how many each, in how
 * many balls. Null unless every ball since the first is here, and the stands
 * add up to the score.
 */
function standsOf(balls) {
  const at = b => { const o = Number((b.over || {}).overs) || 0; return Math.floor(o + 1e-6) * 6 + Math.round((o - Math.floor(o + 1e-6)) * 10); };
  const list = balls.filter(b => b.batsman && b.batsman.athlete && b.batsman.athlete.id && /\d/.test(battingScore(b)));
  if (!list.length || at(list[0]) > 1) return null;
  const has = new Map(), out = [];
  let open = null, fell = 0;
  for (const b of list) {
    const pair = [b.batsman, b.otherBatsman].filter(x => x && x.athlete && x.athlete.id);
    if (!open) open = { runs: parseRuns(out.length ? out[out.length - 1].score : '0'), from: out.length ? out[out.length - 1].ball : 0, base: new Map(), who: new Map() };
    for (const x of pair) {
      const id = String(x.athlete.id);
      if (!open.base.has(id)) open.base.set(id, has.get(id) || 0);
      open.who.set(id, x.athlete.displayName || x.athlete.name || '');
      has.set(id, Number(x.totalRuns) || 0);
    }
    const d = b.dismissal || {}, last = b === list[list.length - 1];
    if (d.dismissal !== true && !last) continue;
    // A batter who goes off hurt ends a stand and is no wicket, so the next one
    // is for the same wicket again. The score is what knows.
    const down = /\/(\d+)/.exec(battingScore(b)), nth = fell + 1;
    if (d.dismissal === true) fell = down ? Number(down[1]) : fell + 1;
    // Two at most: a batter who went off hurt would make it three.
    const ids = [...open.who.keys()].slice(0, 2), score = battingScore(b), [a, c] = ids.map(id => ({ name: open.who.get(id), runs: String(has.get(id) - open.base.get(id)) }));
    out.push({ runs: String(parseRuns(score) - open.runs), overs: '', balls: Math.max(0, at(b) - open.from), out: d.dismissal === true ? ORDINAL(nth) : '', how: '',
      a: a || { name: '', runs: '' }, b: c || { name: '', runs: '' }, score, ball: at(b) });
    open = null;
  }
  return out.every(p => Number(p.runs) >= 0 && Number(p.a.runs || 0) + Number(p.b.runs || 0) <= Number(p.runs)) ? out.map(({ score, ball, ...p }) => p) : null;
}

/** Innings number -> { batting, bowling, stands }, rebuilt from those running totals. */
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
      if (row) row.out = howOut(d);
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

  const out = new Map(), each = new Map();
  for (const b of items || []) { const n = Number(b.period || 0); if (n) each.set(n, [...(each.get(n) || []), b]); }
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
      stands: standsOf(each.get(n) || []),
      fromBalls: true,
    });
  }
  return out;
}

/** Runs the jobs a few at a time, so a 22-car grid is not 22 sockets at once. */
async function pooled(items, width, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i], i);
  }));
  return out;
}

/* ------------------------------------------------------------- crests ---- */

/**
 * The crest a notification should carry. iOS will not load an image over
 * plain HTTP into a notification, so anything that is not https is no better
 * than nothing — the app icon is the fallback either way.
 */
function crestOf(team) {
  const url = team && (team.logo || (team.logos && team.logos[0] && team.logos[0].href));
  return typeof url === 'string' && url.startsWith('https://') ? url : '';
}

/**
 * Find a side by the name the detail feed uses. ESPN is not consistent across
 * its own endpoints — the scoreboard says "Brighton & Hove Albion" where a key
 * event says "Brighton" — so an exact match is tried first, then containment
 * either way round, longest name first so "Manchester United" cannot be
 * claimed by "Manchester City" through a shared prefix.
 */
function crestById(ev, id) {
  const want = String(id || '');
  if (!want) return '';
  return crestOf(((ev && ev.teams) || []).find(t => String(t.id) === want));
}

/** The side that is not batting: whose bowler just took a haul. */
function crestOfOther(ev, id) {
  const want = String(id || '');
  if (!want) return '';
  return crestOf(((ev && ev.teams) || []).find(t => String(t.id) !== want));
}

function crestByName(ev, name) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) return '';
  const teams = [...((ev && ev.teams) || [])];
  const exact = teams.find(t => String(t.name || '').toLowerCase() === want);
  if (exact) return crestOf(exact);
  teams.sort((a, b) => String(b.name || '').length - String(a.name || '').length);
  const near = teams.find(t => {
    const n = String(t.name || '').toLowerCase();
    return n.length > 2 && (n.includes(want) || want.includes(n));
  });
  return crestOf(near);
}

module.exports = {
  howOut, bestOf,
  footballKeyEvents, keyEventsFrom, footballCommentary, diffFootball, classifyFootball, scoreFromGoalText, battingScore,
  cricketBalls, diffCricket, oversSaid,
  matchSummary, footballLineups, footballTeamStats, footballForm, footballChances, footballScorers, cricketScorecard, standings,
  oversToDecimal, cricketAllBalls, cardFromBalls, standsOf,
  crestOf, crestByName, crestById, crestOfOther,
  shortName, surname,
};
