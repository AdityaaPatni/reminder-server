'use strict';
/**
 * Indore Daily — an English newspaper for one city, rebuilt every day from
 * public feeds and read page by page.
 *
 * WHAT THIS IS NOT
 * ----------------
 * It is not Dainik Bhaskar's e-paper. The e-paper reader (the scanned pages of
 * the printed Indore edition) sits behind a mobile-number login and an AWS WAF
 * challenge: https://www.bhaskar.com/epaper/detail-page/indore/129/<date>
 * answers with "मोबाइल से लॉगिन करें" and no page images. Only the front-page
 * thumbnail of each Indore edition is public. Scanned pages are therefore not
 * available to this server, and nothing here pretends otherwise.
 *
 * WHAT IT IS
 * ----------
 * Each day's stories, from feeds the publishers offer openly, laid out as a
 * numbered edition: page 1 is the front page, then Indore, Madhya Pradesh,
 * Nation, World, Business, Sport and the rest. Every page is rebuilt through
 * the day as its sources publish, and each day's edition is kept so yesterday
 * and the days before it can still be turned to.
 *
 * SOURCES, all public, no API key, each story credited and linked back:
 *   - Bhaskar English (bhaskarenglish.in), Dainik Bhaskar's own English
 *     edition: 19 section feeds carrying the full article text and a picture.
 *     Its Madhya Pradesh feed is where Bhaskar's Indore reporting arrives.
 *   - Google News, the English "Indore" query, for what every other paper in
 *     the city published today — Free Press Journal, Times of India, Hindustan
 *     Times. Headline, publisher and time only; these open at the publisher.
 *   - Free Press Journal's own feed, filtered to its Indore stories.
 */

const webpush = require('web-push');
const { inQuietHours } = require('./sports');

// Overridable only so the service can be pointed at a local fixture while
// developing; in production these are always the publishers' own origins.
const BE_BASE = (process.env.NEWS_BE_BASE || 'https://www.bhaskarenglish.in').replace(/\/+$/, '');
const GN_BASE = (process.env.NEWS_GN_BASE || 'https://news.google.com').replace(/\/+$/, '');
const FPJ_URL = process.env.NEWS_FPJ_URL || 'https://www.freepressjournal.in/stories.rss?section=indore';

// The Times of India, asked for by name. Dainik Bhaskar was asked for too,
// and is already here: bhaskarenglish.in is the paper's own English edition,
// which is the one this app reads. Bhaskar's Hindi site carries perhaps three
// times as much, Indore's own reporting included, but this app is in English
// and a Hindi headline in it is no use to its reader.
//
// Neither is the e-paper. The scanned printed pages are a paid product and
// stay where the subscription is; see epaper.js.
//
// The Times of India's Indore feed is NOT on its published index at /rss.cms
// -- that page lists fifty-odd feeds for thirty cities and omits this one --
// but the feed is there and public, and answers with the city desk's copy.
const TOI_BASE = (process.env.NEWS_TOI_BASE || 'https://timesofindia.indiatimes.com').replace(/\/+$/, '');

const BE = id => `${BE_BASE}/rss-v1--category-${id}.xml`;
const TOI = id => `${TOI_BASE}/rssfeeds/${id}.cms`;

const TOI_NAME = 'Times of India';

/**
 * The Bhaskar English sections, with the id each feed is published under.
 * `cities` marks a feed whose stories are filed by city, so Indore's can be
 * lifted out of it.
 */
