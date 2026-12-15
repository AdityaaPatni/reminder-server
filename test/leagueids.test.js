'use strict';
/* The id a competition is followed under.

   ESPN answers two ways about football. Its scoreboard *header* numbers each
   competition ("3951") and its scoreboard *API* wants the slug
   ("esp.copa_del_rey") and rejects the number with a 400. Following a
   competition from the discovered list saved the number, so the follow could
   never be fetched: no matches arrived, ever, and the chip in Following read
   "soccer/3951" because there was nothing to learn a name from.

   Cricket is the other way round — its header gives the number as the slug, or
   gives none — so cricket must keep the number. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHeader } = require('../backend/discover.js');

const header = (sport, leagues) => ({
  sports: [{ leagues: leagues.map(l => ({
    events: [{
      id: 'e' + l.id, date: new Date().toISOString(), status: 'in',
      competitors: [
        { id: '1', abbreviation: 'AAA', displayName: 'Team A', homeAway: 'home', score: '0' },
        { id: '2', abbreviation: 'BBB', displayName: 'Team B', homeAway: 'away', score: '0' },
      ],
    }],
    ...l,
  })) }],
});

test('a football competition is keyed by the slug the scoreboard accepts', () => {
  const [comp] = parseHeader(
    header('soccer', [{ id: '3951', name: 'Spanish Copa del Rey', slug: 'esp.copa_del_rey' }]), 'soccer');
  assert.equal(comp.id, 'soccer/esp.copa_del_rey');
  assert.equal(comp.label, 'Spanish Copa del Rey');
  assert.equal(comp.events[0].league, 'soccer/esp.copa_del_rey');
});

test('it remembers the number it used to be followed under', () => {
  const [comp] = parseHeader(
    header('soccer', [{ id: '21231', name: 'Saudi Pro League', slug: 'ksa.1' }]), 'soccer');
  assert.equal(comp.wasId, 'soccer/21231', 'so an old follow can be moved across');
});

test('a football competition with no slug keeps its number', () => {
  const [comp] = parseHeader(header('soccer', [{ id: '9999', name: 'Something New' }]), 'soccer');
  assert.equal(comp.id, 'soccer/9999');
});

test('a slug that is only the number again is not treated as a slug', () => {
  const [comp] = parseHeader(
    header('soccer', [{ id: '8313', name: 'Copa Colombia', slug: '8313' }]), 'soccer');
  assert.equal(comp.id, 'soccer/8313');
});

test('cricket is untouched: its number is the id, slug or no slug', () => {
  const comps = parseHeader(header('cricket', [
    { id: '8828', name: 'Plunket Shield', slug: '8828' },
    { id: '1561006', name: 'Quaid-e-Azam Trophy', slug: null },
  ]), 'cricket');
  assert.deepEqual(comps.map(c => c.id), ['cricket/8828', 'cricket/1561006']);
  assert.deepEqual(comps.map(c => c.wasId), [null, null], 'nothing to move across');
});

test('a competition with no match in the window is not offered at all', () => {
  const none = { sports: [{ leagues: [{ id: '3951', name: 'Copa del Rey', slug: 'esp.copa_del_rey', events: [] }] }] };
  assert.deepEqual(parseHeader(none, 'soccer'), []);
});

/* ------------------------------------------------- healing a saved follow */

const { createSportsService } = require('../backend/sports.js');
const { football, noPrefs } = require('./helpers.js');

/** A service whose discovery answers from a fixed list, with no network. */
function withDiscovery(comps, subs = {}) {
  return createSportsService({
    store: { sportsSubs: subs },
    persist: () => {},
    discovery: { competitions: async () => comps },
  });
}

const COMPS = [
  { id: 'soccer/esp.copa_del_rey', label: 'Spanish Copa del Rey', wasId: 'soccer/3951', events: [] },
  { id: 'soccer/ksa.1', label: 'Saudi Pro League', wasId: 'soccer/21231', events: [] },
  { id: 'soccer/ind.2', label: 'Indian Football League', wasId: 'soccer/18505', events: [] },
];

test('a follow saved under the header number is moved onto the slug', async () => {
  const svc = withDiscovery(COMPS);
  const fixed = await svc.__repairFootballLeagues(['soccer/eng.1', 'soccer/3951', 'soccer/21231']);
  assert.deepEqual(fixed, ['soccer/eng.1', 'soccer/esp.copa_del_rey', 'soccer/ksa.1']);
});

test('nothing is touched when there is nothing to repair', async () => {
  const svc = withDiscovery(COMPS);
  assert.equal(await svc.__repairFootballLeagues(['soccer/eng.1', 'cricket/8828']), null);
});

test('a number the header no longer knows is kept, not deleted', async () => {
  const svc = withDiscovery(COMPS);
  const fixed = await svc.__repairFootballLeagues(['soccer/99999', 'soccer/3951']);
  assert.deepEqual(fixed, ['soccer/99999', 'soccer/esp.copa_del_rey'],
    'a finished competition stays on the list rather than vanishing');
});

test('a repair that would duplicate an existing follow collapses to one', async () => {
  const svc = withDiscovery(COMPS);
  const fixed = await svc.__repairFootballLeagues(['soccer/esp.copa_del_rey', 'soccer/3951']);
  assert.deepEqual(fixed, ['soccer/esp.copa_del_rey']);
});

test('discovery being down leaves the follows exactly as they were', async () => {
  const svc = createSportsService({
    store: { sportsSubs: {} }, persist: () => {},
    discovery: { competitions: async () => { throw new Error('ESPN is down'); } },
  });
  assert.equal(await svc.__repairFootballLeagues(['soccer/3951']), null);
});

test('matches still reach a phone whose follow has not been rewritten yet', async () => {
  const svc = withDiscovery(COMPS);
  const prefs = noPrefs({ leagues: ['soccer/3951'] });
  const ev = football({ league: 'soccer/esp.copa_del_rey', leagueLabel: 'Spanish Copa del Rey' });

  assert.equal(svc.__onBoard(prefs, ev), false, 'before the repair has run, nothing links the two');
  await svc.__repairFootballLeagues(['soccer/3951']);
  assert.equal(svc.__onBoard(prefs, ev), true, 'once it has, the old id still matches the new one');
});
