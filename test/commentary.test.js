'use strict';
/* Football's account of itself.

   A timeline of goals and cards is a summary of a match; the commentary is an
   account of one, and the same ESPN response carries both. These check the
   reading of it: that a line keeps its minute, that the moments worth drawing
   loudly still say which kind they are, and that a feed without commentary is
   told apart from a match where nothing has been said yet. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const detail = require('../backend/sportsDetail.js');

const said = (text, over = {}) => ({
  sequence: over.sequence || 1,
  text,
  time: { displayValue: over.clock || '' },
  play: over.type ? {
    type: { text: over.type },
    team: over.team ? { displayName: over.team } : undefined,
    participants: (over.players || []).map(name => ({ athlete: { displayName: name } })),
  } : undefined,
});

test('a feed with no commentary is not a match with nothing to say', () => {
  // Null is "this competition does not carry it"; an empty list is "the match
  // has not started". The sheet says a different thing for each.
  assert.equal(detail.footballCommentary(null), null);
  assert.equal(detail.footballCommentary({}), null);
  assert.equal(detail.footballCommentary({ commentary: 'soon' }), null);
  assert.deepEqual(detail.footballCommentary({ commentary: [] }), []);
});

test('every line keeps its minute and its words', () => {
  const out = detail.footballCommentary({ commentary: [
    said('Foul by Nicolas Jackson (Aston Villa).', { clock: "2'", sequence: 2 }),
    said('Lineups are announced and players are warming up.', { sequence: 1 }),
  ] });
  // Newest first: a match is read from the top while it is being played.
  assert.equal(out.length, 2);
  assert.equal(out[0].clock, "2'");
  assert.equal(out[0].text, 'Foul by Nicolas Jackson (Aston Villa).');
  assert.equal(out[1].clock, '', 'a line before the whistle has no minute');
  assert.equal(out[0].kind, null, 'an ordinary minute is not a moment');
});

test('a moment inside the commentary still says which kind it is', () => {
  // The same classifier the alerts use, so a goal is a goal on both, and the
  // sheet can draw it as one without a second list to cross-reference.
  const out = detail.footballCommentary({ commentary: [
    said('Goal! Chelsea 0, Aston Villa 1. Alysson (Aston Villa) header.',
      { clock: "9'", type: 'Goal - Header', team: 'Aston Villa',
        players: ['Alysson', 'Johan Manzambi'], sequence: 3 }),
    said('Second yellow card to Jo\u00e3o Gomes (Aston Villa) for a bad foul.',
      { clock: "55'", type: 'Red Card', team: 'Aston Villa', players: ['Jo\u00e3o Gomes'], sequence: 2 }),
    said('Corner, Chelsea.', { clock: "56'", sequence: 1 }),
  ] });
  assert.deepEqual(out.map(x => x.kind), ['goal', 'red', null]);
  assert.equal(out[0].teamName, 'Aston Villa');
  assert.deepEqual(out[0].players, ['Alysson', 'Johan Manzambi']);
  // Commentary names the side but gives it no id, so the crest is found by
  // name; a line about nobody in particular names nobody.
  assert.equal(out[2].teamName, '');
  assert.deepEqual(out[2].players, []);
});

test('a line with no words is not a line', () => {
  const out = detail.footballCommentary({ commentary: [
    said(''), said('   '), said('Kick off.', { sequence: 9 }),
  ] });
  assert.deepEqual(out.map(x => x.text), ['Kick off.']);
});

test('the text arrives as one tidy line', () => {
  const out = detail.footballCommentary({ commentary: [
    said('  Attempt blocked.\n  Estêvão (Chelsea)   left footed shot.  '),
  ] });
  assert.equal(out[0].text, 'Attempt blocked. Estêvão (Chelsea) left footed shot.');
});
