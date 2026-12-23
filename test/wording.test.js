'use strict';
/* What the phone actually says.

   A lock screen gets the title and two or three lines underneath it, and
   nothing else: no crest to recognise, no league column, no second row to work
   an abbreviation out from. So the title names the match and the score, the
   body says what happened, and every fact appears exactly once — the teams are
   in the title, so no line underneath repeats them. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  scoreline, diffEvent, normalizeEvent, compose, minute, width, oneLine, alertLine, competition,
  titleLine, startsSoon, snapshotOf, plain, minuteFirst,
} = require('../backend/sports.js');
const detail = require('../backend/sportsDetail.js');
const { football, cricket, snapOf } = require('./helpers.js');

const PRIORITY = {
  goal: 100, red: 90, final: 85, wicket: 80, batterMilestone: 70, bowlerMilestone: 65,
  teamMilestone: 60, other: 55, start: 50, soon: 48, innings: 45, sub: 40, break: 35,
  boundary: 20, yellow: 15,
};
const rank = alerts => [...alerts].sort((a, b) => (PRIORITY[b.kind] || 0) - (PRIORITY[a.kind] || 0));
/** The notification as it leaves the server, as { title, lines }. */
const note = (ev, alerts) => {
  const { title, body } = compose(ev, rank(alerts));
  return { title, lines: body.split('\n') };
};
const keyEvent = o => Object.assign({
  id: 'k', typeText: '', text: '', shortText: '', clock: '', teamId: '1',
  teamName: 'Arsenal', players: [],
}, o);
const fromFeed = (ev, events, score) =>
  detail.diffFootball(ev, { seen: [] }, score || 'Arsenal 2–1 Chelsea', events).alerts;

/* ------------------------------------------------------------ the score */

test('the board uses abbreviations', () => {
  assert.equal(scoreline(football()), 'ARS 1–0 CHE');
});

test('a notification spells both sides out', () => {
  assert.equal(scoreline(football(), { full: true }), 'Arsenal 1–0 Chelsea');
});

test('a score is set with an en dash, not a hyphen', () => {
  assert.ok(scoreline(football()).includes('–'), 'en dash');
  assert.ok(!scoreline(football()).includes('-'), 'no hyphen-minus');
  // The detail feed builds its own score from prose and must agree.
  const fromText = detail.scoreFromGoalText(football(), 'Goal! Arsenal 2, Chelsea 1.');
  assert.equal(fromText, 'Arsenal 2–1 Chelsea');
});

test('the home side comes first whichever order the feed gives', () => {
  const ev = football();
  ev.teams = [ev.teams[1], ev.teams[0]];          // away first
  assert.equal(scoreline(ev, { full: true }), 'Arsenal 1–0 Chelsea');
});

