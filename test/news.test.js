'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { parse, text, aboutPage } = require('../backend/news/feeds');
const { stories, pick } = require('../backend/news/rank');
const { createWriter, holdsUp, shortFor } = require('../backend/news/lines');
const alerts = require('../backend/news/alerts');
const { createNewsService, cleanPrefs, goodSubscription } = require('../backend/news');

const H = 3600e3, NOW = Date.parse('2027-01-01T12:00:00+05:30');
const it = (outlet, title, about = '', o = {}) => ({ topic: 'india', outlet, title, about, url: `https://x.test/${outlet}/${title}`.replace(/\s/g, '-'), at: NOW - H, pos: 3, ...o });
const QUAKE = [
  it('A', 'Earthquake in Nepal kills 30 people near Pokhara', 'A 6.1 magnitude earthquake struck near Pokhara at dawn, and rescue teams are still searching the hills.'),
  it('B', 'Nepal earthquake: 30 dead as Pokhara homes collapse', 'Rescue teams reached Pokhara.'),
  it('C', 'Pokhara earthquake leaves 30 dead in Nepal', ''), it('D', 'Strong earthquake hits Pokhara, Nepal, 30 killed', ''), it('E', 'Nepal: Pokhara earthquake death toll at 30', ''),
];

test('a feed is read: CDATA, doubled entities, markup, and no script links', () => {
  const x = `<rss><item><title><![CDATA[Budget &amp;#8217;s out]]></title><link>https://a.test/1</link><description>&lt;p&gt;One &amp;amp; two&lt;/p&gt;</description><pubDate>Fri, 01 Jan 2027 05:00:00 GMT</pubDate></item>
    <item><title>Bad</title><link>javascript:alert(1)</link><pubDate>Fri, 01 Jan 2027 05:00:00 GMT</pubDate></item><item><title>No date</title><link>https://a.test/2</link></item></rss>`;
  const got = parse(x, { topic: 'india', outlet: 'A' }, NOW);
  assert.equal(got.length, 1); assert.equal(got[0].title, 'Budget ’s out'); assert.equal(got[0].about, 'One & two');
  assert.equal(text('a<script>x()</script>b'), 'a b');
});

test('a page summary is only read from a paper on the list', async () => {
  let asked = 0; const fetcher = async () => { asked++; return new Response('<meta property="og:description" content="It&#039;s what happened today.">'); };
  assert.equal(await aboutPage('http://169.254.169.254/x', { fetcher }), ''); assert.equal(await aboutPage('https://evilthehindu.com/x', { fetcher }), ''); assert.equal(asked, 0);
  assert.equal(await aboutPage('https://www.thehindu.com/x', { fetcher }), 'It\'s what happened today.');
});

test('five papers on one event are one story, and another event is not in it', () => {
  const s = stories([...QUAKE, it('A', 'Parliament passes telecom bill after long debate')], NOW);
  assert.equal(s.length, 2); assert.equal(s[0].outlets.length, 5);
});

test('a story keeps its id as papers join it', () => {
  const one = stories(QUAKE.slice(1, 3), NOW), was = new Map(one[0].items.map(i => [i.url, one[0].id]));
  const more = stories([{ ...QUAKE[0], at: NOW - 3 * H }, ...QUAKE.slice(1)], NOW, was);
  assert.equal(more[0].id, one[0].id);
});

test('sport, horoscopes and price lists are not news', () => {
  const s = stories([it('A', 'India win second Test match against Australia'), it('A', 'Horoscope today for Leo and Virgo signs'), it('A', 'Gold rate today in Indore and Bhopal'), it('A', 'Best Portable Blenders of 2027 tested')], NOW);
  assert.deepEqual(s, []);
});

test('five stories, two to a topic, and Indore has a seat', () => {
  const mk = (topic, score) => ({ id: topic + score, topic, score });
  const list = [9, 8, 7, 6].map(n => mk('world', n)).concat(mk('india', 5), mk('tech', 3), mk('indore', 0.5)).sort((a, b) => b.score - a.score);
  const five = pick(list, ['indore', 'india', 'world', 'business', 'tech']).map(s => s.id);
  assert.deepEqual(five, ['world9', 'world8', 'india5', 'tech3', 'indore0.5']);
  assert.equal(pick(list, ['world']).length, 4, 'one topic alone may fill the page');
});

test('the line adds something, and the longer telling agrees with the headline', () => {
  const g = [it('Old', 'Avalanche kills 65 people in Gurez village Kashmir', 'At least 65 people have died in the avalanche, officials say. Rescue work in the village goes on through the night with more teams coming.', { at: NOW - 9 * H }),
    it('New', 'Avalanche death toll in Gurez village Kashmir at 42', 'Rescuers pulled nine more bodies from the snow on Friday morning.', { at: NOW - H })];
  const w = createWriter({ key: '' }).say(stories(g, NOW)[0]);
  assert.match(w.title, /42/); assert.match(w.line, /nine more bodies/); assert.doesNotMatch(w.more, /65/);
});

