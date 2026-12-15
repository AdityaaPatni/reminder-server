'use strict';
/* Shared fixtures. Every test builds its events from these so a change to the
   normalised shape shows up in one place rather than thirty. */

const ARS = 'https://a.espncdn.com/i/teamlogos/soccer/500/359.png';
const CHE = 'https://a.espncdn.com/i/teamlogos/soccer/500/363.png';

/** A football match in the shape normalizeEvent produces. */
function football(over = {}) {
  return {
    id: '401', sport: 'football', league: 'soccer/eng.1', leagueLabel: 'Premier League',
    state: 'in', date: new Date().toISOString(), desc: '', detail: "27'", clock: "27'",
    period: 1, summary: '', name: 'Arsenal at Chelsea', fixture: 'Arsenal v Chelsea',
    teams: [
      { id: '359', name: 'Arsenal', abbr: 'ARS', score: '1', wickets: null, home: true, logo: ARS },
      { id: '363', name: 'Chelsea', abbr: 'CHE', score: '0', wickets: null, home: false, logo: CHE },
    ],
    ...over,
  };
}

/** A cricket match in the same shape. */
function cricket(over = {}) {
  return {
    id: '1529', sport: 'cricket', league: 'cricket/24286', leagueLabel: 'Test series',
    state: 'in', date: new Date().toISOString(), desc: '', detail: 'Day 2', clock: '',
    period: 1, summary: '', name: 'India v Sri Lanka', fixture: 'India v Sri Lanka',
    teams: [
      { id: 'IND', name: 'India', abbr: 'IND', score: '120/3', wickets: 3, home: true, logo: 'https://x/ind.png' },
      { id: 'SL', name: 'Sri Lanka', abbr: 'SL', score: '', wickets: null, home: false, logo: 'https://x/sl.png' },
    ],
    ...over,
  };
}

/** The snapshot shape diffEvent compares against. */
const snapOf = (ev, over = {}) => ({
  state: ev.state,
  scores: ev.teams.map(t => t.score),
  wickets: ev.teams.map(t => t.wickets),
  period: ev.period,
  desc: ev.desc,
  ...over,
});

/** Preferences with nothing followed, for tests to add to. */
const noPrefs = (over = {}) => ({
  leagues: [], teams: {}, teamMode: {}, matches: [],
  follow: { football: [], cricket: [] },
  football: {}, cricket: {},
  quiet: { on: false, from: 23, to: 7 }, tz: 0, digestMinutes: 0, hideScores: false,
  ...over,
});

/** A service with no store behind it: enough for the pure predicates. */
function service(subs = {}) {
  const { createSportsService } = require('../backend/sports.js');
  return createSportsService({ store: { sportsSubs: subs }, persist: () => {} });
}

module.exports = { football, cricket, snapOf, noPrefs, service, ARS, CHE };