const SOURCES = [
  { key: 'nation',        id: '16329', label: 'Nation' },
  { key: 'world',         id: '16330', label: 'World' },
  { key: 'business',      id: '16332', label: 'Business' },
  { key: 'originals',     id: '16333', label: 'Originals' },
  { key: 'entertainment', id: '16334', label: 'Entertainment' },
  { key: 'lifestyle',     id: '16335', label: 'Lifestyle' },
  { key: 'tech',          id: '16336', label: 'Tech & Science' },
  { key: 'career',        id: '16338', label: 'Career' },
  { key: 'cricket',       id: '16339', label: 'Sport' },
  { key: 'mp',            id: '16344', label: 'Madhya Pradesh', cities: true },
  { key: 'delhi',         id: '16350', label: 'New Delhi' },
  { key: 'maharashtra',   id: '16355', label: 'Maharashtra' },

  /* The Times of India. Its headlines are written whole, with the summary in
     the description, so there is no colon to split on. */
  { key: 'toi-indore',  url: TOI('9644624'),     label: 'Indore',        publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-india',   url: TOI('-2128936835'), label: 'Nation',        publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-world',   url: TOI('296589292'),   label: 'World',         publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-biz',     url: TOI('1898055'),     label: 'Business',      publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-sport',   url: TOI('4719148'),     label: 'Sport',         publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-cricket', url: TOI('54829575'),    label: 'Cricket',       publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-tech',    url: TOI('66949542'),    label: 'Tech',          publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-sci',     url: TOI('-2128672765'), label: 'Science',       publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-ent',     url: TOI('1081479906'),  label: 'Entertainment', publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-life',    url: TOI('2886704'),     label: 'Life',          publisher: TOI_NAME, deckSplit: false },
  { key: 'toi-edu',     url: TOI('913168846'),   label: 'Education',     publisher: TOI_NAME, deckSplit: false },
];
const SOURCE_BY_KEY = new Map(SOURCES.map(s => [s.key, s]));

const GOOGLE_INDORE = `${GN_BASE}/rss/search?q=Indore+when:1d&hl=en-IN&gl=IN&ceid=IN:en`;

/**
 * The Google query returns everything with the word Indore in it, which on any
 * day includes gold-rate tables, recruitment boards, tribunal digests and
 * sites that republish other people's copy. A city paper would not print them,
 * so the wire page carries only recognised mastheads, and never a second-hand
 * copy of a story this paper already has in full from Bhaskar.
 */
const WIRE_PUBLISHERS = [
  'free press journal', 'the times of india', 'times of india', 'hindustan times',
  'the indian express', 'indian express', 'ndtv', 'news18', 'the hitavada',
  'the hindu', 'deccan herald', 'the new indian express', 'india today',
  'business standard', 'mint', 'economic times', 'the print', 'the wire',
  'scroll.in', 'patrika', 'nai dunia', 'naidunia', 'abp', 'zee news', 'aaj tak',
  'bbc', 'reuters', 'press trust of india', 'pti', 'ani',
];
const WIRE_JUNK = /\b(gold|silver) rate\b|\brecruitment\b|\bvacanc|\badmit card\b|\bresult 20\d\d\b|\bhoroscope\b|\bitat\b|\bnclt\b|\bweekly alerts\b/i;
const wirePublisherOk = p => {
  const n = String(p || '').toLowerCase();
  // Bhaskar's own stories arrive in full from its feed; a wire copy is noise.
  if (n.includes('bhaskar')) return false;
  return WIRE_PUBLISHERS.some(w => n.includes(w));
};

/**
 * The pages of the paper, in order. `from` names the source keys a page draws
 * on; `filter` narrows them. A page with nothing in it on a given day is left
 * out of that day's edition and the rest renumber, the way a thin Tuesday
 * paper simply has fewer pages.
 */
const PAGES = [
  { slug: 'front',         title: 'Front Page',     kicker: 'Indore Daily' },
  { slug: 'indore',        title: 'Indore',         kicker: 'The City',        from: ['mp', 'google', 'fpj', 'toi-indore'], filter: 'indore' },
  { slug: 'mp',            title: 'Madhya Pradesh', kicker: 'The State',       from: ['mp'] },
  { slug: 'nation',        title: 'Nation',         kicker: 'India',           from: ['nation', 'toi-india'] },
  { slug: 'world',         title: 'World',          kicker: 'International',   from: ['world', 'toi-world'] },
  { slug: 'business',      title: 'Business',       kicker: 'Money & Markets', from: ['business', 'toi-biz'] },
  { slug: 'sport',         title: 'Sport',          kicker: 'Cricket & More',  from: ['cricket', 'toi-sport', 'toi-cricket'] },
  { slug: 'entertainment', title: 'Entertainment',  kicker: 'Screen & Stage',  from: ['entertainment', 'toi-ent'] },
  { slug: 'tech',          title: 'Tech & Science', kicker: 'Innovation',      from: ['tech', 'toi-tech', 'toi-sci'] },
  { slug: 'life',          title: 'Life & Careers', kicker: 'Living',          from: ['lifestyle', 'career', 'originals', 'toi-life', 'toi-edu'] },
];

const DEFAULT_PREFS = {
  alertPages: ['indore'],       // which pages may interrupt; [] = none
  keywords: [],
  maxPerHour: 6,
  digestMinutes: 0,
  quiet: { on: false, from: 23, to: 7 },
  theme: 'auto',
  textSize: 1,
  enabled: true,
};

function migratePrefs(p = {}) {
  const out = { ...DEFAULT_PREFS, ...p };
  const slugs = new Set(PAGES.map(x => x.slug));
  out.alertPages = (Array.isArray(p.alertPages) ? p.alertPages : DEFAULT_PREFS.alertPages)
    .map(String).filter(s => slugs.has(s));
  out.keywords = (Array.isArray(p.keywords) ? p.keywords : [])
    .map(k => String(k).trim()).filter(Boolean).slice(0, 25);
  out.maxPerHour = Math.min(60, Math.max(0, Math.round(Number(out.maxPerHour)) || 0));
  out.digestMinutes = Math.min(360, Math.max(0, Math.round(Number(out.digestMinutes)) || 0));
  out.quiet = {
    on: !!(p.quiet || {}).on,
    from: Math.min(23, Math.max(0, Math.round(Number((p.quiet || {}).from)) || 0)),
    to: Math.min(23, Math.max(0, Math.round(Number((p.quiet || {}).to)) || 0)),
  };
  return out;
}

/* ------------------------------------------------------------- dates ---- */

// The paper's day is Indore's day, whatever the server thinks the time is.
const IST_OFFSET_MIN = 330;
const istDate = (ts = Date.now()) => new Date(ts + IST_OFFSET_MIN * 60000);
function dayOf(ts = Date.now()) {
  const d = istDate(ts);
  return d.toISOString().slice(0, 10);
}
const today = () => dayOf();
function prettyDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
}