test('a short headline is cut where a thought ends, or not at all', () => {
  assert.equal(shortFor('Trump raises US auto tariffs on Canada as trade war grows worse'), 'Trump raises US auto tariffs on Canada');
  const t = 'Murder accused hacked to death in front of police in Nanded'; assert.equal(shortFor(t), t);
});

test('the model is not believed about numbers or names nobody reported', async () => {
  assert.equal(holdsUp('30 dead in Nepal', 'Nepal earthquake kills 30'), true);
  assert.equal(holdsUp('35 dead in Nepal', 'Nepal earthquake kills 30'), false);
  assert.equal(holdsUp('Quake hits near Kathmandu', 'Quake hits Pokhara'), false);
  const reply = (title) => async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ stories: [{ n: 1, title, line: 'Rescue teams are still searching the hills near Pokhara after the quake.', short: 'Nepal earthquake kills 30' }] }) } }] }));
  const s = stories(QUAKE, NOW)[0];
  const good = createWriter({ key: 'k', fetcher: reply('Nepal earthquake kills 30') }); await good.write([s]); assert.equal(good.say(s).by, 'ai');
  const bad = createWriter({ key: 'k', fetcher: reply('Nepal earthquake kills 99') }); await bad.write([s]); assert.equal(bad.say(s).by, 'papers');
  const down = createWriter({ key: 'k', fetcher: async () => { throw new Error('down'); } }); await down.write([s]); assert.ok(down.say(s).line);
});

/* ------------------------------------------------------------- alerts ---- */
const RSS = its => `<rss>${its.map(i => `<item><title>${i.title}</title><link>${i.url}</link><description>${i.about}</description><pubDate>${new Date(i.at).toUTCString()}</pubDate></item>`).join('')}</rss>`;
const SUB = { endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: 'p', auth: 'a' } };
const ID = 'phone-0123456789abcdef';
function rig(items, start, most = 3) {
  const sent = [], store = {}, r = { now: start, sent, store, items, fail: null };
  const names = ['A', 'B', 'C', 'D', 'E'];
  r.news = createNewsService({ store, clock: () => r.now, writer: createWriter({ key: '' }), feeds: names.map(n => ({ topic: 'india', outlet: n, url: 'https://f.test/' + n })),
    fetcher: async u => { const n = String(u).split('/').pop(); return new Response(RSS(r.items.filter(i => i.outlet === n))); },
    send: async (s, body, opts) => { if (r.fail) throw r.fail; sent.push({ ...JSON.parse(body), opts }); } });
  store.briefSubs[ID] = { subscription: SUB, prefs: cleanPrefs({ tz: 'Asia/Kolkata', most }) };
  return r;
}
const at = s => Date.parse(`2027-01-01T${s}:00+05:30`);
const fresh = t => QUAKE.map(i => ({ ...i, at: at(t) }));

test('the morning summary goes once, at the hour on the phone, with the news in it', async () => {
  const r = rig([...fresh('06:30'), it('A', 'Parliament passes telecom bill after long debate', 'The bill was passed by 300 votes to 120 late on Thursday.', { at: at('06:00') })], at('07:40'));
  await r.news.build(); await r.news.ring(); assert.equal(r.sent.length, 0, 'held for the summary twenty minutes away');
  r.now = at('08:01'); await r.news.ring(); await r.news.ring(); r.now = at('09:00'); await r.news.ring();
  assert.equal(r.sent.length, 1); assert.match(r.sent[0].title, /earthquake/i); assert.match(r.sent[0].body, /^• Parliament/); assert.equal(r.sent[0].url, '/news/');
});

