'use strict';
/**
 * The e-paper hand-off.
 *
 * Dainik Bhaskar's e-paper — the scanned pages of the printed Indore edition —
 * is not public. The reader at
 *   https://www.bhaskar.com/epaper/detail-page/indore/129/<YYYY-MM-DD>
 * answers "मोबाइल से लॉगिन करें" behind an AWS WAF challenge, and serves no page
 * images without an account. Those pages are a paid product of DB Corp, and
 * this app neither fetches nor re-serves them.
 *
 * What IS public is the e-paper's own front page at /epaper: for every city it
 * lists the editions published today, each with a cover thumbnail and a
 * dainik.bhaskar.com share link. On a phone with the Bhaskar app installed,
 * that link opens the app — already signed in — at that edition.
 *
 * So this module reads that public listing, keeps the Indore editions, and the
 * app shows them as covers you tap to read in Bhaskar's own app. The pages are
 * turned where the subscription lives; nothing paid passes through here.
 */

const LANDING = (process.env.EPAPER_LANDING || 'https://www.bhaskar.com/epaper');
const CACHE_MS = 30 * 60 * 1000;

let cached = { at: 0, editions: [], error: null };

async function fetchText(url, timeoutMs = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctl.signal,
      headers: {
        'User-Agent': 'indore-daily/1.0 (personal reader)',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-IN,hi;q=0.8',
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } finally { clearTimeout(timer); }
}

/**
 * The listing is embedded in the page as objects of the shape
 *   {"name":"इंदौर","engName":"Indore","edCode":129,"edDate":"2026-12-15",
 *    "thumb":"https://images.bhaskarassets.com/...-pg-1-0.jpg",
 *    "share":{"url":"https://dainik.bhaskar.com/5iUBQuweS8b", ...}}
 * Read it with a narrow pattern rather than parsing the whole page: the markup
 * around it changes often, these five fields do not.
 */
function parseEditions(html, city = 'indore') {
  const out = [];
  const re = /\{"name":"(.*?)","engName":"(.*?)","edCode":(\d+),"dispDate":"(.*?)","edDate":"(.*?)","thumb":"(.*?)"(?:,"share":\{"url":"(.*?)")?/g;
  for (const m of html.matchAll(re)) {
    const [, name, engName, edCode, dispDate, edDate, thumb, share] = m;
    if (!new RegExp(city, 'i').test(engName)) continue;
    out.push({
      name,                                   // as Bhaskar writes it, in Hindi
      engName,
      edCode: Number(edCode),
      date: edDate,
      dispDate,
      // A cover Bhaskar serves publicly on this very page.
      cover: thumb.replace(/\\u002F/g, '/').replace(/\\\//g, '/'),
      // Opens the Bhaskar app on a phone that has it, signed in, at this
      // edition; falls back to their website in a browser.
      open: share ? share.replace(/\\u002F/g, '/').replace(/\\\//g, '/') : null,
      // The same edition for any date, for turning back a day.
      reader: `https://www.bhaskar.com/epaper/detail-page/${city}/${edCode}/${edDate}`,
    });
  }
  // The same edition can be listed more than once on the page.
  const seen = new Set();
  return out.filter(e => (seen.has(e.edCode) ? false : seen.add(e.edCode)));
}

async function editions({ city = 'indore', maxAgeMs = CACHE_MS } = {}) {
  if (Date.now() - cached.at < maxAgeMs && cached.editions.length) return cached;
  try {
    const list = parseEditions(await fetchText(LANDING), city);
    cached = { at: Date.now(), editions: list, error: list.length ? null : 'no editions found' };
  } catch (e) {
    cached = { at: Date.now(), editions: cached.editions, error: e.message };
    console.error('[epaper] listing failed:', e.message);
  }
  return cached;
}

/** The reader link for a past day, which an account may or may not be able to open. */
const readerFor = (edCode, date, city = 'indore') =>
  `https://www.bhaskar.com/epaper/detail-page/${city}/${edCode}/${date}`;

function register(app) {
  app.get('/news-api/epaper', async (req, res) => {
    const city = /^[a-z-]{3,20}$/.test(String(req.query.city || '')) ? String(req.query.city) : 'indore';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : null;
    const { editions: list, error, at } = await editions({ city });
    res.json({
      city,
      fetchedAt: at,
      error,
      // Said plainly, because the app says it to the reader: the pages
      // themselves are Bhaskar's, behind their login.
      note: 'Covers are from Bhaskar’s public e-paper listing. The pages open in the Bhaskar app or site, where your subscription signs you in.',
      editions: list.map(e => ({
        ...e,
        ...(date && date !== e.date ? { reader: readerFor(e.edCode, date, city), date, requested: date } : {}),
      })),
    });
  });
}

module.exports = { editions, parseEditions, readerFor, register, LANDING };
