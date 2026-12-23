'use strict';
/* The newsroom behind the Sport tab.

   ESPN files a story under every competition it touches, serves cricket's
   whole newsroom from one id and none from the others, hands out video
   stills from a host that refuses everyone, and links to cricket pictures
   that are not there. Each of those, left alone, shows up on the phone as
   the same story three times, a page captioned "Big Bash League" over an
   India v Sri Lanka report, or a row of grey holes. These hold the line.

   Only the network is replaced: the real routes, on a real server. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService } = require('../backend/sports.js');

let base, server, asked, answers, realFetch;

const story = (id, extra = {}) => ({
  id,
  headline: 'Story ' + id,
  description: 'What happened in ' + id,
  published: extra.published || '2026-12-23T10:00:00Z',
  type: extra.type || 'HeadlineNews',
  images: extra.images === undefined
    ? [{ url: 'https://a.espncdn.com/photo/' + id + '.jpg', width: 1296 }]
    : extra.images,
  links: { web: { href: 'https://www.espn.com/story/' + id + '?src=rss' } },
});

before(async () => {
  realFetch = global.fetch;
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    // The test talks to its own server with fetch too; only ESPN is stubbed.
    if (base && u.startsWith(base)) return realFetch(url, opts);
    asked.push({ url: u, method: opts.method || 'GET' });
    if ((opts.method || 'GET') === 'HEAD') {
      const alive = !/dead/.test(u);
      return { ok: alive, headers: { get: () => (alive ? 'image/jpeg' : 'text/html') } };
    }
    const hit = Object.keys(answers).find(k => u.includes(k));
    if (!hit) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => answers[hit] };
  };

  const app = express();
  const svc = createSportsService({
    store: { sportsSubs: { saved: { subscription: { endpoint: 'https://x/1' },
      prefs: { leagues: ['soccer/esp.1'], football: {}, cricket: {} } } } },
    persist: () => {},
    discovery: { competitions: async () => [], leaguesForTeams: async () => [],
                 scanLeagues: async () => [], fixtures: async () => [] },
    leagueEvents: async () => [],
  });
  svc.register(app);
  server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  global.fetch = realFetch;
  await new Promise(r => server.close(r));
});

beforeEach(() => { asked = []; answers = {}; });

const news = q => fetch(base + '/sports/news?' + q).then(r => r.json());

test('a story filed under two competitions is shown once', async () => {
  const shared = story('transfer');
  answers['soccer/eng.1/news'] = { articles: [shared, story('a')] };
  answers['soccer/ger.1/news'] = { articles: [shared, story('b')] };
  const got = await news('leagues=soccer/eng.1,soccer/ger.1');
  const ids = got.stories.map(s => s.headline);
  assert.equal(ids.filter(h => h === 'Story transfer').length, 1,
    'the same story under two competitions is one story');
  assert.equal(got.stories.length, 3);
});

test("cricket is asked for once, and never captioned with one league's name", async () => {
  answers['cricket/8044/news'] = { articles: [story('c1'), story('c2')] };
  const got = await news('leagues=cricket/8044,cricket/1101,cricket/2000');
  const hits = asked.filter(a => a.method === 'GET' && a.url.includes('/news'));
  assert.equal(hits.length, 1, 'three cricket follows, one request');
  assert.ok(hits[0].url.includes('cricket/8044'),
    'the one id that actually serves the newsroom');
  assert.deepEqual([...new Set(got.stories.map(s => s.leagueLabel))], ['Cricket'],
    'global cricket news is labelled Cricket, not Big Bash League');
});

test('football keeps its own competition on each story', async () => {
  answers['soccer/eng.1/news'] = { articles: [story('pl')] };
  const got = await news('leagues=soccer/eng.1');
  assert.equal(got.stories[0].leagueLabel, 'Premier League');
});

test('a picture that is not there is not sent to the phone', async () => {
  answers['soccer/ita.1/news'] = {
    articles: [
      story('ok', { images: [{ url: 'https://a.espncdn.com/i/cricket/cricinfo/live.jpg', width: 900 }] }),
      story('gone', { images: [{ url: 'https://a.espncdn.com/i/cricket/cricinfo/dead.jpg', width: 900 }] }),
    ],
  };
  const got = await news('leagues=soccer/ita.1');
  const by = Object.fromEntries(got.stories.map(s => [s.headline, s.image]));
  assert.ok(by['Story ok'], 'a picture that answers is kept');
  assert.equal(by['Story gone'], '', 'a picture that 404s is blanked, not passed on');
});

test('a photograph from the host that has never failed is not checked', async () => {
  answers['soccer/fra.1/news'] = { articles: [story('trusted')] };
  await news('leagues=soccer/fra.1');
  assert.equal(asked.filter(a => a.method === 'HEAD').length, 0,
    'a.espncdn.com/photo/ is taken at its word, so a page of them costs no extra requests');
});

test('the still on a video clip, which that host refuses to serve, is dropped', async () => {
  answers['soccer/por.1/news'] = {
    articles: [story('clip', {
      type: 'Media',
      images: [{ url: 'https://espnmedia-cdn.akamaized.net/espn/media/x.jpg', width: 576 }],
    })],
  };
  const got = await news('leagues=soccer/por.1');
  assert.equal(got.stories[0].image, '');
  assert.equal(got.stories[0].video, true, 'but it is still marked as a clip, not a read');
  assert.equal(asked.filter(a => a.method === 'HEAD').length, 0,
    'and no request is spent finding out what is already known');
});

test('a badge-sized thumbnail is not treated as a photograph', async () => {
  answers['soccer/ned.1/news'] = {
    articles: [story('tiny', { images: [{ url: 'https://a.espncdn.com/badge.png', width: 16 }] })],
  };
  const got = await news('leagues=soccer/ned.1');
  assert.equal(got.stories[0].image, '');
});

test('the newest story leads', async () => {
  answers['soccer/bra.1/news'] = {
    articles: [
      story('old', { published: '2026-12-23T06:00:00Z' }),
      story('new', { published: '2026-12-23T11:00:00Z' }),
    ],
  };
  const got = await news('leagues=soccer/bra.1');
  assert.deepEqual(got.stories.map(s => s.headline), ['Story new', 'Story old']);
});

test('a second visit inside the cache window costs ESPN nothing', async () => {
  answers['soccer/arg.1/news'] = { articles: [story('x')] };
  await news('leagues=soccer/arg.1');
  const first = asked.filter(a => a.url.includes('/news')).length;
  asked = [];
  const again = await news('leagues=soccer/arg.1');
  assert.equal(asked.filter(a => a.url.includes('/news')).length, 0,
    'the second read is served from memory');
  assert.equal(again.stories.length, 1, 'and still answers');
  assert.ok(first > 0);
});

test('a competition whose newsroom is down does not take the page with it', async () => {
  answers['soccer/sco.1/news'] = { articles: [story('fine')] };
  // soccer/mex.1 is deliberately absent from `answers`, so it 404s.
  const got = await news('leagues=soccer/sco.1,soccer/mex.1');
  assert.equal(got.stories.length, 1, 'the one that answered is still shown');
});

test('a phone that says nothing falls back to what the server has for it', async () => {
  answers['soccer/esp.1/news'] = { articles: [story('laliga')] };
  const got = await news('userId=saved');
  assert.deepEqual(got.leagues, ['soccer/esp.1']);
  assert.equal(got.stories.length, 1);
});

test('following nothing asks ESPN nothing', async () => {
  const got = await news('userId=stranger');
  assert.deepEqual(got.stories, []);
  assert.equal(asked.length, 0);
});

test('the markup a feed writes does not reach the phone', async () => {
  answers['soccer/tur.1/news'] = {
    articles: [{
      ...story('ents'),
      headline: 'Bayern &amp; Dortmund draw',
      description: 'It finished 2&#8211;2 &nbsp;at the Allianz',
    }],
  };
  const got = await news('leagues=soccer/tur.1');
  assert.equal(got.stories[0].headline, 'Bayern & Dortmund draw');
  assert.ok(!got.stories[0].deck.includes('&nbsp;'));
});

test('a standfirst that only repeats the headline is not shown twice', async () => {
  answers['soccer/bel.1/news'] = {
    articles: [{ ...story('same'), headline: 'Same words', description: 'Same words' }],
  };
  const got = await news('leagues=soccer/bel.1');
  assert.equal(got.stories[0].deck, '');
});
