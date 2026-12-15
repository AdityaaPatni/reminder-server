'use strict';
/* What is too old, too far off, or not a match at all. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tooOld, unplayable, worthShowing } = require('../backend/sports.js');
const { football, cricket } = require('./helpers.js');

const H = 3600 * 1000, D = 24 * H;
const at = ms => new Date(Date.now() + ms).toISOString();

test('a result stays up for a day or so, then goes', () => {
  assert.equal(tooOld(football({ state: 'post', date: at(-20 * H) })), false);
  assert.equal(tooOld(football({ state: 'post', date: at(-40 * H) })), true);
});

test('a Test match is dated from day one, so cricket results linger longer', () => {
  const four = { state: 'post', date: at(-4 * D) };
  assert.equal(tooOld(cricket(four)), false, 'still worth showing');
  assert.equal(tooOld(football(four)), true, 'a football result that old is not');
  assert.equal(tooOld(cricket({ state: 'post', date: at(-9 * D) })), true);
});

test('a fixture more than a fortnight out is not news yet', () => {
  assert.equal(tooOld(football({ state: 'pre', date: at(10 * D) })), false);
  assert.equal(tooOld(football({ state: 'pre', date: at(400 * D) })), true);
});

test('a live match is never hidden, whatever its date says', () => {
  assert.equal(tooOld(football({ state: 'in', date: at(-30 * D) })), false);
});

test('an undated match is left alone rather than guessed at', () => {
  assert.equal(tooOld(football({ state: 'post', date: null })), false);
  assert.equal(tooOld(football({ state: 'post', date: 'not a date' })), false);
});

test('a bracket slot with no sides yet is not a match', () => {
  const tba = t => football({ teams: [{ id: '1', name: t }, { id: '2', name: t }] });
  assert.equal(unplayable(tba('TBA')), true);
  assert.equal(unplayable(tba('TBC')), true);
  assert.equal(unplayable(tba('')), true);
  assert.equal(unplayable(football({ teams: [] })), true);
  assert.equal(unplayable(football()), false);
});

test('one named side and one placeholder is still not a match', () => {
  assert.equal(unplayable(football({
    teams: [{ id: '1', name: 'Arsenal' }, { id: '2', name: 'TBD' }],
  })), true);
});

test('worthShowing is the two of them together', () => {
  assert.equal(worthShowing(football()), true);
  assert.equal(worthShowing(football({ state: 'post', date: at(-40 * H) })), false);
  assert.equal(worthShowing(football({ teams: [{ id: '1', name: 'TBA' }, { id: '2', name: 'TBA' }] })), false);
});
