'use strict';
/* The two papers the owner asked for by name: Dainik Bhaskar in Hindi, and
   the Times of India.

   Neither was reachable before. Bhaskar's Hindi site and the Times both
   publish public RSS; the Times' Indore feed is real but is not on its own
   published index, and Bhaskar writes the city's name in Hindi, which the
   city filter could not read. What is NOT here is the e-paper -- the scanned
   printed pages are a paid product behind a login, and this app has never
   fetched them (see epaper.js).

   The feeds are served from a fixture on this machine, so these say what the
   code does with a paper's copy, not whether a newsroom is up today. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));

let base, feedServer, feeds, asked;

// A fixture feed. `pub` is an RFC-822 or ISO date, as each paper writes it.
const rss = (title, items) => `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title><![CDATA[${title}]]></title>
${items.map(i => `<item>
  <title><![CDATA[${i.title}]]></title>
  <link>${i.link}</link>
  <description><![CDATA[${i.body || ''}]]></description>
  <pubDate>${i.pub}</pubDate>
  ${i.image ? `<media:content url="${i.image}" />` : ''}
</item>`).join('\n')}
</channel></rss>`;

const nowIst = () => {
  // The paper's day is Indore's day; a fixture dated "now" has to land on it.
  const d = new Date(Date.now() + 330 * 60000);
  return d.toUTCString().replace('GMT', '+0000');
};

before(async () => {
  const app = express();
  app.get('*', (req, res) => {
    asked.push(req.originalUrl);
    const hit = Object.keys(feeds).find(k => req.originalUrl.includes(k));
    if (!hit) return res.status(404).send('no fixture');
    res.type('application/xml').send(feeds[hit]);
  });
  feedServer = http.createServer(app);
  await new Promise(r => feedServer.listen(0, r));
  base = 'http://127.0.0.1:' + feedServer.address().port;

  // Every newsroom points at the fixture. Set before news.js is required:
  // it reads these once, at load.
  process.env.NEWS_BE_BASE = base;
  process.env.NEWS_DB_BASE = base;
  process.env.NEWS_TOI_BASE = base;
  process.env.NEWS_GN_BASE = base;
  process.env.NEWS_FPJ_URL = base + '/fpj.rss';
});

after(async () => { await new Promise(r => feedServer.close(r)); });

beforeEach(() => { feeds = {}; asked = []; });

/** A fresh service and edition, with the module loaded after the env is set. */
async function edition() {
  delete require.cache[require.resolve('../backend/news.js')];
  const { createNewsService } = require('../backend/news.js');
  const app = express();
  const svc = createNewsService({
    store: {}, persist: () => {}, pollSeconds: 0,
  });
  svc.register(app);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const at = 'http://127.0.0.1:' + server.address().port;
  try {
    const res = await fetch(at + '/news-api/edition');
    return await res.json();
  } finally {
    if (svc.stop) svc.stop();
    await new Promise(r => server.close(r));
  }
}

const itemsOn = (ed, slug) => ((ed.pages || []).find(p => p.slug === slug) || {}).items || [];
const allItems = ed => (ed.pages || []).flatMap(p => p.items || []);

test('a Hindi story about Indore reaches the city page', async () => {
  feeds['category-1739'] = rss('मध्य प्रदेश | दैनिक भास्कर', [{
    title: 'इंदौर में बड़ा खेल; रजिस्ट्री 2002 की:स्टाम्प 2024 का',
    link: 'https://example.test/local/mp/indore/news/indore-registry-stamp',
    pub: nowIst(), image: 'https://img.test/a.jpg',
  }]);
  const ed = await edition();
  const city = itemsOn(ed, 'indore');
  assert.equal(city.length, 1, 'the Hindi city story is on the city page');
  assert.equal(city[0].publisher, 'दैनिक भास्कर', 'credited to the paper that wrote it');
  // Bhaskar splits a headline from its deck with a colon in Hindi exactly as
  // it does in English, so the deck is not left glued to the headline.
  assert.equal(city[0].headline, 'इंदौर में बड़ा खेल; रजिस्ट्री 2002 की');
  assert.equal(city[0].deck, 'स्टाम्प 2024 का');
  assert.equal(city[0].image, 'https://img.test/a.jpg');
});

