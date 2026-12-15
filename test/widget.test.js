'use strict';
/* The Home Screen widget.

   iOS will only draw a widget from a native app extension, so the widget is a
   Scriptable script rather than part of the web app. That puts it outside
   every other test here: it never runs in this repo, and the first time it
   runs at all is on a phone, where a thrown error is a blank tile with no way
   to see why.

   So Scriptable's API is stubbed well enough to execute the real file and read
   back what it drew. This does not prove it looks right — nothing here can —
   but it does prove it runs, asks the server the right question, survives the
   answers it will actually meet, and puts the facts in the tile. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '../frontend/scores-widget.js'), 'utf8');

const match = (over = {}) => ({
  id: '401', sport: 'football', league: 'Premier League',
  live: true, done: false, when: "67'", note: '',
  a: { abbr: 'ARS', name: 'Arsenal', score: '1', logo: 'https://x/1.png', batting: false },
  b: { abbr: 'CHE', name: 'Chelsea', score: '0', logo: '', batting: false },
  url: '/sports.html?i=401', ...over,
});

/** Everything the script reaches for that only exists inside Scriptable. */
function scriptable({ family = 'medium', parameter = 'uid-1', answer, fail = false }) {
  const asked = [];
  const files = new Map();
  const drawn = { kind: null, texts: [], urls: [], images: 0, padding: null, refreshAfter: null };

  class Stack {
    constructor(sink) { this.sink = sink; this.size = null; this.url = null; }
    addStack() { return new Stack(this.sink); }
    addText(s) {
      this.sink.texts.push(String(s));
      return { set font(v) {}, set textColor(v) {}, set lineLimit(v) {}, centerAlignText() {}, leftAlignText() {}, rightAlignText() {} };
    }
    addImage() { this.sink.images += 1; return { set imageSize(v) {} }; }
    addSpacer() {}
    centerAlignContent() {}
    layoutVertically() {}
    layoutHorizontally() {}
    set url(u) { if (u) this.sink.urls.push(u); }
    get url() { return null; }
  }
  class ListWidget extends Stack {
    constructor() { super(drawn); }
    setPadding(...p) { drawn.padding = p; }
    set refreshAfterDate(d) { drawn.refreshAfter = d; }
    async presentMedium() { drawn.kind = 'presented'; }
  }

  const sandbox = {
    console,
    Color: class { constructor(hex, a) { this.hex = hex; this.a = a; } },
    Size: class { constructor(w, h) { this.w = w; this.h = h; } },
    Font: { systemFont: () => ({}), semiboldSystemFont: () => ({}) },
    ListWidget,
    DateFormatter: class {
      useNoDateStyle() {} useShortTimeStyle() {}
      set dateFormat(v) { this._f = v; }
      string(d) { return this._f === 'E' ? 'Mon' : d.toISOString().slice(11, 16); }
    },
    Request: class {
      constructor(url) { this.url = url; asked.push(url); }
      set timeoutInterval(v) {}
      async loadJSON() { if (fail) throw new Error('offline'); return answer; }
      async loadImage() { if (fail) throw new Error('offline'); return { img: true }; }
    },
    FileManager: {
      local: () => ({
        cacheDirectory: () => '/cache',
        joinPath: (a, b) => a + '/' + b,
        fileExists: p => files.has(p),
        createDirectory: () => {},
        readString: p => { if (!files.has(p)) throw new Error('no file'); return files.get(p); },
        writeString: (p, s) => files.set(p, s),
        readImage: () => ({ img: true }),
        writeImage: (p) => files.set(p, 'image'),
      }),
    },
    config: { runsInWidget: true, widgetFamily: family },
    args: { widgetParameter: parameter },
    Script: { setWidget: w => { drawn.kind = 'widget'; drawn.widget = w; }, complete() {} },
  };

  return {
    asked, drawn, files,
    run: () => vm.runInNewContext(
      '(async () => {' + SRC + '})()', vm.createContext(sandbox), { timeout: 5000 }),
  };
}

const ok = (over = {}) => ({
  at: '2026-12-15T19:43:00.000Z', knowsYou: true, live: 1, feedOk: true,
  matches: [match()], ...over,
});

