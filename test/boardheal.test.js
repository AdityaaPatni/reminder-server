'use strict';
/* A phone whose record came back empty.

   The server keeps subscribers on a disk a redeploy wipes. Opening the app
   re-registers the phone, and if that POST carries no list — the app had not
   yet read its own off storage — the record exists, holds a working push
   subscription, and follows nothing. Every board request after that was
   answered from that empty record and the list the phone sent with it
   ignored: an empty board, a poller with nothing to watch, no alert that
   could ever fire, and a /health that reported one healthy subscriber with
   push working.

   The real routes are mounted on a real server; only ESPN is replaced, so
   nothing here touches the network. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService } = require('../backend/sports.js');
const { football } = require('./helpers.js');

let base, server, store;

before(async () => {
  const app = express();
  app.use(express.json());
  store = { sportsSubs: {}, sportsSnap: {}, sportsDetail: {} };
  const svc = createSportsService({
    store,
    persist: () => {},
    discovery: {
      competitions: async () => [],
      leaguesForTeams: async () => [],
      scanLeagues: async () => [],
      fixtures: async () => [],
    },
    leagueEvents: async () => [football()],
  });
  svc.register(app);
  server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(r => server.close(r)));
beforeEach(() => { store.sportsSubs = {}; });

const SUB = { endpoint: 'https://example.invalid/x', keys: { p256dh: 'a', auth: 'b' } };
const subscribe = (userId, prefs) => fetch(base + '/sports/subscribe', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ userId, subscription: SUB, prefs }),
});
const myBoard = (userId, prefs) => fetch(base + '/sports/my-board?userId=' +
  userId + '&prefs=' + encodeURIComponent(JSON.stringify(prefs))).then(r => r.json());

const MINE = { leagues: ['soccer/eng.1', 'soccer/esp.1'], follow: { football: ['359'], cricket: [] } };

test('a record that came back empty takes the list the phone is carrying', async () => {
  await subscribe('u1', {});
  assert.equal(store.sportsSubs.u1.prefs.leagues.length, 0, 'empty, as after a redeploy');

  const board = await myBoard('u1', MINE);
  assert.ok(board.events.length, 'the board is not empty');
  // Written back, not just used for this one answer: the poller reads the
  // record, never the query string.
  assert.deepEqual(store.sportsSubs.u1.prefs.leagues, MINE.leagues);
  assert.deepEqual(store.sportsSubs.u1.prefs.follow.football, ['359']);
});

test('a record that holds a list keeps it, whatever a request carries', async () => {
  await subscribe('u2', MINE);
  await myBoard('u2', { leagues: ['soccer/ita.1'], follow: {} });
  assert.deepEqual(store.sportsSubs.u2.prefs.leagues, MINE.leagues);
});

test('a phone the server has never heard of is still answered, and told so', async () => {
  const board = await myBoard('nobody', MINE);
  assert.ok(board.events.length, 'answered from what the phone sent');
  assert.equal(board.knowsYou, false, 'and told to register itself again');
  assert.equal(store.sportsSubs.nobody, undefined, 'without inventing a record for it');
});

test('an empty record and an empty request stay empty', async () => {
  await subscribe('u3', {});
  const board = await myBoard('u3', {});
  assert.deepEqual(board.events, []);
  assert.deepEqual(store.sportsSubs.u3.prefs.leagues, []);
});

test('a one-off match follow is enough to count as a list', async () => {
  await subscribe('u4', {});
  await myBoard('u4', { leagues: [], follow: {}, matches: [{ id: '401', league: 'soccer/eng.1', at: Date.now() }] });
  assert.deepEqual(store.sportsSubs.u4.prefs.matches.map(m => m.id), ['401']);
});
