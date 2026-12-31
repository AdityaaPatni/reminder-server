'use strict';
/* The server once died every few days with status 134: out of memory. What it
   had kept for ever was nothing anybody had decided to keep. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { keepFew } = require(path.join(__dirname, '../backend/sports.js'));

test('a cache of big things lets go of the one untouched longest', () => {
  const c = keepFew(3);
  for (const k of ['a', 'b', 'c']) c.set(k, k.toUpperCase());
  assert.equal(c.get('a'), 'A');            // looked at, so 'b' is now the oldest
  c.set('d', 'D');
  assert.equal(c.size, 3);
  assert.equal(c.get('b'), undefined);
  assert.deepEqual(['a', 'c', 'd'].map(k => c.get(k)), ['A', 'C', 'D']);
  c.set('a', 'again');
  assert.equal(c.size, 3, 'writing one again is not a new entry');
  assert.equal(c.get('a'), 'again');
});
