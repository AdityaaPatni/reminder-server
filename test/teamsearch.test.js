'use strict';
/* Finding a team by typing part of its name. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDiscovery } = require('../backend/discover.js');

function build() {
  const d = createDiscovery({ store: {}, persist() {}, events: async () => [] });
  const t = (id, name, abbr, extra) => ({ id, name, abbr, ...extra });
  d.remember('football', [
    t('2841', 'Oman', 'OMA', { national: true }), t('2997', 'Alemannia Aachen', 'AAC'),
    t('2697', 'Le Mans', 'MNS'), t('382', 'Manchester City', 'MNC'), t('360', 'Manchester United', 'MAN'),
    t('1068', 'Atlético Madrid', 'ATM'), t('6', 'Ipswich Town', 'IPS'),
  ], 'soccer/eng.1 English Premier League');
  d.remember('football', [t('19257', 'Manchester City', 'MNC')], "soccer/eng.w.1 English Women's Super League");
  d.remember('cricket', [t('6', 'India', 'IND', { national: true }), t('9', 'Mumbai Indians', 'MI')], 'cricket/8048 IPL');
  return d;
}
const names = rows => rows.map(r => r.name + (r.women ? ' (W)' : ''));

test('what starts with the words typed comes before what merely contains them', () => {
  const got = names(build().directory('football', 'man'));
  assert.deepEqual(got, ['Manchester City', 'Manchester United', 'Manchester City (W)', 'Le Mans', 'Oman', 'Alemannia Aachen']);
});

test('short forms and missing accents still find the side', () => {
  const d = build();
  assert.deepEqual(names(d.directory('football', 'man utd')), ['Manchester United']);
  assert.deepEqual(names(d.directory('football', 'atletico')), ['Atlético Madrid']);
  assert.deepEqual(d.directory('football', 'zzz'), []);
});

test('both sports answer one search, each side saying which it plays', () => {
  const rows = build().directory('all', 'ind');
  assert.deepEqual(rows.map(r => r.sport + ':' + r.name), ['cricket:India', 'cricket:Mumbai Indians']);
  assert.equal(build().directory('all', 'ips')[0].sport, 'football');
});
