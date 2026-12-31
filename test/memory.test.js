'use strict';
/* The server once died every few days with status 134: out of memory. Both
   causes were things kept for ever that nobody had decided to keep. */
const test = require('node:test');
const assert = require('node:assert');
const v8 = require('node:v8');
const vm = require('node:vm');
const path = require('node:path');

v8.setFlagsFromString('--expose_gc');
const gc = vm.runInNewContext('gc');
const heapMb = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1048576; };

const news = require(path.join(__dirname, '../backend/news.js'));
const { keepFew } = require(path.join(__dirname, '../backend/sports.js'));

test('a filed story does not keep the feed it came from', async () => {
  const real = global.fetch;
  let round = 0;
  // Every feed is mostly padding around one story nobody has seen. Under a
  // megabyte on purpose: Node keeps longer text off the heap, out of sight.
  global.fetch = async url => {
    const n = [...String(url)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 9973;
    const id = `${n}${100000 + round}`;
    const xml = Buffer.from('<rss><item>'
      + `<title>Alpha${id} bravo${id} charlie${id} on the road to town</title>`
      + `<link>https://paper.test/indore/news/story-${id}.html</link>`
      + `<description>What happened in story ${id}, at some length.</description>`
      + `<pubDate>${new Date().toUTCString()}</pubDate>`
      + `<media:content url="https://img.test/a/picture-${id}.jpg"/></item>`
      + 'x'.repeat(300000) + '</rss>');
    return { ok: true, status: 200, text: async () => xml.toString('utf8') };
  };
  try {
    const store = {};
    const svc = news.createNewsService({ store, persist() {}, webpush: {} });
    await svc.poll();
    const before = heapMb();
    for (round = 1; round <= 12; round++) await svc.poll();
    const grew = heapMb() - before;
    const stories = Object.values(store.newsArchive).flatMap(e => e.pages.flatMap(p => p.items));
    assert.ok(stories.length > 50, 'the stories were filed: ' + stories.length);
    assert.ok(stories.every(i => i.headline && /^https:/.test(i.link)), 'and are whole');
    assert.ok(grew < 10, `a dozen rounds of news kept ${grew.toFixed(1)} MB`);
  } finally { global.fetch = real; }
});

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