test('cricket reads as a scorecard, not a hyphenated score', () => {
  assert.equal(scoreline(cricket(), { full: true }), 'India 120/3 · Sri Lanka yet to bat');
  const yet = cricket({ teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  assert.equal(scoreline(yet, { full: true }), 'India v Sri Lanka');
});

test('a minute is written with a prime, however the feed spells it', () => {
  assert.equal(minute("27'"), '27′');
  assert.equal(minute("90'+3'"), '90+3′');
  assert.equal(minute(''), '');
  assert.equal(minute(undefined), '');
});

/* ------------------------------------------------------- the whole thing */

test('the title is the scoreline, the body the news', () => {
  const ev = football();
  const { title, lines } = note(ev, diffEvent(snapOf(ev, { scores: ['0', '0'] }), ev, false));
  assert.equal(title, 'Arsenal 1–0 Chelsea');
  // The score above it has just moved, so the line need not say "goal".
  assert.equal(lines[0], '27′ Arsenal');
  assert.equal(lines[lines.length - 1], 'Premier League');
});

test('no line under the title repeats the teams or the score', () => {
  const ev = football();
  const feed = [
    keyEvent({ id: 'a', typeText: 'Goal', clock: "67'", players: ['Bukayo Saka'] }),
    keyEvent({ id: 'b', typeText: 'Yellow Card', clock: "69'", players: ['Moisés Caicedo'], teamName: 'Chelsea' }),
  ];
  const { title, lines } = note(ev, fromFeed(ev, feed));
  assert.equal(title, 'Arsenal 2–1 Chelsea');
  for (const line of lines) {
    assert.ok(!/\d–\d/.test(line), `the score is in the title, not in "${line}"`);
  }
  // The side a player plays for is said once, in brackets after their name,
  // and the minute leads the line the way a scoreboard writes it. Only the
  // lead line may go unlabelled: the score above it says what happened.
  assert.equal(lines[0], '67′ Bukayo Saka (Arsenal)');
  assert.equal(lines[1], '69′ Booked · Moisés Caicedo (Chelsea)');
});

test('the loudest moment of a cycle leads, the rest follow in order', () => {
  const ev = football();
  const feed = [
    keyEvent({ id: 'a', typeText: 'Substitution', clock: "60'", players: ['Havertz', 'Jesus'] }),
    keyEvent({ id: 'b', typeText: 'Red Card', clock: "62'", players: ['Gabriel'] }),
  ];
  const { title, lines } = note(ev, fromFeed(ev, feed));
  assert.equal(title, 'Arsenal 2–1 Chelsea');   // the red card, not the sub
  // A red card is not what a moved scoreline looks like, so it says so.
  assert.equal(lines[0], '62′ Red card · Gabriel (Arsenal)');

  // The side drops out of the sub line: it is the one line long enough to
  // wrap, and the two names are already in the title's scoreline.
  assert.equal(lines[1], "60′ Substitution · Havertz on for Jesus");
});

test('a body never runs past four lines, whatever the minute brings', () => {
  const ev = football();
  const feed = [1, 2, 3, 4, 5].map(n =>
    keyEvent({ id: 'k' + n, typeText: 'Yellow Card', clock: n + "0'", players: ['Player ' + n] }));
  const { lines } = note(ev, fromFeed(ev, feed));
  assert.ok(lines.length <= 4, `four lines at most, got ${lines.length}`);
  assert.equal(lines[lines.length - 1], 'Premier League');
});

test('a goal names the scorer, their side and who set it up', () => {
  const ev = football();
  const feed = [keyEvent({
    id: 'a', typeText: 'Goal', clock: "67'", players: ['Bukayo Saka'],
    text: 'Goal! Arsenal 2, Chelsea 1. Bukayo Saka. Assisted by Declan Rice with a cross.',
  })];
  const { lines } = note(ev, fromFeed(ev, feed));
  // Both facts survive, the names give way: the full wording is 24.7 ems and
  // a row holds 19, so the scorer goes to initials rather than either of them
  // being cut off mid-word. Not saying "Goal" is what buys the assist its own
  // name back.
  assert.equal(lines[0], '67′ B Saka (Arsenal), assist D Rice');
});

test('nothing in an alert is an emoji', () => {
  // A column of them down the lock screen is an app shouting, and the crest
  // beside the alert already says which sport and which club -- a picture of
  // the thing, not a cartoon of the category.
  const cases = [
    note(football(), [{ kind: 'goal', what: 'Goal', who: 'Saka 67\u2032', emoji: '\u26BD' }]),
    note(football(), [{ kind: 'final', what: 'Full time', emoji: '\u{1F3C1}' }]),
    note(cricket(), [{ kind: 'wicket', what: 'Wicket', who: 'Head 42 (31)', emoji: '\u{1F3CF}' }]),
    note(football(), [{ kind: 'soon', what: 'Starts soon', emoji: '\u23F0' }]),
  ];
  for (const { title, lines } of cases) {
    for (const text of [title, ...lines]) {
      const loud = [...text].find(ch => ch.codePointAt(0) > 0x2100);
      assert.equal(loud, undefined, `"${text}" carries ${loud}`);
    }
  }
  // Even when the moment offers one of its own.
  assert.equal(note(football(), [{ kind: 'goal', what: 'Goal', who: 'Saka 67\u2032', emoji: '\u{1F525}' }]).title,
    'Arsenal 1\u20130 Chelsea');
});

test('the minute leads the line, the way a scoreboard writes it', () => {
  // When, then what. The feed appends the minute to the player instead, which
  // reads like a footnote and buries the one number that says how much is left.
  assert.equal(minuteFirst('Bukayo Saka (Arsenal) 67\u2032'), '67\u2032 Bukayo Saka (Arsenal)');
  assert.equal(minuteFirst('Booked \u00b7 Caicedo (Chelsea) 69\u2032'), '69\u2032 Booked \u00b7 Caicedo (Chelsea)');
  // Stoppage time, and a fact that comes after the minute.
  assert.equal(minuteFirst('Saka 90+3\u2032, assist Rice'), '90+3\u2032 Saka, assist Rice');
  // A line with no minute in it is left exactly as it was.
  assert.equal(minuteFirst('Full time'), 'Full time');
  assert.equal(minuteFirst('Wicket \u00b7 Head 42 (31) b Starc'), 'Wicket \u00b7 Head 42 (31) b Starc');
  assert.equal(minuteFirst(''), '');
  // A minute on its own stays a minute on its own.
  assert.equal(minuteFirst('67\u2032'), '67\u2032');
  // The numbers in a scorecard are not minutes.
  assert.equal(minuteFirst('P Rathnayake 8 (7)'), 'P Rathnayake 8 (7)');
});

test('only a goal may go unnamed, and only when it is plainly a goal', () => {
  // The score above has just moved, so a player named with a minute scored.
  // "Penalty" and "Own goal" say something extra about how it came, so they
  // stay even on the lead line -- and a red card looks nothing like a moved
  // scoreline, so it keeps its name too.
  const scorer = { kind: 'goal', who: 'Saka 67\u2032' };
  assert.equal(alertLine({ ...scorer, what: 'Goal' }, true), 'Saka 67\u2032');
  assert.equal(alertLine({ ...scorer, what: 'Penalty' }, true), 'Penalty \u00b7 Saka 67\u2032');
  assert.equal(alertLine({ ...scorer, what: 'Own goal' }, true), 'Own goal \u00b7 Saka 67\u2032');
  // Only the lead line has an emoji over it.
  assert.equal(alertLine({ ...scorer, what: 'Goal' }), 'Goal \u00b7 Saka 67\u2032');
  // \u{1F3CF} is every cricket moment at once -- a wicket, a boundary, a hundred --
  // so it names none of them and every cricket label stays put.
  assert.equal(alertLine({ kind: 'wicket', what: 'Wicket', who: 'Head 42 (31)' }, true),
    'Wicket \u00b7 Head 42 (31)');
  // And a moment with no wording of its own would be left blank.
  assert.equal(alertLine({ kind: 'goal', what: 'Goal' }, true), 'Goal');
});

test('a chase says what it needs, in the feed\'s own words', () => {
  // 150/4 is a rout or a thriller depending on the target, and no score can
  // tell you which. ESPN files the sentence that can on the match status.
  const ev = cricket();
  ev.state = 'in';
  ev.summary = 'Strikers require 9 runs';
  const { lines } = note(ev, [{ kind: 'wicket', what: 'Wicket', who: 'Head 42 (31) b Starc' }]);
  assert.ok(lines.includes('Strikers require 9 runs'), lines.join(' / '));
  // It takes the competition's row: the name of the tournament is the last
  // thing anyone reads, and a lock screen shows a row or two before it has to
  // be opened.
  assert.ok(!lines.some(l => /series|trophy|league/i.test(l)), lines.join(' / '));

  // The same field carries other things at other times, and neither of them
  // is about what is still needed.
  ev.summary = 'Starts at 11:00 local time';
  assert.ok(!note(ev, [{ kind: 'start', what: 'Under way' }]).lines
    .some(l => /11:00/.test(l)));
  ev.state = 'post';
  ev.summary = 'Strikers won by 3 wickets';
  assert.ok(!note(ev, [{ kind: 'final', what: 'Result' }]).lines
    .some(l => /won by/.test(l)));
  // Football has no chase, and its status line is a repeat of the clock.
  const f = football();
  f.state = 'in';
  f.summary = 'Arsenal need a goal';
  assert.ok(!note(f, [{ kind: 'goal', what: 'Goal', who: 'Saka 67\u2032' }]).lines
    .some(l => /need a goal/.test(l)));
});

test('the feed writes HTML, the phone shows words', () => {
  // ESPN serves its prose escaped. Both the app and a notification render
  // text, so an undecoded escape is what the reader actually sees.
  assert.equal(plain('Mizoram won by an inns &amp; 29 runs'),
    'Mizoram won by an inns & 29 runs');
  assert.equal(plain('K&#246;ln drew 1&#8211;1'), 'K\u00f6ln drew 1\u20131');
  assert.equal(plain('5 &lt; 6 &gt; 4'), '5 < 6 > 4');
  assert.equal(plain('O&apos;Brien &quot;the wall&quot;'), 'O\'Brien "the wall"');
  // Something that only looks like an entity is left exactly as it came.
  assert.equal(plain('Fish &chips; later'), 'Fish &chips; later');
  assert.equal(plain('Tom & Jerry'), 'Tom & Jerry');
  assert.equal(plain(null), '');
  // And it reaches the event, not just the helper.
  const ev = normalizeEvent('cricket/8050', {
    id: '1', date: '2026-12-23T00:00:00Z',
    competitions: [{
      status: { type: { state: 'post', detail: 'Final' },
                summary: 'Mizoram won by an inns &amp; 29 runs' },
      competitors: [
        { id: 'a', homeAway: 'home', team: { id: 'a', displayName: 'Mizoram', abbreviation: 'MIZ' } },
        { id: 'b', homeAway: 'away', team: { id: 'b', displayName: 'Andhra', abbreviation: 'AP' } },
      ],
    }],
  });
  assert.equal(ev.summary, 'Mizoram won by an inns & 29 runs');
});

test('a penalty and an own goal say so instead of just "goal"', () => {
  const ev = football();
  const pen = note(ev, fromFeed(ev, [keyEvent({ id: 'p', typeText: 'Penalty - Scored', clock: "80'", players: ['Ødegaard'] })]));
  assert.equal(pen.lines[0], '80′ Penalty · Ødegaard (Arsenal)');
  // ESPN files an own goal under the side that gained by it, so the player
  // must not be given a team in brackets: it would be the wrong one.
  const own = note(ev, fromFeed(ev, [keyEvent({ id: 'o', typeText: 'Own Goal', clock: "12'", players: ['Colwill'], teamName: 'Arsenal' })]));
  assert.equal(own.lines[0], '12′ Own goal · Colwill');
});

test('a restart is not a pause, and reads as a match report would write it', () => {
  const ev = football();
  const ht = note(ev, fromFeed(ev, [keyEvent({ id: 'h', typeText: 'Halftime' })]));
  assert.equal(ht.title, 'Arsenal 2–1 Chelsea');
  assert.equal(ht.lines[0], 'Half-time');

  const second = note(ev, fromFeed(ev, [keyEvent({ id: 's', typeText: 'Start 2nd Half' })]));
  assert.equal(second.title, 'Arsenal 2–1 Chelsea');
  assert.equal(second.lines[0], 'Second half under way');
});

test('kick-off reads as a goalless score, not as a fixture with no news', () => {
  const kickoff = football({ state: 'in', teams: football().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(kickoff, diffEvent(snapOf(football({ state: 'pre' }), { state: 'pre' }), kickoff, false));
  assert.equal(title, 'Arsenal 0–0 Chelsea');
  assert.deepEqual(lines, ['Kick-off', 'Premier League']);
});

/* ----------------------------------------------------- before it starts */

const inMinutes = m => new Date(Date.now() + m * 60000).toISOString();

test('a fixture about to start says so, with no score in the title', () => {
  const ev = football({ state: 'pre', date: inMinutes(12), teams: football().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(ev, diffEvent(snapOf(ev), ev, false));
  assert.equal(title, 'Arsenal v Chelsea');
  assert.deepEqual(lines, ['Kick-off in 12 min', 'Premier League']);
});

test('the reminder names the fixture once, cricket included', () => {
  const ev = cricket({ state: 'pre', date: inMinutes(5), teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(ev, diffEvent(snapOf(ev), ev, false));
  assert.equal(title, 'India v Sri Lanka');
  assert.deepEqual(lines, ['Play starts in 5 min', 'Test series']);
});

test('the reminder goes out once, however many times the poller looks', () => {
  const ev = football({ state: 'pre', date: inMinutes(9) });
  const first = snapshotOf(ev, undefined);
  assert.equal(first.soon, true);
  assert.equal(diffEvent(first, ev, false).length, 0);
  // And it stays sent once the fixture leaves the window the other way.
  assert.equal(snapshotOf(football({ state: 'pre', date: inMinutes(9) }), first).soon, true);
});

test('a fixture still hours away is not about to start', () => {
  assert.equal(startsSoon(football({ state: 'pre', date: inMinutes(90) })), false);
  assert.equal(startsSoon(football({ state: 'pre', date: inMinutes(14) })), true);
  // A start ESPN has let slip is not a kick-off anyone can still catch.
  assert.equal(startsSoon(football({ state: 'pre', date: inMinutes(-30) })), false);
  // Nor is a match already under way, or one with no kick-off on record.
  assert.equal(startsSoon(football({ state: 'in', date: inMinutes(5) })), false);
  assert.equal(startsSoon(football({ state: 'pre', date: null })), false);
});

test('a fixture with no score is a fixture, not a goalless draw', () => {
  const ev = football({ state: 'pre', teams: football().teams.map(t => ({ ...t, score: '' })) });
  assert.equal(scoreline(ev), 'ARS v CHE');
  assert.equal(scoreline(ev, { full: true }), 'Arsenal v Chelsea');
});

test('full time says the result once and does not repeat the fixture', () => {
  const ft = football({ state: 'post', summary: 'Arsenal won' });
  const { title, lines } = note(ft, diffEvent(snapOf(football()), ft, false));
  assert.equal(title, 'Arsenal 1–0 Chelsea');
  assert.deepEqual(lines, ['Full time · Arsenal won', 'Premier League']);
});

/* -------------------------------------------------------------- cricket */

test('a cricket title shows the side batting, so the body names the fixture', () => {
  const ev = cricket();
  const { title, lines } = note(ev, diffEvent(snapOf(ev, { scores: ['120/2', ''], wickets: [2, null] }), ev, false));
  assert.equal(title, 'India 120/3');
  assert.equal(lines[0], 'Wicket');
  assert.equal(lines[lines.length - 1], 'India v Sri Lanka · Test series');
});

test('a cricket title is never a bare team name', () => {
  const ev = cricket({ teams: cricket().teams.map(t => ({ ...t, score: '' })) });
  const { title, lines } = note(ev, [{ kind: 'wicket', what: 'Wicket', line: '' }]);
  assert.equal(title, 'India v Sri Lanka');
  // Both sides are in the title now, so the fixture line would say it twice.
  assert.deepEqual(lines, ['Wicket', 'Test series']);
});

/* ---------------------------------------------------------- the feed in */

test('normalizeEvent builds the fixture line the alerts rely on', () => {
  const raw = {
    id: '9', date: '2026-12-15T20:00Z', status: { type: { state: 'pre', detail: 'Scheduled' }, period: 0 },
    competitions: [{ competitors: [
      { id: '1', homeAway: 'home', score: '0', team: { id: '1', displayName: 'Hull City', abbreviation: 'HUL' } },
      { id: '2', homeAway: 'away', score: '0', team: { id: '2', displayName: 'Tottenham Hotspur', abbreviation: 'TOT' } },
    ] }],
  };
  const ev = normalizeEvent('soccer/eng.1', raw);
  assert.equal(ev.fixture, 'Hull City v Tottenham Hotspur');
});

test('nothing is announced when nothing changed', () => {
  assert.deepEqual(diffEvent(snapOf(football()), football(), false), []);
});

/* ------------------------------------------------------- one row each */
/* A body line that wraps turns a tidy alert into a paragraph with one
   orphaned word under it. Nothing the server sends should do that. */

test('a line is measured in ems, because characters are not all one width', () => {
  assert.ok(width('WWWW') > width('iiii') * 3, 'W is far wider than i');
  assert.equal(width(''), 0);
  assert.ok(oneLine('India v Sri Lanka'), 'a short fixture fits');
  assert.ok(!oneLine('India v Sri Lanka · Sri Lanka tour of India 2026/27'),
    'the line from the report does not');
});

test('an alert shortens its names rather than being cut off', () => {
  const alert = {
    what: 'Wicket',
    who: 'Pavan Rathnayake 8 (7) · Nitish Kumar Reddy',
    whoAlts: ['P Rathnayake 8 (7) · N K Reddy', 'P Rathnayake 8 (7) · Reddy', 'P Rathnayake 8 (7)'],
  };
  const line = alertLine(alert);
  assert.equal(line, 'Wicket · P Rathnayake 8 (7) · Reddy');
  assert.ok(oneLine(line), 'and it fits');
  assert.ok(!line.includes('…'), 'nothing was cut off: a shorter wording was offered');
});

test('an alert with no shorter wording on offer is cut at a word', () => {
  const line = alertLine({ what: 'Delay', who: 'the players have left the field because of the weather' });
  assert.ok(oneLine(line), 'it fits: ' + line);
  assert.ok(line.endsWith('…'), 'and says it was cut');
  assert.ok(!/\s…$/.test(line), 'with no space before the ellipsis');
});

test('a cricket wicket keeps the bowler by shortening him, not dropping him', () => {
  const ev = cricket();
  const alerts = [{
    kind: 'wicket', what: 'Wicket',
    who: 'Pavan Rathnayake 8 (7) · Nitish Kumar Reddy',
    whoAlts: ['P Rathnayake 8 (7) · N K Reddy', 'P Rathnayake 8 (7) · Reddy', 'P Rathnayake 8 (7)'],
    line: 'Sri Lanka 93/4',
  }];
  const { title, lines } = note(ev, alerts);
  assert.equal(title, 'Sri Lanka 93/4');
  assert.match(lines[0], /Reddy$/, 'the bowler is still named');
  for (const line of lines) assert.ok(oneLine(line), 'one row: ' + line);
});

test('a tour named after the two sides is not said twice', () => {
  assert.equal(competition({ leagueLabel: 'Sri Lanka tour of India 2026/27', fixture: 'India v Sri Lanka' }), '');
  assert.equal(competition({ leagueLabel: 'England tour of Australia', fixture: 'Australia v England' }), '');
  // A competition with a name of its own keeps it, season stripped.
  assert.equal(competition({ leagueLabel: 'Border-Gavaskar Trophy 2026/27', fixture: 'India v Australia' }),
    'Border-Gavaskar Trophy');
  assert.equal(competition({ leagueLabel: 'Premier League', fixture: 'Arsenal v Chelsea' }), 'Premier League');
  assert.equal(competition({ leagueLabel: 'ICC World Cup 2027', fixture: 'India v Australia' }), 'ICC World Cup');
});

test('the report that prompted this now reads in four single rows', () => {
  const ev = cricket({ leagueLabel: 'Sri Lanka tour of India 2026/27', fixture: 'India v Sri Lanka' });
  const alerts = [{
    kind: 'wicket', what: 'Wicket',
    who: 'Pavan Rathnayake 8 (7) · Nitish Kumar Reddy',
    whoAlts: ['P Rathnayake 8 (7) · N K Reddy', 'P Rathnayake 8 (7) · Reddy', 'P Rathnayake 8 (7)'],
    line: 'Sri Lanka 93/4',
  }];
  const { title, lines } = note(ev, alerts);
  assert.deepEqual([title, ...lines], [
    'Sri Lanka 93/4',
    'Wicket · P Rathnayake 8 (7) · Reddy',
    'India v Sri Lanka',
  ]);
  for (const line of lines) assert.ok(oneLine(line), 'one row: ' + line);
});

test('every line of every alert the feeds can produce fits on one row', () => {
  const long = {
    id: 'k', typeText: 'Goal', text: 'Goal! Assisted by Alexander Isak with a cross.',
    shortText: '', clock: "90'+4'", teamId: '1',
    teamName: 'Brighton & Hove Albion', players: ['Trent Alexander-Arnold'],
  };
  const feeds = [
    [long],
    [{ ...long, typeText: 'Yellow Card' }],
    [{ ...long, typeText: 'Red Card' }],
    [{ ...long, typeText: 'Substitution', players: ['Trent Alexander-Arnold', 'Alexis Mac Allister'] }],
  ];
  for (const feed of feeds) {
    const ev = football();
    const { lines } = note(ev, fromFeed(ev, feed.map(keyEvent)));
    for (const line of lines) assert.ok(oneLine(line), 'one row: ' + line);
  }
});

test('names shorten the way a scorecard writes them', () => {
  assert.equal(detail.shortName('Pavan Rathnayake'), 'P Rathnayake');
  assert.equal(detail.shortName('Nitish Kumar Reddy'), 'N K Reddy');
  assert.equal(detail.shortName('AB de Villiers'), 'AB de Villiers');
  assert.equal(detail.shortName('Jaiswal'), 'Jaiswal');          // one word is already short
  assert.equal(detail.shortName(''), '');
  assert.equal(detail.surname('Nitish Kumar Reddy'), 'Reddy');
  assert.equal(detail.surname('AB de Villiers'), 'de Villiers');
});

test('a title shortens rather than letting iOS cut it', () => {
  const side = (name, short, abbr, score, home) => ({ name, short, abbr, score, home, wickets: null });
  // Spelled out where it fits.
  const small = { sport: 'football', teams: [side('Arsenal', 'Arsenal', 'ARS', '2', true), side('Chelsea', 'Chelsea', 'CHE', '1', false)] };
  assert.equal(titleLine(small), 'Arsenal 2–1 Chelsea');

  // Two long clubs fall back to the names they are known by, not initials.
  const big = {
    sport: 'football',
    teams: [side('Wolverhampton Wanderers', 'Wolves', 'WOL', '1', true),
      side('Brighton & Hove Albion', 'Brighton', 'BHA', '0', false)],
  };
  assert.equal(titleLine(big), 'Wolves 1–0 Brighton');

  // A cricket result spells out two innings and cannot fit; both scores
  // survive, which is what would have been lost to an ellipsis.
  const done = {
    sport: 'cricket',
    teams: [side('Sydney Thunder', 'ST', 'ST', '205/8 (20 ov, target 224)', true),
      side('Adelaide Strikers', 'AS', 'AS', '223/3', false)],
  };
  const t = titleLine(done);
  assert.ok(width('' + t) <= 18, 'it fits: ' + t);
  assert.match(t, /205\/8/, 'the first innings is there');
  assert.match(t, /223\/3/, 'and so is the second');
  assert.ok(!t.includes('…'), 'nothing was cut off');

  // An alert that supplies its own line keeps it, asides aside.
  assert.equal(titleLine(done, 'Sri Lanka 93/4'), 'Sri Lanka 93/4');
});

test('an emoji is measured as the square it is', () => {
  assert.ok(width('🏏') > width('m'), 'wider than the widest letter');
});

test('a club\'s colours come through, and only when they are colours', () => {
  const raw = {
    id: '1', date: new Date().toISOString(), status: { type: { state: 'in' } },
    competitions: [{
      id: '1', competitors: [
        { id: 'a', homeAway: 'home', score: '1',
          team: { id: '1', displayName: 'Arsenal', abbreviation: 'ARS', color: 'EF0107', alternateColor: '#063672' } },
        { id: 'b', homeAway: 'away', score: '0',
          team: { id: '2', displayName: 'Chelsea', abbreviation: 'CHE', color: '', alternateColor: 'not a colour' } },
      ],
    }],
  };
  const ev = normalizeEvent('soccer/eng.1', raw);
  // A hash and capitals are ESPN's business, not the phone's.
  assert.equal(ev.teams[0].colour, 'ef0107');
  assert.equal(ev.teams[0].colour2, '063672');
  // Anything that is not six hex digits is dropped here rather than sent on.
  assert.equal(ev.teams[1].colour, '');
  assert.equal(ev.teams[1].colour2, '');
});

test('a row gets the town while the sheet keeps the whole address', () => {
  const raw = {
    id: '1', date: new Date().toISOString(), status: { type: { state: 'in' } },
    competitions: [{
      id: '1',
      venue: { fullName: 'Emirates Stadium', address: { city: 'London', country: 'England' } },
      competitors: [
        { id: 'a', homeAway: 'home', score: '1', team: { id: '1', displayName: 'Arsenal', abbreviation: 'ARS' } },
        { id: 'b', homeAway: 'away', score: '0', team: { id: '2', displayName: 'Chelsea', abbreviation: 'CHE' } },
      ],
    }],
  };
  const ev = normalizeEvent('soccer/eng.1', raw);
  assert.equal(ev.venue, 'Emirates Stadium · London, England');
  assert.equal(ev.city, 'London');

  // Some grounds have no city on record. "Somewhere in Australia" beats a
  // blank line, so the state and then the country stand in for it.
  raw.competitions[0].venue = { fullName: 'Manuka Oval', address: { state: 'ACT', country: 'Australia' } };
  assert.equal(normalizeEvent('cricket/8044', raw).city, 'ACT');
  raw.competitions[0].venue = { fullName: 'Manuka Oval', address: { country: 'Australia' } };
  assert.equal(normalizeEvent('cricket/8044', raw).city, 'Australia');
  raw.competitions[0].venue = { fullName: 'Somewhere' };
  assert.equal(normalizeEvent('cricket/8044', raw).city, '');
});