test('it runs, and asks the server for the code it was given', async () => {
  const s = scriptable({ parameter: 'my-code', answer: ok() });
  await s.run();
  assert.equal(s.asked.filter(u => u.includes('/sports/widget')).length, 1);
  const url = s.asked.find(u => u.includes('/sports/widget'));
  assert.ok(url.includes('user=my-code'), url);
  assert.equal(s.drawn.kind, 'widget');
});

test('a medium tile asks for three matches, a large one six', async () => {
  for (const [family, n] of [['small', 1], ['medium', 3], ['large', 6]]) {
    const s = scriptable({ family, answer: ok() });
    await s.run();
    assert.ok(s.asked[0].includes('n=' + n), family + ': ' + s.asked[0]);
  }
});

test('the scores and the clock end up on the tile', async () => {
  const s = scriptable({ answer: ok() });
  await s.run();
  const t = s.drawn.texts;
  assert.ok(t.includes('ARS'), t.join('|'));
  assert.ok(t.includes('1') && t.includes('0'), t.join('|'));
  assert.ok(t.includes("67'"), t.join('|'));
  assert.ok(t.includes('Premier League'), t.join('|'));
  assert.ok(t.some(x => x.includes('live')), t.join('|'));
});

test('a side with nothing on the board shows a dash, not a nought', async () => {
  const s = scriptable({ answer: ok({ matches: [match({
    sport: 'cricket', live: false, done: false, when: '2026-12-16T09:00:00.000Z',
    a: { abbr: 'IND', name: 'India', score: '', logo: '', batting: false },
    b: { abbr: 'SL', name: 'Sri Lanka', score: '', logo: '', batting: false },
  })] }) });
  await s.run();
  assert.equal(s.drawn.texts.filter(x => x === '–').length, 2, s.drawn.texts.join('|'));
});

test('with no code it says how to set one, and asks the server nothing', async () => {
  const s = scriptable({ parameter: '', answer: ok() });
  await s.run();
  assert.equal(s.asked.length, 0);
  assert.ok(s.drawn.texts.join(' ').includes('Parameter'), s.drawn.texts.join('|'));
});

test('an empty board says so rather than looking broken', async () => {
  const s = scriptable({ answer: ok({ matches: [], live: 0 }) });
  await s.run();
  assert.ok(s.drawn.texts.join(' ').includes('Nothing on'), s.drawn.texts.join('|'));
});

test('with no signal it shows the last scores it had, and says they are old', async () => {
  const warm = scriptable({ answer: ok() });
  await warm.run();
  const saved = warm.files;

  const cold = scriptable({ fail: true });
  for (const [k, v] of saved) cold.files.set(k, v);
  await cold.run();
  assert.ok(cold.drawn.texts.includes('ARS'), 'the saved match is still drawn');
  assert.ok(cold.drawn.texts.some(x => x.startsWith('Last seen')), cold.drawn.texts.join('|'));
});

test('with no signal and nothing saved it says that, instead of throwing', async () => {
  const s = scriptable({ fail: true });
  await s.run();
  assert.ok(s.drawn.texts.join(' ').includes('No scores'), s.drawn.texts.join('|'));
});

test('a live board asks to be redrawn sooner than a quiet one', async () => {
  const hot = scriptable({ answer: ok({ live: 2 }) });
  await hot.run();
  const cool = scriptable({ answer: ok({ live: 0, matches: [match({ live: false, done: true, when: 'FT' })] }) });
  await cool.run();
  assert.ok(hot.drawn.refreshAfter < cool.drawn.refreshAfter);
});

test('tapping a match opens that match', async () => {
  const s = scriptable({ answer: ok() });
  await s.run();
  assert.ok(s.drawn.urls.some(u => u.endsWith('/sports.html?i=401')), s.drawn.urls.join('|'));
});

test('a crest is fetched once and then read from the cache', async () => {
  const s = scriptable({ answer: ok() });
  await s.run();
  const first = s.asked.filter(u => u.endsWith('.png')).length;
  assert.equal(first, 1, 'one crest, one fetch');

  const again = scriptable({ answer: ok() });
  for (const [k, v] of s.files) again.files.set(k, v);
  await again.run();
  assert.equal(again.asked.filter(u => u.endsWith('.png')).length, 0, 'the second time it is cached');
});
