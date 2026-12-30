'use strict';
/**
 * The two things this app does when it is going wrong: find another way in,
 * and tell somebody.
 *
 * These matter more than the tests of the happy path, because the happy path
 * announces itself. A scoreboard that has quietly stopped being understood
 * looks exactly like a quiet afternoon, which is the whole reason any of this
 * code exists.
 */

const test = require('node:test');
const assert = require('node:assert');

const { createDiag } = require('../backend/diag.js');
const sports = require('../backend/sports.js');

/* ------------------------------------------------------------- the ring */

test('the same fault twice is one problem that happened twice', () => {
  let t = 1000;
  const d = createDiag({ now: () => t });
  d.note('feed', 'soccer/eng.1', 'HTTP 503');
  t = 5000;
  d.note('feed', 'soccer/eng.1', 'HTTP 503');
  const items = d.list();
  assert.equal(items.length, 1, 'one problem, not two');
  assert.equal(items[0].count, 2);
  assert.equal(items[0].first, 1000, 'it started when it started');
  assert.equal(items[0].last, 5000, 'and it is still going');
  assert.equal(items[0].forMs, 4000);
});

test('a fault that changes shape keeps the newer shape', () => {
  const d = createDiag();
  d.note('feed', 'cricket/8044', 'HTTP 503');
  d.note('feed', 'cricket/8044', '7 matches, none parsed');
  assert.equal(d.list()[0].detail, '7 matches, none parsed');
});

test('different leagues failing are different problems', () => {
  const d = createDiag();
  d.note('feed', 'soccer/eng.1', 'HTTP 503');
  d.note('feed', 'soccer/esp.1', 'HTTP 503');
  assert.equal(d.list().length, 2);
});

test('something that stops going wrong stops being listed', () => {
  const d = createDiag();
  d.note('feed', 'soccer/eng.1', 'HTTP 503');
  assert.ok(d.standing('feed', 'soccer/eng.1'));
  assert.equal(d.clear('feed', 'soccer/eng.1'), true);
  assert.equal(d.list().length, 0);
  assert.equal(d.standing('feed', 'soccer/eng.1'), null);
});

test('the ring drops the quietest problem, not the newest', () => {
  let t = 0;
  const d = createDiag({ now: () => t, max: 3 });
  d.note('a', '1', 'x'); t = 10;
  d.note('b', '2', 'x'); t = 20;
  d.note('c', '3', 'x'); t = 30;
  // 'a' has gone quietest; it is the one that should go.
  d.note('d', '4', 'x');
  const areas = d.list().map(r => r.area).sort();
  assert.deepEqual(areas, ['b', 'c', 'd']);
  assert.equal(d.dropped, 1);
});

test('a runaway message cannot fill the record', () => {
  const d = createDiag();
  d.note('client', 'page', 'x'.repeat(10000));
  const got = d.list()[0];
  assert.ok(got.detail.length <= 400, 'clipped, got ' + got.detail.length);
  assert.ok(got.detail.endsWith('\u2026'), 'and says it was clipped');
});

test('the record survives a deploy', () => {
  const a = createDiag();
  a.note('feed', 'soccer/eng.1', 'HTTP 503');
  a.note('client', 'promise', 'undefined is not a function');
  const b = createDiag();
  assert.equal(b.load(a.dump()), true);
  assert.equal(b.list().length, 2);
  assert.equal(b.list().find(r => r.area === 'feed').detail, 'HTTP 503');
});

test('junk handed to load is refused rather than believed', () => {
  const d = createDiag();
  d.note('feed', 'x', 'y');
  assert.equal(d.load(null), false);
  assert.equal(d.load({ v: 99, items: [] }), false);
  assert.equal(d.load({ v: 1, items: 'nope' }), false);
  assert.equal(d.list().length, 1, 'and the good record is left alone');
});

/* ------------------------------------------------- reading a scoreboard */

const { readScoreboard, mirrorUrl } = sports;

