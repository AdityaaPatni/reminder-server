'use strict';
/** Many papers' items into one list of stories, biggest first. */
const crypto = require('crypto');

const HOUR = 3600e3, JOIN = 0.33;
const STOP = new Set(('a an and are as at be been but by can could day days did do does for from had has have he her his how i if in into is it its just like may more most new news no not now of off on one or our out over said says say she so some than that the their them they this to today two under up us was we were what when where which who why will with would year years after before amid against about all also between first get gets how make makes man men woman people per set top via while your you report reports live updates update '
  + 'का की के को से में पर ने और है हैं था थी थे हो हुई हुआ हुए यह वह एक भी ही तो तक अब लिए बाद साथ गया गई गए कर किया करने रहे रहा रही कहा बोले बोलीं बोली नए इस उस जो कि या').split(' ').map(w => w.normalize('NFKD')));

// On the first of January everything says January 2027. It joins nothing.
const DATE = /^(20\d\d|january|february|april|june|july|august|september|october|november|december)$/;
const stem = w => w.replace(/'s$|’s$/, '').replace(/(ies)$/, 'y').replace(/(?<=\w{3})(es|s)$/, '').replace(/(?<=\w{4})(ing|ed)$/, '').replace(/(?<=\w{3})e$/, '');
const HINDI = /[\u0900-\u097f]/;
function words(s) {
  const found = String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu) || [];
  return [...new Set(found.filter(w => !STOP.has(w) && !DATE.test(w) && (w.length > 2 || /\d/.test(w))).map(stem))];
}