test('a big new story rings once, and a small or old one never', async () => {
  const r = rig(fresh('12:30'), at('13:00'));
  await r.news.build(); await r.news.ring(); r.now += 3 * 60e3; await r.news.ring();
  assert.equal(r.sent.length, 1); assert.ok(r.sent[0].body.length > 30); assert.match(r.sent[0].url, /^\/news\/#\w{12}$/);
  const small = rig(fresh('12:30').slice(0, 3), at('13:00')); await small.news.build(); await small.news.ring(); assert.equal(small.sent.length, 0);
  const old = rig(fresh('06:00'), at('13:00')); await old.news.build(); await old.news.ring(); assert.equal(old.sent.length, 0);
});

test('nothing at night, no more than three a day, and two hours between', () => {
  const s = n => ({ id: 's' + n, topic: 'india', title: `Subject${n} thing${n} place${n}`, line: 'x', outlets: [1, 2, 3, 4, 5], first: 0 });
  const rec = { prefs: cleanPrefs({ most: 3 }) }, ask = (t, n) => alerts.urgent(rec, [{ ...s(n), first: at(t) - H }], at(t));
  assert.equal(ask('23:10', 1), null); assert.equal(ask('05:00', 1), null); assert.ok(ask('13:00', 1));
  rec.breaks = { day: '2027-01-01', n: 1, at: at('12:00') }; assert.equal(ask('13:00', 2), null); assert.ok(ask('14:30', 2));
  rec.breaks.n = 3; assert.equal(ask('16:30', 3), null);
});

test('a failed send is tried again, and a dead phone is forgotten', async () => {
  const r = rig(fresh('06:30'), at('08:05')); await r.news.build();
  r.fail = Object.assign(new Error('x'), { statusCode: 500 }); await r.news.ring(); r.fail = null; await r.news.ring(); assert.equal(r.sent.length, 1);
  const d = rig(fresh('06:30'), at('08:05')); await d.news.build(); d.fail = Object.assign(new Error('x'), { statusCode: 410 }); await d.news.ring(); assert.deepEqual(d.store.briefSubs, {});
});

test('papers going down leaves the last news up', async () => {
  const r = rig(fresh('06:30'), at('08:05')); await r.news.build(); r.items = []; await r.news.build();
  assert.equal(r.news.today(['india']).stories.length, 1);
});

test('only a real push service can be signed up', () => {
  assert.ok(goodSubscription(SUB)); assert.ok(!goodSubscription({ ...SUB, endpoint: 'http://127.0.0.1/x' })); assert.ok(!goodSubscription({ ...SUB, endpoint: 'https://push.apple.com.evil.test/x' }));
  assert.equal(cleanPrefs({ morning: 99 }).morning, 8); assert.equal(cleanPrefs({ morning: null }).morning, null); assert.deepEqual(cleanPrefs({ topics: ['x'] }).topics.length, 5);
});

test('over the wire: sign up, change, try one, sign off', async () => {
  const express = require('../backend/node_modules/express'), r = rig(fresh('12:30'), at('13:00')), app = express(); app.use(express.json()); r.news.register(app);
  const srv = app.listen(0, '127.0.0.1'); await new Promise(ok => srv.once('listening', ok));
  const url = `http://127.0.0.1:${srv.address().port}/news/api/`;
  const post = async (p, b) => (await fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status;
  try {
    const userId = 'another-phone-000001';
    assert.equal(await post('subscribe', { userId, subscription: SUB }), 200, 'with no settings of its own');
    assert.equal(r.store.briefSubs[userId].prefs.morning, 8);
    assert.equal(await post('prefs', { userId, prefs: { morning: 7, topics: ['india'] } }), 200); assert.equal(r.store.briefSubs[userId].prefs.morning, 7);
    assert.equal(await post('subscribe', { userId, subscription: SUB }), 200); assert.equal(r.store.briefSubs[userId].prefs.morning, 7, 'signing up again keeps the settings');
    assert.equal(await post('try', { userId }), 200); assert.equal(r.sent.length, 1); assert.equal(await post('try', { userId }), 429);
    assert.equal(await post('prefs', { userId: '__proto__', prefs: {} }), 404); assert.equal(await post('subscribe', { userId: 'x', subscription: SUB }), 400);
    const d = await (await fetch(url + 'today?topics=india,nonsense')).json(); assert.equal(d.stories.length, 1); assert.equal(d.topics.length, 1);
    assert.equal(await post('unsubscribe', { userId }), 200); assert.equal(r.store.briefSubs[userId], undefined);
  } finally { srv.close(); }
});

test('a toll is not made from another number, or from yesterday\'s report', async () => {
  const facts = 'Gurez avalanche toll rises to 42. Teams found 13 houses buried and 107 rescued.';
  assert.equal(holdsUp('Gurez avalanche leaves 13 dead', facts), false);
  assert.equal(holdsUp('Gurez avalanche toll rises to 42, 107 rescued', facts), true);
  assert.equal(holdsUp('Police were called after cobras were found', 'Two cobras found under bedroom tiles in Indore, called in by family'), false);
  const g = [it('Old', 'Avalanche kills 31 people in Gurez village Kashmir', '', { at: NOW - 20 * H }), it('New', 'Avalanche death toll in Gurez village Kashmir at 42', '', { at: NOW - H })];
  let asked = ''; const w = createWriter({ key: 'k', fetcher: async (_u, o) => { asked = JSON.parse(o.body).messages[1].content; return new Response('{}', { status: 500 }); } });
  const s = stories(g, NOW); assert.equal(s.length, 1); await w.write(s);
  assert.match(asked, /42/); assert.doesNotMatch(asked, /31/);
});

test('two halves of one disaster are joined, two stories about one man are not', () => {
  const s = stories([it('A', 'Army airlifts 75 from avalanche-hit Gurez village in Kashmir'), it('B', 'Probe ordered as Gurez village residents in Kashmir had asked for avalanche barriers'),
    it('C', 'Trump raises tariffs on Canadian cars to 35%'), it('D', 'Trump weighs new strikes on Iran as talks open')], NOW);
  assert.equal(s.length, 3);
});

test('a word and its plural match, and a shared date or place is not a shared story', () => {
  const { words } = require('../backend/news/rank');
  assert.deepEqual(words('avalanches rescued'), words('avalanche rescue')); assert.deepEqual(words('January 2027'), []);
  const s = stories([it('A', 'Bank of Maharashtra fraud: Cops find China link', 'Cops find Chinese link; woman accused of turning crypto into cash in Maharashtra.'), it('B', 'Murder accused hacked to death in front of cops in Maharashtra', 'The man was accused in a murder case in Maharashtra.'),
    it('C', 'New banking rules from January 2027 for borrowers'), it('D', 'WhatsApp changes from January 2027 for older phones')], NOW);
  assert.equal(s.length, 4);
});

test('a shouted headline is calmed only when every word is certain', () => {
  const { caseFrom } = require('../backend/news/lines');
  const fix = caseFrom([{ about: 'He said police seized nine autos over invalid documents near Khajrana, and police in Khajrana said so.' }]);
  assert.equal(fix('Indore Police Seized Nine Autos Over Invalid Documents'), 'Indore police seized nine autos over invalid documents');
  assert.equal(fix('Indore Police Seized Nine Zebras Over Invalid Documents'), 'Indore Police Seized Nine Zebras Over Invalid Documents');
});

test('a line does not say the market went the other way, or stop half way', () => {
  const { lineFor } = require('../backend/news/lines');
  const story = about => ({ items: [{ outlet: 'Mint', title: 'Sensex falls 400 points', about, at: 1 }] });
  assert.equal(lineFor(story('The 30-share BSE Sensex jumped 702.77 points to settle at 82,249 on a strong day.'), 'Sensex falls 400 points', null), '');
  assert.equal(lineFor(story('The probe points to a possible international connection to the cyber fraud, in'), 'Bank fraud found', null), '');
});

test('a news site map and a Bing list are read, and only Indore stories are kept', () => {
  const { parse } = require('../backend/news/feeds'), now = Date.parse('2027-01-01T12:00:00Z');
  const map = '<urlset><url><loc><![CDATA[ https://www.freepressjournal.in/indore/a-story ]]></loc><news:news><news:publication_date>2027-01-01T15:00:00+05:30</news:publication_date><news:title>Thirteen trains get new timings</news:title></news:news></url><url><loc>https://www.freepressjournal.in/mumbai/b</loc><news:news><news:publication_date>2027-01-01T15:00:00+05:30</news:publication_date><news:title>Mumbai local trains run late</news:title></news:news></url></urlset>';
  const got = parse(map, { topic: 'indore', outlet: 'Free Press Journal' }, now);
  assert.deepEqual(got.map(i => i.url), ['https://www.freepressjournal.in/indore/a-story']);
  const bing = '<rss><item><title>Indore police check drivers</title><link>http://www.bing.com/news/apiclick.aspx?ref=x&amp;url=https%3a%2f%2ftheprint.in%2findia%2fx</link><description>Police checked drivers in Indore on New Year night across the city.</description><pubDate>Fri, 01 Jan 2027 09:00:00 GMT</pubDate><News:Source>The Print on MSN</News:Source></item></rss>';
  const [b] = parse(bing, { topic: 'indore', outlet: '' }, now);
  assert.equal(b && b.url, 'https://theprint.in/india/x'); assert.equal(b.outlet, 'The Print');
});

test('two stories about different trains are two stories', () => {
  const A = { topic: 'indore', outlet: 'Free Press Journal', title: 'Timings of 13 trains changed from January 1; check new schedule before travelling', about: 'Trains from Indore railway station began operating under a revised timetable on Friday.', url: 'https://a/1', at: NOW - H, pos: 0 };
  const B = { topic: 'india', outlet: 'B', title: 'President Murmu to flag off Puri-Badampahad Express on January 1: Check route, stops, timings', about: '', url: 'https://b/1', at: NOW - H, pos: 0 };
  const C = { topic: 'india', outlet: 'C', title: 'Two Amrit Bharat Express trains between Delhi and Howrah: Check travel time, stops, timings', about: '', url: 'https://c/1', at: NOW - H, pos: 0 };
  const got = require('../backend/news/rank').stories([A, B, C], NOW, new Map());
  assert.equal(got.find(s => s.items.some(i => i.url === 'https://a/1')).items.length, 1);
});

test('one new timetable told two ways is one story', () => {
  const A = { topic: 'indore', outlet: 'Free Press Journal', title: 'Timings Of 13 Trains Changed From January 1; Check New Schedule Before Travelling', about: 'The Railways revised the timings of 13 trains connected to Indore by 5 to 45 minutes, effective January 1, 2027.', url: 'https://a/1', at: NOW - H, pos: 0 };
  const B = { topic: 'indore', outlet: 'Bhaskar English', title: 'New train timetable comes into effect across Ratlam division', about: 'Trains from Indore railway station began operating under a revised timetable on Friday. The Railways has changed the timings of 13 trains connected to Indore.', url: 'https://b/1', at: NOW - 2 * H, pos: 0 };
  assert.equal(require('../backend/news/rank').stories([A, B], NOW, new Map()).length, 1);
});

test('the count for one village is not given as the count for the disaster', async () => {
  const { createWriter } = require('../backend/news/lines');
  const story = { id: 'x', latest: NOW, items: [
    { outlet: 'The Hindu', title: 'Army team finds another avalanche-hit village in Gurez, 13 bodies found', about: 'Army team recovered 13 bodies in the Gurez village on Friday.', at: NOW },
    { outlet: 'BBC', title: 'More than 40 dead and dozens missing in Kashmir avalanche', about: '', at: NOW - 2 * H }] };
  const say = async title => { const w = createWriter({ key: 'k', fetcher: async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ stories: [{ n: 1, title, line: 'An army team found the avalanche-hit village in Gurez on Friday.', short: 'Gurez avalanche village found' }] }) } }] })) }); await w.write([story]); return w.say(story).by; };
  assert.equal(await say('13 dead in Gurez avalanche'), 'papers');
  assert.equal(await say('More than 40 dead in Kashmir avalanche'), 'ai');
});

