'use strict';
/* Where the match is being played.

   ESPN gives a ground, a city, sometimes a region and a country, and it is
   careless about repeating them: plenty of grounds carry their own town in
   their name. The line on a card has to read like something a person wrote,
   so a place is said once, and the country is always said, because that is
   the part that puts the match somewhere in the world. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { venueOf, normalizeEvent } = require('../backend/sports.js');

const at = v => venueOf({ venue: v });

test('the ground, then its city and country', () => {
  assert.equal(
    at({ fullName: 'The MKM Stadium', address: { city: 'Hull', country: 'England' } }),
    'The MKM Stadium · Hull, England');
});

test('a region between the two, when there is one', () => {
  assert.equal(
    at({ fullName: 'Wankhede Stadium', address: { city: 'Mumbai', state: 'Maharashtra', country: 'India' } }),
    'Wankhede Stadium · Mumbai, Maharashtra, India');
});

test('a town already in the ground name is not said twice', () => {
  const line = at({
    fullName: 'Namibia Cricket Ground, Windhoek',
    address: { city: 'Windhoek', state: '', country: 'Namibia' },
  });
  assert.equal(line, 'Namibia Cricket Ground, Windhoek · Namibia');
  assert.equal(line.toLowerCase().split('windhoek').length - 1, 1);
});

test('a city state keeps the ground and drops the echo', () => {
  // Singapore the city is Singapore the country. Saying it twice after a
  // ground already named for it would be three times.
  assert.equal(
    at({ fullName: 'Singapore National Stadium', address: { city: 'Singapore', country: 'Singapore' } }),
    'Singapore National Stadium');
});

test('a place with no ground on record still says where it is', () => {
  assert.equal(at({ address: { city: 'Doha', country: 'Qatar' } }), 'Doha, Qatar');
});

test('nothing on record is an empty line, not the word undefined', () => {
  assert.equal(at({}), '');
  assert.equal(venueOf({}), '');
  assert.equal(at({ fullName: '   ', address: { city: '', country: '  ' } }), '');
});

test('a normalized event carries the venue to the phone', () => {
  const ev = normalizeEvent('soccer/eng.1', {
    id: '1',
    date: '2026-12-15T15:00Z',
    competitions: [{
      venue: { fullName: 'Emirates Stadium', address: { city: 'London', country: 'England' } },
      status: { type: { state: 'pre' } },
      competitors: [
        { homeAway: 'home', team: { id: '1', displayName: 'Arsenal', abbreviation: 'ARS' } },
        { homeAway: 'away', team: { id: '2', displayName: 'Chelsea', abbreviation: 'CHE' } },
      ],
    }],
  });
  assert.equal(ev.venue, 'Emirates Stadium · London, England');
});