test('a Hindi story that names Indore only in Hindi still reaches the city page', async () => {
  // The link says Madhya Pradesh, not Indore. Before, the city filter read
  // the URL and the Latin word only, so this story was never the city's.
  feeds['category-1739'] = rss('मध्य प्रदेश | दैनिक भास्कर', [{
    title: 'इंदौर में कम बारिश से गिरा जलस्तर',
    link: 'https://example.test/local/mp/news/water-level',
    pub: nowIst(),
  }]);
  const ed = await edition();
  assert.equal(itemsOn(ed, 'indore').length, 1);
});

test("a Hindi story about another city is the state's, not the city's", async () => {
  feeds['category-1739'] = rss('मध्य प्रदेश | दैनिक भास्कर', [{
    title: 'जबलपुर में EOW की रेड',
    link: 'https://example.test/local/mp/jabalpur/news/eow-raid',
    pub: nowIst(),
  }]);
  const ed = await edition();
  assert.equal(itemsOn(ed, 'indore').length, 0, 'Jabalpur is not Indore');
  assert.equal(itemsOn(ed, 'mp').length, 1);
});

test("the Times of India's Indore desk lands on the city page", async () => {
  feeds['9644624'] = rss('Indore News', [{
    title: 'IMC speeds up Narmada water tank construction',
    link: 'https://example.test/city/indore/imc-narmada-water-tank',
    body: 'The civic body has set a deadline.',
    pub: new Date().toISOString(), image: 'https://img.test/t.jpg',
  }]);
  const ed = await edition();
  const city = itemsOn(ed, 'indore');
  assert.equal(city.length, 1);
  assert.equal(city[0].publisher, 'Times of India');
  // The Times writes its headlines whole. Splitting on a colon would cut one
  // in half at the first "Mumbai: ..." it filed.
  assert.equal(city[0].headline, 'IMC speeds up Narmada water tank construction');
  assert.equal(city[0].deck, '');
});

test('a Times headline with a colon in it is not cut in half', async () => {
  feeds['9644624'] = rss('Indore News', [{
    title: 'Indore: Three held for betting racket',
    link: 'https://example.test/city/indore/three-held-betting',
    pub: new Date().toISOString(),
  }]);
  const ed = await edition();
  assert.equal(itemsOn(ed, 'indore')[0].headline, 'Indore: Three held for betting racket');
});

test('all three papers are read, and each keeps its own name', async () => {
  const when = nowIst();
  feeds['category-16344'] = rss('Madhya Pradesh', [{
    title: 'Indore bypass work begins', link: 'https://example.test/mp/indore/bypass', pub: when }]);
  feeds['category-1739'] = rss('मध्य प्रदेश', [{
    title: 'इंदौर में सड़क का काम शुरू', link: 'https://example.test/local/mp/indore/road', pub: when }]);
  feeds['9644624'] = rss('Indore News', [{
    title: 'Road work starts on Indore bypass today', link: 'https://example.test/city/indore/road-work', pub: when }]);
  const ed = await edition();
  const pubs = new Set(itemsOn(ed, 'indore').map(i => i.publisher));
  assert.ok(pubs.has('Bhaskar English'), 'Bhaskar English');
  assert.ok(pubs.has('दैनिक भास्कर'), 'Dainik Bhaskar in Hindi');
  assert.ok(pubs.has('Times of India'), 'the Times of India');
});

test('a Hindi headline cannot be mistaken for an English one and dropped', async () => {
  // The duplicate check reduces a headline to its long Latin words. A Hindi
  // headline reduces to nothing at all, and two nothings must not look like
  // the same story -- that would leave one Hindi item standing out of ten.
  const when = nowIst();
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    { title: 'इंदौर में बारिश', link: 'https://example.test/local/mp/indore/rain', pub: when },
    { title: 'इंदौर में ट्रैफिक', link: 'https://example.test/local/mp/indore/traffic', pub: when },
    { title: 'इंदौर में चुनाव', link: 'https://example.test/local/mp/indore/poll', pub: when },
  ]);
  const ed = await edition();
  assert.equal(itemsOn(ed, 'indore').length, 3, 'all three survive');
});

