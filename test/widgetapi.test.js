'use strict';
/* The endpoint behind the Home Screen widget.

   A widget is drawn by iOS on its own schedule with no script running between
   redraws, so it cannot work anything out for itself: whatever the tile shows
   has to arrive already decided. These check the deciding. The real routes are
   mounted on a real server; only ESPN is replaced, so nothing here touches the
   network. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
// express is a dependency of the server, which keeps its own node_modules;
// this test suite has none of its own.
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService } = require('../backend/sports.js');
const { football, cricket } = require('./helpers.js');

let base, server, board;

before(async () => {
  const app = express();
  const svc = createSportsService({
    store: { sportsSubs: {} },
    persist: () => {},
    // Discovery and the feed both stubbed: the test is about what the endpoint
    // makes of the matches, not about what is on today.
    discovery: {
      competitions: async () => [],
      leaguesForTeams: async () => [],
      scanLeagues: async () => [],
      fixtures: async () => [],
    },
    leagueEvents: async () => board,
  });
  svc.register(app);
  server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => new Promise(r => server.close(r)));

const get = async q => {
  const res = await fetch(base + '/sports/widget?' + q);
  return { status: res.status, body: await res.json() };
};
const mine = 'prefs=' + encodeURIComponent(JSON.stringify({ leagues: ['soccer/eng.1'] }));

test('it will not guess whose board you want', async () => {
  board = [football()];
  const { status } = await get(mine);
  assert.equal(status, 400);
});

test('a live match arrives with its score and its clock', async () => {
  board = [football()];
  const { body } = await get('user=u1&' + mine);
  assert.equal(body.matches.length, 1);
  const m = body.matches[0];
  assert.equal(m.live, true);
  assert.equal(m.when, "27'");
  assert.equal(m.a.abbr, 'ARS');
  assert.equal(m.a.score, '1');
  assert.equal(m.b.score, '0');
  assert.equal(body.live, 1);
});

test('the home side comes first, whatever order ESPN sent', async () => {
  const away = football();
  away.teams = [away.teams[1], away.teams[0]];        // Chelsea listed first
  board = [away];
  const { body } = await get('user=u1&' + mine);
  assert.equal(body.matches[0].a.abbr, 'ARS', 'Arsenal are at home');
});

test('a match that has not kicked off carries no score', async () => {
  // ESPN scores a fixture 0-0 from the moment it is listed. On a tile with no
  // other context that reads as a goalless draw already in progress.
  board = [football({ state: 'pre', clock: '', detail: '', teams: football().teams })];
  const { body } = await get('user=u1&' + mine);
  const m = body.matches[0];
  assert.equal(m.live, false);
  assert.equal(m.a.score, '', 'no score before kick-off');
  assert.equal(m.b.score, '');
  assert.equal(body.live, 0);
});

test('a finished match says so', async () => {
  board = [football({ state: 'post', detail: 'FT', clock: '' })];
  const { body } = await get('user=u1&' + mine);
  assert.equal(body.matches[0].done, true);
  assert.equal(body.matches[0].when, 'FT');
});

test('cricket keeps its own order and marks who is batting', async () => {
  board = [cricket()];
  const { body } = await get('user=u1&prefs=' +
    encodeURIComponent(JSON.stringify({ leagues: ['cricket/24286'] })));
  const m = body.matches[0];
  assert.equal(m.sport, 'cricket');
  assert.equal(m.a.abbr, 'IND');
  assert.equal(m.a.score, '120/3');
  assert.equal(m.b.score, '', 'Sri Lanka have not batted');
});

test('only as many matches as the tile asked for', async () => {
  board = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => football({ id: 'm' + i }));
  for (const [n, want] of [[1, 1], [3, 3], [6, 6], [99, 8]]) {
    const { body } = await get('user=u1&n=' + n + '&' + mine);
    assert.equal(body.matches.length, want, 'n=' + n);
  }
});

test('live matches come before the rest, as they do in the app', async () => {
  board = [
    // Within the fixture window: further out than that and the board hides it.
    football({ id: 'later', state: 'pre', date: new Date(Date.now() + 2 * 86400000).toISOString() }),
    football({ id: 'done', state: 'post' }),
    football({ id: 'now', state: 'in' }),
  ];
  const { body } = await get('user=u1&n=3&' + mine);
  assert.deepEqual(body.matches.map(m => m.id), ['now', 'later', 'done']);
});

test('each match carries a link back to itself', async () => {
  board = [football()];
  const { body } = await get('user=u1&' + mine);
  assert.match(body.matches[0].url, /^\/sports\.html\?i=401&m=soccer%2Feng\.1/);
});

/* Whether the server can actually reach a phone.

   A record in sportsSubs can hold someone's choices without holding a push
   subscription — after a redeploy wipes the disk, say. The poller skips such a
   record, so no notification can ever be sent for it. If the app is told it is
   subscribed anyway, both of the paths that would hand the subscription back
   stay shut, and it sits showing "updates are on" in permanent silence. */