test('the same thing in Indore and in another city is two stories', () => {
  const it = (topic, outlet, title, about, url) => ({ topic, outlet, title, about, url, at: NOW - H, pos: 0 });
  const got = require('../backend/news/rank').stories([
    it('indore', 'Free Press Journal', 'Indore police catch 267 drunk drivers on New Year Eve', 'Police checked drivers across Indore.', 'https://a/1'),
    it('india', 'The Hindu', '3,466 drunk drivers caught by police on New Year Eve in Hyderabad', 'Hyderabad police checked drivers.', 'https://b/1'),
    it('india', 'NDTV', 'Indore police catch 267 drunk drivers on New Year Eve', 'Drivers were checked in Indore.', 'https://c/1')], NOW, new Map());
  assert.deepEqual(got.map(s => s.items.length).sort(), [1, 2]);
});

test('case is learnt from plain headlines and related words, and names keep theirs', () => {
  const { caseFrom } = require('../backend/news/lines');
  const fix = caseFrom([{ title: 'Minister says talks with regional powers will begin after strikes on Tehran', about: 'They said Trump would weigh more strikes, and Trump agreed.' }]);
  assert.equal(fix('Talks With Regional Powers Begin as Trump Weighs Strikes'), 'Talks with regional powers begin as Trump weighs strikes');
});