test('yesterday is not printed in today paper', async () => {
  const old = new Date(Date.now() - 36 * 3600 * 1000).toUTCString().replace('GMT', '+0000');
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    { title: 'इंदौर में पुरानी खबर', link: 'https://example.test/local/mp/indore/old', pub: old },
    { title: 'इंदौर में आज की खबर', link: 'https://example.test/local/mp/indore/new', pub: nowIst() },
  ]);
  const ed = await edition();
  const heads = itemsOn(ed, 'indore').map(i => i.headline);
  assert.deepEqual(heads, ['इंदौर में आज की खबर']);
});

test('a paper that is down does not empty the others', async () => {
  // Only the Times answers; Bhaskar's two feeds 404 from the fixture.
  feeds['9644624'] = rss('Indore News', [{
    title: 'The Times filed this one', link: 'https://example.test/city/indore/filed', pub: new Date().toISOString() }]);
  const ed = await edition();
  assert.equal(itemsOn(ed, 'indore').length, 1);
  assert.ok((ed.failing || []).length > 0, 'and the page says which sources are down');
});

test('the e-paper is never fetched', async () => {
  feeds['9644624'] = rss('Indore News', [{
    title: 'Something', link: 'https://example.test/city/indore/x', pub: new Date().toISOString() }]);
  await edition();
  // Bhaskar's printed pages are a paid product behind a login. Nothing in
  // building an edition may reach for them.
  for (const u of asked) {
    assert.ok(!/epaper|detail-page/i.test(u), 'reached for the e-paper: ' + u);
  }
});

test('every story carries a link back to whoever wrote it', async () => {
  const when = nowIst();
  feeds['category-1739'] = rss('मध्य प्रदेश', [{
    title: 'इंदौर में खबर', link: 'https://example.test/local/mp/indore/a', pub: when }]);
  feeds['9644624'] = rss('Indore News', [{
    title: 'A Times story', link: 'https://example.test/city/indore/b', pub: new Date().toISOString() }]);
  const ed = await edition();
  for (const i of allItems(ed)) {
    assert.ok(/^https?:\/\//.test(i.link || ''), 'no link on ' + i.headline);
    assert.ok(i.publisher, 'no publisher on ' + i.headline);
  }
});

/* ------------------------ and into a notification ---------------------
   The newsroom has been able to interrupt since the day it was written.
   Nothing had ever subscribed to it but the other app on this origin, so
   none of this had ever run for a real phone. */

const webpush = require(require.resolve('web-push', { paths: [path.join(__dirname, '../backend')] }));

/** Runs a poll with one subscriber and returns the notifications it sent. */
async function alertsFor(prefs) {
  delete require.cache[require.resolve('../backend/news.js')];
  const { createNewsService } = require('../backend/news.js');
  const sent = [];
  const real = webpush.sendNotification;
  webpush.sendNotification = async (_sub, body) => { sent.push(JSON.parse(body)); return { statusCode: 201 }; };
  try {
    const store = { newsSubs: { phone: { subscription: { endpoint: 'https://push.test/1' }, prefs } } };
    const svc = createNewsService({ store, persist: () => {}, pollSeconds: 0 });
    // The first poll only learns what is already published; nothing that was
    // on the page before you subscribed counts as news to you.
    await svc.poll();
    sent.length = 0;
    return { svc, sent, store };
  } finally { webpush.sendNotification = real; }
}

async function pollAgain(svc, sent) {
  const real = webpush.sendNotification;
  webpush.sendNotification = async (_sub, body) => { sent.push(JSON.parse(body)); return { statusCode: 201 }; };
  try { await svc.poll(); } finally { webpush.sendNotification = real; }
}

const story = (title, slug, when) => ({ title, link: 'https://example.test/local/mp/indore/' + slug, pub: when });

test('a new Indore story reaches a phone that asked for Indore', async () => {
  const when = nowIst();
  feeds['category-1739'] = rss('मध्य प्रदेश', [story('इंदौर में पहली खबर', 'first', when)]);
  const { svc, sent } = await alertsFor({ alertPages: ['indore'], maxPerHour: 10, digestMinutes: 0 });
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    story('इंदौर में दूसरी खबर', 'second', when),
    story('इंदौर में पहली खबर', 'first', when),
  ]);
  await pollAgain(svc, sent);
  assert.equal(sent.length, 1, 'one notification for the one new story');
  assert.equal(sent[0].kind, 'news');
  assert.ok(sent[0].body.includes('इंदौर में दूसरी खबर'), 'carrying the headline');
  // The server sends both: its own reader path, for the app that has a
  // reader, and the paper's URL, for the one that does not.
  assert.ok(/^https?:\/\//.test(sent[0].link), 'and a link to the paper, got ' + sent[0].link);
});

