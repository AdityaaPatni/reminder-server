'use strict';
/* The spacing scale.

   Edges line up when there is one set of numbers in play. The page used to
   hold 5px, 7px, 9px, 11px, 13px and 15px alongside 8px, 12px and 16px, so a
   section title sat six pixels in from the cards beneath it and a card's
   padding missed its neighbour's by one. The fix was a scale; this check is
   what keeps it, because the next hand-picked 13px is the one that undoes it.

   Only padding, margin and gap are scanned. Widths, radii, shadows and type
   sizes are their own decisions and are left alone. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCALE = new Set([0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40]);
const PAGE = path.join(__dirname, '../frontend/sports.html');

/** The contents of the one <style> element, with its line numbers kept. */
function styleLines() {
  const html = fs.readFileSync(PAGE, 'utf8').split('\n');
  const from = html.findIndex(l => l.includes('<style>'));
  const to = html.findIndex(l => l.includes('</style>'));
  assert.ok(from >= 0 && to > from, 'the page has one style block');
  return html.slice(from + 1, to).map((text, i) => ({ n: from + 2 + i, text }));
}

const DECL = /(?:^|[;{])\s*(padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left))?\s*:\s*([^;}]+)/g;

test('every padding, margin and gap comes from the scale', () => {
  const offenders = [];
  for (const { n, text } of styleLines()) {
    for (const m of text.matchAll(DECL)) {
      const [, prop, value] = m;
      // env(), calc() and var() carry the safe-area and the scale's own names.
      const literal = value.replace(/(?:calc|var|env|min|max)\([^)]*\)/g, ' ');
      for (const px of literal.matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
        const v = Math.abs(Number(px[1]));
        if (!SCALE.has(v)) offenders.push(`line ${n}: ${prop}: ${value.trim()}  (${px[0]})`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'off-scale spacing:\n  ' + offenders.join('\n  '));
});

test('the page gutter and the card padding are stated once, as names', () => {
  const css = styleLines().map(l => l.text).join('\n');
  for (const name of ['--gutter:', '--pad:', '--gap:']) {
    assert.ok(css.includes(name), `${name} is defined`);
  }
  // Anything that sets the distance from the page edge, or from a card's edge,
  // must say which it means rather than repeat the number.
  const uses = (css.match(/var\(--gutter\)|var\(--pad\)|var\(--gap\)/g) || []).length;
  assert.ok(uses >= 20, `the names are actually used (${uses} times)`);
});

test('a section title is not indented past the cards under it', () => {
  const css = styleLines().map(l => l.text).join('\n');
  const rule = /\.sect-h\{[^}]*\}/.exec(css);
  assert.ok(rule, '.sect-h exists');
  const pad = /padding:([^;}]+)/.exec(rule[0]);
  assert.ok(pad, '.sect-h sets padding');
  const sides = pad[1].trim().split(/\s+/);
  // top right bottom [left] — the horizontal sides must be zero, so the title
  // starts exactly where the page gutter puts everything else.
  assert.equal(sides[1], '0', 'no horizontal inset on a section header');
});

test('one class is one thing: no name is laid out twice', () => {
  // `.trow` was a match in a list and, forty screens of CSS later, a tie in a
  // cup. The second quietly took the first apart on every page it was on.
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '../frontend/sports.html'), 'utf8');
  const css = page.slice(page.indexOf('<style>'), page.indexOf('</style>')), seen = new Map(), twice = [];
  for (const [, name, body] of css.matchAll(/^\.([\w-]+)\{([^}]*)/gm)) {
    const shape = (/(?:^|;|\s)display:([\w-]+)/.exec(body) || [])[1];
    if (!shape) continue;
    if (seen.has(name)) twice.push(name);
    seen.set(name, shape);
  }
  assert.deepEqual(twice, []);
});
