'use strict';
/**
 * News: the five biggest stories, and the alerts that carry them.
 *
 *   const news = createNewsService({ store, persist, send });
 *   news.register(app); news.start();
 *
 * It keeps its sign-ups in store.briefSubs and touches nothing else. Not
 * newsSubs: that was Indore Daily's, and the off-box store wipes it on sight.
 */
const { TOPICS, FEEDS, fetchAll, aboutPage, QUICK } = require('./feeds');
const rank = require('./rank');
const { createWriter, sentences } = require('./lines');
const alerts = require('./alerts');
const follow = require('./follow');

const EVERY = 9 * 60e3, PER_TOPIC = 8, MAX_SUBS = 50;
const ALL = Object.keys(TOPICS);
/* Bhaskar's Hindi stories, and how many of them the Indore list makes room for. */
const BHASKAR = 5, ofBhaskar = s => rank.HINDI.test(s.title || s.items[0].title) && s.outlets.some(o => /bhaskar|भास्कर/i.test(o));
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

function cleanPrefs(given) {
  const p = given && typeof given === 'object' ? given : {};
  const hour = (v, d) => (v === null ? null : Number.isInteger(v) && v >= 5 && v <= 21 ? v : d);
  const topics = Array.isArray(p.topics) ? ALL.filter(t => p.topics.includes(t)) : ALL;
  return { topics: topics.length ? topics : ALL, morning: hour(p.morning, 8), evening: hour(p.evening, 19), breaking: p.breaking !== false, most: [1, 2, 3].includes(p.most) ? p.most : 0, follow: follow.clean(p.follow), tz: typeof p.tz === 'string' && p.tz.length < 60 ? p.tz : 'Asia/Kolkata' };
}

/** When each paper first had it, soonest first. Bhaskar in two languages is one paper. */
function reportTimes(items) {
  const t = new Map();
  for (const i of items) { const k = /bhaskar/i.test(i.outlet) ? 'bhaskar' : i.outlet; t.set(k, Math.min(t.get(k) ?? Infinity, i.at)); }
  return [...t.values()].sort((a, b) => a - b);
}

/** The picture from the report most like the headline, then the newest. */
function pictureOf(s, title) {
  const it = s.items.filter(i => i.img).map(i => [i, rank.overlap(i.title, title)]).sort((a, b) => b[1] - a[1] || b[0].at - a[0].at).map(x => x[0])[0];
  return it ? { url: it.img, by: it.outlet } : null;
}

function goodSubscription(s) {
  try { const u = new URL(s.endpoint); return u.protocol === 'https:' && PUSH_HOSTS.test(u.hostname) && !!(s.keys && s.keys.p256dh && s.keys.auth); } catch { return false; }
}