test('a record with no push subscription is not called subscribed', async () => {
  const app = express();
  app.use(express.json());            // as the real server does
  const subs = {
    reachable: { subscription: { endpoint: 'https://push/a' }, prefs: { leagues: ['soccer/eng.1'] } },
    // Choices kept, but nothing to send to.
    orphan: { prefs: { leagues: ['soccer/eng.1'] } },
  };
  const svc = createSportsService({
    store: { sportsSubs: subs },
    persist: () => {},
    discovery: {
      competitions: async () => [], leaguesForTeams: async () => [],
      scanLeagues: async () => [], fixtures: async () => [],
    },
    leagueEvents: async () => [football()],
  });
  svc.register(app);
  const srv = http.createServer(app);
  await new Promise(r => srv.listen(0, r));
  const at = 'http://127.0.0.1:' + srv.address().port;
  try {
    const live = await (await fetch(at + '/sports/prefs?userId=reachable')).json();
    assert.equal(live.subscribed, true);

    const dead = await (await fetch(at + '/sports/prefs?userId=orphan')).json();
    assert.equal(dead.subscribed, false, 'no subscription, not subscribed');
    assert.deepEqual(dead.prefs.leagues, ['soccer/eng.1'], 'but the choices are still there');

    // The board says the same, which is what makes the app hand its
    // subscription back without anybody tapping anything.
    const board = await (await fetch(at + '/sports/my-board?userId=orphan')).json();
    assert.equal(board.knowsYou, false);
    assert.equal(board.events.length, 1, 'and the board is still drawn from the kept choices');
  } finally { await new Promise(r => srv.close(r)); }
});

/* Saying hello must not erase what you follow.

   Re-registering sends the phone's whole prefs object. A phone that has lost
   its own copy sends empty lists, and spreading those over a good record wipes
   it: the server then follows nothing, polls nothing and goes quiet, and the
   phone cannot put it back because it has nothing to put. That is how a real
   account went silent. */
test('re-registering with an empty list does not wipe the stored follows', async () => {
  const app = express();
  app.use(express.json());            // as the real server does
  const subs = {
    u: {
      subscription: { endpoint: 'https://push/old' },
      prefs: {
        leagues: ['soccer/eng.1', 'cricket/8828'],
        follow: { football: ['359'], cricket: [] },
        matches: [{ id: '401', league: 'soccer/eng.1' }],
      },
    },
  };
  const svc = createSportsService({
    store: { sportsSubs: subs }, persist: () => {},
    discovery: {
      competitions: async () => [], leaguesForTeams: async () => [],
      scanLeagues: async () => [], fixtures: async () => [],
    },
    leagueEvents: async () => [],
  });
  svc.register(app);
  const srv = http.createServer(app);
  await new Promise(r => srv.listen(0, r));
  const at = 'http://127.0.0.1:' + srv.address().port;
  try {
    const res = await fetch(at + '/sports/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'u',
        subscription: { endpoint: 'https://push/new' },
        prefs: { leagues: [], follow: { football: [], cricket: [] }, matches: [], digestMinutes: 15 },
      }),
    });
    const body = await res.json();
    assert.deepEqual(body.prefs.leagues, ['soccer/eng.1', 'cricket/8828'], 'competitions kept');
    assert.deepEqual(body.prefs.follow.football, ['359'], 'teams kept');
    assert.equal(body.prefs.matches.length, 1, 'single matches kept');
    // Everything else the phone sent is still taken, and so is the new endpoint.
    assert.equal(body.prefs.digestMinutes, 15, 'other settings still come from the phone');
    assert.equal(subs.u.subscription.endpoint, 'https://push/new');
  } finally { await new Promise(r => srv.close(r)); }
});

test('a real change to what you follow still goes through', async () => {
  // The guard must only catch an empty list, never a deliberate edit.
  const app = express();
  app.use(express.json());            // as the real server does
  const subs = { u: { subscription: { endpoint: 'https://push/a' }, prefs: { leagues: ['soccer/eng.1'] } } };
  const svc = createSportsService({
    store: { sportsSubs: subs }, persist: () => {},
    discovery: {
      competitions: async () => [], leaguesForTeams: async () => [],
      scanLeagues: async () => [], fixtures: async () => [],
    },
    leagueEvents: async () => [],
  });
  svc.register(app);
  const srv = http.createServer(app);
  await new Promise(r => srv.listen(0, r));
  const at = 'http://127.0.0.1:' + srv.address().port;
  try {
    const res = await fetch(at + '/sports/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: 'u',
        subscription: { endpoint: 'https://push/a' },
        prefs: { leagues: ['cricket/8828'] },
      }),
    });
    assert.deepEqual((await res.json()).prefs.leagues, ['cricket/8828']);

    // And clearing one on purpose, which goes through /sports/prefs, still works.
    const cleared = await fetch(at + '/sports/prefs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'u', prefs: { leagues: [] } }),
    });
    assert.deepEqual((await cleared.json()).prefs.leagues, [], 'the app can still empty it');
  } finally { await new Promise(r => srv.close(r)); }
});
