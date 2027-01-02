'use strict';
/** Where the news comes from, and how a feed becomes plain items. */

const TOPICS = { indore: 'Indore', india: 'India', world: 'World', business: 'Business', tech: 'Tech & AI' };

const toi = id => `https://timesofindia.indiatimes.com/rssfeeds/${id}.cms`;
const bbc = p => `https://feeds.bbci.co.uk/news/${p}/rss.xml`;
const nyt = p => `https://rss.nytimes.com/services/xml/rss/nyt/${p}.xml`;
const ie = p => `https://indianexpress.com/section/${p}/feed/`;
const hindu = p => `https://www.thehindu.com/${p}/feeder/default.rss`;
const ndtv = p => `https://feeds.feedburner.com/ndtvnews-${p}`;

const FEEDS = [
  ['indore', 'Times of India', toi('9644624')],
  // Its feed called "indore" is the whole paper. Its site map has the real section.
  ['indore', 'Free Press Journal', 'https://www.freepressjournal.in/google-news-sitemap.xml'],
  ['indore', 'Daily Kiran', 'https://dailykiran.com/sitemap-news.xml'],
  ['indore', 'Indore Talk', 'https://indoretalk.com/feed/'],
  ['indore', 'New Indian Express', 'https://www.newindianexpress.com/states/madhya-pradesh/rssfeed/'],
  ['indore', 'The Hindu', hindu('news/national/madhya-pradesh')],
  ['indore', '', 'https://www.bing.com/news/search?q=Indore&format=rss&qft=sortbydate%3d%221%22&setmkt=en-IN'],
  ['indore', '', 'https://news.google.com/rss/search?q=Indore+when:1d&hl=en-IN&gl=IN&ceid=IN:en'],
  // In Hindi. The second is for when Bhaskar will not answer a server.
  ['indore', 'Dainik Bhaskar', 'https://www.bhaskar.com/rss-v1--category-1701.xml'],
  ['indore', '', 'https://news.google.com/rss/search?q=indore+site:bhaskar.com/local/mp/indore+when:1d&hl=hi&gl=IN&ceid=IN:hi'],
  ['india', 'The Hindu', hindu('news/national')],
  ['india', 'Indian Express', ie('india')],
  ['india', 'NDTV', ndtv('india-news')],
  ['india', 'Times of India', toi('-2128936835')],
  ['india', 'Hindustan Times', 'https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml'],
  ['india', 'BBC', bbc('world/asia/india')],
  ['world', 'BBC', bbc('world')],
  ['world', 'Al Jazeera', 'https://www.aljazeera.com/xml/rss/all.xml'],
  ['world', 'New York Times', nyt('World')],
  ['world', 'Sky News', 'https://feeds.skynews.com/feeds/rss/world.xml'],
  ['world', 'France 24', 'https://www.france24.com/en/rss'],
  ['world', 'DW', 'https://rss.dw.com/rdf/rss-en-world'],
  ['world', 'Times of India', toi('296589292')],
  ['world', 'The Hindu', hindu('news/international')],
  ['world', 'Indian Express', ie('world')],
  ['world', 'NDTV', ndtv('world-news')],
  ['business', 'Mint', 'https://www.livemint.com/rss/companies'],
  ['business', 'Mint', 'https://www.livemint.com/rss/markets'],
  ['business', 'Economic Times', 'https://economictimes.indiatimes.com/rssfeedstopstories.cms'],
  ['business', 'The Hindu', hindu('business')],
  ['business', 'BBC', bbc('business')],
  ['business', 'CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'],
  ['business', 'New York Times', nyt('Business')],
  ['business', 'Indian Express', ie('business')],
  ['tech', 'The Verge', 'https://www.theverge.com/rss/index.xml'],
  ['tech', 'Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
  ['tech', 'TechCrunch', 'https://techcrunch.com/feed/'],
  ['tech', 'BBC', bbc('technology')],
  ['tech', 'Wired', 'https://www.wired.com/feed/rss'],
  ['tech', 'New York Times', nyt('Technology')],
  ['tech', 'Mint', 'https://www.livemint.com/rss/technology'],
  ['tech', 'Indian Express', ie('technology')],
].map(([topic, outlet, url]) => ({ topic, outlet, url }));

// Read every three minutes, so that news is known while it is breaking.
const QUICK = FEEDS.filter(f => /bhaskar\.com\/rss|freepressjournal|9644624|ndtvnews|news\/national\/feeder|section\/(india|world)\/|india-news\/rssfeed|-2128936835|296589292|news\/world\/rss|aljazeera|rssfeedstopstories/.test(f.url));

const PER_FEED = 40;
const MAX_BYTES = 3e6;

// A slice of a large string keeps the whole string in memory. A feed is a
// quarter of a megabyte and there are thirty-five of them every ten minutes.
const own = s => Buffer.from(s, 'utf8').toString('utf8');

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', pound: '£', euro: '€' };
const point = n => { try { return String.fromCodePoint(n); } catch { return ''; } };
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => point(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => point(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);

/** Markup to words. Decoded twice: feeds often escape HTML that holds entities. */
function text(raw) {
  let s = String(raw || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  s = decode(s).replace(/<(script|style|figure)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|li|h\d)>|<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '');
  return decode(s).replace(/\s+/g, ' ').trim();
}

const tag = (x, name) => (x.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i')) || [])[1] || '';

function webUrl(s) {
  try { const u = new URL(s); return /^https?:$/.test(u.protocol) ? u.href : ''; } catch { return ''; }
}

/* Some papers file everything under one feed; the address says what it is. */
function topicFor(feed, url) {
  if (feed.topic === 'business' && /economictimes/.test(url)) {
    if (/\/news\/(india|defence|politics|elections|science)/.test(url)) return 'india';
    if (/\/news\/international/.test(url)) return 'world';
    if (/\/tech\//.test(url)) return 'tech';
  }
  return feed.topic;
}

/** The picture a paper sent with its story. Small ones are asked for larger. */
function picture(x) {
  for (const m of x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').matchAll(/<(?:media:content|media:thumbnail|enclosure|img)\b[^>]*?\b(?:url|src)="([^"]+)"/gi)) {
    const url = webUrl(decode(m[1]));
    if (!/^https:/.test(url) || url.length > 400 || /\.(gif|svg|mp4|mp3|m3u8)\b|emoji|pixel|1x1|feedburner/i.test(url)) continue;
    return url.replace('/master/pass/', '/master/w_1280,c_limit/').replace(/(ichef\.bbci\.co\.uk\/ace\/standard\/)\d+\//, '$1800/');
  }
  return '';
}

// Bing counts price lists and tax notes as news.
const SHOPS = /cardekho|carwale|bikewale|bikedekho|tax ?guru|cricbuzz|flyteam|kotak|goodreturns|oneindia/i;

function parse(xml, feed, now = Date.now()) {
  const out = [];
  for (const m of xml.matchAll(/<(item|entry|url)[\s>][\s\S]*?<\/\1>/gi)) {
    if (out.length >= PER_FEED) break;
    const x = m[0];
    let title = text(tag(x, 'title') || tag(x, 'news:title')), outlet = feed.outlet, about = text(tag(x, 'description') || tag(x, 'summary'));
    const href = text(tag(x, 'link') || tag(x, 'loc')) || decode((x.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i) || x.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '');
    let url = webUrl(href);
    if (!outlet && /^https?:\/\/www\.bing\.com\//.test(url)) {     // Bing wraps the paper's own address in its own
      outlet = text(tag(x, 'News:Source')).replace(/ on MSN$/i, '') || 'Bing News';
      url = webUrl(new URL(url).searchParams.get('url') || '');
    } else if (!outlet) {                // Google News says whose story it is, and nothing else
      outlet = text(tag(x, 'source')) || 'Google News';
      if (title.endsWith(' - ' + outlet)) title = title.slice(0, -outlet.length - 3);
      about = '';
    }
    about = about.replace(/^Preferred Source Google Discover\s*/i, '').replace(/([a-z]{3}[.!?])(?=[A-Z][a-z]* )/g, '$1 ');
    if (SHOPS.test(outlet)) continue;
    if (feed.topic === 'indore' && !/indore|इंदौर|इन्दौर/i.test(title + about.slice(0, 400) + url)) continue;
    const at = Date.parse(text(tag(x, 'pubDate') || tag(x, 'published') || tag(x, 'news:publication_date') || tag(x, 'dc:date') || tag(x, 'updated')));
    // Bhaskar runs the headline and the line under it together with a colon.
    if (/bhaskar/i.test(outlet)) {
      const cut = title.search(/:(?!\d)/);
      if (cut > 24) { if (about.length < 40 && !/(…|\.\.\.)$/.test(title)) about = title.slice(cut + 1).trim(); title = title.slice(0, cut); }
    }
    if (!title || !url || !Number.isFinite(at) || at > now + 3600e3) continue;
    out.push({ topic: topicFor(feed, url), outlet: own(outlet), title: own(title), about: own(about.slice(0, 700)), url: own(url), img: own(picture(x)), at: Math.min(at, now), pos: out.length });
  }
  // The same picture on story after story is the paper's own badge.
  const uses = new Map();
  for (const i of out) uses.set(i.img, (uses.get(i.img) || 0) + 1);
  for (const i of out) if (uses.get(i.img) > 2) i.img = '';
  return out;
}

async function fetchFeed(feed, { fetcher = fetch, now = Date.now(), wait = 12000 } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), wait);
  try {
    const r = await fetcher(feed.url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsReader/1.0)', Accept: 'application/rss+xml, application/xml, text/xml, */*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const xml = await r.text();
    if (xml.length > MAX_BYTES) throw new Error('too large');
    const items = parse(xml, feed, now);
    // A paper with nothing on Indore today is quiet, not broken.
    if (!items.length && !/<(item|entry|url)[\s>]/i.test(xml)) throw new Error('no stories in it');
    return items;
  } finally { clearTimeout(timer); }
}

/** What a page says it is about, for papers whose feed is headlines only. */
async function aboutPage(url, { fetcher = fetch, wait = 8000 } = {}) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  if (!PAGES.some(h => host === h || host.endsWith('.' + h))) return '';
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), wait);
  try {
    const r = await fetcher(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsReader/1.0)', Accept: 'text/html' } });
    if (!r.ok || !r.body) return null;
    // It is in the first few kilobytes; the rest of the page is not wanted.
    let html = ''; const dec = new TextDecoder();
    for await (const part of r.body) {
      html += dec.decode(part, { stream: true });
      if (html.length > 120e3) break;
      if (/<meta[^>]*(og:description|name=["']description)[^>]*>/i.test(html)) break;
    }
    const m = html.match(/<meta[^>]*(?:og:description|name=["']description)[^>]*>/i);
    const c = m && m[0].match(/content=(["'])([\s\S]*?)\1/i);
    return c ? own(text(c[2]).slice(0, 700)) : '';
  } catch { return null; } finally { clearTimeout(timer); ctl.abort(); }     // null: worth asking again
}
const PAGES = ['bhaskar.com', 'freepressjournal.in', 'thehindu.com', 'indianexpress.com', 'indiatimes.com', 'bhaskarenglish.in', 'hindustantimes.com', 'livemint.com', 'bbc.co.uk', 'bbc.com', 'aljazeera.com', 'theverge.com', 'techcrunch.com', 'dailykiran.com', 'indoretalk.com', 'newindianexpress.com', 'lokmattimes.com', 'thehitavada.com', 'theprint.in'];

/** Every feed, six at a time. One that fails keeps what it last gave. */
async function fetchAll(feeds, last, opts = {}) {
  const queue = [...feeds], failed = [];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f; (f = queue.shift());) {
      try { last.set(f.url, await fetchFeed(f, opts)); }
      catch (e) { failed.push({ feed: (f.outlet || 'Google News') + ' ' + f.topic, error: e.name === 'AbortError' ? 'too slow' : e.message }); }
    }
  }));
  return { items: feeds.flatMap(f => last.get(f.url) || []), failed };
}

module.exports = { TOPICS, FEEDS, QUICK, parse, text, fetchAll, aboutPage };