// Things papers publish that are not news, and sport, which SCORES has.
const NOT_NEWS = /\b((?:news ?|newsw|morning |evening |daily )wrap|horoscope|rashifal|zodiac|panchang|ekadashi|dividend|quiz|crossword|wordle|connections hint|sudoku|recipe|gold (rate|price)s?|silver (rate|price)s?|petrol (rate|price)s?|lottery|optical illusion|photos?:|in (pics|photos|pictures)|watch:|video:|podcast|opinion|editorial|explained:|^(why|how|what|inside|meet|who is)\b|according to|flight schedule|price in|#gallery|matches, scorecards|coupon|promo code|% off|deals?\b.*\b(amazon|flipkart)|admit card|answer key|recruitment|vacanc(y|ies)|stocks? to (buy|watch)|happy new year|wishes|top \d+|used .*\bcars?\b|year ender|epaper|e-paper|caf[eé]|resort part|restaurants?|review:|hands-on|how to|weather today|today'?s weather|aqi today|obituar(y|ies)|letters? to the editor|newsletter|book(s)? of the week)\b|^(the )?(\d+ )?best\b/i;
// Hindi has no \b in a pattern.
const HINDI_NOT = /राशिफल|पंचांग|सर्राफा|सोने-चांदी|सोना-चांदी|के भाव|क्या है खास|फोटो|वीडियो देखें|देखें वीडियो|क्रिकेट|टूर्नामेंट|ट्रॉफी|व्रत|मुहूर्त/;
const SPORT = /\b(cricket|ipl|odi|t20i?|test match|world cup|premier league|football(er)?|fifa|uefa|nba|nfl|tennis|grand slam|australian open|grand prix|formula (1|one)|olympic|hockey|badminton|wicket|batter|bowler|goalkeeper|chess|kabaddi|ashes|ranji|trophy|stadium|sixes|innings|gambhir|kohli|bcci|icc)\b/i;
const NOT_URL = /\/(sports?|cricket|football|opinion|editorial|horoscopes?|astrology|lifestyle|life-style|entertainment|videos?|photos?|web-stories|podcasts?|live-blog|liveblog|deals?|coupons?|gallery|av|sounds|recipes?|trending|eye|parenting)\//i;
const PAPERS = /bhaskar|kiran|indore talk|hitavada|pioneer|urban acres|newspoint|india tv|moneycontrol|free press|times of india|hindu|week|newsbytes|patrika|jagran|ndtv|express|news18|ani\b|pti|ians|mint|economic times|india today|print|business standard|indian masterminds|theprint|deccan|telegraph|lokmat|zee|etv|dd news/i;
const isNews = it => (it.topic !== 'indore' || PAPERS.test(it.outlet)) && !NOT_NEWS.test(it.title) && !HINDI_NOT.test(it.title) && !SPORT.test(it.title) && !NOT_URL.test(it.url) && words(it.title).length >= 3;

// Half the stories in India have one of these in them, so they say little.
const COMMON = new Set(words('India Indian Maharashtra Delhi Mumbai Gujarat Karnataka Bengaluru Hyderabad Telangana Kerala Tamil Nadu Bengal Bihar Punjab Rajasthan Madhya Pradesh Uttar cops police accused arrested case court government govt minister chief state man woman killed dead death death timings express stops route check schedule travel new year first day'));

/**
 * The same event, told by different papers, is one story. Headlines share few
 * words, so each word counts by how rare it is: two papers both saying
 * "Zaporizhzhia" are on the same story, two both saying "minister" are not.
 * The rarity is capped, because on the day of an avalanche every paper says
 * "avalanche", and the biggest story must not count as the vaguest.
 */
function group(items) {
  const docs = items.map(it => {
    // Bhaskar's address is the story in English, which is how a Hindi report
    // finds the English ones of the same event.
    const slug = HINDI.test(it.title) ? (it.url.match(/bhaskar\.com\/.*\/([a-z0-9-]+?)(?:-\d+)?\.html/) || [])[1] || '' : '';
    const t = words(it.title + ' ' + slug.replace(/-/g, ' ')), b = words(it.about.slice(0, 220)).filter(w => !t.includes(w));
    return { it, home: it.topic === 'indore', away: it.topic !== 'indore' && !/indore|madhya pradesh|\bMP\b/.test((it.title + ' ' + it.about).replace(/indore/gi, 'indore').replace(/madhya pradesh/gi, 'madhya pradesh')), w: new Map([...t.map(x => [x, 1]), ...b.map(x => [x, 0.4])]) };
  });
  const df = new Map();
  for (const d of docs) for (const k of d.w.keys()) df.set(k, (df.get(k) || 0) + 1);
  const many = Math.max(docs.length, 300);       // rarity means nothing among ten stories
  for (const d of docs) {
    let n = 0;
    for (const [k, v] of d.w) { const q = v * (COMMON.has(k) ? 0.35 : 1) * Math.min(3.8, Math.log(1 + many / df.get(k))); d.w.set(k, q); n += q * q; }
    n = Math.sqrt(n) || 1;
    for (const [k, v] of d.w) d.w.set(k, v / n);
  }
  const alike = (a, b) => { let s = 0; for (const [k, v] of a.w) { const o = b.w.get(k); if (o) s += v * o; } return s; };
  // Every city had drunk drivers on New Year's Eve. Indore's are not Hyderabad's.
  const apart = (a, b) => (a.some(d => d.home) && b.some(d => d.away)) || (a.some(d => d.away) && b.some(d => d.home));
  const groups = [], byWord = new Map();
  for (const d of docs.sort((a, b) => a.it.at - b.it.at)) {
    const near = new Set();
    for (const [k, v] of d.w) if (v > 0.12) for (const g of byWord.get(k) || []) near.add(g);
    let best = null, top = 0;
    for (const g of near) {
      if (apart([d], g)) continue;
      const s = g.map(x => alike(d, x)).sort((a, b) => b - a), close = s.slice(0, 3).reduce((a, b) => a + b, 0) / Math.min(3, s.length);
      if (close > top && s[0] >= 0.3) { top = close; best = g; }
    }
    if (!best || top < 0.24) { best = []; groups.push(best); }
    best.push(d);
    for (const k of d.w.keys()) { if (!byWord.has(k)) byWord.set(k, new Set()); byWord.get(k).add(best); }
  }
  // A big story starts as several small ones. Join any that are plainly the same.
  const sum = g => { const w = new Map(); for (const d of g) for (const [k, v] of d.w) w.set(k, (w.get(k) || 0) + v); const n = Math.sqrt([...w.values()].reduce((a, v) => a + v * v, 0)) || 1; for (const [k, v] of w) w.set(k, v / n); return { g, w, key: [...w].sort((a, b) => b[1] - a[1]).slice(0, 8).map(x => x[0]) }; };
  // Or when three of the eight words each is most about are the same ones.
  const samePlace = (a, b) => a.key.filter(k => b.key.includes(k)).length >= 3 && alike(a, b) > 0.22;
  const all = groups.sort((a, b) => b.length - a.length).map(sum);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (apart(all[i].g, all[j].g)) continue;
    if (alike(all[i], all[j]) < JOIN && !samePlace(all[i], all[j])) continue;
    all[i] = sum([...all[i].g, ...all[j].g]); all.splice(j, 1); j = i;
  }
  return all.map(x => x.g.map(d => d.it).sort((a, b) => a.at - b.at));
}