test('how a story unfolded is told by headlines that each add something', () => {
  const { createWriter } = require('../backend/news/lines');
  const it = (title, h) => ({ outlet: 'P' + h, title, about: '', url: 'https://p/' + h, at: NOW - h * H });
  const s = { id: 'x', latest: NOW, items: [it('Rescue teams find second buried village in Gurez', 0), it('Rescue teams find a second buried village in Gurez valley', 1), it('Government orders probe into late avalanche warning', 4), it('Why did nobody hear about the avalanche for days?', 6), it('Avalanche buries village near the border, many missing', 27)] };
  const got = createWriter({ key: '' }).past(s, 'Rescue teams find second buried village in Gurez');
  assert.deepEqual(got.map(x => x.name), ['P4', 'P27']);
  assert.deepEqual(createWriter({ key: '' }).past({ ...s, items: s.items.slice(0, 3) }, s.items[0].title), []);
});

test('somebody who asked for one breaking alert a day gets one', () => {
  const { cleanPrefs } = require('../backend/news'), alerts = require('../backend/news/alerts');
  assert.equal(cleanPrefs({}).most, 0); assert.equal(cleanPrefs({ most: 99 }).most, 0);
  const now = Date.parse('2027-01-01T14:00:00+05:30'), story = { id: 'a', topic: 'india', title: 'Big thing happens somewhere', line: 'It did.', outlets: [1, 2, 3, 4, 5, 6], first: now - H };
  const rec = most => ({ prefs: cleanPrefs({ most }), breaks: { day: '2027-01-01', n: 1, at: now - 5 * H }, told: [] });
  assert.equal(alerts.urgent(rec(1), [story], now), null);
  assert.equal(alerts.urgent(rec(2), [story], now).id, 'a');
});

test('the bold line of an alert is never cut by the lock screen', () => {
  const alerts = require('../backend/news/alerts'), { createWriter } = require('../backend/news/lines');
  const long = 'Army team finds another avalanche-hit village in Gurez, 13 bodies found', five = [{ short: long }, { short: 'Two' }];
  const a = alerts.summary(five, 'evening');
  assert.ok(a.title.length <= 46); assert.ok(a.body.includes(long));
  assert.equal(alerts.summary([{ short: 'Short lead' }, { short: 'Two' }], 'evening').title, 'Short lead');
  assert.ok(alerts.breaking({ id: 'x', short: long, title: long, line: 'More.' }).body.startsWith(long));
  assert.equal(shortFor('Indore police crack down on drunk driving with 267 arrests on New Year Eve'), 'Indore police crack down on drunk driving');
  const charged = 'Former finance minister is charged with murder of a rival politician'; assert.equal(shortFor(charged), charged);
  const s = { id: 's', latest: NOW, items: [{ outlet: 'The Hindu', title: 'Another avalanche-hit village found in the Gurez valley of Kashmir', about: '', url: 'https://a/1', at: NOW }, { outlet: 'B', title: 'Another avalanche-hit village found in Gurez', about: '', url: 'https://b/1', at: NOW - H }] };
  assert.ok(createWriter({ key: '' }).say(s).short.length <= 46);
});