/* -------------------------------------------------------------- feeds --- */

async function fetchText(url, timeoutMs = 15000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: {
        'User-Agent': 'indore-daily/1.0 (personal RSS reader)',
        Accept: 'application/rss+xml, application/xml, text/xml, */*',
        'Accept-Language': 'en-IN,en;q=0.9',
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally { clearTimeout(timer); }
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–',
  mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘',
  ldquo: '“', rdquo: '”',
};
const decode = s => String(s == null ? '' : s)
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
  .replace(/\s+/g, ' ')
  .trim();

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
};

/**
 * Bhaskar writes a headline and its deck as one string, split by a colon:
 *   "Mosque president films student's video:She was found with a Hindu man"
 * The half in front is the headline; the half behind is the deck that a paper
 * would set underneath it in smaller type. Split only on a colon that is not
 * inside a clock time or a ratio.
 */
function splitHeadline(title, split = true) {
  if (!split) return { headline: title, deck: '' };
  const digit = c => c >= '0' && c <= '9';
  for (let i = 1; i < title.length - 1 && i <= 130; i++) {
    if (title[i] !== ':') continue;
    // A colon between two digits is a clock time or a score, not a split.
    if (digit(title[i - 1]) && digit(title[i + 1])) continue;
    const headline = title.slice(0, i).trim();
    const deck = title.slice(i + 1).trim();
    if (headline && deck) return { headline, deck };
    break;
  }
  return { headline: title, deck: '' };
}