function createNewsService({ store, persist = () => {}, send, feeds = FEEDS, writer = createWriter(), fetcher = fetch, clock = Date.now }) {
  store.briefSubs = store.briefSubs || {};
  const last = new Map(), abouts = new Map();
  let list = [], every = [], at = 0, failed = [], lastError = null, building = null, was = new Map();

  async function enrich(stories) {
    const need = stories.filter(s => !writer.say(s).line).slice(0, 24);
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let s; (s = need.shift());) {
        for (const it of s.items.slice(-2)) {
          if (!abouts.has(it.url)) { const a = await aboutPage(it.url, { fetcher }); if (a !== null) abouts.set(it.url, a); }
          if (abouts.get(it.url)) it.about = abouts.get(it.url);
          if (writer.say(s).line) break;
        }
      }
    }));
    while (abouts.size > 600) abouts.delete(abouts.keys().next().value);
  }

  /** All the feeds, or only the quick ones with what the others last said. */
  async function make(quick) {
    const now = clock(), got = await fetchAll(quick || feeds, last, { fetcher, now });
    if (quick) got.items = feeds.flatMap(f => last.get(f.url) || []); else failed = got.failed;
    for (const it of got.items) if (!it.about && abouts.get(it.url)) it.about = abouts.get(it.url);
    writer.learn(got.items);
    const all = rank.stories(got.items, now, was);
    if (!all.length) throw new Error('no stories: ' + (failed[0] ? failed[0].error : 'feeds empty'));
    const keep = ALL.flatMap(t => { const mine = all.filter(s => s.topic === t); return [...mine.slice(0, PER_TOPIC), ...(t === 'indore' ? mine.slice(PER_TOPIC).filter(ofBhaskar).slice(0, BHASKAR) : [])]; });
    await enrich(keep);
    const five = rank.pick([...keep].sort((a, b) => b.score - a.score), ALL);
    // The free allowance is small, so a quick look uses the papers' own words.
    if (!quick) await writer.write([...five, ...keep.filter(s => !five.includes(s)).sort((a, b) => b.score - a.score)]);
    was = new Map(all.flatMap(s => s.items.map(i => [i.url, s.id])));
    every = all;
    list = keep.map(dress).sort((a, b) => b.score - a.score);
    at = now; lastError = null;
  }
  /** A story in the words it is shown in. */
  function dress(s) {
      const w = writer.say(s), names = new Map();
      for (const it of [...s.items].reverse()) if (!names.has(it.outlet)) names.set(it.outlet, it.url);
      return { id: s.id, topic: s.topic, ...w, outlets: s.outlets, img: pictureOf(s, w.title), reports: reportTimes(s.items), past: writer.past ? writer.past(s, w.title) : [], points: sentences(w.more || '').filter(x => x.length > 20).slice(0, 4), first: s.first, latest: s.latest,
        // A story nobody can say a line about is not one of the day's five.
        score: w.line ? s.score : s.score * 0.4, rank: s.score, links: [...names].slice(0, 6).map(([name, url]) => ({ name, url })) };
  }
  const build = quick => building || (building = make(Array.isArray(quick) ? quick : null).catch(e => { lastError = e.message; console.error('[news]', e.message); }).finally(() => { building = null; }));

  const shown = s => ({ id: s.id, topic: s.topic, title: s.title, line: s.line, img: s.img, more: s.more, points: s.points, past: s.past, papers: s.outlets.length, at: s.latest, links: s.links });
  // A story somebody was alerted to can still be opened after it leaves the page.
  const rung = new Map();
  const keepRung = s => { rung.set(s.id, shown(s)); while (rung.size > 60) rung.delete(rung.keys().next().value); };
  const find = id => { const s = list.find(x => x.id === id); return s ? shown(s) : rung.get(id) || null; };
  const ready = s => list.find(x => x.id === s.id) || dress(s);
  /** What they follow, newest first, each with the word it is here for. */
  const followed = words => every.map(s => [s, follow.because(s, words)]).filter(x => x[1]).sort((a, b) => b[0].latest - a[0].latest).slice(0, 8).map(([s, because]) => ({ ...shown(ready(s)), because }));
  /** The big ones since they last looked that have already made way for newer ones. */
  function missed(since, topics) {
    if (!(since > 0)) return [];
    const five = new Set(rank.pick(list, topics).map(s => s.id));
    return every.filter(s => topics.includes(s.topic) && !five.has(s.id) && s.first > since && s.outlets.length >= (s.topic === 'indore' ? 2 : 3))
      .sort((a, b) => b.outlets.length - a.outlets.length || b.latest - a.latest).slice(0, 5).map(s => shown(ready(s)));
  }
  function followedNews(rec, now) {
    if (!rec.prefs.follow || !rec.prefs.follow.length || alerts.quiet(rec, now)) return null;
    for (const s of every) {
      const because = follow.isFresh(s, now) && follow.because(s, rec.prefs.follow); if (!because) continue;
      const d = ready(s); if (!alerts.told(rec, d)) return { ...d, because };
    }
    return null;
  }
  function today(topics) {
    const five = rank.pick(list, topics), ids = new Set(five.map(s => s.id));
    const listed = t => {
      const mine = list.filter(s => s.topic === t && !ids.has(s.id)), top = mine.slice(0, 5);
      if (t !== 'indore') return top;
      // Bhaskar often comes as a headline with nothing under it, which would
      // put it last. In Indore it has places of its own, in among the others.
      const have = top.filter(ofBhaskar).length, more = mine.slice(5).filter(ofBhaskar).sort((a, b) => b.rank - a.rank).slice(0, Math.max(0, BHASKAR - have));
      return more.length ? [...top, ...more].sort((a, b) => b.rank - a.rank) : top;
    };
    return { at, stories: five.map(shown), topics: topics.map(t => ({ id: t, name: TOPICS[t], stories: listed(t).map(shown) })) };
  }

  async function push(userId, payload, opts) {
    const rec = store.briefSubs[userId];
    try { await send(rec.subscription, JSON.stringify(payload), opts); return true; }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { delete store.briefSubs[userId]; persist(); }
      else console.error('[news] push failed', e.statusCode || e.message);
      return false;
    }
  }

  /** What this phone has not been told yet counts for more in the evening. */
  const fiveFor = rec => rank.pick(list.map(s => (alerts.told(rec, s) ? { ...s, score: s.score * 0.5 } : s)).sort((a, b) => b.score - a.score), rec.prefs.topics);

  let ringing = false;
  async function ring() {
    const now = clock();
    if (ringing || !list.length || now - at > 2 * rank.HOUR) return;    // old news is not worth a buzz
    ringing = true;
    try {
      for (const [id, rec] of Object.entries(store.briefSubs)) {
        const d = alerts.due(rec, now);
        if (d) {
          const five = fiveFor(rec);
          if (five.length && await push(id, alerts.summary(five, d.kind), { TTL: 3 * 3600, urgency: 'normal' })) {
            rec.sentOn = { ...rec.sentOn, [d.kind]: d.day }; alerts.remember(rec, five, now); persist();
          }
          continue;
        }
        // Each has its own alert. A few a minute, so one does not bury another.
        for (let k = 0, s; k < 3 && (s = followedNews(rec, now) || alerts.urgent(rec, list, now)); k++) {
          if (!await push(id, alerts.breaking(s), { TTL: 3600, urgency: 'high' })) break;
          const day = alerts.clock(rec.prefs.tz, now).day, b = rec.breaks || {};
          // What they asked for does not use up the day's breaking news.
          if (!s.because) rec.breaks = { day, n: (b.day === day ? b.n : 0) + 1, at: now }; alerts.remember(rec, [s], now); keepRung(s); persist();
        }
      }
    } finally { ringing = false; }
  }

  function register(app) {
    const known = (req, res) => { const id = String((req.body || {}).userId || ''), rec = Object.hasOwn(store.briefSubs, id) ? store.briefSubs[id] : null; if (!rec) res.status(404).json({ error: 'not subscribed' }); return rec && { id, rec }; };
    app.get('/news/api/today', async (req, res) => {
      if (!list.length) await build();
      if (!list.length) return res.status(503).json({ error: 'The papers could not be reached.' });
      if (clock() - at > 2 * EVERY) build();
      const asked = String(req.query.topics || '').split(',').filter(t => ALL.includes(t));
      res.set('Cache-Control', 'no-cache').json({ ...today(asked.length ? asked : ALL), missed: missed(Number(req.query.since), asked.length ? asked : ALL), following: followed(follow.clean(String(req.query.follow || '').split(','))), ...(req.query.id ? { asked: find(String(req.query.id)) } : {}) });
    });
    app.get('/news/api/search', async (req, res) => {
      const [q] = follow.clean([String(req.query.q || '').slice(0, 40)]);
      if (!q) return res.status(400).json({ error: 'Two letters or more.' });
      if (!every.length) await build();
      if (!every.length) return res.status(503).json({ error: 'The papers could not be reached.' });
      res.set('Cache-Control', 'no-cache').json({ stories: follow.search(every, q).slice(0, 15).map(s => shown(ready(s))) });
    });
    app.get('/news/api/status', (_req, res) => res.json({ at: at && new Date(at).toISOString(), stories: list.length, failed, lastError, ai: writer.status(), phones: Object.keys(store.briefSubs).length }));
    app.post('/news/api/subscribe', (req, res) => {
      const { userId, subscription, prefs } = req.body || {};
      if (!/^[\w-]{16,64}$/.test(String(userId || '')) || !goodSubscription(subscription)) return res.status(400).json({ error: 'not a phone this can reach' });
      const had = Object.hasOwn(store.briefSubs, userId) ? store.briefSubs[userId] : null;
      if (!had && Object.keys(store.briefSubs).length >= MAX_SUBS) return res.status(403).json({ error: 'full' });
      store.briefSubs[userId] = { ...had, subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }, prefs: cleanPrefs(prefs || (had && had.prefs)) };
      persist(); res.json({ ok: true });
    });
    app.post('/news/api/prefs', (req, res) => { const k = known(req, res); if (k) {
      const had = k.rec.prefs.follow || []; k.rec.prefs = cleanPrefs(req.body.prefs);
      // They were looking at what there is already when they followed it.
      const added = k.rec.prefs.follow.filter(w => !had.includes(w));
      if (added.length) alerts.remember(k.rec, every.filter(s => follow.isFresh(s, clock()) && follow.because(s, added)).slice(0, 15).map(ready), clock());
      persist(); res.json({ ok: true }); } });
    app.post('/news/api/unsubscribe', (req, res) => { const k = known(req, res); if (k) { delete store.briefSubs[k.id]; persist(); res.json({ ok: true }); } });
    app.post('/news/api/try', async (req, res) => {
      const k = known(req, res); if (!k) return;
      if (clock() - (k.rec.tried || 0) < 10e3) return res.status(429).json({ error: 'Wait a few seconds.' });
      k.rec.tried = clock();
      if (!list.length) await build();
      const five = list.length ? rank.pick(list, k.rec.prefs.topics) : [];
      if (!five.length || !await push(k.id, alerts.summary(five, 'try'), { TTL: 600, urgency: 'high' })) return res.status(502).json({ error: 'It could not be sent.' });
      res.json({ ok: true });
    });
  }

  let timers = [];
  return { register, build, ring, today, stop: () => timers.forEach(clearInterval),
    start() { let n = 0; build(); timers = [setInterval(() => build(++n % 3 ? QUICK : null), EVERY / 3), setInterval(() => ring().catch(e => console.error('[news]', e.message)), 60e3)]; timers.forEach(t => t.unref()); } };
}

module.exports = { createNewsService, cleanPrefs, goodSubscription };
