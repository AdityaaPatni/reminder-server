'use strict';
/**
 * Gzip for the static files, in front of express.static.
 *
 * The app is one 180 KB HTML file. express.static does not compress, so every
 * cold open on a phone downloaded all 180 KB of it; gzipped it is about 55 KB,
 * and the same three-to-one holds for the service worker and the manifests.
 *
 * It compresses each file once, at the highest level, and keeps the result in
 * memory keyed by the file's size and modification time, so a request costs a
 * map lookup rather than a compression. That matters more here than it would
 * elsewhere: this runs on a free instance with a fraction of a CPU, where
 * compressing 180 KB per request would cost more than it saved.
 *
 * Images are left alone — PNGs are already compressed, and gzipping them again
 * only burns CPU — but they do get a cache lifetime, which express.static never
 * sets, so an icon is fetched once a week rather than revalidated on every open.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/** What is worth compressing, and what each file is. */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/* Icons and fonts change about never, and express.static gave them no lifetime
   at all, so every open revalidated each one. A week stops that without being a
   decision that cannot be taken back: these filenames carry no version, so
   whatever is set here is how long a replaced icon can go on being the old one.
   A year would have been the usual figure and the wrong one for that reason. */
const KEEP_FOR = /\.(png|ico|jpg|jpeg|gif|woff2?)$/;
const KEEP_SECONDS = 7 * 24 * 60 * 60;

const cache = new Map();   // absolute path -> { key, body, etag, type }

function gzipped(file, ext, stat) {
  // Microseconds, not milliseconds: a deploy that replaces a file with one of
  // the same length wants to be told apart from the file it replaced, and the
  // only thing distinguishing them is the clock.
  const stamp = Math.round(stat.mtimeMs * 1000);
  const key = stat.size + ':' + stamp;
  const hit = cache.get(file);
  if (hit && hit.key === key) return hit;
  const body = zlib.gzipSync(fs.readFileSync(file), { level: 9 });
  const entry = {
    key,
    body,
    // Weak, and distinct from the one express.static would give the
    // uncompressed file, so the two can never be confused for each other.
    etag: 'W/"gz-' + stat.size.toString(16) + '-' + stamp.toString(16) + '"',
    type: TYPES[ext],
  };
  cache.set(file, entry);
  return entry;
}

/**
 * Written against the plain Node request and response rather than Express's
 * additions to them, so it can be exercised over a bare http server — and so
 * that what it does is visible without knowing which of these fields Express
 * added.
 *
 * @param {string} root directory being served
 * @returns {import('express').RequestHandler}
 */
function staticGzip(root) {
  const base = path.resolve(root);
  return function (req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); }
    catch { return next(); }
    if (pathname.endsWith('/')) pathname += 'index.html';

    // Resolve inside the served directory and nowhere else: a path that climbs
    // out of it is not ours to answer, whatever it points at.
    const file = path.resolve(base, '.' + pathname);
    if (file !== base && !file.startsWith(base + path.sep)) return next();

    const ext = path.extname(file).toLowerCase();

    if (KEEP_FOR.test(ext)) {
      res.setHeader('Cache-Control', 'public, max-age=' + KEEP_SECONDS);
      return next();
    }
    if (!TYPES[ext]) return next();

    let stat;
    try {
      stat = fs.statSync(file);
      if (!stat.isFile()) return next();
    } catch { return next(); }

    res.setHeader('Vary', 'Accept-Encoding');
    // The app itself is replaced in place on every deploy, so it is always
    // revalidated; the 304 below is what makes that cheap.
    res.setHeader('Cache-Control', 'no-cache');

    if (!/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) return next();

    let entry;
    try { entry = gzipped(file, ext, stat); } catch { return next(); }

    res.setHeader('Content-Type', entry.type);
    res.setHeader('ETag', entry.etag);
    res.setHeader('Last-Modified', new Date(stat.mtimeMs).toUTCString());

    // Unchanged since the copy the phone already holds: say so and send nothing.
    const since = req.headers['if-none-match'];
    if (since && since.split(',').some(t => t.trim() === entry.etag)) {
      res.removeHeader('Content-Type');
      res.statusCode = 304;
      return res.end();
    }

    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', entry.body.length);
    res.statusCode = 200;
    if (req.method === 'HEAD') return res.end();
    return res.end(entry.body);
  };
}

module.exports = { staticGzip };