const twoSides = id => ({
  id,
  date: new Date().toISOString(),
  competitions: [{
    id,
    competitors: [
      { id: '1', homeAway: 'home', score: '1', team: { id: '1', displayName: 'Arsenal', abbreviation: 'ARS' } },
      { id: '2', homeAway: 'away', score: '0', team: { id: '2', displayName: 'Liverpool', abbreviation: 'LIV' } },
    ],
    status: { type: { state: 'in', shortDetail: "67'" } },
  }],
  status: { type: { state: 'in', shortDetail: "67'" } },
});

test('a normal scoreboard is read', () => {
  const got = readScoreboard('soccer/eng.1', { events: [twoSides('401')] });
  assert.equal(got.ok, true);
  assert.equal(got.events.length, 1);
});

test('a competition with no match today is not a failure', () => {
  // Most competitions have no match on most days. Treating a quiet Tuesday
  // as breakage would cry wolf every week until nobody believed it.
  const got = readScoreboard('soccer/eng.1', { events: [] });
  assert.equal(got.ok, true);
  assert.deepEqual(got.events, []);
});

test('a scoreboard with no events array at all is a failure', () => {
  const got = readScoreboard('soccer/eng.1', {});
  assert.equal(got.ok, false);
  assert.match(got.why, /no events array/);
});

test('matches we can no longer parse is a failure, not an empty day', () => {
  // The dangerous one: 200 OK, JSON, events present, shape moved. Without
  // this the app shows an empty board and looks like a quiet afternoon.
  const moved = { id: '401', competitions: [{ competitors: [] }] };
  const got = readScoreboard('soccer/eng.1', { events: [moved, moved] });
  assert.equal(got.ok, false);
  assert.match(got.why, /2 matches, none parsed/);
});

test('the mirror is asked for the same competition, split the way it wants', () => {
  assert.equal(mirrorUrl('soccer/eng.1'),
    'https://cdn.espn.com/core/soccer/scoreboard?xhr=1&league=eng.1');
  assert.equal(mirrorUrl('cricket/8044'),
    'https://cdn.espn.com/core/cricket/scoreboard?xhr=1&league=8044');
  assert.equal(mirrorUrl('nonsense'), null, 'nothing to split, nothing to ask');
});

test('a stranger posting junk cannot push real faults off the list', () => {
  const d = createDiag();
  d.note('feed', 'soccer/eng.1', 'HTTP 503');
  for (let i = 0; i < 500; i++) d.note('client', 'junk ' + i, 'x');
  assert.ok(d.standing('feed', 'soccer/eng.1'), 'the real one is still there');
  assert.ok(d.list().length <= 21, 'and the junk kept to its share');
});

/* ---------------------------------------- the real poller, a fake ESPN */

const MIN = 60 * 1000;
const webpush = require('../backend/node_modules/web-push');

/**
 * Stands in for the network. `primary`, `mirror` and `header` each hold the
 * body to answer with, or a number for an HTTP error.
 */
function fakeEspn(t, league = 'soccer/eng.1') {
  const net = { primary: { events: [twoSides('401')] }, mirror: { events: [twoSides('401')] },
    header: { sports: [{ leagues: [] }] }, asked: { primary: 0, mirror: 0, header: 0 } };
  const pushed = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const door = url.includes('/scoreboard/header') ? 'header' : url.includes('cdn.espn') ? 'mirror' : 'primary';
    net.asked[door] += 1;
    const body = net[door];
    if (typeof body === 'number') return new Response('no', { status: body });
    return Response.json(door === 'mirror' ? { content: { sbData: body } } : body);
  });
  t.mock.method(webpush, 'sendNotification', async (_s, body) => { pushed.push(JSON.parse(body)); });
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 30, 12) });
  const wipe = () => {
    sports.__lastFull.clear(); sports.__liveCache.clear();
    for (const r of sports.diag.list()) sports.diag.clear(r.area, r.subject);
  };
  wipe(); t.after(wipe);
  return { net, pushed, league, tick: ms => t.mock.timers.tick(ms) };
}

const phone = (prefs = {}) => ({ subscription: { endpoint: 'https://push/a' },
  prefs: { leagues: ['soccer/eng.1'], follow: { cricket: [], football: [] }, ...prefs } });