test('each story that breaks is its own alert, the moment papers race to it', () => {
  const { cleanPrefs } = require('../backend/news'), alerts = require('../backend/news/alerts'), m = 60e3;
  const now = Date.parse('2027-01-01T14:00:00+05:30'), rec = { prefs: cleanPrefs({}), breaks: { day: '2027-01-01', n: 12, at: now - m }, told: [] };
  const s = (id, title, topic, ...ago) => ({ id, topic, title, short: title, line: '', outlets: ago.map(String), reports: ago.map(a => now - a * m), first: now });
  const list = [s('a', 'Bridge collapses in Morbi town', 'india', 30, 5), s('b', 'Fire at Rajwada market building', 'indore', 150, 20), s('c', 'Parliament passes water bill', 'india', 200, 10), s('d', 'Earthquake shakes northern Chile', 'world', 300, 250, 240)];
  const got = []; for (let x; (x = alerts.urgent(rec, list, now));) { got.push(x.id); alerts.remember(rec, [x], now); }
  assert.deepEqual(got, ['b', 'a']);           // c: two papers hours apart. d: broke four hours ago.
  assert.equal(alerts.urgent({ ...rec, told: [] }, list, Date.parse('2027-01-01T23:30:00+05:30')), null);
});

test('Hindi is read, kept in Hindi, and found with the English report of the same event', () => {
  const { parse } = require('../backend/news/feeds'), rank = require('../backend/news/rank'), { createWriter } = require('../backend/news/lines');
  const xml = '<rss><item><title>इंदौर-बेडरूम में मिला नाग-नागिन का जोड़ा:टाइल्स के नीचे छिपे थे कोबरा</title><link>https://www.bhaskar.com/local/mp/indore/news/indore-bedroom-tiles-cobra-pair-rescue-140158478.html</link><description>इंदौर के जयभवानी नगर में एक घर के बेडरूम से नाग-नागिन का जोड़ा मिला। गुरुवार को टाइल्स में हलचल होने पर परिवार को शक हुआ।</description><pubDate>Fri, 01 Jan 2027 03:00:00 GMT</pubDate></item></rss>';
  const [hi] = parse(xml, { topic: 'indore', outlet: 'Dainik Bhaskar' }, NOW);
  assert.ok(rank.words(hi.title).includes('बेडरूम'.normalize('NFKD')));
  const en = { topic: 'indore', outlet: 'Free Press Journal', title: 'Cobra pair found under bedroom tiles in Indore', about: '', url: 'https://f/1', at: NOW - 3 * H, pos: 1 };
  const all = rank.stories([{ ...hi, at: NOW - 2 * H }, en], NOW, new Map());
  assert.equal(all.length, 1);
  const w = createWriter({ key: '' }), alone = w.say(rank.stories([hi], NOW, new Map())[0]);
  assert.match(alone.line, /^(इंदौर के जयभवानी नगर|गुरुवार को टाइल्स) .*।$/);
  const both = w.say(all[0]); assert.ok(!both.line || /[\u0900-\u097f]/.test(both.line) === /[\u0900-\u097f]/.test(both.title));
});

test('an alert says what happened, the fact that matters, and how many papers have it', () => {
  const alerts = require('../backend/news/alerts');
  const a = alerts.breaking({ id: 'x', topic: 'world', short: 'Quake kills 30 in Nepal', title: 'Quake kills 30 in Nepal', line: 'Rescuers are still digging.', outlets: ['A', 'B', 'C'], reports: [NOW - 9e5, NOW] });
  assert.deepEqual([a.title, a.body, a.at], ['Quake kills 30 in Nepal', 'Rescuers are still digging.\nWorld, 3 papers', NOW]);
  const b = alerts.breaking({ id: 'y', topic: 'indore', short: 'x'.repeat(60), title: 'x'.repeat(60), line: '', outlets: ['Dainik Bhaskar'] });
  assert.deepEqual([b.title, b.body], ['Breaking: Indore', 'x'.repeat(60) + '\nDainik Bhaskar']);
});

test('stories breaking together ring one at a time, each its own alert', async () => {
  const two = [...fresh('12:50'), ...['A', 'B', 'C'].map(o => it(o, 'Parliament passes telecom bill after long debate', 'The bill was passed by 300 votes to 120 late on Thursday.', { at: at('12:55') }))];
  const r = rig(two, at('13:00'), 0); await r.news.build(); await r.news.ring(); await r.news.ring();
  assert.equal(r.sent.length, 2); assert.equal(new Set(r.sent.map(x => x.tag)).size, 2); assert.ok(r.sent.every(x => /^\/news\/#/.test(x.url)));
});

test('it greets Aditya on top and is signed at the bottom, on every screen', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '../frontend/news/index.html'), 'utf8'), body = page.slice(page.indexOf('<body>'), page.indexOf('<script>'));
  // Outside the three screens, so that none of them can be without it.
  assert.ok(body.indexOf('Hi Aditya') > 0 && body.indexOf('Hi Aditya') < body.indexOf('<main'));
  assert.ok(body.indexOf('<footer>Created by <b>Aditya Patni</b>') > body.lastIndexOf('</main>'));
  const a = require('../backend/news/alerts').summary([{ short: 'x'.repeat(60) }, { short: 'Two' }], 'morning'); assert.equal(a.title, 'Hi Aditya, this morning’s news');
});

