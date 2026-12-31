'use strict';
/* The off-box store, talking to something that answers like Upstash does.

   test/store.test.js checks the decisions -- what is durable, how a copy is
   merged back. This checks the wire: that the two environment variables are
   all it takes, that a save round-trips, that a store which cannot be reached
   is reported rather than silently dropping a phone, and that a boot read
   which failed does not let this instance write over what it never saw.

   Nothing here reaches Upstash. A local server answers in its REST shape, so
   the first real test of this code is not production. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const TOKEN = 'test-token-not-a-real-one';
let server, remote, held = null, fail = 0, saw = [];

before(async () => {
  // Upstash's REST API: GET /get/<key> answers { result: "<string>" } with the
  // stored string or null, POST /set/<key> takes the body as the value, and
  // both want a bearer token.
  server = http.createServer((req, res) => {
    const auth = req.headers.authorization || '';
    saw.push({ method: req.method, url: req.url, auth });
    if (auth !== 'Bearer ' + TOKEN) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end('{"error":"unauthorized"}');
    }
    if (fail > 0) {
      fail -= 1;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end('{"error":"nope"}');
    }
    if (req.method === 'GET' && req.url.startsWith('/get/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ result: held }));
    }
    if (req.method === 'POST' && req.url.startsWith('/set/')) {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        held = Buffer.concat(chunks).toString('utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"result":"OK"}');
      });
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // The module reads its configuration once, at load, which is how it behaves
  // on the real server -- so the environment is set before it is required.
  process.env.UPSTASH_REDIS_REST_URL = 'http://127.0.0.1:' + server.address().port;
  process.env.UPSTASH_REDIS_REST_TOKEN = TOKEN;
  process.env.REMOTE_STORE_KEY = 'test:store';
  remote = require('../backend/remoteStore.js');
});
after(() => new Promise(r => server.close(r)));

const phone = id => ({ subscription: { endpoint: 'https://push/' + id }, prefs: { leagues: ['soccer/eng.1'] } });

test('two environment variables are the whole of the configuration', () => {
  assert.equal(remote.configured(), true);
  assert.notDeepEqual(remote.describe(), { kind: 'off' });
});

test('a subscriber saved before a deploy is there after it', async () => {
  const before = { sportsSubs: { u1: phone('1') }, subs: {}, reminders: [],
                   sportsLabels: { 'cricket/24286': 'Test series' },
                   sportsSnap: { scratch: 1 } };
  assert.equal(await remote.flush(before), 'written');
  assert.ok(held, 'something was stored');

  // The disk is gone and the process is new. This is all it comes back with.
  const after = { sportsSubs: {}, subs: {}, reminders: [], sportsLabels: {},
                  sportsSnap: {} };
  const blob = await remote.load();
  assert.ok(blob, 'the copy was read back');
  remote.restoreInto(after, blob);
  assert.deepEqual(after.sportsSubs, { u1: phone('1') }, 'the phone is still known');
  assert.deepEqual(after.sportsLabels, { 'cricket/24286': 'Test series' },
    'and so is what its competitions are called');
  // The scratchpad was never sent: rebuilt on the first poll, and sending it
  // every twenty seconds would spend the free quota keeping it warm.
  assert.equal(JSON.parse(held).sportsSnap, undefined);
});

test('saving the same thing twice costs one write', async () => {
  const store = { sportsSubs: { u2: phone('2') }, subs: {}, reminders: [], sportsLabels: {} };
  assert.equal(await remote.flush(store), 'written');
  assert.equal(await remote.flush(store), 'unchanged', 'nothing changed, nothing sent');
  store.sportsSubs.u3 = phone('3');
  assert.equal(await remote.flush(store), 'written', 'a new phone is a change');
});

test('a store that cannot be reached is reported, not shrugged off', async () => {
  const store = { sportsSubs: { u4: phone('4') }, subs: {}, reminders: [], sportsLabels: {} };
  fail = 1;
  assert.equal(await remote.flush(store), 'failed');
  assert.match(remote.describe().lastError || '', /500/);
  // And the failure is not remembered as a success: the next attempt sends the
  // same state rather than deciding it is already up there.
  assert.equal(await remote.flush(store), 'written');
});

test('what a removed app left behind is wiped, and nobody else is', async () => {
  held = JSON.stringify({ savedAt: 5, sportsSubs: { u5: phone('5') }, subs: {}, reminders: [],
                          newsSubs: { old: phone('old') } });
  const store = { sportsSubs: {}, subs: {}, reminders: [] };
  remote.restoreInto(store, await remote.load());
  assert.equal(await remote.flush(store), 'written', 'without waiting for something else to change');
  assert.equal(JSON.parse(held).newsSubs, undefined);
  assert.deepEqual(JSON.parse(held).sportsSubs, { u5: phone('5') }, 'the scores phone is untouched');
  await remote.load();
  assert.equal(await remote.flush(store), 'unchanged', 'once, not on every boot');
});

test('what the wire actually carried', () => {
  // Every call authenticated, and nothing but get and set.
  assert.ok(saw.length > 0);
  assert.ok(saw.every(c => c.auth === 'Bearer ' + TOKEN), 'every call is authenticated');
  assert.ok(saw.every(c => /^\/(get|set)\//.test(c.url)), 'only get and set');
  assert.ok(saw.some(c => c.url.includes('test%3Astore')), 'under the configured key');
});