const build = (rec, store = {}) => {
  store.sportsSubs = { a: rec };
  return { store, svc: sports.createSportsService({ store, persist: () => {} }) };
};
/** Sweep every three minutes for this long. */
async function sweepFor(svc, tick, ms) {
  for (let gone = 0; gone < ms; gone += 3 * MIN) { await svc.poll(); tick(3 * MIN); }
}
const health = pushed => pushed.filter(p => p.kind === 'health').map(p => p.title);

test('with the primary shut the mirror answers, and it goes on the record', async t => {
  const { net } = fakeEspn(t);
  net.primary = 503;
  assert.equal((await sports.__fetchLeagueFrom('soccer/eng.1')).length, 1);
  assert.equal(sports.diag.standing('feed', 'soccer/eng.1').extra, 'mirror answered');
  net.primary = { events: [] };
  await sports.__fetchLeagueFrom('soccer/eng.1');
  assert.equal(sports.diag.standing('feed', 'soccer/eng.1'), null, 'and comes off when it recovers');
});

test('a reshaped primary falls through to the mirror; a healthy one never troubles it', async t => {
  const { net } = fakeEspn(t);
  await sports.__fetchLeagueFrom('soccer/eng.1');
  assert.equal(net.asked.mirror, 0);
  net.primary = { events: [{ id: '401', competitions: [{ competitors: [] }] }] };
  assert.equal((await sports.__fetchLeagueFrom('soccer/eng.1')).length, 1);
  assert.match(sports.diag.standing('feed', 'soccer/eng.1').detail, /none parsed/);
});

test('both doors shut is an error that says what happened at each', async t => {
  const { net } = fakeEspn(t);
  net.primary = 503; net.mirror = { hello: 1 };
  await assert.rejects(() => sports.__fetchLeagueFrom('soccer/eng.1'), /primary: HTTP 503; mirror: no events/);
});

test('a cricket match the mirror leaves out stays on the board', async t => {
  // The mirror really does this: it has been seen to omit a match in play.
  const { net } = fakeEspn(t);
  net.primary = { events: [twoSides('1'), twoSides('2')] };
  await sports.__fetchLeagueFrom('cricket/8044');
  net.primary = 503; net.mirror = { events: [twoSides('1')] };
  const ids = (await sports.__fetchLeagueFrom('cricket/8044')).map(e => e.id);
  assert.deepEqual(ids, ['1', '2']);
});

test('a screen gets the old board for twenty minutes, and no longer', async t => {
  const { net, tick } = fakeEspn(t);
  const { svc } = build(phone());
  await svc.leagueEvents('soccer/eng.1');
  net.primary = net.mirror = 503;
  for (let i = 0; i < 6; i++) { tick(3 * MIN); assert.equal((await svc.leagueEvents('soccer/eng.1')).length, 1); }
  tick(3 * MIN);
  await assert.rejects(() => svc.leagueEvents('soccer/eng.1'), 'reading it must not renew its age');
});

test('an old board never makes a dead feed look healthy to the poller', async t => {
  const { net, tick } = fakeEspn(t);
  const { svc } = build(phone());
  await svc.poll();
  net.primary = net.mirror = 503;
  await sweepFor(svc, tick, 18 * MIN);
  assert.equal(svc.status().feedOk, false);
  // Not just feedOk, which a short cadence can trip by itself: the last good
  // poll must still be the one before the outage.
  assert.equal(svc.status().pollOkAgo, 18 * 60);
  assert.equal(svc.__health.failedSweeps, 6);
});

test('a real outage is told once, quietly, and so is the recovery', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone());
  await svc.poll();
  net.primary = net.mirror = 503;
  await sweepFor(svc, tick, 18 * MIN);
  assert.deepEqual(health(pushed), [], 'not before twenty minutes');
  await sweepFor(svc, tick, 90 * MIN);
  assert.deepEqual(health(pushed), ['Scores are not updating']);
  assert.equal(pushed.find(p => p.kind === 'health').quiet, true, 'the word the worker reads');
  net.primary = { events: [] };
  await sweepFor(svc, tick, 9 * MIN);
  assert.deepEqual(health(pushed), ['Scores are not updating', 'Scores are back']);
});