/** "...-139993625.html" — the publisher's own id, stable and short. */
function idFromLink(link) {
  const m = String(link).match(/-(\d{6,})\.html/);
  if (m) return m[1];
  let h = 0;
  for (const ch of String(link)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 'u' + h.toString(36);
}

const CITIES = ['indore', 'bhopal', 'gwalior', 'jabalpur', 'ujjain', 'ratlam', 'dewas', 'mhow', 'sagar', 'rewa'];
const cityOf = link => CITIES.find(c => new RegExp('/' + c + '/').test(String(link).toLowerCase())) || null;
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;

function parseItems(xml, src) {
  const out = [];
  const start = xml.indexOf('<item>');
  if (start < 0) return out;
  for (const m of xml.slice(start).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const title = tag(it, 'title');
    const link = (tag(it, 'link') || (it.match(/<atom:link[^>]*href="([^"]+)"/i) || [])[1] || '').trim();
    if (!title || !link) continue;
    const pub = tag(it, 'pubDate');
    const at = pub ? Date.parse(pub) : NaN;
    const media = it.match(/<(?:media:content|media:thumbnail|enclosure)[^>]*url="([^"]+)"/i);
    const { headline, deck } = splitHeadline(title, src.deckSplit !== false);
    const city = cityOf(link);
    out.push({
      id: idFromLink(link),
      source: src.key,
      sourceLabel: src.label,
      publisher: src.publisher || 'Bhaskar English',
      headline,
      deck,
      title,
      body: tag(it, 'description'),
      image: media ? media[1] : null,
      link,
      city,
      cityLabel: city ? cap(city) : null,
      at: Number.isFinite(at) ? at : Date.now(),
      brief: false,
    });
  }
  return out;
}

/**
 * Google News wraps every story: the title ends in " - Publisher", the link is
 * a redirect, and there is no body or picture. These are listed as briefs that
 * open at the publisher, never dressed up as full articles.
 */
function parseGoogle(xml) {
  const out = [];
  const start = xml.indexOf('<item>');
  if (start < 0) return out;
  for (const m of xml.slice(start).matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const raw = tag(it, 'title');
    const link = tag(it, 'link');
    if (!raw || !link) continue;
    const publisher = tag(it, 'source') || (raw.match(/\s-\s([^-]+)$/) || [])[1] || 'Google News';
    const headline = raw.replace(new RegExp('\\s-\\s' + publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'), '').trim();
    const pub = tag(it, 'pubDate');
    const at = pub ? Date.parse(pub) : NaN;
    out.push({
      id: 'g' + idFromLink(link),
      source: 'google',
      sourceLabel: 'Around Indore',
      publisher,
      headline,
      deck: '',
      title: headline,
      body: '',
      image: null,
      link,
      city: 'indore',
      cityLabel: 'Indore',
      at: Number.isFinite(at) ? at : Date.now(),
      brief: true,
    });
  }
  return out;
}

/* -------------------------------------------------------------- cache --- */

const CACHE_MS = 4 * 60 * 1000;
const cache = new Map();          // source key -> { at, items, error }

/**
 * The same stories, no longer attached to the feed they were cut from.
 *
 * V8 does not copy a piece cut out of a long string, it points into it. So one
 * headline filed in the archive kept its whole feed in memory for as long as
 * the archive kept the headline: under a megabyte of stories held tens of
 * megabytes a day, and days after a deploy the server ran out and died with
 * status 134. Writing them out and reading them back gives them their own text.
 */
const detach = items => JSON.parse(JSON.stringify(items));

async function sourceItems(key, maxAgeMs = CACHE_MS) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs && hit.items.length) return hit.items;
  try {
    let items;
    if (key === 'google') {
      items = parseGoogle(await fetchText(GOOGLE_INDORE))
        .filter(i => wirePublisherOk(i.publisher) && !WIRE_JUNK.test(i.headline));
    } else if (key === 'fpj') {
      const all = parseItems(await fetchText(FPJ_URL), { key: 'fpj', label: 'Indore', publisher: 'Free Press Journal', deckSplit: false });
      // That feed is the whole paper; only its Indore stories belong here.
      items = all.filter(i => /\/indore\//i.test(i.link)).map(i => ({ ...i, city: 'indore', cityLabel: 'Indore' }));
    } else {
      const src = SOURCE_BY_KEY.get(key);
      if (!src) return [];
      items = parseItems(await fetchText(src.url || BE(src.id)), src);
    }
    items = detach(items);
    cache.set(key, { at: Date.now(), items, error: null });
    return items;
  } catch (e) {
    // A source that will not load must not empty a page: serve the last copy,
    // however old, and only give up when there has never been one.
    cache.set(key, { at: Date.now(), items: hit ? hit.items : [], error: e.message });
    console.error('[news]', key, hit ? 'failed, serving cache:' : 'failed:', e.message);
    return hit ? hit.items : [];
  }
}

const ALL_KEYS = [...SOURCES.map(s => s.key), 'google', 'fpj'];

async function refreshAll(maxAgeMs = CACHE_MS) {
  const pairs = await Promise.all(ALL_KEYS.map(async k => [k, await sourceItems(k, maxAgeMs)]));
  return new Map(pairs);
}

/* ------------------------------------------------------------ edition --- */

const isIndore = i => i.city === 'indore' ||
  /\bindore\b/i.test(i.title + ' ' + i.link);

/**
 * Strip a story down to something two papers' wordings can be compared on: the
 * long words, sorted, so "Moped rider kicks female cop" and "Woman cop kicked
 * by moped rider" land on the same key.
 */
const STOP = new Set(['after', 'before', 'about', 'their', 'there', 'where', 'which', 'while', 'with', 'from', 'that', 'this', 'into', 'over', 'says', 'said', 'will', 'news', 'video', 'watch', 'indore']);
const fingerprint = (...parts) => [...new Set(parts.join(' ').toLowerCase()
  .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/)
  .filter(w => w.length > 3 && !STOP.has(w)))].sort().join(' ');
/** Two keys count as the same story when most of their words agree. */
function sameStory(a, b) {
  if (!a || !b) return false;
  const A = new Set(a.split(' ')), B = new Set(b.split(' '));
  if (!A.size || !B.size) return false;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  // Three strong words in common, or a third of the shorter headline.
  return shared >= 3 || shared >= Math.ceil(Math.min(A.size, B.size) * 0.34);
}

function buildPages(byKey, day) {
  const dayItems = [];
  for (const [key, items] of byKey) {
    for (const i of items) if (dayOf(i.at) === day) dayItems.push(i);
  }

  const used = new Set();
  const seenPrint = new Set();
  const pages = [];

  // Full articles are claimed before briefs, so a wire brief about a story
  // this paper already carries in full does not appear twice.
  for (const i of dayItems.filter(x => !x.brief)) seenPrint.add(fingerprint(i.title));

  for (const def of PAGES) {
    if (def.slug === 'front') { pages.push({ ...def, items: [] }); continue; }
    const pool = dayItems.filter(i => def.from.includes(i.source));
    const picked = [];
    for (const i of pool.sort((a, b) => b.at - a.at)) {
      if (used.has(i.id)) continue;
      if (def.filter === 'indore' && !isIndore(i)) continue;
      if (i.brief) {
        const key = fingerprint(i.title);
        // One brief per story. The papers that also ran it are counted on it,
        // the way a news app says "and 6 more covering this".
        const twin = picked.find(p => p.brief && sameStory(p._key, key));
        if (twin) { twin.also = (twin.also || 0) + 1; used.add(i.id); continue; }
        if ([...seenPrint].some(k => sameStory(k, key))) { used.add(i.id); continue; }
        seenPrint.add(key);
        used.add(i.id);
        picked.push({ ...i, _key: key, also: 0 });
        continue;
      }
      used.add(i.id);
      picked.push(i);
    }
    // A section page keeps its state stories out of the city page's way: the
    // Indore page has already taken them.
    if (picked.length) pages.push({ ...def, items: picked });
  }

  // The front page is the day's lead from the city, then the state, then the
  // country and the world — the order an Indore paper would set them in.
  const front = pages.find(p => p.slug === 'front');
  const leadFrom = slug => (pages.find(p => p.slug === slug) || { items: [] }).items.filter(i => !i.brief);
  const lead = [
    ...leadFrom('indore').slice(0, 3),
    ...leadFrom('mp').slice(0, 2),
    ...leadFrom('nation').slice(0, 3),
    ...leadFrom('world').slice(0, 2),
    ...leadFrom('business').slice(0, 1),
    ...leadFrom('sport').slice(0, 1),
  ];
  front.items = lead;
  if (!front.items.length) pages.shift();

  return pages
    .filter(p => p.items.length)
    .map((p, idx) => ({
      n: idx + 1,
      slug: p.slug,
      title: p.title,
      kicker: p.kicker,
      items: p.items,
      count: p.items.length,
    }));
}

/** What is kept for a past day: everything but the body, which is the big half. */
const slim = i => ({
  id: i.id, source: i.source, sourceLabel: i.sourceLabel, publisher: i.publisher,
  headline: i.headline, deck: i.deck, title: i.title, image: i.image,
  link: i.link, city: i.city, cityLabel: i.cityLabel, at: i.at, brief: i.brief,
  body: i.brief ? '' : String(i.body || '').slice(0, 600),
});

/* ------------------------------------------------------------ service --- */

function createNewsService({ store, persist, pollSeconds = 300, keepDays = 21 }) {
  store.newsSubs = store.newsSubs || {};
  store.newsSeen = store.newsSeen || {};          // source key -> ids already announced
  store.newsState = store.newsState || {};        // userId -> { sent: [...], digest: [...] }
  store.newsArchive = store.newsArchive || {};    // 'YYYY-MM-DD' -> { pages, builtAt }

  let live = null;            // today's edition, rebuilt on every poll
  let lastPoll = null;
  let timer = null;

  const activeSubs = () => Object.entries(store.newsSubs)
    .filter(([, r]) => r && r.subscription && (r.prefs || {}).enabled !== false)
    .map(([id, r]) => [id, migratePrefs(r.prefs || {})]);

  async function send(userId, payload, opts = {}) {
    const rec = store.newsSubs[userId];
    if (!rec || !rec.subscription) return false;
    const body = JSON.stringify(payload);
    try {
      await webpush.sendNotification(rec.subscription, body, opts);
      return true;
    } catch (e) {
      if (e.statusCode === 400 && Object.keys(opts).length) {
        try { await webpush.sendNotification(rec.subscription, body); return true; } catch (_) {}
      }
      console.error('[news] push failed', e.statusCode || e.message, userId);
      if (e.statusCode === 404 || e.statusCode === 410) { delete store.newsSubs[userId]; persist(); }
      return false;
    }
  }

  /** Rebuild today's paper and file yesterday's away. */
  async function rebuild(maxAgeMs = CACHE_MS) {
    const byKey = await refreshAll(maxAgeMs);
    const day = today();
    const pages = buildPages(byKey, day);
    live = { day, pretty: prettyDay(day), pages, builtAt: Date.now() };

    // Archive every day the feeds still carry, today included: a story filed
    // just after midnight would otherwise be lost when the feed moves on.
    const days = new Set([day]);
    for (const items of byKey.values()) for (const i of items) days.add(dayOf(i.at));
    for (const d of days) {
      const p = d === day ? pages : buildPages(byKey, d);
      if (!p.length) continue;
      const prev = store.newsArchive[d];
      // Never shrink a filed edition: a source that is down today must not
      // delete what it told us yesterday.
      const merged = prev ? mergeEditions(prev.pages, p) : p.map(pg => ({ ...pg, items: pg.items.map(slim) }));
      store.newsArchive[d] = { pages: merged, builtAt: Date.now(), pretty: prettyDay(d) };
    }
    for (const d of Object.keys(store.newsArchive).sort().slice(0, -keepDays)) delete store.newsArchive[d];
    return live;
  }

  function mergeEditions(oldPages, newPages) {
    const bySlug = new Map(oldPages.map(p => [p.slug, p]));
    for (const p of newPages) {
      const prev = bySlug.get(p.slug);
      if (!prev) { bySlug.set(p.slug, { ...p, items: p.items.map(slim) }); continue; }
      const have = new Set(prev.items.map(i => i.id));
      const add = p.items.filter(i => !have.has(i.id)).map(slim);
      prev.items = [...add, ...prev.items].sort((a, b) => b.at - a.at);
      prev.count = prev.items.length;
      prev.title = p.title; prev.kicker = p.kicker;
    }
    return [...bySlug.values()]
      .sort((a, b) => PAGES.findIndex(x => x.slug === a.slug) - PAGES.findIndex(x => x.slug === b.slug))
      .map((p, idx) => ({ ...p, n: idx + 1, count: p.items.length }));
  }

  const editionFor = day => (day === today()
    ? live
    : (store.newsArchive[day] ? { day, ...store.newsArchive[day] } : null));

  const foldcase = s => String(s || '').toLowerCase();
  function keywordHit(prefs, item) {
    if (!prefs.keywords.length) return null;
    const hay = foldcase(item.title + ' ' + item.body);
    return prefs.keywords.find(k => hay.includes(foldcase(k))) || null;
  }
  function underCap(userId, prefs) {
    if (!prefs.maxPerHour) return true;
    const st = store.newsState[userId] || (store.newsState[userId] = { sent: [] });
    const cutoff = Date.now() - 3600000;
    st.sent = (st.sent || []).filter(t => t > cutoff);
    return st.sent.length < prefs.maxPerHour;
  }
  const countSent = userId => {
    const st = store.newsState[userId] || (store.newsState[userId] = { sent: [] });
    (st.sent = st.sent || []).push(Date.now());
  };

  // Where a tap should land. Indore Daily has a reader of its own and opens
  // the story inside itself; the scores app has none, and its News tab sends
  // every story to the paper that wrote it. So both are sent, and whichever
  // app's worker receives this picks the one it can honour. Without the
  // second, a headline tapped on the scores app opened a scoreboard.
  const articleUrl = item => '/news/?a=' + encodeURIComponent(item.id);

  /**
   * One cycle: rebuild the paper, then tell each subscriber what landed on the
   * pages they asked to hear about.
   *
   * New-ness is per source and global: `store.newsSeen[key]` holds the ids
   * already announced out of that feed. On first contact a source is recorded
   * and not announced, so a restart does not replay the morning.
   */
  async function poll() {
    const edition = await rebuild(0);
    const subs = activeSubs();
    if (!subs.length) {
      lastPoll = { at: Date.now(), pages: edition.pages.length, fresh: 0, pushed: 0 };
      persist();
      return lastPoll;
    }

    // Which of today's stories are new since the last cycle, and on what page.
    const fresh = [];
    for (const page of edition.pages) {
      if (page.slug === 'front') continue;          // its stories belong to a section page too
      const seen = store.newsSeen[page.slug];
      const ids = page.items.map(i => i.id);
      if (!Array.isArray(seen)) { store.newsSeen[page.slug] = ids.slice(0, 300); continue; }
      const known = new Set(seen);
      for (const i of page.items) if (!known.has(i.id)) fresh.push({ item: i, page });
      if (ids.some(id => !known.has(id))) {
        store.newsSeen[page.slug] = [...ids, ...seen].slice(0, 300);
      }
    }

    let pushed = 0;
    for (const [userId, prefs] of subs) {
      if (inQuietHours(prefs)) continue;            // skipped, not saved up
      const allowed = new Set(prefs.alertPages);
      const hits = [], plain = [];
      for (const f of fresh) {
        const kw = keywordHit(prefs, f.item);
        if (kw) { hits.push({ ...f, kw }); continue; }
        if (allowed.has(f.page.slug)) plain.push(f);
      }
      if (!hits.length && !plain.length) continue;
      const st = store.newsState[userId] || (store.newsState[userId] = { sent: [] });

      // A keyword is something you asked to be interrupted for: its own
      // notification, loudly, ahead of the rest.
      for (const { item, page, kw } of hits.slice(0, 3)) {
        if (!underCap(userId, prefs)) break;
        const ok = await send(userId, {
          kind: 'news',
          title: kw + ' · ' + page.title,
          body: item.headline + (item.deck ? '\n' + item.deck : ''),
          image: item.image || undefined,
          id: item.id, page: page.slug, url: articleUrl(item), link: item.link,
          ts: item.at, tag: 'news:' + item.id,
        }, { urgency: 'high', TTL: 3600, topic: ('kw' + item.id).slice(0, 32) });
        if (ok) { countSent(userId); pushed += 1; }
      }
      if (!plain.length) continue;

      if (prefs.digestMinutes) {
        st.digest = (st.digest || []).concat(plain.map(f => f.item.id)).slice(-80);
        if (st.digestAt && Date.now() - st.digestAt < prefs.digestMinutes * 60000) continue;
        st.digestAt = Date.now();
        const n = st.digest.length; st.digest = [];
        if (!underCap(userId, prefs)) continue;
        const ok = await send(userId, {
          kind: 'news',
          title: n + ' new ' + (n === 1 ? 'story' : 'stories'),
          body: plain.slice(0, 3).map(f => '• ' + f.item.headline).join('\n'),
          url: '/news/', ts: Date.now(), tag: 'news:digest',
        }, { urgency: 'normal', TTL: Math.max(900, prefs.digestMinutes * 60) });
        if (ok) { countSent(userId); pushed += 1; }
        continue;
      }

      // Otherwise one banner a cycle, however many stories landed: the lead,
      // with the rest as extra lines. A feed can refresh sixty items at once
      // and must never be sixty buzzes.
      if (!underCap(userId, prefs)) continue;
      const lead = plain[0];
      const rest = plain.slice(1, 4).map(f => '• ' + f.item.headline);
      const more = plain.length > 4 ? `\n+${plain.length - 4} more` : '';
      const ok = await send(userId, {
        kind: 'news',
        title: lead.page.title + ' · ' + (lead.item.publisher || 'Indore Daily'),
        body: lead.item.headline + (rest.length ? '\n' + rest.join('\n') : '') + more,
        image: lead.item.image || undefined,
        id: lead.item.id, page: lead.page.slug, url: articleUrl(lead.item), link: lead.item.link,
        ts: lead.item.at, tag: 'news:' + lead.item.id,
      }, { urgency: 'normal', TTL: 3600, topic: ('pg' + lead.page.slug).slice(0, 32) });
      if (ok) { countSent(userId); pushed += 1; }
    }

    persist();
    lastPoll = { at: Date.now(), pages: edition.pages.length, fresh: fresh.length, pushed };
    return lastPoll;
  }

  function loop() {
    timer = setTimeout(async () => {
      try { await poll(); } catch (e) { console.error('[news] poll failed:', e.message); }
      loop();
    }, pollSeconds * 1000);
    if (timer.unref) timer.unref();
  }

  function start() {
    setTimeout(async () => {
      try { await poll(); } catch (e) { console.error('[news] first poll failed:', e.message); }
      loop();
    }, 9000);     // let the sports poller have the boot to itself
    console.log(`[news] Indore Daily: Bhaskar English + Indore wires, every ${pollSeconds}s`);
  }

  /* ----------------------------------------------------------- routes --- */

  function register(app) {
    // The edition for a day. No date means today's, rebuilt if it is stale.
    app.get('/news-api/edition', async (req, res) => {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : today();
      try {
        if (day === today() && (!live || Date.now() - live.builtAt > CACHE_MS)) await rebuild();
        const ed = editionFor(day);
        if (!ed) return res.status(404).json({ error: 'no edition for ' + day, day, available: Object.keys(store.newsArchive).sort() });
        res.json({
          day: ed.day || day,
          pretty: ed.pretty || prettyDay(day),
          builtAt: ed.builtAt,
          isToday: day === today(),
          pages: ed.pages,
          failing: ALL_KEYS.filter(k => (cache.get(k) || {}).error)
            .map(k => ({ key: k, error: (cache.get(k) || {}).error })),
        });
      } catch (e) { res.status(502).json({ error: e.message }); }
    });

    // Which days can be turned to, newest first.
    app.get('/news-api/dates', (_req, res) => {
      const days = new Set(Object.keys(store.newsArchive));
      days.add(today());
      res.json({
        today: today(),
        days: [...days].sort().reverse().map(d => ({
          day: d,
          pretty: prettyDay(d),
          pages: d === today() && live ? live.pages.length : ((store.newsArchive[d] || {}).pages || []).length,
          stories: ((d === today() && live ? live.pages : (store.newsArchive[d] || {}).pages) || [])
            .filter(p => p.slug !== 'front')
            .reduce((n, p) => n + p.count, 0),
        })),
      });
    });

    // One story. Today's are served with their full text; an older one keeps
    // its first few hundred words and opens at the publisher for the rest.
    app.get('/news-api/article', async (req, res) => {
      const id = String(req.query.id || '');
      if (!id) return res.status(400).json({ error: 'missing id' });
      const find = () => {
        for (const { items } of cache.values()) {
          const hit = (items || []).find(i => i.id === id);
          if (hit) return hit;
        }
        for (const ed of [live, ...Object.values(store.newsArchive)]) {
          for (const p of (ed && ed.pages) || []) {
            const hit = p.items.find(i => i.id === id);
            if (hit) return hit;
          }
        }
        return null;
      };
      let item = find();
      if (!item) { await refreshAll(); item = find(); }
      if (!item) return res.status(404).json({ error: 'not found' });
      res.json({ item, partial: !item.body || item.body.length <= 600 });
    });

    app.get('/news-api/search', async (req, res) => {
      const q = String(req.query.q || '').trim().toLowerCase();
      if (!q) return res.json({ items: [] });
      const seen = new Map();
      const consider = i => {
        if (seen.has(i.id)) return;
        if ((i.title + ' ' + (i.body || '')).toLowerCase().includes(q)) seen.set(i.id, i);
      };
      for (const { items } of cache.values()) (items || []).forEach(consider);
      for (const ed of [live, ...Object.values(store.newsArchive)]) {
        for (const p of (ed && ed.pages) || []) p.items.forEach(consider);
      }
      res.json({ q, items: [...seen.values()].sort((a, b) => b.at - a.at).slice(0, 80) });
    });

    app.get('/news-api/pages', (_req, res) => res.json({
      pages: PAGES.map(({ slug, title, kicker }) => ({ slug, title, kicker })),
      sources: [
        { name: 'Bhaskar English', site: 'https://www.bhaskarenglish.in/', what: 'Dainik Bhaskar’s English edition — full articles' },
        { name: 'Around Indore (Google News)', site: 'https://news.google.com/', what: 'Headlines from every paper covering Indore today' },
        { name: 'Free Press Journal', site: 'https://www.freepressjournal.in/', what: 'Its Indore stories' },
      ],
    }));

    app.post('/news-api/subscribe', (req, res) => {
      const { userId, subscription, prefs } = req.body || {};
      if (!userId || !subscription) return res.status(400).json({ error: 'missing fields' });
      const existing = store.newsSubs[userId] || {};
      store.newsSubs[userId] = {
        ...existing, subscription,
        prefs: migratePrefs({ ...(existing.prefs || {}), ...(prefs || {}) }),
      };
      persist();
      res.json({ ok: true, prefs: store.newsSubs[userId].prefs });
    });

    app.post('/news-api/prefs', (req, res) => {
      const { userId, prefs } = req.body || {};
      if (!userId) return res.status(400).json({ error: 'missing userId' });
      const rec = store.newsSubs[userId];
      if (!rec) return res.status(404).json({ error: 'not subscribed' });
      const merged = { ...(rec.prefs || {}), ...(prefs || {}) };
      if (prefs && prefs.quiet) merged.quiet = { ...((rec.prefs || {}).quiet || {}), ...prefs.quiet };
      rec.prefs = migratePrefs(merged);
      persist();
      res.json({ ok: true, prefs: rec.prefs });
    });

    app.get('/news-api/prefs', (req, res) => {
      const rec = store.newsSubs[String(req.query.userId || '')];
      res.json({ subscribed: !!rec, prefs: rec ? migratePrefs(rec.prefs || {}) : DEFAULT_PREFS });
    });

    app.post('/news-api/unsubscribe', (req, res) => {
      const { userId } = req.body || {};
      if (userId && store.newsSubs[userId]) { delete store.newsSubs[userId]; persist(); }
      res.json({ ok: true });
    });

    app.post('/news-api/test', async (req, res) => {
      const { userId } = req.body || {};
      if (!userId || !store.newsSubs[userId]) return res.status(404).json({ error: 'not subscribed' });
      const ok = await send(userId, {
        kind: 'news',
        title: 'Indore Daily is on',
        body: 'Breaking stories arrive like this, with the app closed.\nTap one and it opens on its page.',
        ts: Date.now(), tag: 'news:test', url: '/news/',
      });
      res.json({ ok });
    });

    app.post('/news-api/poll-now', async (_req, res) => {
      try { res.json({ ok: true, ...(await poll()) }); }
      catch (e) { res.status(502).json({ error: e.message }); }
    });
  }

  return {
    register, start, poll, rebuild, editionFor,
    status: () => ({
      subscribers: Object.keys(store.newsSubs || {}).length,
      edition: live ? { day: live.day, pages: live.pages.length, builtAt: live.builtAt } : null,
      archived: Object.keys(store.newsArchive || {}).length,
      lastPoll,
    }),
  };
}

module.exports = {
  createNewsService, SOURCES, PAGES, DEFAULT_PREFS, migratePrefs,
  parseItems, parseGoogle, splitHeadline, idFromLink, buildPages, refreshAll,
  sourceItems, dayOf, today, prettyDay, isIndore,
};
