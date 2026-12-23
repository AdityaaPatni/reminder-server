'use strict';
/* The static files go out gzipped. The app is one 180 KB HTML file and the
   phone is usually on a cellular connection, so this is the single biggest
   thing between tapping the icon and seeing the board. The tests that matter
   are the ones that would let it quietly stop working: the wrong body, a
   missing Vary, or a 304 that answers a phone holding a different build. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { staticGzip } = require('../backend/staticGzip.js');

const BODY = '<!doctype html><title>x</title>' + 'y'.repeat(5000);

/**
 * A server over a throwaway directory holding one page and one icon.
 *
 * Express is installed in backend/, not here, and the suite is otherwise
 * dependency-free, so the middleware is driven over a plain http server. What
 * stands in for express.static is the same thing express.static would do with
 * what the middleware passes on: send the file as it is on disk. That is the
 * whole of the contract between the two.
 */
async function serve() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gz-'));
  fs.writeFileSync(path.join(dir, 'index.html'), BODY);
  fs.writeFileSync(path.join(dir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const mw = staticGzip(dir);
  const server = await new Promise(r => {
    const s = http.createServer((req, res) => {
      mw(req, res, () => {
        let name = req.url.split('?')[0];
        if (name.endsWith('/')) name += 'index.html';
        const file = path.resolve(dir, '.' + name);
        if (file !== dir && !file.startsWith(dir + path.sep)) { res.statusCode = 403; return res.end(); }
        try { res.end(fs.readFileSync(file)); }
        catch { res.statusCode = 404; res.end(); }
      });
    }).listen(0, () => r(s));
  });
  const port = server.address().port;
  return {
    dir,
    // Keep-alive sockets would otherwise hold close() open for ever.
    close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }),
    get: (p, headers = {}) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: p, headers }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        }));
      }).on('error', reject);
    }),
  };
}

test('a page is sent gzipped, and unzips to exactly what is on disk', async () => {
  const s = await serve();
  try {
    const res = await s.get('/index.html', { 'accept-encoding': 'gzip' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], 'gzip');
    assert.equal(zlib.gunzipSync(res.body).toString(), BODY);
    assert.ok(res.body.length < BODY.length / 2, 'and it is actually smaller');
    // Without this a shared cache can serve the gzipped bytes to a client that
    // never asked for them, which is a blank screen rather than a slow one.
    assert.match(String(res.headers.vary), /accept-encoding/i);
  } finally { await s.close(); }
});

test('a client that does not take gzip gets the file whole', async () => {
  const s = await serve();
  try {
    const res = await s.get('/index.html', { 'accept-encoding': 'identity' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.body.toString(), BODY);
  } finally { await s.close(); }
});

test('a directory is answered with its index', async () => {
  const s = await serve();
  try {
    const res = await s.get('/', { 'accept-encoding': 'gzip' });
    assert.equal(res.status, 200);
    assert.equal(zlib.gunzipSync(res.body).toString(), BODY);
  } finally { await s.close(); }
});

test('an unchanged page comes back as 304 with no body', async () => {
  const s = await serve();
  try {
    const first = await s.get('/index.html', { 'accept-encoding': 'gzip' });
    const etag = first.headers.etag;
    assert.ok(etag, 'there is something to revalidate against');
    const again = await s.get('/index.html', { 'accept-encoding': 'gzip', 'if-none-match': etag });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
  } finally { await s.close(); }
});

test('a rewritten page gets a new tag, so a stale copy is not confirmed', async () => {
  const s = await serve();
  try {
    const first = await s.get('/index.html', { 'accept-encoding': 'gzip' });
    // A deploy replaces the file in place, which is the case that has to work:
    // same name, same length even, different build.
    fs.writeFileSync(path.join(s.dir, 'index.html'), BODY.replace('<title>x', '<title>z'));
    const after = await s.get('/index.html', { 'accept-encoding': 'gzip', 'if-none-match': first.headers.etag });
    assert.equal(after.status, 200, 'not a 304');
    assert.match(zlib.gunzipSync(after.body).toString(), /<title>z/);
  } finally { await s.close(); }
});

test('an icon is not gzipped, but is kept for a while', async () => {
  const s = await serve();
  try {
    const res = await s.get('/icon.png', { 'accept-encoding': 'gzip' });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-encoding'], undefined, 'a PNG is compressed already');
    assert.match(String(res.headers['cache-control']), /max-age=\d{5,}/);
  } finally { await s.close(); }
});

test('the app itself is always revalidated', async () => {
  const s = await serve();
  try {
    const res = await s.get('/index.html', { 'accept-encoding': 'gzip' });
    // The opposite of the icon above: this file is replaced in place on every
    // deploy, so a phone must never be told it can skip the check.
    assert.match(String(res.headers['cache-control']), /no-cache/);
  } finally { await s.close(); }
});

test('a path climbing out of the served directory is not answered', async () => {
  const s = await serve();
  try {
    const res = await s.get('/../../etc/passwd', { 'accept-encoding': 'gzip' });
    assert.ok(res.status >= 400, 'got ' + res.status);
  } finally { await s.close(); }
});