test('a blip is not announced, nor its end', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone());
  net.primary = net.mirror = 503;
  await sweepFor(svc, tick, 12 * MIN);
  net.primary = { events: [] };
  await sweepFor(svc, tick, 30 * MIN);
  assert.deepEqual(health(pushed), []);
});

test('waking from a long sleep to one failed sweep is not an outage', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone());
  net.primary = net.mirror = 503;
  await sweepFor(svc, tick, 9 * MIN);
  tick(5 * 60 * MIN);
  await sweepFor(svc, tick, 9 * MIN);
  assert.deepEqual(health(pushed), []);
});

test('quiet hours hold the news back until they end', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone({ quiet: { on: true, from: 11, to: 14 }, tz: 0 }));   // it is 12:00
  net.primary = net.mirror = 503;
  await sweepFor(svc, tick, 90 * MIN);
  assert.deepEqual(health(pushed), []);
  await sweepFor(svc, tick, 60 * MIN);
  assert.deepEqual(health(pushed), ['Scores are not updating']);
});

test('somebody who follows only a team is told when the lookup for it dies', async t => {
  // No competition can be worked out, so nothing is polled. That used to be
  // indistinguishable from an account that follows nothing.
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone({ leagues: [], follow: { cricket: ['6'], football: [] } }));
  net.header = 503;
  await sweepFor(svc, tick, 30 * MIN);
  assert.equal(svc.status().feedOk, false);
  assert.deepEqual(health(pushed), ['Scores are not updating']);
  assert.ok(sports.diag.standing('discovery', 'cricket'));
});

test('an account that follows nothing is never told anything', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { svc } = build(phone({ leagues: [] }));
  net.primary = net.mirror = net.header = 503;
  await sweepFor(svc, tick, 60 * MIN);
  assert.equal(svc.status().feedOk, true);
  assert.deepEqual(health(pushed), []);
});

test('a deploy mid-outage keeps the record and does not repeat the news', async t => {
  const { net, pushed, tick } = fakeEspn(t);
  const { DURABLE } = require('../backend/remoteStore.js');
  const first = build(phone());
  net.primary = net.mirror = 503;
  await sweepFor(first.svc, tick, 30 * MIN);
  // Only what is named durable comes back from off the box.
  const kept = JSON.parse(JSON.stringify(Object.fromEntries(DURABLE.map(k => [k, first.store[k]]))));
  assert.ok(createDiag().load(kept.sportsDiag), 'the fault list is among it');
  const second = build(phone(), kept);
  await sweepFor(second.svc, tick, 60 * MIN);
  assert.equal(health(pushed).length, 1);
});

test('an outage does not spend the free store on every sweep', async t => {
  const { net, tick } = fakeEspn(t);
  const { store, svc } = build(phone());
  net.primary = net.mirror = 503;
  const seen = new Set();
  for (let i = 0; i < 60; i++) { await svc.poll(); seen.add(JSON.stringify([store.sportsDiag, store.sportsWatch])); tick(MIN); }
  assert.ok(seen.size <= 4, 'an hour of failure changed the durable half ' + seen.size + ' times');
});

test('the phone can report a fault, briefly, and it can be read back', async t => {
  const { svc } = build(phone());
  const express = require('../backend/node_modules/express');
  const app = express(); app.use(express.json()); svc.register(app);
  const server = app.listen(0, '127.0.0.1'); t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = body => fetch(base + '/sports/client-error', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await send({ where: 'window', message: 'x is undefined' })).status, 200);
  assert.equal((await send({ where: 'window', message: 'y is undefined' })).status, 200);
  assert.equal((await send({ message: { a: 1 } })).status, 400);
  const got = await (await fetch(base + '/sports/diagnostics')).json();
  assert.equal(got.items.filter(i => i.area === 'client').length, 2, 'two errors, two entries');
  let last; for (let i = 0; i < 65; i++) last = await send({ message: 'again' });
  assert.equal(last.status, 429, 'rationed');
  for (const r of sports.diag.list()) sports.diag.clear(r.area, r.subject);
});
