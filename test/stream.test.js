'use strict';
/* The stream behind a sheet left open on a live match.

   A sheet used to run a timer of its own, which cannot know when the server
   last asked ESPN anything: two unaligned cadences stack up and a goal sits
   unseen on a screen somebody is looking at. These check the other end of the
   wire -- that it opens with what is already known, says nothing when nothing
   has changed, and that holding it open is itself a reason to poll faster.
   The real routes are mounted on a real server; only the feed is replaced. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require(require.resolve('express', { paths: [path.join(__dirname, '../backend')] }));
const { createSportsService } = require('../backend/sports.js');
const { football } = require('./helpers.js');

let base, server, svc, board;
// A stream is a socket that stays open on purpose, and server.close waits for
// every one of them. The test holds the list so it can hang up for real.
const sockets = new Set();

before(async () => {
  const app = express();
  svc = createSportsService({
    store: { sportsSubs: { u1: { subscription: { endpoint: 'https://x/1' },
      prefs: { leagues: ['soccer/eng.1'], football: {}, cricket: {} } } } },
    persist: () => {},
    discovery: { competitions: async () => [], leaguesForTeams: async () => [],
                 scanLeagues: async () => [], fixtures: async () => [] },
    leagueEvents: async () => board,
  });
  svc.register(app);
  server = http.createServer(app);
  server.on('connection', sock => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => {
  for (const sock of sockets) sock.destroy();
  return new Promise(r => server.close(r));
});

/** Open a stream and collect the frames it sends, until it is let go. */
async function listen(query) {
  const ctrl = new AbortController();
  const res = await fetch(base + '/sports/stream?' + query, { signal: ctrl.signal });
  const frames = [];
  if (res.status === 200) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let cut;
          while ((cut = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            const line = chunk.split('\n').find(l => l.startsWith('data: '));
            if (line) frames.push(JSON.parse(line.slice(6)));
          }
        }
      } catch (_) { /* the test let go */ }
    })();
  }
  const settle = () => new Promise(r => setTimeout(r, 120));
  await settle();
  return { status: res.status, frames, settle, stop: () => { try { ctrl.abort(); } catch (_) {} } };
}

const pollNow = () => fetch(base + '/sports/poll-now', { method: 'POST' }).then(r => r.json());

test('a stream needs to know which match it is for', async () => {
  board = [football()];
  assert.equal((await listen('league=soccer/eng.1')).status, 400);
  assert.equal((await listen('id=401')).status, 400);
});

test('it opens with the score it already knows', async () => {
  board = [football()];
  await pollNow();                       // so there is something cached to send
  const s = await listen('league=soccer/eng.1&id=401');
  assert.equal(s.status, 200);
  assert.equal(s.frames.length, 1, 'one frame, straight away');
  assert.equal(s.frames[0].id, '401');
  assert.equal(s.frames[0].line, 'ARS 1–0 CHE', 'with the score worked out for it');
  s.stop();
});

test('a score that moves goes down the wire; one that does not, does not', async () => {
  board = [football()];
  await pollNow();
  const s = await listen('league=soccer/eng.1&id=401');
  const first = s.frames.length;

  // Nothing has happened. The poller has still run, and still has nothing to say.
  await pollNow();
  await s.settle();
  assert.equal(s.frames.length, first, 'silence is the right answer to no news');

  const scored = football();
  scored.score = [2, 0];
  scored.teams[0].score = '2';
  scored.clock = "71'";
  board = [scored];
  await pollNow();
  await s.settle();
  assert.equal(s.frames.length, first + 1, 'and a goal is not');
  assert.equal(s.frames[s.frames.length - 1].line, 'ARS 2–0 CHE');
  assert.equal(s.frames[s.frames.length - 1].clock, "71'");
  s.stop();
});

test('a match nobody is watching is not streamed to', async () => {
  board = [football()];
  await pollNow();
  const s = await listen('league=soccer/eng.1&id=999');       // some other match
  assert.equal(s.status, 200, 'the stream opens -- the match may yet appear');
  assert.equal(s.frames.length, 0, 'but nothing is known about it');
  s.stop();
});

test('watching a match is itself a reason to poll faster', async () => {
  // The fast tier is otherwise for a match followed by hand. A sheet held open
  // on one is the same statement, made with a thumb instead of a setting.
  board = [football()];
  const idle = svc.__cadenceSeconds(0, 1);
  const s = await listen('league=soccer/eng.1&id=401');
  await pollNow();
  const watched = svc.__cadenceSeconds();
  s.stop();
  for (let i = 0; i < 10 && svc.status().streams; i++) await s.settle();
  assert.ok(watched < idle, `watched ${watched}s should be faster than ${idle}s`);
});

test('the status page counts the sheets held open', async () => {
  // Each one pulls its match into the fastest tier, so this is also the
  // answer to "why is it asking ESPN every eight seconds".
  board = [football()];
  assert.equal(svc.status().streams, 0, 'nothing open to begin with');
  const s = await listen('league=soccer/eng.1&id=401');
  assert.equal(svc.status().streams, 1, 'one open sheet');
  s.stop();
  for (let i = 0; i < 10 && svc.status().streams; i++) await s.settle();
  assert.equal(svc.status().streams, 0, 'and none once it is closed');
});
