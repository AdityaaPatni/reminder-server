'use strict';
/* Who gets told about what. The rule that is easiest to break by accident:
   following a competition puts every match on your board, but a team filter
   inside it decides which of them are allowed to interrupt you. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { football, noPrefs, service } = require('./helpers.js');

const svc = service();
const onBoard = (p, e) => svc.__onBoard(p, e);
const notifies = (p, e) => svc.__notifies(p, e);

test('a competition you follow puts its matches on the board', () => {
  const p = noPrefs({ leagues: ['soccer/eng.1'] });
  assert.equal(onBoard(p, football()), true);
  assert.equal(notifies(p, football()), true);
});

test('a competition you do not follow is neither shown nor pushed', () => {
  const p = noPrefs({ leagues: ['soccer/esp.1'] });
  assert.equal(onBoard(p, football()), false);
  assert.equal(notifies(p, football()), false);
});

test('a team filter mutes without hiding', () => {
  const p = noPrefs({ leagues: ['soccer/eng.1'], teams: { 'soccer/eng.1': ['999'] }, teamMode: {} });
  assert.equal(onBoard(p, football()), true, 'still on the board');
  assert.equal(notifies(p, football()), false, 'but it does not buzz');
});

test('"except" mode mutes the teams you picked and lets the rest through', () => {
  const p = noPrefs({
    leagues: ['soccer/eng.1'],
    teams: { 'soccer/eng.1': ['359'] },
    teamMode: { 'soccer/eng.1': 'except' },
  });
  assert.equal(notifies(p, football()), false, 'Arsenal is muted');
  const other = football({ teams: [{ id: '1', name: 'A', abbr: 'A' }, { id: '2', name: 'B', abbr: 'B' }] });
  assert.equal(notifies(p, other), true, 'anyone else still buzzes');
});

test('"all" mode ignores the filter entirely', () => {
  const p = noPrefs({
    leagues: ['soccer/eng.1'],
    teams: { 'soccer/eng.1': ['999'] },
    teamMode: { 'soccer/eng.1': 'all' },
  });
  assert.equal(notifies(p, football()), true);
});

test('a team followed everywhere beats a filter that would mute it', () => {
  const p = noPrefs({
    leagues: ['soccer/eng.1'],
    teams: { 'soccer/eng.1': ['999'] },
    follow: { football: ['359'], cricket: [] },
  });
  assert.equal(notifies(p, football()), true);
});

test('a match followed by hand beats a filter that would mute it', () => {
  const p = noPrefs({
    leagues: ['soccer/eng.1'],
    teams: { 'soccer/eng.1': ['999'] },
    matches: [{ id: '401' }],
  });
  assert.equal(notifies(p, football()), true);
});

test('a followed team brings its match from a competition you do not follow', () => {
  const p = noPrefs({ follow: { football: ['359'], cricket: [] } });
  assert.equal(onBoard(p, football()), true);
  assert.equal(notifies(p, football()), true);
});

test('ids compare as text, so a number from an old phone still matches', () => {
  const p = noPrefs({ matches: [{ id: 401 }] });
  assert.equal(onBoard(p, football()), true);
  const q = noPrefs({ follow: { football: [359], cricket: [] } });
  assert.equal(onBoard(q, football()), true, 'and so does a numeric team id');
});

test('a cricket follow does not reach into football', () => {
  const p = noPrefs({ follow: { football: [], cricket: ['359'] } });
  assert.equal(onBoard(p, football()), false);
});

test('a switched-off moment is not pushed', () => {
  const p = noPrefs({ leagues: ['soccer/eng.1'], football: { goal: false } });
  assert.equal(svc.__wants ? svc.__wants(p, football(), { kind: 'goal' }) : false, false);
});

test("turning kick-off off also silences the reminder before it", () => {
  const on = noPrefs({ leagues: ['soccer/eng.1'] });
  const off = noPrefs({ leagues: ['soccer/eng.1'], football: { start: false } });
  assert.equal(svc.__wants(on, football(), { kind: 'soon' }), true);
  assert.equal(svc.__wants(off, football(), { kind: 'soon' }), false);
});