function topicOf(items) {
  const votes = {};
  for (const it of items) votes[it.topic] = (votes[it.topic] || 0) + 1;
  const order = ['indore', 'india', 'world', 'business', 'tech'];
  return Object.keys(votes).sort((a, b) => votes[b] - votes[a] || order.indexOf(a) - order.indexOf(b))[0];
}

/** How big a story is: how many papers, how high they placed it, how lately. */
function weigh(items, now) {
  const outlets = new Set(items.map(i => i.outlet)).size;
  const placed = Math.min(...items.map(i => i.pos));
  const latest = Math.max(...items.map(i => i.at));
  const home = items[0].topic === 'indore' && items.some(i => /indore|इंदौर|इन्दौर/i.test(i.title)) ? 1.4 : 1;      // the city before the district
  return home * Math.pow(outlets, 1.1) * (1 + 0.6 * Math.max(0, 1 - placed / 12)) * Math.pow(0.5, (now - latest) / (10 * HOUR));
}

function stories(items, now, was = new Map()) {
  const seen = new Set();
  const fresh = items.filter(it => now - it.at < 30 * HOUR && isNews(it)
    && (it.topic !== 'indore' || /indore|इंदौर|इन्दौर/i.test(it.title + it.about + it.url))
    && !seen.has(it.url) && seen.add(it.url));
  const taken = new Set();
  return group(fresh).map(g => {
    // A story keeps its name as papers join it, or the phone would call it new.
    const had = g.map(i => was.get(i.url)).find(id => id && !taken.has(id));
    const id = had || crypto.createHash('sha1').update(g[0].url).digest('hex').slice(0, 12);
    taken.add(id);
    return { id, topic: topicOf(g), outlets: [...new Set(g.map(i => i.outlet))], first: Math.min(...g.map(i => i.at)), latest: Math.max(...g.map(i => i.at)), score: weigh(g, now), items: g };
  }).sort((a, b) => b.score - a.score);
}

/**
 * The five. Ranking alone would give them all to world news, which has the most
 * papers, so each topic may take two at most and home gets a seat.
 */
function pick(list, topics, n = 5) {
  const mine = list.filter(s => topics.includes(s.topic)), out = new Set(), count = {};
  const add = s => { out.add(s); count[s.topic] = (count[s.topic] || 0) + 1; };
  for (const t of ['india', 'world', 'indore']) { const s = mine.find(x => x.topic === t); if (s && out.size < n) add(s); }
  for (const s of mine) if (out.size < n && !out.has(s) && (count[s.topic] || 0) < 2) add(s);
  for (const s of mine) if (out.size < n && !out.has(s)) add(s);
  return [...out].sort((a, b) => b.score - a.score);
}

const overlap = (a, b) => { const A = words(a), B = new Set(words(b)); return A.filter(w => B.has(w)).length / (Math.min(A.length, B.size) || 1); };

module.exports = { stories, pick, isNews, HINDI, words, overlap, HOUR };