test('what somebody follows rings when it is in a headline, whatever its topic, and not for what was there', async () => {
  const express = require('../backend/node_modules/express'), rail = t => it('A', 'Indore metro trial run begins on airport line', 'The first train left the depot on Friday morning.', { at: at(t), url: 'https://a.test/metro' });
  const r = rig([...fresh('06:30'), it('B', 'Air India adds flights', 'More flights will begin in March.', { at: at('12:50') })], at('13:00'));
  const app = express(); app.use(express.json()); r.news.register(app); const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port + '/news/api/';
  const save = follow => fetch(base + 'prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: ID, prefs: { follow, breaking: false } }) });
  try {
    await r.news.build(); await save(['Metro', 'AI', 'flights']); await r.news.ring();
    assert.equal(r.sent.length, 0, 'the flights were on the page already, and AI is not Air');
    r.items = [...r.items, rail('13:05')]; r.now = at('13:10'); await r.news.build(); await r.news.ring(); await r.news.ring();
    assert.equal(r.sent.length, 1); assert.match(r.sent[0].body, /You follow Metro/);
    const q = await (await fetch(base + 'search?q=metro')).json(); assert.equal(q.stories.length, 1); assert.match(q.stories[0].title, /metro/i);
    assert.equal((await fetch(base + 'search?q=a')).status, 400);
    const t = await (await fetch(base + 'today?follow=metro,nothing')).json(); assert.equal(t.following.length, 1); assert.equal(t.following[0].because, 'metro');
    r.items = [...r.items, it('C', 'Second metro line cleared for Bhopal', 'Work begins in June after a long wait.', { at: at('22:30') })]; r.now = at('22:40'); await r.news.build(); await r.news.ring(); assert.equal(r.sent.length, 1, 'not at night');
  } finally { srv.close(); }
});

test('what is followed is kept short and clean, and Hindi is found by its English address', () => {
  const follow = require('../backend/news/follow');
  assert.deepEqual(follow.clean(['Metro', 'metro', ' a,b ', 'x', 7, 'y'.repeat(50), '..']), ['metro', 'a b']);
  assert.equal(follow.clean(Array.from({ length: 30 }, (_, i) => 'word' + i)).length, 10); assert.deepEqual(follow.clean('metro'), []);
  const s = { items: [{ title: 'इंदौर में मेट्रो का ट्रायल', url: 'https://www.bhaskar.com/local/mp/indore/news/indore-metro-trial-run-140158478.html' }] };
  assert.equal(follow.because(s, ['metro']), 'metro'); assert.equal(follow.because(s, ['मेट्रो']), 'मेट्रो'); assert.equal(follow.because(s, ['C++ (']), null);
});

test('coming back shows the big ones that came and went, and not what is on the page', async () => {
  const express = require('../backend/node_modules/express'), many = (title, t, outs) => outs.map(o => it(o, title, 'It was announced on Friday by officials in Delhi.', { at: at(t) }));
  const r = rig([...fresh('12:30'), ...many('Parliament passes telecom bill after debate', '10:00', ['A', 'B', 'C']), ...many('Cyclone warning issued along Odisha coast', '06:00', ['A', 'B', 'C']), ...many('Actor opens new library branch', '11:00', ['D']),
    ...['Supreme Court upholds voter list revision', 'Army chief visits Siachen base camp', 'Farmers block Punjab highway over prices', 'Kerala reports two Nipah infections', 'Railway bridge opens over Chenab river'].flatMap(x => many(x, '12:40', ['A', 'B', 'C', 'D', 'E']))], at('13:00'));
  const app = express(); r.news.register(app); const srv = app.listen(0), get = async q => (await fetch('http://127.0.0.1:' + srv.address().port + '/news/api/today' + q)).json();
  try {
    const d = await get('?since=' + at('08:00')), titles = d.missed.map(s => s.title).join(' | ');
    assert.match(titles, /telecom bill/); assert.doesNotMatch(titles, /Cyclone|library/); assert.ok(d.missed.every(m => !d.stories.some(s => s.id === m.id)));
    assert.deepEqual((await get('')).missed, []); assert.deepEqual((await get('?since=x')).missed, []);
  } finally { srv.close(); }
});

test('a line is never the front half of a sentence', () => {
  const { lineFor } = require('../backend/news/lines'), line = (title, about) => { const i = it('A', title, about); return lineFor({ items: [i], latest: i.at }, title, i); };
  const a = line('Strikes hit the capital overnight', 'Three defence officials said that Israel assessed that the supreme leader, Ayatollah Mojtaba Khamenei, was killed in the first wave of strikes on Saturday morning in Tehran.');
  assert.doesNotMatch(a, /Khamenei\.$|leader\.$/);
  const b = line('Veteran leader resigns from party', 'Clarifying that his decision was not driven by any personal grievance or political ambition, he told reporters in Jammu that he would go on serving the people of the state.');
  assert.doesNotMatch(b, /ambition\.$/);
  assert.equal(line('Veteran leader resigns from party', '"At the age of 96, I have neither the aspiration nor the need for any political role. I resign," he said.'), '');
  assert.match(line('Floods hit Assam', 'More than 4,000 people have moved to relief camps, officials said on Friday evening.'), /relief camps/);
});

test('a story carries the picture its paper sent, and never a badge or a tracker', () => {
  const item = (n, x) => `<item><title>Story number ${n}</title><link>https://a.test/${n}</link><pubDate>Fri, 01 Jan 2027 05:00:00 GMT</pubDate>${x}</item>`, feed = { topic: 'india', outlet: 'A' };
  const imgs = x => parse('<rss>' + x + '</rss>', feed, NOW).map(i => i.img);
  assert.deepEqual(imgs(item(1, '<media:content height="9" url="https://i.test/a.jpg?w=1&amp;h=2"/>') + item(2, '<media:thumbnail url="https://ichef.bbci.co.uk/ace/standard/240/x/y.jpg"/>') + item(3, '<enclosure url="http://i.test/b.jpg"/>') + item(4, '<media:content url="https://i.test/b.gif"/>') + item(5, '')),
    ['https://i.test/a.jpg?w=1&h=2', 'https://ichef.bbci.co.uk/ace/standard/800/x/y.jpg', '', '', '']);
  assert.deepEqual(imgs([1, 2, 3].map(n => item(n, '<enclosure url="https://i.test/logo.jpg"/>')).join('')), ['', '', '']);
});

test('the headline is not behind the count, and a news wrap belongs to no story', () => {
  const { titleFor } = require('../backend/news/lines'), { isNews } = require('../backend/news/rank');
  const a = [it('BBC', 'Kashmir avalanches kill at least 72 people', 'Rescue teams are still digging in the snow.', { at: NOW - 3 * H }), it('Sky', 'Avalanches kill at least 72 in remote part of Kashmir', 'Rescue teams are still digging.', { at: NOW - 2 * H }), it('T', 'Kashmir avalanche: Fresh snowfall triggers alert as death toll mounts to 84 - key points', 'More snow is forecast.')];
  assert.match(titleFor({ items: a, latest: NOW - H }), /84$/);
  a[1].about = 'At least 72 people have died after a series of avalanches in the valley, officials have said.';
  const said = createWriter({ key: '' }).say({ id: 'x', items: a, latest: NOW - H }); assert.doesNotMatch(said.line + said.more, /72/);
  assert.equal(isNews(it('T', "Evening news wrap: Iran's Natanz nuclear facility targeted in fresh strikes; 84 killed in Kashmir avalanches & more")), false);
});

test('Bhaskar headlines with nothing under them still have places in the Indore list', async () => {
  const t = i => new Date(NOW - i * 60e3).toUTCString(), item = (title, about, i) => `<item><title>${title}</title><link>https://n.test/indore/${title.replace(/\s/g, '-')}</link><description>${about}</description><pubDate>${t(i)}</pubDate></item>`;
  const en = ['Airport opens second runway', 'Court jails builder for fraud', 'Schools shut after gas leak', 'Mayor unveils sewage project', 'Traders strike against tax', 'Hospital adds cancer wing', 'Bus crash injures eleven'].map((x, i) => item(x, ['Flights to Dubai begin in the spring season.', 'The judge called it a betrayal of buyers.', 'Parents collected children before noon today.', 'Pipes will reach ninety colonies by June.', 'Shutters stayed down across Sarafa market.', 'It has forty beds and two scanners.', 'The driver lost control near Khandwa bypass.'][i], i + 1)).join('');
  const hi = ['इंदौर में सड़क हादसे में युवक की मौत', 'इंदौर टिंबर मार्केट में दुकान में लगी आग'].map((x, i) => item(x, '', 60 + i)).join('');
  const rest = ['Parliament passes telecom reform', 'Cyclone nears Odisha coast', 'Kenya elects female president', 'Volcano erupts beside Reykjavik'].map((x, i) => item(x, ['Voting ended 300 to 120 late on Thursday.', 'Fishermen were told to return to harbour.', 'Her rival conceded before the final tally.', 'Lava cut the road to the airport terminal.'][i], i + 1));
  const news = createNewsService({ store: {}, send() {}, clock: () => NOW, writer: createWriter({ key: '' }), feeds: [{ topic: 'indore', outlet: 'Free Press Journal', url: 'https://f.test/en' }, { topic: 'indore', outlet: 'Dainik Bhaskar', url: 'https://f.test/hi' }, { topic: 'india', outlet: 'P', url: 'https://f.test/in' }, { topic: 'world', outlet: 'Q', url: 'https://f.test/wo' }],
    fetcher: async u => new Response('<rss>' + (/en$/.test(u) ? en : /hi$/.test(u) ? hi : /in$/.test(u) ? rest.slice(0, 2).join('') : /wo$/.test(u) ? rest.slice(2).join('') : '') + '</rss>') });
  await news.build(); const d = news.today(['indore', 'india', 'world']), got = d.topics[0].stories;
  assert.equal(got.filter(s => /[\u0900-\u097f]/.test(s.title)).length, 2); assert.ok(got.length > 5);
  const ids = [...d.stories, ...got].map(s => s.id); assert.equal(new Set(ids).size, ids.length);
});