test('a section you did not ask for stays quiet', async () => {
  const when = nowIst();
  feeds['category-1061'] = rss('देश', [{ title: 'पहली राष्ट्रीय खबर',
    link: 'https://example.test/national/news/one', pub: when }]);
  const { svc, sent } = await alertsFor({ alertPages: ['indore'], maxPerHour: 10 });
  feeds['category-1061'] = rss('देश', [
    { title: 'नई राष्ट्रीय खबर', link: 'https://example.test/national/news/two', pub: when },
    { title: 'पहली राष्ट्रीय खबर', link: 'https://example.test/national/news/one', pub: when },
  ]);
  await pollAgain(svc, sent);
  assert.deepEqual(sent, [], 'the Nation page was not asked for, so it does not interrupt');
});

test('a keyword gets through whatever the sections say', async () => {
  const when = nowIst();
  feeds['category-1061'] = rss('देश', [{ title: 'Something else',
    link: 'https://example.test/national/news/a', pub: when }]);
  const { svc, sent } = await alertsFor({ alertPages: [], keywords: ['Vijayvargiya'], maxPerHour: 10 });
  feeds['category-1061'] = rss('देश', [
    { title: 'Kailash Vijayvargiya on the bypass', link: 'https://example.test/national/news/b', pub: when },
    { title: 'Something else', link: 'https://example.test/national/news/a', pub: when },
  ]);
  await pollAgain(svc, sent);
  assert.equal(sent.length, 1, 'no section is on, and it still arrives');
  assert.ok(sent[0].title.includes('Vijayvargiya'), 'and says which word it was: ' + sent[0].title);
});

test('the hourly cap is honoured', async () => {
  const when = nowIst();
  feeds['category-1739'] = rss('मध्य प्रदेश', [story('इंदौर शुरू', 'seed', when)]);
  const { svc, sent } = await alertsFor({ alertPages: ['indore'], maxPerHour: 2, digestMinutes: 0 });
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    story('इंदौर एक', 'a', when), story('इंदौर दो', 'b', when),
    story('इंदौर तीन', 'c', when), story('इंदौर चार', 'd', when),
    story('इंदौर शुरू', 'seed', when),
  ]);
  await pollAgain(svc, sent);
  assert.ok(sent.length <= 2, 'at most two in an hour, got ' + sent.length);
});

test('nothing arrives during quiet hours', async () => {
  const when = nowIst();
  const hour = new Date().getHours();
  feeds['category-1739'] = rss('मध्य प्रदेश', [story('इंदौर शुरू', 'seed', when)]);
  const { svc, sent } = await alertsFor({
    alertPages: ['indore'], maxPerHour: 10,
    // Quiet hours are read against the phone's clock, so the phone's offset
    // travels with them; this machine's own offset stands in for it here.
    tz: new Date().getTimezoneOffset(),
    // A window that certainly contains the moment this test runs.
    quiet: { on: true, from: (hour + 23) % 24, to: (hour + 2) % 24 },
  });
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    story('इंदौर नई खबर', 'new', when), story('इंदौर शुरू', 'seed', when),
  ]);
  await pollAgain(svc, sent);
  assert.deepEqual(sent, [], 'a headline does not wake you at night');
});

test('what was already on the page before you subscribed is not news to you', async () => {
  const when = nowIst();
  feeds['category-1739'] = rss('मध्य प्रदेश', [
    story('इंदौर पुरानी', 'x', when), story('इंदौर और पुरानी', 'y', when),
  ]);
  const { sent } = await alertsFor({ alertPages: ['indore'], maxPerHour: 10 });
  assert.deepEqual(sent, [], 'the first poll is a silent catch-up, not twelve banners');
});
