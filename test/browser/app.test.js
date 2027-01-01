'use strict';
/* The four things that only exist in a browser: opening with no signal, the
   catch-up strip, the record of alerts the worker keeps, and whether anything
   on the page actually lines up. */
const { test, before, after, afterEach, describe } = require('node:test');
const assert = require('node:assert/strict');
const { serve, match, cricketMatch, LEAGUES, seed, playwright } = require('./harness.js');

const pw = playwright();
const H = 3600 * 1000;

describe('the app in a browser', { skip: pw ? false : 'playwright is not installed' }, () => {
  let site, browser;
  // Set by a test that needs a board of its own; cleared after each.
  let board = null;
  afterEach(() => {
    board = null;
  });

  before(async () => {
    site = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: {} },
      '/sports/my-board': () => board || { events: [match()], at: new Date().toISOString() },
    });
    browser = await pw.chromium.launch();
  });
  after(async () => { await browser.close(); await site.stop(); });

  const open = async (opts = {}) => {
    const ctx = await browser.newContext({
      ...pw.devices['iPhone 13'], colorScheme: 'dark', serviceWorkers: 'allow', ...opts,
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('crash', () => errors.push('the page crashed'));
    return { ctx, page, errors };
  };

  test('opens with the radio off and shows the last scores it had', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {}, {
      at: new Date().toISOString(),
      events: [match({ id: 'cached', line: 'CACHED 2-2 ROW' })],
    });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 25000 });

    const shelf = await page.evaluate(async () =>
      (await (await caches.open('sports-shell-v1')).keys()).map(r => new URL(r.url).pathname).sort());
    // The typefaces are part of the shell on purpose: without them a cold
    // start with no signal falls back to the system font, and the scoreboard
    // stops looking like itself exactly when it has least else to offer.
    assert.deepEqual(shelf, ['/fonts/archivo-var.woff2', '/fonts/bebas.woff2',
      '/scores-180.png', '/scores-192.png', '/sports-manifest.json', '/sports.html']);

    await ctx.setOffline(true);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load', timeout: 25000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.title(), 'Live Scores', 'the page itself came from the cache');
    assert.ok(await page.locator('.mrow').count() > 0, 'and it has scores on it');
    assert.match(await page.locator('#hsub').innerText(), /Offline/, 'and says so');
    assert.equal(await page.evaluate(async () => (await fetch('/scores-192.png')).status), 200);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('says what moved while you were away, but only if you were', async () => {
    for (const [age, expected] of [[3 * H, true], [5 * 60 * 1000, false]]) {
      const { ctx, page, errors } = await open();
      await seed(page, {}, {
        at: new Date(Date.now() - age).toISOString(),
        events: [match({ line: 'ARS 0-0 CHE' })],              // the board becomes 1-0
      });
      await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForTimeout(2500);
      assert.equal(await page.locator('#away').isVisible(), expected,
        expected ? 'three hours is away' : 'five minutes is not');
      if (expected) {
        const lines = await page.$$eval('#away li', ls => ls.map(l => l.textContent.replace(/\s+/g, ' ').trim()));
        assert.equal(lines.length, 1);
        assert.match(lines[0], /ARS 1-0 CHE was ARS 0-0 CHE/);
        await page.click('#away .x');
        assert.equal(await page.locator('#away').isVisible(), false, 'and can be dismissed');
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('says so when the server has lost the feed, and otherwise keeps quiet', async () => {
    const cases = [
      [{ feedOk: true, pushFailing: false }, null],
      [{ feedOk: false, pushFailing: false }, /Scores may be out of date/],
      [{ feedOk: true, pushFailing: true }, /Alerts are not arriving/],
    ];
    for (const [flags, expected] of cases) {
      const site2 = await serve({
        '/sports/leagues': LEAGUES,
        '/sports/prefs': { subscribed: true, prefs: {} },
        '/sports/my-board': () => ({ events: [match()], at: new Date().toISOString(), knowsYou: true, ...flags }),
      });
      const ctx = await browser.newContext({ ...pw.devices['iPhone 13'], colorScheme: 'dark' });
      const page = await ctx.newPage();
      await seed(page);
      await page.goto(site2.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForTimeout(2200);
      const shown = await page.locator('#trouble').isVisible();
      if (!expected) {
        assert.equal(shown, false, 'nothing to say, so nothing is said: ' + JSON.stringify(flags));
      } else {
        assert.equal(shown, true, 'expected a warning for ' + JSON.stringify(flags));
        assert.match((await page.locator('#trouble').innerText()).replace(/\s+/g, ' '), expected);
        assert.ok(await page.locator('.mrow').count() > 0, 'and the scores are still there');
      }
      await ctx.close();
      await site2.stop();
    }
  });

  test('keeps a record of every alert the worker shows', async () => {
    const { ctx, page, errors } = await open({ permissions: ['notifications'] });
    await seed(page);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 25000 });

    const cdp = await ctx.newCDPSession(page);
    const regs = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', e => regs.push(...(e.registrations || [])));
    await cdp.send('ServiceWorker.enable');
    await page.waitForTimeout(600);
    const reg = regs.find(r => r.scopeURL.startsWith(site.base) && !r.isDeleted);
    assert.ok(reg, 'the worker is registered');

    const push = d => cdp.send('ServiceWorker.deliverPushMessage',
      { origin: site.base, registrationId: reg.registrationId, data: JSON.stringify(d) });
    await push({ title: '⚽ Arsenal 1-0 Chelsea', body: 'Saka 27\'', id: '401',
                 league: 'soccer/eng.1', tab: 'timeline', icon: 'https://x/ars.png', ts: Date.now() });
    await page.waitForTimeout(500);
    await push({ title: '🏁 Full time: Arsenal 2-0 Chelsea', body: 'Premier League', id: '401',
                 league: 'soccer/eng.1', ts: Date.now() });
    await page.waitForTimeout(900);

    const log = await page.evaluate(async () => {
      const r = await (await caches.open('sports-cfg')).match('/__alerts');
      return r ? JSON.parse(await r.text()) : null;
    });
    assert.equal(log.length, 2);
    assert.match(log[0].title, /Full time/, 'newest first');
    assert.equal(log[1].icon, 'https://x/ars.png', 'the crest is kept');

    await page.click('.tabbar button[data-view="alerts"]');
    await page.waitForTimeout(700);
    assert.equal(await page.locator('#logPanel').isVisible(), true);
    const heads = await page.$$eval('#alertLog .ah', hs => hs.map(h => h.textContent.trim()));
    assert.deepEqual(heads, ['🏁 Full time: Arsenal 2-0 Chelsea', '⚽ Arsenal 1-0 Chelsea']);

    await page.click('#clearLog');
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#logPanel').isVisible(), false);
    assert.deepEqual(await page.evaluate(async () => {
      const r = await (await caches.open('sports-cfg')).match('/__alerts');
      return r ? JSON.parse(await r.text()) : null;
    }), [], 'and the worker forgot them too');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the timeline is the whole match, with the moments still standing out', async () => {
    // Goals and cards alone are a summary of a match; the commentary is an
    // account of one. They are the same feed at two grains, so they are one
    // list -- the ordinary minutes quieter, the moments keeping their weight.
    const key = [
      { id: 'g', kind: 'goal', typeText: 'Goal', text: 'Goal!', clock: "9'",
        teamId: '359', players: ['Alysson'] },
    ];
    const commentary = [
      { clock: "11'", text: 'Corner, Chelsea. Conceded by Gabriel.', kind: null, teamName: 'Chelsea', players: [] },
      { clock: "9'", text: 'Goal! Arsenal 1, Chelsea 0. Alysson header.', kind: 'goal', teamName: 'Arsenal', players: ['Alysson'] },
      { clock: "4'", text: 'Foul by Moisés Caicedo (Chelsea).', kind: null, teamName: 'Chelsea', players: [] },
    ];
    let payload = { event: match(), timeline: key, commentary, lineups: null, stats: null };
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => ({ at: new Date().toISOString(), events: [match()] }),
      '/sports/match': () => payload,
      '/sports/stream': { raw: res => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(': open\n\n');
      } },
    });
    try {
      const { ctx, page, errors } = await open();
      await seed(page, { leagues: ['soccer/eng.1'] });
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      await page.click('.mrow');
      await page.waitForSelector('.tlr');

      // The moments first; every line of it is one tap further.
      assert.equal(await page.locator('.tlr').count(), 1, 'the goal, and nothing in its way');
      await page.click('.pick[data-pick="all"]');
      assert.equal(await page.locator('.tlr').count(), 3, 'every line of the match');
      assert.equal(await page.locator('.tlr.said').count(), 2, 'two of them ordinary');
      const rows = await page.$$eval('.tlr', rs =>
        rs.map(r => ({ quiet: r.classList.contains('said'), text: r.innerText.replace(/\s+/g, ' ') })));
      assert.ok(!rows[1].quiet, 'the goal is not one of the quiet ones: ' + rows[1].text);
      assert.match(rows[1].text, /Alysson/);
      assert.match(rows[0].text, /Corner/);

      // The quiet ones are set smaller, which is the whole point of the pair
      // of them being in one list.
      const sizes = await page.$$eval('.tlr', rs =>
        rs.map(r => parseFloat(getComputedStyle(r.querySelector('.tlt')).fontSize)));
      assert.ok(sizes[0] < sizes[1], `ordinary ${sizes[0]}px should be smaller than a goal's ${sizes[1]}px`);

      // A competition whose feed carries no commentary still shows its goals.
      payload = { event: match(), timeline: key, commentary: null, lineups: null, stats: null };
      await page.click('#sheetClose');
      await page.waitForFunction(() => !document.querySelector('#sheet').classList.contains('open'));
      await page.click('.mrow');
      await page.waitForSelector('.tlr');
      await page.waitForFunction(() => document.querySelectorAll('.tlr').length === 1, null, { timeout: 4000 });
      assert.equal(await page.locator('.tlr.said').count(), 0, 'and nothing quiet to show');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('a sheet left open on a live match takes the score off a stream', async () => {
    // A timer of the sheet's own cannot know when the server last asked ESPN
    // anything, so two unaligned cadences stack up and a goal sits unseen on a
    // screen somebody is looking at. The sheet holds a stream instead.
    let held = null;                       // the open response, so the test can push
    // The server's own idea of the match. A real one answers /sports/match out
    // of the same cache the stream is fed from, so the two agree; a stub that
    // kept answering with the old score would undo the push a moment later and
    // prove nothing.
    let now = match();
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => ({ at: new Date().toISOString(), events: [now] }),
      '/sports/match': () => ({ event: now, timeline: [], lineups: null, stats: null }),
      '/sports/stream': {
        raw: (res, url) => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(': open\n\n');
          held = { res, league: url.searchParams.get('league'), id: url.searchParams.get('id') };
        },
      },
    });
    try {
      const { ctx, page, errors } = await open();
      await seed(page, { leagues: ['soccer/eng.1'] });
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      await page.click('.mrow');
      await page.waitForSelector('#sheet.open');
      // The sheet asks for its own match, and only once.
      await page.waitForFunction(() => false, null, { timeout: 1500 }).catch(() => {});
      assert.ok(held, 'the sheet opened a stream');
      assert.equal(held.league, 'soccer/eng.1');
      assert.equal(held.id, '401');

      // A goal, pushed down the stream rather than waited for.
      const scored = match({ line: 'ARS 2-0 CHE', clock: "71'", detail: "71'" });
      scored.teams[0].score = '2';
      now = scored;
      held.res.write('data: ' + JSON.stringify(scored) + '\n\n');
      await page.waitForFunction(() => openEvent && openEvent.line === 'ARS 2-0 CHE',
        null, { timeout: 4000 });
      const hero = (await page.locator('#sheetHero').innerText()).replace(/\s+/g, ' ');
      assert.match(hero, /2\s*[\u2013-]\s*0/, 'the sheet shows the new score: ' + hero);
      // And it got there without the sheet's own refresh having come round:
      // that runs every 20 seconds and this took less than four.
      assert.match(hero, /71/, 'the clock moved with it: ' + hero);

      // Closing the sheet lets go of it.
      await page.click('#sheetClose');
      await page.waitForFunction(() => !document.querySelector('#sheet').classList.contains('open'));
      await page.waitForFunction(() => false, null, { timeout: 800 }).catch(() => {});
      assert.equal(await page.evaluate(() => wireFor), '', 'and the stream is let go');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally {
      if (held) { try { held.res.end(); } catch (_) {} }
      await local.stop();
    }
  });

  test('an alert says how far behind play it was', async () => {
    // "It felt slow" cannot be argued with; "18s behind" can. The server says
    // how wide the window it spotted the moment in was, the worker adds the
    // push service's own leg, and the pair is the honest worst case.
    const { ctx, page, errors } = await open({ permissions: ['notifications'] });
    await seed(page);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 25000 });
    const cdp = await ctx.newCDPSession(page);
    const regs = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', e => regs.push(...(e.registrations || [])));
    await cdp.send('ServiceWorker.enable');
    await page.waitForTimeout(600);
    const reg = regs.find(r => r.scopeURL.startsWith(site.base) && !r.isDeleted);
    assert.ok(reg, 'the worker is registered');
    const push = d => cdp.send('ServiceWorker.deliverPushMessage',
      { origin: site.base, registrationId: reg.registrationId, data: JSON.stringify(d) });

    // Spotted in a 15s window, and the push took 4 more seconds to arrive.
    await push({ title: '\u26BD Arsenal 1-0 Chelsea', body: 'Saka 27\u2032', id: '401',
                 league: 'soccer/eng.1', saw: 15, ts: Date.now() - 4000 });
    await page.waitForTimeout(600);
    // As live as polling gets: nothing to say, and saying "1s behind" on every
    // row would be noise.
    await push({ title: '\u26BD Arsenal 2-0 Chelsea', body: 'Saka 31\u2032', id: '401',
                 league: 'soccer/eng.1', saw: 1, ts: Date.now() });
    await page.waitForTimeout(900);

    const logged = await page.evaluate(async () => {
      const r = await (await caches.open('sports-cfg')).match('/__alerts');
      return (r ? JSON.parse(await r.text()) : []).map(a => a.late);
    });
    assert.equal(logged.length, 2);
    assert.ok(logged[1] >= 19 && logged[1] <= 21, 'the window plus the leg, got ' + logged[1]);
    assert.ok(logged[0] <= 2, 'and a prompt one is prompt, got ' + logged[0]);

    await page.click('.tabbar button[data-view="alerts"]');
    await page.waitForSelector('#alertLog .aitem');
    const when = await page.$$eval('#alertLog .aw', ws => ws.map(w => w.textContent.trim()));
    assert.ok(/behind/.test(when[1]), 'the late one says so: ' + when[1]);
    assert.ok(!/behind/.test(when[0]), 'the prompt one says nothing: ' + when[0]);
    // Two alerts is not enough to call anything typical.
    assert.equal(await page.locator('#logLag').isVisible(), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  /* The stylesheet can hold none but scale values and the page can still look
     crooked, because what you see is where boxes land, not what the rules say.
     This measures the rendered page: a heading six pixels in from the cards
     below it is the flaw that reads as amateur, and it is invisible in CSS. */
  test('every edge lands on the gutter or the card inset', async () => {
    const { page, ctx } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] });
    await page.goto(site.base + '/sports.html');
    await page.waitForSelector('.card', { timeout: 10000 });
    await page.waitForTimeout(400);

    for (const view of ['scores', 'follow', 'alerts']) {
      await page.click(`.tabbar button[data-view="${view}"]`);
      await page.waitForTimeout(350);

      const stray = await page.evaluate(() => {
        const GUTTER = 16, INSET = 32, W = innerWidth;
        const out = [];
        const at = (selector, want, bothSides) =>
          document.querySelectorAll(selector).forEach(el => {
            const r = el.getBoundingClientRect();
            if (!r.width) return;
            const name = (el.className || el.tagName).toString().split(' ')[0];
            if (Math.abs(r.left - want) > 0.5) out.push(`${name} left ${r.left}, want ${want}`);
            if (bothSides && Math.abs(W - r.right - want) > 0.5) out.push(`${name} right ${W - r.right}, want ${want}`);
          });

        // Cards and banners: the box itself spans gutter to gutter.
        at('#board > .pushcard, .shell > main > div > .panel, .banner, .away', GUTTER, true);
        // Text that belongs to the page rather than to a card. Measured on the
        // text, not the box around it: padding hides inside a border box, and
        // a six-pixel inset on a section header is exactly what hid there.
        at('.sect-h > .sect-t', GUTTER, false);
        // Text inside a card: one card padding further in, everywhere.
        at('.card > .card-h > .lg, .panel > h2, .panel > .panel-h > h2, .away > header > h3', INSET, false);
        return out;
      });
      assert.deepEqual(stray, [], `${view}: everything on the grid`);
    }

    // The sticky header must not sit directly on the first card.
    const clearance = await page.evaluate(() => {
      const h = document.querySelector('header').getBoundingClientRect();
      const first = document.querySelector('#v-alerts > *:not([hidden])').getBoundingClientRect();
      return Math.round(first.top - h.bottom);
    });
    assert.equal(clearance, 16, 'one gutter between the header and the content');
    await ctx.close();
  });

  test('the top of the app clears the status bar even when the phone says nothing', async () => {
    // Installed to the Home Screen with a translucent status bar, iOS
    // sometimes reports no safe-area inset at all. A headless browser reports
    // none either, which makes it exactly the case worth testing: the first
    // line still has to sit clear of where the clock is drawn.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const top = await page.evaluate(() => {
      const r = s => document.querySelector(s).getBoundingClientRect();
      return {
        inset: getComputedStyle(document.documentElement)
          .getPropertyValue('--top').trim(),
        hello: Math.round(r('.hello').top),
        spinnerZ: Number(getComputedStyle(document.querySelector('#ptr')).zIndex),
        headerZ: Number(getComputedStyle(document.querySelector('header')).zIndex),
      };
    });
    assert.ok(top.hello >= 24,
      'the greeting sits clear of the status bar, got ' + top.hello);
    assert.ok(top.spinnerZ > top.headerZ,
      'the refresh spinner draws over the header, not behind it: ' +
      top.spinnerZ + ' vs ' + top.headerZ);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('pulling down refreshes, and you can see it happening', async () => {
    let asked = 0;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => {
        asked += 1;
        return { events: [match({ line: 'ARS ' + asked + '-0 CHE' })], at: new Date().toISOString() };
      },
    });
    try {
      const { ctx, page, errors } = await open({ hasTouch: true });
      await seed(page, { leagues: ['soccer/eng.1'] });
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      const first = asked;

      // A real finger: down near the top, dragged well past the trip point,
      // in steps, then lifted.
      await page.touchscreen.tap(200, 300);              // wakes the touch stack
      const cdp = await ctx.newCDPSession(page);
      const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: type === 'touchEnd' ? [] : [{ x: 200, y }],
      });
      await touch('touchStart', 200);
      let moved = 0;
      for (let y = 220; y <= 440; y += 40) {
        await touch('touchMove', y);
        moved = await page.evaluate(() =>
          Math.round(document.querySelector('.shell').getBoundingClientRect().top));
      }
      const spinner = await page.evaluate(() => {
        const st = getComputedStyle(document.querySelector('#ptr'));
        return { opacity: Number(st.opacity) };
      });
      await touch('touchEnd', 440);

      assert.ok(moved > 20, 'the page follows the finger down, got ' + moved);
      assert.ok(spinner.opacity > 0.8,
        'the spinner is visible by the time it will fire, got ' + spinner.opacity);

      await page.waitForFunction(n => window.__asked !== n, null, { timeout: 1 })
        .catch(() => {});
      await page.waitForTimeout(1200);
      assert.ok(asked > first, 'releasing the pull reloaded the board');

      const settled = await page.evaluate(() =>
        Math.round(document.querySelector('.shell').getBoundingClientRect().top));
      assert.equal(settled, 0, 'the page springs back once the board is in');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('the catch-up strip stays inside its card', async () => {
    // Its <h3> sits in a <header>, and the page header's rules were written on
    // the bare element, so this one inherited status-bar padding as a slab of
    // empty space and position:sticky, which slid it over the title.
    const { ctx, page, errors } = await open();
    await seed(page, {}, {
      at: new Date(Date.now() - 3 * H).toISOString(),
      events: [match({ line: 'ARS 0-0 CHE' })],              // the board becomes 1-0
    });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('#away .away', { timeout: 15000 });

    const box = await page.evaluate(() => {
      const card = document.querySelector('.away');
      const head = document.querySelector('.away header');
      const st = getComputedStyle(head);
      const c = card.getBoundingClientRect(), h = head.getBoundingClientRect();
      return {
        position: st.position,
        padTop: parseFloat(st.paddingTop),
        gapAboveTitle: Math.round(h.top - c.top),
        widerThanCard: Math.round(h.width - c.width),
      };
    });
    assert.notEqual(box.position, 'sticky', 'it does not stick to the viewport');
    assert.ok(box.padTop < 8, 'no status-bar slab inside the card, got ' + box.padTop);
    assert.ok(box.gapAboveTitle < 20,
      'the heading starts at the top of its card, got ' + box.gapAboveTitle);
    assert.ok(box.widerThanCard <= 0, 'and does not bleed past the card edges');

    // And it travels with the page. A sticky one stayed pinned at the top of
    // the screen, which is how it came to sit over "Hello Aditya". It now
    // travels a little further than the page does, because the large title
    // folds away on the same scroll and everything under it comes up with
    // it -- so the test is that it moved at least as far, never that it
    // stayed put.
    const moved = await page.evaluate(async () => {
      const top = () => document.querySelector('.away header').getBoundingClientRect().top;
      const was = top();
      window.scrollTo(0, 400);
      await new Promise(r => setTimeout(r, 700));
      return { by: was - top(), scrolled: window.scrollY };
    });
    assert.ok(moved.scrolled > 20, 'the page had room to scroll, got ' + moved.scrolled);
    assert.ok(moved.by >= moved.scrolled - 2,
      'the strip scrolled with the page, got ' + moved.by + ' for ' + moved.scrolled);
    assert.ok(moved.by - moved.scrolled < 90,
      'and only the folding title put it ahead, got ' + (moved.by - moved.scrolled));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('lost follows come back from the board the phone already has', async () => {
    // Silence is what losing your follows looks like: nothing is polled, so
    // nothing ever alerts you, and the app itself looks perfectly well. The
    // last board this phone drew names the competitions it came from.
    const { ctx, page, errors } = await open();
    // seed() follows the Premier League by default; this phone follows nothing.
    await seed(page, { leagues: [] }, {          // no follows, but a board
      at: new Date().toISOString(),
      events: [
        match({ id: 'x', league: 'soccer/eng.1' }),
        match({ id: 'y', league: 'cricket/24286', sport: 'cricket' }),
        match({ id: 'z', league: 'soccer/eng.1' }),
      ],
    });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => {
      const p = JSON.parse(localStorage.getItem('sportsPrefs') || '{}');
      return (p.leagues || []).length > 0;
    }, null, { timeout: 15000 });

    const back = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('sportsPrefs')).leagues);
    assert.deepEqual(back.sort(), ['cricket/24286', 'soccer/eng.1'],
      'each competition once, from the matches it had');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('following nothing is said out loud, not left looking fine', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: [] });            // nothing followed, no board either
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.tabbar button[data-view="alerts"][aria-selected]');
    await page.click('.tabbar button[data-view="alerts"]');
    await page.waitForSelector('#nothingPanel:not([hidden])');

    const said = (await page.textContent('#nothingPanel')).replace(/\s+/g, ' ');
    assert.match(said, /nothing for an alert to be about/i);
    // The switches below are beside the point until something is followed.
    assert.equal(await page.isHidden('#pushPanel'), true);

    await page.click('#goFollow');
    await page.waitForSelector('#v-follow:not([hidden])');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the icon badge counts matches that are on, not alerts unread', async () => {
    let live = 2;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => ({
        at: new Date().toISOString(),
        events: [
          match({ id: 'a', state: live > 0 ? 'in' : 'post', detail: live > 0 ? "67'" : 'FT' }),
          match({ id: 'b', state: live > 1 ? 'in' : 'post', detail: live > 1 ? "12'" : 'FT' }),
          match({ id: 'c', state: 'pre', clock: '', detail: '' }),
        ],
      }),
    });
    try {
      const { ctx, page, errors } = await open();
      // Record what the page asks of the platform: headless Chromium has the
      // Badging API on the page but will not honour it, and the point here is
      // the number, not the pixels.
      await page.addInitScript(() => {
        window.__badge = [];
        navigator.setAppBadge = n => { window.__badge.push(n); return Promise.resolve(); };
        navigator.clearAppBadge = () => { window.__badge.push(0); return Promise.resolve(); };
      });
      await seed(page, { leagues: ['soccer/eng.1'] });
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');

      await page.waitForFunction(() => window.__badge.length > 0);
      assert.equal(await page.evaluate(() => window.__badge.at(-1)), 2,
        'two matches are being played');

      // The third is a fixture, not a live match, so it must not be counted.
      assert.equal(await page.evaluate(() => document.querySelectorAll('.mrow').length), 3);

      // Opening the app is not what clears it — the last match ending is.
      live = 0;
      await page.evaluate(() => window.__badge.length = 0);
      await page.click('#refreshBtn');
      await page.waitForFunction(() => window.__badge.length > 0);
      assert.equal(await page.evaluate(() => window.__badge.at(-1)), 0,
        'nothing live, no badge');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('the widget panel hands over the script and the code', async () => {
    const { ctx, page, errors } = await open({ permissions: ['clipboard-read', 'clipboard-write'] });
    await seed(page, { leagues: ['soccer/eng.1'] });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.click('.tabbar button[data-view="alerts"]');
    // Folded away: it is a page of instructions for something done once.
    assert.equal(await page.locator('#copyWidget').isVisible(), false);
    await page.locator('.fold summary').filter({ hasText: 'Home Screen widget' }).click();
    await page.waitForSelector('#copyWidget');

    // The code the widget needs is this phone's own id, shown without asking.
    assert.equal(await page.inputValue('#widgetCode'), 'test-uid');

    await page.click('#copyWidget');
    await page.waitForFunction(() => !document.querySelector('#copyWidget').disabled);
    const script = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(script.includes('Script.setWidget'),
      'the Scriptable script itself reaches the clipboard');
    assert.ok(script.includes('/sports/widget'), 'and it knows where to ask');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a row says the town, the sheet says the ground', async () => {
    // "Emirates Stadium, London, England" under every one of twenty matches
    // is nineteen lines of England. The row gives you where in the world
    // this is; the whole address is one tap away and still complete.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] });
    await page.route('**/sports/match*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ timeline: null }),
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    assert.equal((await page.textContent('.mrow .mvenue')).trim(), 'London');

    await page.click('.mrow');
    await page.waitForSelector('#sheet.open');
    assert.match(await page.textContent('#sheetHero'), /Emirates Stadium · London, England/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a board cached before the city existed still says where', async () => {
    // The phone keeps the last board it saw, and one saved by an older
    // version of the app has a venue and no city on it. Falling back to the
    // full venue beats showing nothing until the next refresh lands.
    const { ctx, page, errors } = await open();
    const stale = match({ id: '401', clock: "67'" });
    delete stale.city;
    board = { at: new Date().toISOString(), events: [stale] };
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    assert.equal((await page.textContent('.mrow .mvenue')).trim(),
      'Emirates Stadium \u00b7 London, England');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a cricket row leaves the team its name', async () => {
    // "205/8 (20 ov, target 224)" took 185px of a 361px row, so "Sydney
    // Thunder" wrapped onto two lines and its crest ended up level with the
    // wrong one. The target is in the line above either way.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    board = { events: [cricketMatch()], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const rows = await page.$$eval('.side', ss => ss.map(s => {
      const nm = s.querySelector('.nm'), sc = s.querySelector('.sc');
      const lh = parseFloat(getComputedStyle(nm).lineHeight) || 20;
      return {
        name: nm.textContent.trim(),
        lines: Math.round(nm.getBoundingClientRect().height / lh),
        score: sc ? sc.textContent.replace(/\s+/g, ' ').trim() : '',
        top: Math.round(s.getBoundingClientRect().top),
        height: Math.round(s.getBoundingClientRect().height),
      };
    }));
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r.lines, 1, `"${r.name}" on one line`);
    assert.equal(rows[0].height, rows[1].height, 'both rows the same height');
    // Live: the overs stay, set before the score so the scores line up; the
    // chase target goes.
    assert.equal(rows[0].score, '20 ov205/8');
    assert.equal(rows[1].score, '223/3');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('nobody is batting once the match is over', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    // ESPN leaves isBatting set on the innings that came last.
    board = {
      events: [cricketMatch({ state: 'post', detail: 'Final', summary: 'Strikers won by 18 runs' })],
      at: new Date().toISOString(),
    };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    assert.equal(await page.locator('.bat').count(), 0, 'no live dot on a finished match');
    // And the overs go with it: the result line has already said everything.
    const scores = await page.$$eval('.sc', ss => ss.map(s => s.textContent.replace(/\s+/g, ' ').trim()));
    assert.deepEqual(scores, ['205/8', '223/3']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the match sheet stays put when you change tab', async () => {
    // It was sized to whatever the tab held, so moving from Table, which is
    // twenty rows, to an empty "team news is not out yet" threw the sheet
    // most of the way down the screen and back again.
    const { ctx, page, errors } = await open();
    await seed(page, {});
    board = { events: [match({ state: 'pre', detail: '', clock: '' })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.locator('.mrow').first().click();
    await page.waitForTimeout(900);

    const tops = [];
    for (const name of ['Preview', 'Line-ups', 'Table']) {
      const tab = page.locator('#sheetSeg button').filter({ hasText: name });
      if (!(await tab.count())) continue;
      await tab.first().click();
      await page.waitForTimeout(500);
      tops.push(Math.round(await page.evaluate(() => document.querySelector('.sheet').getBoundingClientRect().top)));
    }
    assert.ok(tops.length >= 2, 'the sheet has tabs to switch between');
    assert.equal(new Set(tops).size, 1, 'one height, whatever the tab holds: ' + tops.join(', '));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the sheet names the sides as fully as the header will hold', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const cases = [
      // Whole names, where they fit — and on a phone most of them do.
      [[{ name: 'Arsenal', short: 'Arsenal', abbr: 'ARS' },
        { name: 'Chelsea', short: 'Chelsea', abbr: 'CHE' }], 'Arsenal v Chelsea'],
      // Too long whole: the words they are known by. ESPN's short name is an
      // initialism for these, so the word comes from the end of the full name.
      [[{ name: 'Melbourne Stars', short: 'MS', abbr: 'MS' },
        { name: 'Adelaide Strikers', short: 'AS', abbr: 'AS' }], 'Stars v Strikers', 'cricket'],
      [[{ name: 'Royal Challengers Bengaluru', short: 'RCB', abbr: 'RCB' },
        { name: 'Kolkata Knight Riders', short: 'KKR', abbr: 'KKR' }], 'Bengaluru v Riders', 'cricket'],
      [[{ name: 'Queens Park Rangers', short: 'QPR', abbr: 'QPR' },
        { name: 'Wolverhampton Wanderers', short: 'Wolves', abbr: 'WOL' }], 'QPR v Wolves'],
      // Those words collide, so initials: "Warriors v Warriors" names neither.
      [[{ name: 'Arunachal Pradesh Warriors', short: 'AP', abbr: 'AP' },
        { name: 'Madhya Pradesh Warriors', short: 'MP', abbr: 'MP' }], 'AP v MP', 'cricket'],
    ];
    for (const [teams, want, sport = 'football'] of cases) {
      board = {
        events: [match({ sport, teams: teams.map((t, i) => ({ ...t, id: String(i), score: '0', wickets: null, home: i === 0, logo: '' })) })],
        at: new Date().toISOString(),
      };
      await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      await page.locator('.mrow').first().click();
      await page.waitForTimeout(700);
      assert.equal((await page.locator('#sheetTitle').textContent()).trim(), want);
      // And whatever it chose, the header is not clipping it.
      const clipped = await page.evaluate(() => {
        const h = document.querySelector('#sheetTitle');
        return h.scrollWidth > h.clientWidth;
      });
      assert.equal(clipped, false, 'the chosen title fits: ' + want);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('what is on right now sits in a strip across the top', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = {
      events: [
        match({ id: '401', clock: "67'" }),
        match({ id: '402', state: 'pre', clock: '', detail: 'Scheduled', summary: '',
          date: new Date(Date.now() + 3 * 3600e3).toISOString() }),
      ],
      at: new Date().toISOString(),
    };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');

    // The live one, and only the live one.
    assert.equal(await page.locator('.ltile').count(), 1);
    assert.equal(await page.locator('.ltile').getAttribute('data-id'), '401');
    // Above everything else the page draws.
    const order = await page.evaluate(() => {
      const strip = document.querySelector('#livestrip').getBoundingClientRect().top;
      const board = document.querySelector('#board').getBoundingClientRect().top;
      return { strip, board };
    });
    assert.ok(order.strip < order.board, 'the strip comes before the board');
    // Square, on the gutter, and the rail runs to both screen edges so the
    // next tile peeks.
    const geom = await page.evaluate(() => {
      const t = document.querySelector('.ltile').getBoundingClientRect();
      const r = document.querySelector('.lstrip').getBoundingClientRect();
      return { w: Math.round(t.width), h: Math.round(t.height), left: t.left,
        rail: [r.left, innerWidth - r.right] };
    });
    assert.equal(geom.w, geom.h, 'the tile is square');
    assert.equal(geom.left, 16, 'the first tile is on the page gutter');
    assert.deepEqual(geom.rail, [0, 0], 'the rail runs edge to edge');
    // Tapping the tile opens the match.
    await page.click('.lt-b');
    await page.waitForSelector('#sheet.open');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('crossing a match off the top leaves it on the board', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');
    assert.equal(await page.locator('.mrow[data-id="401"]').count(), 1, 'on the board to begin with');

    await page.click('.lt-x');
    assert.equal(await page.locator('.ltile').count(), 0, 'gone from the strip');
    assert.equal(await page.locator('#livestrip').isHidden(), true, 'and the strip with it');
    // The point of the cross: off the top, not off the board.
    assert.equal(await page.locator('.mrow[data-id="401"]').count(), 1, 'still on the board');
    assert.equal(await page.locator('.sect-t').first().textContent(), 'Live now');

    // And it stays crossed off across a reload, or it is not a decision.
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.mrow[data-id="401"]');
    assert.equal(await page.locator('.ltile').count(), 0, 'still gone after a reload');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a match that is over takes its dismissal with it', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');
    await page.click('.lt-x');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.sportsHiddenLive)), ['401']);

    // Full time, and the stored dismissal has nothing left to apply to.
    board = { events: [match({ id: '401', state: 'post', clock: '', detail: 'FT', summary: 'Arsenal won' })],
      at: new Date().toISOString() };
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.mrow[data-id="401"]');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.sportsHiddenLive)), [],
      'a finished match cannot come back, so its dismissal is dropped');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the bell on a tile starts alerts for that match alone', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');

    // A league you follow already covers it, so the bell starts plain.
    assert.equal(await page.locator('.lt-bell').getAttribute('aria-pressed'), 'false');
    assert.equal(await page.locator('.lt-bell.on').count(), 0);

    await page.click('.lt-bell');
    await page.waitForSelector('.lt-bell.on');
    assert.equal(await page.locator('.lt-bell').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.sportsPrefs).matches.map(m => m.id)), ['401']);
    // The same follow the match sheet sets, so the board shows its bell too.
    assert.equal(await page.locator('.mrow[data-id="401"] .belled').count(), 1);

    await page.click('.lt-bell');
    await page.waitForSelector('.lt-bell:not(.on)');
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.sportsPrefs).matches), []);
    // Pressing a control must never open the match underneath it.
    assert.equal(await page.locator('#sheet.open').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a tile names the sides as fully as 158 square will hold', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = {
      events: [
        match({ id: '401', clock: "67'", teams: [
          { id: '359', name: 'Arsenal', short: 'Arsenal', abbr: 'ARS', score: '2', home: true, logo: '' },
          { id: '363', name: 'Chelsea', short: 'Chelsea', abbr: 'CHE', score: '1', home: false, logo: '' }] }),
        cricketMatch({ id: '9001' }),
      ],
      at: new Date().toISOString(),
    };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');

    const tiles = await page.$$eval('.ltile', ts => ts.map(t => ({
      names: [...t.querySelectorAll('.lt-n')].map(n => n.textContent.trim()),
      cut: [...t.querySelectorAll('.lt-n, .lt-sc')].some(n => n.scrollWidth > n.clientWidth + 1),
    })));
    // Football has room for the words.
    assert.deepEqual(tiles[0].names, ['Arsenal', 'Chelsea']);
    // Cricket does not, once "205/8" has taken its share — so both sides go
    // to initials together, never one of each.
    assert.deepEqual(tiles[1].names, ['ST', 'AS']);
    for (const t of tiles) assert.equal(t.cut, false, 'nothing on a tile is cut off');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a warning with nothing to press about it gets one line, not a card', async () => {
    // Headless Chromium reports notifications as denied, which is the very
    // case this is about: permanent, advisory, and nothing to tap but the
    // phone's own settings.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    assert.equal(await page.locator('.pushcard').count(), 0, 'no card for it any more');
    const line = page.locator('.pushline');
    assert.equal(await line.count(), 1);
    const box = await line.evaluate(n => ({
      h: n.getBoundingClientRect().height,
      reach: parseFloat(getComputedStyle(n, '::after').height),
      says: n.textContent.trim(),
      told: n.getAttribute('aria-label'),
    }));
    assert.ok(box.h < 40, 'one line tall, got ' + box.h);
    assert.ok(box.reach >= 44, 'and still 44pt to hit, got ' + box.reach);
    assert.match(box.says, /blocked/);
    // The short line is for the eye; the whole sentence is still said to a
    // screen reader, and to anyone who follows it.
    assert.match(box.told, /phone settings/);

    await line.click();
    await page.waitForFunction(() =>
      document.querySelector('#title').textContent === 'Alerts', null, { timeout: 3000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the clock keeps time between polls, and only where it can', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = { at: new Date().toISOString(), events: [
      match({ id: '401', clock: "67'" }),            // plain: counts on
      match({ id: '402', clock: "90'+6'" }),          // stoppage: the referee's
      match({ id: '403', clock: "44'" }),             // stops at half time
      cricketMatch({ id: '9001' }),                   // no clock to keep
    ] };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    // Ask the page what each clock would say after a given stretch, rather
    // than sitting here for three minutes waiting for it.
    const after = mins => page.evaluate(m => {
      const at = Date.now() + m * 60000;
      return events.map(e => ({ id: e.id, was: e.clock, now: tickedClock(e, at) }));
    }, mins);

    const one = await after(1);
    assert.equal(one.find(x => x.id === '401').now, "68'", 'a minute on, a minute later');
    assert.equal(one.find(x => x.id === '402').now, '', 'stoppage time is not arithmetic');
    assert.equal(one.find(x => x.id === '9001').now, '', 'cricket has no clock to keep');

    const two = await after(2);
    assert.equal(two.find(x => x.id === '403').now, "45'",
      'it stops at half time rather than announcing one');
    assert.equal(two.find(x => x.id === '401').now, "69'");

    // Past three minutes with no fresh board, the poll is failing or the
    // phone is asleep, and a clock that runs while nothing is being checked
    // is a lie rather than a flourish.
    const late = await after(5);
    assert.equal(late.find(x => x.id === '401').now, '',
      'a stale board stops the clock instead of guessing');

    // And it really does reach the screen.
    await page.evaluate(() => { boardGot -= 61000; });
    await page.waitForFunction(() =>
      document.querySelector('.mrow[data-id="401"] .ck').textContent === "68'",
      null, { timeout: 6000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('live, upcoming and finished are told apart without reading a word', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    const soon = match({ id: '402', clock: '' });
    soon.state = 'pre';
    soon.date = new Date(Date.now() + 4 * H).toISOString();
    const over = match({ id: '403', clock: '' });
    over.state = 'post';
    over.date = new Date(Date.now() - 3 * H).toISOString();
    board = { at: new Date().toISOString(),
      events: [match({ id: '401', clock: "67'" }), soon, over] };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.card.c-post');

    const skin = k => page.$eval('.card.c-' + k, n => {
      const cs = getComputedStyle(n);
      return { bg: cs.backgroundImage, colour: cs.backgroundColor, shadow: cs.boxShadow };
    });
    const [live, next, done] = await Promise.all([skin('in'), skin('pre'), skin('post')]);

    // Live is the one that lifts off the page and carries a little of the
    // live colour; it is the only card with a gradient in it.
    assert.match(live.bg, /gradient/, 'the live card has its own material');
    assert.equal(next.bg, 'none', 'an upcoming card is the plain one');
    assert.ok(live.shadow.split('rgb').length > next.shadow.split('rgb').length,
      'and sits higher off the page than the rest');

    // Finished settles back: no shadow, and a surface nearer the background.
    assert.equal(done.shadow, 'none', 'a finished card stops casting a shadow');
    assert.notEqual(done.colour, next.colour, 'and recedes toward the page');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the cross on a tournament removes it, and the rest of the chip opens it', async () => {
    // A chip with two jobs used to be one button working out which half you
    // meant from the event's target. Then the cross got a 44pt reach laid
    // over the whole chip, and a pseudo-element is hit-tested as its own
    // element: every tap came back as the chip, so the cross stopped
    // removing anything and silently opened the team picker instead.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.click('.tabbar button[data-view="follow"]');
    await page.waitForSelector('#myComps .frw');

    // The cross is what a finger on the cross actually reaches.
    const lands = await page.evaluate(() => {
      const x = document.querySelector('#myComps .frw-x').getBoundingClientRect();
      const hit = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
      return hit.className;
    });
    assert.match(lands, /frw-x/, 'the cross is what gets tapped, got ' + lands);

    // The other half opens the picker and leaves the list alone.
    await page.click('#myComps .frw-b');
    await page.waitForTimeout(150);
    assert.equal(await page.locator('.cfilter').count(), 1, 'the label half opens the picker');
    assert.deepEqual(await page.evaluate(() => prefs.leagues), ['soccer/eng.1']);

    // The cross removes it, picker and all.
    await page.click('#myComps .frw-x');
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => prefs.leagues), [], 'the cross removes it');
    assert.equal(await page.locator('.cfilter').count(), 0, 'and takes the picker with it');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('dropping a team or a tournament reaches the server and stays dropped', async () => {
    // The page is not the record. A removal that only updates the phone
    // comes back the next time the app is opened.
    let held = { leagues: ['soccer/eng.1'], follow: { football: ['359'], cricket: [] } };
    let posted = 0;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': (url, sent) => {
        if (sent && sent.prefs) { posted += 1; held = sent.prefs; return { ok: true }; }
        return { subscribed: true, prefs: held };
      },
      '/sports/my-board': () => ({ at: new Date().toISOString(), events: [match()] }),
    });
    try {
      const { ctx, page, errors } = await open();
      await seed(page, held, null);
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.click('.tabbar button[data-view="follow"]');
      await page.waitForSelector('#myTeams .frw');

      await page.click('#myTeams .frw-x');
      await page.click('#myComps .frw-x');
      await page.waitForFunction(() => false, null, { timeout: 1400 }).catch(() => {});
      assert.ok(posted > 0, 'the phone told the server');
      assert.deepEqual(held.follow.football, [], 'the team is gone from the record');
      assert.deepEqual(held.leagues, [], 'and so is the tournament');

      await page.reload({ waitUntil: 'load' });
      await page.click('.tabbar button[data-view="follow"]');
      await page.waitForTimeout(600);
      const back = await page.evaluate(() =>
        ({ teams: prefs.follow.football, leagues: prefs.leagues }));
      assert.deepEqual(back, { teams: [], leagues: [] }, 'and neither comes back');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('a removal the server never hears about is not undone at the next open', async () => {
    // The phone is right and the server is behind. The save is held back a
    // moment so three taps are one request, and a home-screen app that is
    // swiped away does not wait around -- so the removal can miss the server
    // entirely. If the next open merged the server's copy back over the
    // phone's, the team would reappear, which is what "I cannot remove a
    // team" looks like from the outside.
    let held = { leagues: ['soccer/eng.1'], follow: { football: ['359'], cricket: [] } };
    let reachable = false;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': (url, sent) => {
        if (sent && sent.prefs) { held = sent.prefs; return { ok: true }; }
        return { subscribed: true, prefs: held };
      },
      '/sports/my-board': () => ({ at: new Date().toISOString(), events: [match()] }),
    });
    try {
      const { ctx, page, errors } = await open();
      // Every attempt to tell the server fails, the way it does when the
      // phone is offline or the server is still waking up.
      await ctx.route('**/sports/prefs', r =>
        r.request().method() === 'POST' && !reachable ? r.abort() : r.continue());
      // Nothing seeded into localStorage here: the harness re-seeds it on
      // every navigation, which would hide the very thing being tested. The
      // phone starts empty and takes its follows from the server, as a new
      // install does.
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.click('.tabbar button[data-view="follow"]');
      await page.waitForSelector('#myTeams .frw');

      await page.click('#myTeams .frw-x');
      await page.waitForFunction(() => false, null, { timeout: 1200 }).catch(() => {});
      assert.deepEqual(held.follow.football, ['359'], 'the server never heard');
      assert.equal(await page.evaluate(() => unsent.get()), true,
        'and the phone knows it is carrying the change');

      // Open it again. The server still holds the old answer.
      await page.reload({ waitUntil: 'load' });
      await page.click('.tabbar button[data-view="follow"]');
      await page.waitForTimeout(700);
      assert.deepEqual(await page.evaluate(() => prefs.follow.football), [],
        'the team stays gone');

      // Once the server can be reached, the phone catches it up by itself.
      reachable = true;
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => false, null, { timeout: 1500 }).catch(() => {});
      assert.deepEqual(held.follow.football, [], 'the record is put right');
      assert.equal(await page.evaluate(() => unsent.get()), false, 'and the phone lets go');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('the page stops explaining itself once you have used it', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {}, null);           // following nothing at all
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.click('.tabbar button[data-view="follow"]');
    await page.waitForSelector('#teamsWhy');
    // A fresh install comes with a competition or two already followed, and
    // this test is about the empty state, so empty it.
    await page.evaluate(() => {
      prefs.leagues = [];
      prefs.follow = { football: [], cricket: [] };
      savePrefs(); renderFollow();
    });

    const shown = () => page.evaluate(() =>
      ({ teams: !document.querySelector('#teamsWhy').hidden,
         comps: !document.querySelector('#compsWhy').hidden }));
    assert.deepEqual(await shown(), { teams: true, comps: true },
      'an empty section says what it is for');

    // Follow one competition. Its sentence has done its work; the other
    // section is still empty and keeps its own.
    await page.evaluate(() => {
      prefs.leagues = ['soccer/eng.1'];
      savePrefs(); renderFollow();
    });
    assert.deepEqual(await shown(), { teams: true, comps: false },
      'the one you have used stops explaining; the one you have not keeps on');

    // And it comes back if you empty the section again -- it is a state of
    // the section, not a thing that is used up.
    await page.evaluate(() => { prefs.leagues = []; savePrefs(); renderFollow(); });
    assert.deepEqual(await shown(), { teams: true, comps: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the strip stops drawing its controls as buttons', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');

    // Two grey discs per tile made a four-tile strip sixteen things to look
    // at. They keep their place, their size and their reach; they just stop
    // being drawn until there is a reason to notice them.
    const quiet = await page.$$eval('.lt-x, .lt-bell', ns => ns.map(n => {
      const cs = getComputedStyle(n);
      const a = getComputedStyle(n, '::after');
      return { fill: cs.backgroundColor, reach: parseFloat(a.height),
        w: Math.round(n.getBoundingClientRect().width) };
    }));
    assert.equal(quiet.length, 2);
    quiet.forEach(c => {
      assert.match(c.fill, /rgba\(0, 0, 0, 0\)|transparent/, 'no disc behind it');
      assert.ok(c.reach >= 44, 'still 44pt to hit, got ' + c.reach);
      assert.equal(c.w, 24, 'and the same size as before');
    });

    // The lit one is the exception: a bell that is on is saying something.
    await page.click('.lt-bell');
    await page.waitForTimeout(150);
    const on = await page.$eval('.lt-bell', n => getComputedStyle(n).backgroundColor);
    assert.doesNotMatch(on, /rgba\(0, 0, 0, 0\)/, 'an alerting bell is filled, got ' + on);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a club gets its colour, and one the theme cannot show gets fixed', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const read = t => page.evaluate(x => teamTint(x), t);
    const L = s => Number(/hsl\(\d+ \d+% (\d+)%\)/.exec(s)[1]);
    const H = s => Number(/hsl\((\d+) /.exec(s)[1]);

    // A club whose colour is already usable keeps it.
    const arsenal = await read({ colour: 'ef0107', colour2: '063672' });
    assert.ok(H(arsenal) < 6 || H(arsenal) > 354, 'Arsenal stay red, got ' + arsenal);

    // On a black page, black is not a colour. Newcastle's primary is 000000
    // and their second is a navy, so the navy is what gets shown -- lifted
    // until it can be seen.
    const newcastle = await read({ colour: '000000', colour2: '0b1b3d' });
    assert.ok(L(newcastle) >= 48, 'lifted off the background, got ' + newcastle);
    assert.ok(H(newcastle) > 200 && H(newcastle) < 240, 'and still navy, got ' + newcastle);

    // Leeds are white and yellow; white is nothing here, so yellow it is.
    const leeds = await read({ colour: 'ffffff', colour2: 'ffcd00' });
    assert.ok(H(leeds) > 40 && H(leeds) < 56, 'Leeds come out yellow, got ' + leeds);

    // A club with nothing on record gets nothing, rather than a made-up hue.
    assert.equal(await read({ colour: '', colour2: '' }), '');

    // In the light theme the band moves the other way: a pale club has to
    // come down to be seen on white.
    await page.evaluate(() => applyTheme('light'));
    await page.waitForTimeout(100);
    const city = await read({ colour: '99c5ea', colour2: '000000' });
    assert.ok(L(city) <= 56, 'Man City darken enough to show on white, got ' + city);
    assert.ok(H(city) > 190 && H(city) < 220, 'and stay sky blue, got ' + city);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test("a club's colour is worn by its crest, not by the edge of the card", async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    const plain = match({ id: '402', clock: "20'" });
    plain.teams = plain.teams.map(t => ({ ...t, colour: '', colour2: '', logo: '' }));
    const coloured = match({ id: '401', clock: "67'" });
    coloured.teams = coloured.teams.map(t => ({ ...t, logo: '' }));
    board = { at: new Date().toISOString(), events: [coloured, plain] };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    // A coloured bar down the left edge of a card is the single most
    // recognisable signature of a page nobody designed, and three pixels
    // split between two clubs was never legible as either of them. It is
    // gone, and it is not to come back by another name: nothing on a row
    // may paint only its left edge.
    const edges = await page.$$eval('.mrow', ns => ns.map(n => {
      const b = getComputedStyle(n, '::before');
      return { w: b.width, content: b.content,
        left: getComputedStyle(n).borderLeftWidth };
    }));
    for (const e of edges) {
      assert.ok(e.content === 'none' || e.w === '0px' || e.w === 'auto',
        'no painted strip down the edge, got width ' + e.w);
      assert.equal(e.left, '0px', 'and no coloured left border either');
    }

    // The colour has not been thrown away: where there is no crest, the
    // stand-in wears it, which is where a club's colour means something.
    const dressed = await page.$$eval('.mrow .logo-ph', ns =>
      ns.map(n => n.getAttribute('style') || ''));
    assert.ok(dressed.some(st => /background/.test(st)),
      'a crest stand-in still wears its club colour');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the score dominates the name beside it, and its digits do not jiggle', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow .sc');
    await page.evaluate(() => document.fonts.ready);
    /* On a scoreboard the number is what the page is for: the eye should land
       on it rather than read the row to find it. This used to be asserted as
       a font-weight, which only held while the score was set in the system
       font at 800. It is now set in a single-weight condensed face, so it
       wins on size and shape instead -- the claim is about what the eye
       gets, so it is measured on the rendered glyphs, not on a CSS number. */
    const got = await page.evaluate(() => {
      const row = document.querySelector('.mrow');
      const nm = row.querySelector('.nm'), sc = row.querySelector('.sc');
      const n = getComputedStyle(nm), s = getComputedStyle(sc);
      // Do the same digits always take the same room? A proportional face
      // makes "11" narrower than "00", and the score shifts as a goal lands.
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:' + s.font;
      document.body.append(probe);
      const width = t => { probe.textContent = t; return probe.getBoundingClientRect().width; };
      const widths = ['00', '11', '78', '45'].map(width);
      probe.remove();
      return {
        nsz: parseFloat(n.fontSize), ssz: parseFloat(s.fontSize),
        nh: nm.getBoundingClientRect().height, sh: sc.getBoundingClientRect().height,
        spread: Math.max(...widths) - Math.min(...widths),
      };
    });
    assert.ok(got.ssz >= got.nsz * 1.6,
      'the score is set far larger, got ' + got.ssz + ' v ' + got.nsz);
    assert.ok(got.sh > got.nh,
      'and stands taller on the row, got ' + got.sh + ' v ' + got.nh);
    assert.ok(got.spread < 0.5,
      'every pair of digits takes the same width, spread ' + got.spread.toFixed(2) + 'px');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the row you tapped becomes the sheet', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.route('**/sports/match*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ timeline: null }),
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const crest = '.mrow .logo, .mrow .logo-ph';
    // A crest is an <img> until its src fails, and then it is replaced by a
    // stand-in. Measured in between, it is 0x0 and the whole flight is
    // compared against a point that was never on the screen. Wait for it to
    // have a size before reading one.
    await page.waitForFunction(sel => {
      const n = document.querySelector(sel);
      return n && n.getBoundingClientRect().width > 0;
    }, crest, { timeout: 4000 });
    const was = await page.$eval(crest, n => {
      const r = n.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
    });

    await page.evaluate(() => document.querySelector('.mrow').click());
    await page.waitForFunction(() => {
      const n = document.querySelector('#sheetHero .logo, #sheetHero .logo-ph');
      return n && n.getAnimations().length > 0;
    }, null, { timeout: 4000 }).catch(() => {});
    const flight = await page.evaluate(() => {
      const n = document.querySelector('#sheetHero .logo, #sheetHero .logo-ph');
      const a = n.getAnimations()[0];
      if (!a) return null;
      const k = a.effect.getKeyframes();
      return { from: k[0].transform, to: k[k.length - 1].transform };
    });
    assert.ok(flight, 'the crest in the sheet is travelling, not just appearing');
    assert.equal(flight.to, 'none', 'and it lands on its own place in the hero');
    const m = /translate\(\s*([-\d.]+)px,\s*([-\d.]+)px\s*\)\s*scale\(\s*([\d.]+)\s*\)/.exec(flight.from);
    assert.ok(m, 'the first keyframe is a move, got ' + flight.from);

    // Where it ends up -- measured once it has stopped, because while it is
    // moving the rect is the transformed one and says nothing about where
    // the sheet put it.
    await page.waitForTimeout(700);
    const rest = await page.$eval('#sheetHero .logo, #sheetHero .logo-ph', n => {
      const r = n.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: Math.round(r.width),
        anims: n.getAnimations().length };
    });
    assert.equal(rest.w, 52, 'full size when it gets there');
    assert.equal(rest.anims, 0, 'with nothing still running');

    // The keyframe is an offset from that resting place, so putting the two
    // together says where the journey began: the crest in the row.
    const began = { x: rest.x + Number(m[1]), y: rest.y + Number(m[2]), s: Number(m[3]) };
    assert.ok(Math.abs(began.x - was.x) < 2 && Math.abs(began.y - was.y) < 2,
      'it starts where the row had it, got ' + JSON.stringify(began) + ' for ' + JSON.stringify(was));
    assert.ok(Math.abs(began.s - was.w / rest.w) < 0.02,
      'at the size the row had it, got ' + began.s);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('less motion means the sheet simply opens', async () => {
    const { ctx, page, errors } = await open({ reducedMotion: 'reduce' });
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.route('**/sports/match*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ timeline: null }),
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.evaluate(() => document.querySelector('.mrow').click());
    const n = await page.$eval('#sheetHero .logo, #sheetHero .logo-ph', x => x.getAnimations().length);
    assert.equal(n, 0, 'nothing flies across the screen');
    assert.equal(await page.$eval('#sheet', x => x.classList.contains('snap')), false,
      'and the sheet keeps its own slide');
    await page.waitForSelector('#sheet.open');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a goal rolls the number instead of swapping it', async () => {
    let goals = 0;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => {
        const m = match({ id: '401', clock: "67'" });
        m.teams[0].score = String(1 + goals);
        m.line = 'ARS ' + (1 + goals) + '-0 CHE';
        return { at: new Date().toISOString(), events: [m] };
      },
    });
    try {
      const { ctx, page, errors } = await open();
      await seed(page, { leagues: ['soccer/eng.1'] }, null);
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      const cell = '.mrow .side .scv';
      assert.equal(await page.$eval(cell, n => n.textContent), '1');

      goals = 1;
      await page.evaluate(() => loadBoard());
      // Mid-roll: the new number is on its way in and the old one is a ghost
      // laid over it on its way out.
      await page.waitForFunction(s => {
        const c = document.querySelector(s);
        return c && c.children.length === 2;
      }, cell, { timeout: 4000 });
      const mid = await page.$eval(cell, n =>
        [...n.children].map(c => c.className + '=' + c.textContent));
      assert.deepEqual(mid, ['roll-in=2', 'roll-out=1']);

      // And it tidies up after itself: no ghost left behind, and the width
      // it pinned so the row would not jump is handed back.
      await page.waitForTimeout(600);
      const after = await page.$eval(cell, n =>
        ({ text: n.textContent, kids: n.children.length, pinned: n.style.minWidth }));
      assert.deepEqual(after, { text: '2', kids: 0, pinned: '' });
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('a phone asking for less motion gets the new score, not the roll', async () => {
    let goals = 0;
    const local = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: { leagues: ['soccer/eng.1'] } },
      '/sports/my-board': () => {
        const m = match({ id: '401', clock: "67'" });
        m.teams[0].score = String(1 + goals);
        m.line = 'ARS ' + (1 + goals) + '-0 CHE';
        return { at: new Date().toISOString(), events: [m] };
      },
    });
    try {
      const { ctx, page, errors } = await open({ reducedMotion: 'reduce' });
      await seed(page, { leagues: ['soccer/eng.1'] }, null);
      await page.goto(local.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      goals = 1;
      await page.evaluate(() => loadBoard());
      await page.waitForFunction(() =>
        document.querySelector('.mrow .side .scv').textContent === '2',
        null, { timeout: 4000 });
      assert.equal(await page.$eval('.mrow .side .scv', n => n.children.length), 0,
        'the number simply changed, with nothing animating');
      assert.deepEqual(errors, []);
      await ctx.close();
    } finally { await local.stop(); }
  });

  test('the large title folds away as you scroll, and the sport control stays', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = {
      at: new Date().toISOString(),
      events: [
        match({ id: '401', clock: "67'" }), match({ id: '402', clock: "12'" }),
        match({ id: '403', clock: "81'" }), cricketMatch({ id: '9001' }),
      ],
    };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const look = () => page.evaluate(() => {
      const seen = n => {
        const el = document.querySelector(n);
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        return r.height > 1 && st.visibility !== 'hidden' && Number(st.opacity) > 0.05;
      };
      return {
        h: Math.round(document.querySelector('.shell > header').getBoundingClientRect().height),
        big: seen('h1'), hello: seen('.hello'), date: seen('.hsub'),
        compact: seen('.hbar'), seg: seen('#sportSeg'),
      };
    });

    const top = await look();
    assert.ok(top.big && top.hello && top.date, 'at the top you get the whole title block');
    assert.equal(top.compact, false, 'and no compact title');

    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForTimeout(700);
    const down = await look();
    assert.equal(down.big, false, 'scrolled, the large title is gone');
    assert.equal(down.hello, false, 'and the greeting with it');
    assert.equal(down.date, false, 'and the date');
    assert.equal(down.compact, true, 'the compact title took their place');
    assert.equal(down.seg, true, 'and the sport control stayed, because you tap it');
    assert.ok(top.h - down.h > 20,
      'the header gave back real room, got ' + (top.h - down.h) + 'px');

    // Back up, and it comes back. The two thresholds are 28 and 60, so a
    // scroll to 40 must not flip it either way.
    await page.evaluate(() => window.scrollTo(0, 40));
    await page.waitForTimeout(400);
    assert.equal((await look()).compact, true, 'between the thresholds it holds its state');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(700);
    const back = await look();
    assert.equal(back.big, true, 'back at the top the title is back');
    assert.equal(back.compact, false);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('flicking along the live strip scrolls it, and does not change the sport', async () => {
    // Sideways on the board moves through the sport filter. The strip is a
    // rail you flick along, so the same gesture meant going to look at the
    // third live match and landing on Cricket instead.
    const { ctx, page, errors } = await open({ hasTouch: true });
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = {
      at: new Date().toISOString(),
      events: [
        match({ id: '401', clock: "67'" }), match({ id: '402', clock: "12'" }),
        match({ id: '403', clock: "81'" }), cricketMatch({ id: '9001' }),
      ],
    };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.ltile');

    const sport = () => page.$eval('#sportSeg button[aria-selected="true"]', b => b.textContent.trim());
    assert.equal(await sport(), 'All');
    // The rail has somewhere to go, which is what makes it a rail: the page
    // leaves a drag alone only because the element under it can scroll.
    assert.ok(await page.$eval('.lstrip', r => r.scrollWidth > r.clientWidth + 1),
      'four live matches overflow the strip');

    // Wake the touch stack somewhere inert: a tap on a match row opens the
    // sheet, and the sheet suspends the sideways gesture entirely.
    const inert = await page.$eval('.sect-t', n => {
      const b = n.getBoundingClientRect();
      return Math.round(b.top + b.height / 2);
    });
    await page.touchscreen.tap(200, inert);
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
    });
    const flick = async y => {
      await touch('touchStart', 300, y);
      for (let x = 270; x >= 90; x -= 30) await touch('touchMove', x, y);
      await touch('touchEnd', 90, y);
      await page.waitForTimeout(260);
    };

    const rail = await page.$eval('.lstrip', r => {
      const b = r.getBoundingClientRect();
      return Math.round(b.top + b.height / 2);
    });
    await flick(rail);
    assert.equal(await sport(), 'All', 'flicking the strip left the sport alone');

    // Below the strip the gesture still belongs to the page -- which is also
    // what proves the flick above was delivered at all.
    assert.equal(await page.$eval('#sheet', n => n.classList.contains('open')), false,
      'nothing opened a sheet, which would suspend the gesture');
    // With four matches on the strip the first row starts low and runs under
    // the tab bar, so take a point inside it that is still on screen.
    const row = await page.evaluate(() => {
      const b = document.querySelector('.mrow').getBoundingClientRect();
      const bar = document.querySelector('.tabbar').getBoundingClientRect().top;
      return Math.round(Math.min(b.top + b.height / 2, bar - 20));
    });
    await flick(row);
    assert.notEqual(await sport(), 'All', 'a flick on the board still moves the filter');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('everything you tap, on every screen, reaches 44pt', async () => {
    // Not only the icon buttons: the segmented controls were 34pt tall, the
    // chips 36 and the switches 31, and each of them is something you hit
    // with a thumb while walking. A control is free to be drawn smaller --
    // iOS draws a segmented control 32pt tall and a switch 51x31 -- so what
    // is measured is its reach, which a pseudo-element can extend for free.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = { events: [match({ id: '401', clock: "67'" }), cricketMatch({ id: '9001' })],
      at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    const sweep = () => page.evaluate(() => {
      const out = [];
      document.querySelectorAll('button, a[href], input, [role="tab"], [role="button"]').forEach(el => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || el.disabled) return;
        if (getComputedStyle(el).visibility === 'hidden') return;
        // The reach may be on either pseudo-element: a switch spends ::after
        // on its knob and reaches with ::before.
        const grow = sel => {
          const c = getComputedStyle(el, sel);
          return c.content && c.content !== 'none'
            ? { w: parseFloat(c.width) || 0, h: parseFloat(c.height) || 0 } : { w: 0, h: 0 };
        };
        const b = grow('::before'), a = grow('::after');
        const w = Math.max(r.width, a.w, b.w), h = Math.max(r.height, a.h, b.h);
        if (w < 43.5 || h < 43.5) {
          const name = (el.className || el.tagName).toString().split(' ')[0];
          out.push(`${name} ${Math.round(w)}x${Math.round(h)} "${(el.textContent || '').trim().slice(0, 20)}"`);
        }
      });
      return out;
    });

    for (const view of ['scores', 'follow', 'alerts']) {
      await page.click(`.tabbar button[data-view="${view}"]`);
      await page.waitForTimeout(320);
      assert.deepEqual(await sweep(), [], `${view}: every control reaches 44pt`);
    }
    // And inside the match sheet, which has a segmented control of its own.
    await page.click('.tabbar button[data-view="scores"]');
    await page.click('.mrow');
    await page.waitForSelector('#sheet.open');
    assert.deepEqual(await sweep(), [], 'match sheet: every control reaches 44pt');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a side with no crest still gets a full-size stand-in', async () => {
    // The hero sized the crest and forgot the stand-in, so a side ESPN has
    // no logo for -- most domestic cricket -- put a 28px pill beside a 42px
    // crest and the hero came out lopsided.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    board = { events: [cricketMatch({ id: '9001' })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.click('.mrow');
    await page.waitForSelector('#sheet.open');
    // The sheet slides in, a crest measures nothing until it is laid out, and
    // the two of them are still travelling up from the row that was tapped --
    // mid-flight they are drawn at the row's size, which is the whole point
    // of the journey and not the thing this test is about.
    await page.waitForFunction(() => {
      const ns = document.querySelectorAll('#sheetHero .logo, #sheetHero .logo-ph');
      return ns.length === 2 && [...ns].every(n =>
        n.getBoundingClientRect().width > 0 && n.getAnimations().length === 0);
    }, null, { timeout: 5000 });
    const marks = await page.$$eval('#sheetHero .logo, #sheetHero .logo-ph',
      ns => ns.map(n => Math.round(n.getBoundingClientRect().width)));
    assert.equal(marks.length, 2, 'both sides are marked');
    assert.deepEqual(marks, [40, 40], 'at the same size, crest or not');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const openSheet = async (page, ev, detail = {}) => {
    board = { events: [ev], at: new Date().toISOString() };
    await page.route('**/sports/match*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ event: ev, ...detail }),
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.evaluate(() => document.querySelector('.mrow').click());
    await page.waitForSelector('#sheet.open');
    await page.waitForTimeout(700);
  };

  test('a crest that will not load gives way to the initials', async () => {
    // The onerror attribute was written with unescaped quotes in it, so it
    // was a syntax error and every missing crest showed a broken picture.
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const ev = match();
    ev.teams = ev.teams.map(t => ({ ...t, logo: '/no-such-crest-' + t.abbr + '.png' }));
    board = { events: [ev], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.mrow .logo-ph').length === 2, null, { timeout: 4000 });
    assert.deepEqual(await page.$$eval('.mrow .logo-ph', ns => ns.map(n => n.textContent)), ['ARS', 'CHE']);
    assert.equal(await page.locator('.mrow img.logo').count(), 0);
    assert.deepEqual(errors.filter(x => !/404/.test(x)), []);
    await ctx.close();
  });

  test('a match to come shows its kick-off where the score will be', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const day = new Date(Date.now() + 86400000); day.setHours(20, 30, 0, 0);
    board = { events: [match({ state: 'pre', clock: '', detail: '', date: day.toISOString() })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow.pre');
    assert.match(await page.textContent('.mrow .ko'), /8:30\s*PM/i);
    assert.equal(await page.locator('.mrow .sc').count(), 0, 'and no empty score cell');
    // The date is said once, by the heading, and it is the date and not
    // only the word.
    assert.match(await page.textContent('.sect-t'), /^Tomorrow · .*\d/);
    const box = await page.evaluate(() => {
      const a = document.querySelector('.psides').getBoundingClientRect();
      const b = document.querySelector('.pwhen').getBoundingClientRect();
      return a.right <= b.left + 0.5;
    });
    assert.ok(box, 'beside the names, not over them');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a long name wraps rather than push the kick-off off the card', async () => {
    const { ctx, page } = await open({ viewport: { width: 320, height: 700 } });
    await seed(page, {});
    const ev = match({ state: 'pre', clock: '', detail: '', date: new Date(Date.now() + 86400000).toISOString() });
    ev.teams[1] = { ...ev.teams[1], name: 'Wolverhampton Wanderers' };
    board = { events: [ev], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow.pre');
    const over = await page.evaluate(() => {
      const row = document.querySelector('.mrow.pre'), r = row.getBoundingClientRect();
      const edge = r.right - parseFloat(getComputedStyle(row).paddingRight);
      return [...row.querySelectorAll('.pwhen *')].filter(n => n.getBoundingClientRect().right > edge + 0.5).length;
    });
    assert.equal(over, 0);
    await ctx.close();
  });

  test('the cricket sheet opens on the score', async () => {
    // It used to say "Thunder need 24 runs" between two crests, and no score.
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const ev = cricketMatch();
    ev.teams[1] = { ...ev.teams[1], score: '252 & 38/1 (19 ov, target 380)' };
    await openSheet(page, ev);
    assert.deepEqual(await page.$$eval('#sheetHero .cv', ns => ns.map(n => n.textContent)), ['205/8', '38/1']);
    assert.deepEqual(await page.$$eval('#sheetHero .nm small', ns => ns.map(n => n.textContent)), ['20 ov', '252 & 38/1 · 19 ov']);
    assert.match(await page.textContent('#sheetHero'), /Thunder need 24 runs/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the scorers are named only when they add up to the score', async () => {
    const goal = (clock, who, teamId, typeText = 'Goal') => ({ kind: 'goal', clock, typeText, teamId, players: [who, 'Assist'] });
    const ev = match();
    ev.teams = ev.teams.map((t, i) => ({ ...t, score: i ? '1' : '2' }));
    // Newest first, as the server sends it.
    const timeline = [goal("60'", 'Saka', '359', 'Penalty - Scored'), goal("40'", 'Palmer', '363'), goal("12'", 'Saka', '359')];
    for (const [list, want] of [
      [timeline, ["Saka 12', 60' (pen)", "Palmer 40'"]],
      [timeline.slice(1), []],
    ]) {
      const { ctx, page, errors } = await open();
      await seed(page, {});
      await openSheet(page, ev, { timeline: list });
      const got = await page.$$eval('#heroGoals .goals > div', ns => ns.map(n => n.textContent));
      assert.deepEqual(got, want);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  test('a saved penalty is not drawn as a substitution, and a goal says what it made the score', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const k = (kind, typeText, players, more) => ({ kind, typeText, players, clock: "25'", teamId: '359', ...more });
    await openSheet(page, match(), { timeline: [k('goal', 'Goal', ['Saka'], { score: '1–0' }), k('other', 'Penalty - Saved', ['Rice']),
      k('sub', 'Substitution', ['Nwaneri', 'Saka']), k('yellow', 'Yellow Card', ['Gabriel'])] });
    const rows = await page.$$eval('.tlr', rs => rs.map(r => ({ text: r.innerText.replace(/\s+/g, ' '),
      icon: r.querySelector('.tli').innerHTML, tall: r.getBoundingClientRect().height })));
    assert.match(rows[0].text, /Saka.*1–0/);
    assert.match(rows[1].text, /Penalty saved/);
    assert.notEqual(rows[1].icon, rows[2].icon, 'not the arrows of a change of player');
    assert.ok(rows[2].tall < rows[0].tall * .75 && rows[3].tall < rows[0].tall * .75, 'changes and bookings are quieter than a goal');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('line-ups say who scored, who was booked, and who came on for whom', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const man = (n, more) => ({ id: String(n), name: 'Player ' + n, short: 'P' + n, jersey: String(n), pos: '', ...more });
    const side = (homeAway, name) => ({ id: homeAway, name, abbr: name.slice(0, 3), homeAway, formation: '4-4-2',
      starters: [man(1), man(2, { goals: 2, yellow: true, off: true })],
      bench: [man(12), man(13, { on: true, at: "90'+2'", for: 'Player 3' }), man(14, { on: true, at: "66'", for: 'Player 2' }), man(15)] });
    await openSheet(page, match(), { timeline: [], stats: null, lineups: [side('home', 'Arsenal'), side('away', 'Chelsea')] });
    await page.click('#sheetSeg [data-k="lineups"], #sheetSeg button:has-text("Line-ups")');
    await page.waitForSelector('.pitch');
    assert.equal(await page.locator('.phalf.home .did').getAttribute('aria-label'), '2 goals, booked');
    const bench = page.locator('.bench').first();
    assert.deepEqual(await bench.locator('.bp').evaluateAll(bs => bs.map(b => b.innerText.replace(/\s+/g, ' ').trim())),
      ["14 Player 14 for Player 2 66'", "13 Player 13 for Player 3 90'+2'"]);
    assert.equal(await bench.locator('.unused').innerText(), 'Not used: Player 12, Player 15');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('more fouls is not winning at fouls', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const row = (name, label) => ({ name, label, unit: '', home: '16', away: '4', homeNum: 16, awayNum: 4 });
    await openSheet(page, match(), { timeline: [], stats: { home: { abbr: 'ARS' }, away: { abbr: 'CHE' },
      rows: [row('totalShots', 'Shots'), row('foulsCommitted', 'Fouls')] } });
    await page.click('#sheetSeg button:has-text("Stats")');
    await page.waitForSelector('.strow');
    assert.deepEqual(await page.$$eval('.strow', rs => rs.map(r => r.querySelectorAll('b.dn').length)), [1, 0]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a finished cricket match opens on who won it, and the result stays in the header', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const ev = { id: 'c9', league: 'cricket/8048', leagueLabel: 'IPL', sport: 'cricket', state: 'post', detail: 'Final', summary: 'India won by 17 runs',
      name: 'IND v SL', fixture: 'India v Sri Lanka', date: new Date().toISOString(),
      teams: [{ id: '6', name: 'India', abbr: 'IND', score: '259/6' }, { id: '8', name: 'Sri Lanka', abbr: 'SL', score: '242' }] };
    await openSheet(page, ev, { card: { allotted: 20, innings: [{ innings: 1, id: '6', name: 'India', runs: 259, wickets: 6, batting: { rows: [
      { name: 'Abhishek Sharma', out: 'c Shanaka b Ratnayake', runs: '6', balls: '4', fours: '0', sixes: '1', sr: '150' }] } }],
      best: [{ label: 'Player of the match', id: '1', name: 'Vaibhav Sooryavanshi', team: '6', said: '66 (25)' }] }, balls: [] });
    await page.waitForSelector('.best');
    assert.match((await page.locator('.best.pom').innerText()).replace(/\s+/g, ' '), /Player of the match Vaibhav Sooryavanshi 66 \(25\)/i);
    assert.equal(await page.locator('.scz .bo').innerText(), 'c Shanaka b Ratnayake');
    assert.equal(await page.locator('#sheetHero .hstate').innerText(), 'India won by 17 runs');
    assert.equal(await page.locator('#sheetHero .hsay').count(), 0, 'said once');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a cricket series says who leads, in the header and above its matches, and each opens', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await seed(page, {});
    const sides = (a, b) => [{ id: '6', name: 'India', abbr: 'IND', score: a }, { id: '8', name: 'Sri Lanka', abbr: 'SL', score: b }];
    const m = (id, day, state, a, b) => ({ id, league: 'cricket/9', leagueLabel: 'Tour', sport: 'cricket', state, title: day + ' T20I', detail: '',
      summary: state === 'post' ? 'India won by ' + id + ' runs' : '', name: 'IND v SL', date: new Date(Date.now() - (30 - id) * 86400000).toISOString(), teams: sides(a, b) });
    const first = m('11', '1st', 'post', '169/5', '150'), second = m('12', '2nd', 'post', '191/8', '161/7'), third = m('30', '3rd', 'in', '40/1', '');
    await page.route('**/sports/cricket-series*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ series: {
      title: 'T20I series', lead: 'India lead the 3-match series 2–0', matches: [first, second, third], others: [{ kind: 'ODI', lead: 'Sri Lanka won the 3-match series 2–1' }] } }) }));
    await openSheet(page, third, { card: null, balls: [] });
    // Each match answers as itself, or the third one overwrites whichever was opened.
    await page.route('**/sports/match*', r => r.fulfill({ json: { event: [first, second, third].find(x => r.request().url().endsWith('id=' + x.id)), card: null, balls: [] } }));
    assert.equal(await page.locator('.hlead').innerText(), 'India lead the 3\u2011match series 2–0');
    await page.click('.hlead');
    assert.equal(await page.locator('.serlead').innerText(), 'India lead the 3\u2011match series 2–0');
    const rows = await page.$$eval('.ser .trow', rs => rs.map(r => r.innerText.replace(/\s+/g, ' ')));
    assert.equal(rows.length, 3);
    assert.match(rows[0], /India won by 11 runs 1st T20I IND 169\/5 SL 150/);
    assert.match(rows[2], /Live now 3rd T20I · This match/);
    assert.match(await page.locator('.serother').innerText(), /ODI Sri Lanka won/);
    await page.locator('.ser .trow').first().click();
    await page.waitForFunction(() => openEvent.id === '11');
    // With scores hidden, the score of a series is a score as well.
    await page.evaluate(() => { prefs.hideScores = true; revealed.clear(); revealed.add('30'); });
    await page.click('#sheetBack');
    await page.waitForFunction(() => openEvent.id === '30');
    await page.click('#sheetSeg button:has-text("Series")');
    assert.equal(await page.locator('.hlead, .serlead').count(), 0);
    assert.match((await page.locator('.ser .trow').first().innerText()), /Score hidden/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a match that is in no series has no Series tab', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await seed(page, {});
    await page.route('**/sports/cricket-series*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{"series":null}' }));
    await openSheet(page, { id: 'c1', league: 'cricket/8048', sport: 'cricket', state: 'in', title: '9th Match', name: 'A v B', date: new Date().toISOString(),
      teams: [{ id: '1', name: 'A', abbr: 'A', score: '9/1' }, { id: '2', name: 'B', abbr: 'B', score: '' }] }, { card: null, balls: [] });
    assert.equal(await page.locator('#sheetSeg button:has-text("Series")').count(), 0);
    assert.equal(await page.locator('.hlead').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a second leg says the aggregate in the header, and the earlier meetings have their scores', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const met = (id, h, a) => ({ id, league: 'soccer/eng.1', sport: 'football', state: 'post', detail: 'FT', date: '2024-05-08T19:00Z',
      teams: [{ id: '363', name: 'Chelsea', home: true, score: h }, { id: '359', name: 'Arsenal', score: a }] });
    await openSheet(page, match(), { timeline: [], stats: null, form: null, series: {
      tie: { title: 'Semifinals', lead: 'Arsenal lead 3–1 on aggregate', matches: [met('a', '1', '2')] },
      meetings: { title: 'Last 2 meetings', lead: '1 win each', matches: [met('b', '0', '4'), met('c', '2', '0')] } } });
    assert.equal(await page.locator('.hlead').innerText(), 'Arsenal lead 3–1 on aggregate');
    await page.click('.hlead');
    const text = await page.$$eval('.ser', ps => ps.map(p => p.innerText.replace(/\s+/g, ' ')));
    assert.match(text[0], /Semifinals Arsenal lead 3–1 on aggregate .*Chelsea 1–2 Arsenal .*Arsenal 1–0 Chelsea .*This match/);
    assert.match(text[1], /Last 2 meetings 1 win each .*2024.*0–4.*2–0/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('two substitutions in a minute are two substitutions', async () => {
    // Matched on the clock alone, both were drawn as the second of them; and
    // "Lacey, Rashford / Substitution" did not say who had come on.
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const crest = n => 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" id="' + n + '" width="9" height="9"/>';
    const ev = match();
    ev.teams = ev.teams.map(t => ({ ...t, logo: crest(t.abbr) }));
    const sub = (on, off) => ({ kind: 'sub', clock: "88'", typeText: 'Substitution', teamId: '359', players: [on, off] });
    const said = s => ({ kind: 'sub', clock: s.clock, text: 'Substitution, Arsenal.', teamName: 'Arsenal', players: s.players });
    const subs = [sub('Nwaneri', 'Saka'), sub('Trossard', 'Martinelli')];
    await openSheet(page, ev, { timeline: subs, commentary: [...subs.map(said),
      // ESPN files this under the side that fouled him.
      { kind: null, clock: "80'", text: 'Rice (Arsenal) wins a free kick.', teamName: 'Chelsea', players: [] }] });
    const names = () => page.$$eval('.tlr:not(.said) .tlt', ns => ns.map(n => n.innerText.replace(/\s+/g, ' ')));
    const want = ['Nwaneri for Saka', 'Trossard for Martinelli'];
    assert.deepEqual(await names(), want);
    await page.click('.pick[data-pick="all"]');
    assert.deepEqual(await names(), want, 'in the full commentary too');
    assert.match(await page.getAttribute('.tlr.said img', 'src'), /ARS/, 'and the free kick is Arsenal\'s');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a scorecard shows one innings, and lets you have the others', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const inn = (n, abbr, name, runs, wickets, who, current) => ({ innings: n, abbr, name, runs, wickets, overs: '20', current, runRate: 8,
      batting: { rows: [{ name: who, out: 'caught', runs: '9', balls: '9', fours: '0', sixes: '0', sr: '100' }] } });
    await openSheet(page, cricketMatch(), { card: { allotted: 20, innings: [
      inn(1, 'AS', 'Adelaide Strikers', 223, 10, 'Opener', false), inn(2, 'ST', 'Sydney Thunder', 205, 8, 'Chaser', true)] } });
    const bat = () => page.$$eval('#sheetBody .bn', ns => ns.map(n => n.textContent));
    assert.deepEqual(await bat(), ['Chaser'], 'the one being played');
    // "223/10" is not a score anybody writes.
    assert.deepEqual(await page.$$eval('.pick', ns => ns.map(n => n.textContent)), ['AS 223', 'ST 205/8']);
    // In a column that shrinks to fit, a row that scrolls sideways can shrink
    // to nothing, and be there but impossible to touch.
    assert.ok((await page.locator('.pick').first().boundingBox()).height >= 34);
    await page.locator('.pick').first().click();
    assert.deepEqual(await bat(), ['Opener']);
    // The next poll must not put it back.
    await page.evaluate(() => drawSheet(openEvent, openDetail));
    assert.deepEqual(await bat(), ['Opener']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('ball by ball is told an over at a time', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const ball = (over, runs, score, more = {}) => ({ over, runs, score, wicket: false, text: 'A to B', innings: '1st', ...more });
    await openSheet(page, cricketMatch(), { balls: [ // newest first
      ball(4.1, 4, '24/1'), ball(3.2, 0, '20/1', { wicket: true }), ball(3.1, 1, '20/0', { text: 'A to B, 1 wide' }), ball(2.6, 2, '19/0')] });
    await page.locator('#sheetSeg button').filter({ hasText: 'Commentary' }).click();
    await page.waitForSelector('.over-h');
    assert.deepEqual(await page.$$eval('.over-h', ns => ns.map(n => n.innerText.replace(/\s+/g, ' '))),
      ['Over 5 4 runs 24/1', 'Over 4 1 run, 1 wicket 20/1',
        // Joined part way through: what it cost is not known, so not said.
        'Over 3 19/0']);
    assert.deepEqual(await page.$$eval('.balls', ns => ns.map(n => n.innerText.replace(/\s+/g, ' '))), ['4', 'wd W', '2']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a live cricket match opens on who is in, who is bowling and what is needed', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const e = cricketMatch({ summary: 'Thunder need 24 from 18 balls' });
    e.teams[0].score = '200/4 (17/20 ov, target 224)';
    const row = (name, runs, balls, notOut) => ({ name, runs, balls, fours: '1', sixes: '0', rate: '100', notOut, how: notOut ? 'not out' : 'b X' });
    const card = { innings: [{ innings: 2, team: 'Sydney Thunder', id: '1', current: true, runs: 200, wickets: 4, overs: '17', runRate: 11.76, target: 224,
      batting: { team: 'Sydney Thunder', rows: [row('A Batter', '71', '45', true), row('B Gone', '9', '9', false), row('C Batter', '7', '2', true)] },
      bowling: { team: 'Adelaide Strikers', rows: [{ name: 'D Bowler', overs: '3', maidens: '0', conceded: '29', wickets: '1', economy: '9.67' }] },
      partnerships: [{ runs: '14', balls: 4, overs: '', out: '', a: { name: 'A Batter', runs: '7' }, b: { name: 'C Batter', runs: '7' } }] }] };
    const ball = (over, runs, more = {}) => ({ over, runs, score: '200/4', wicket: false, text: 'D Bowler to A Batter, ' + runs, innings: '2nd', bowler: 'D Bowler', ...more });
    await openSheet(page, e, { card, balls: [ball(16.6, 6), ball(16.5, 1), ball(16.1, 1), ball(15.6, 1), ball(15.2, 4), ball(15.1, 0)] });
    await page.waitForSelector('.middle');
    const text = (await page.locator('.middle').innerText()).replace(/\s+/g, ' ');
    assert.match(text, /A Batter 71 45 balls C Batter 7 2 balls D Bowler Bowling 1\/29 3 ov Over 17 1 1 6 14 off 4 Together 11\.76 Run rate 8\.00 Needed/);
    assert.equal(await page.locator('.chase').count(), 0, 'what is needed is said once');
    // The over being bowled is told in full; the one before by what happened in it.
    await page.locator('#sheetSeg button').filter({ hasText: 'Commentary' }).click();
    await page.waitForSelector('.ovb');
    const lines = () => page.$$eval('.ovp', ps => ps.map(p => p.querySelectorAll('.comm div').length));
    assert.deepEqual(await lines(), [3, 1]);
    await page.locator('.ovb').nth(1).click();
    assert.deepEqual(await lines(), [3, 3]);
    await page.evaluate(() => drawSheet(openEvent, openDetail));
    assert.deepEqual(await lines(), [3, 3], 'the next poll does not shut it');
    await page.locator('.ovb').first().click();
    assert.deepEqual(await lines(), [1, 3]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the header folds to the score as you read, and comes back', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const many = n => Array.from({ length: n }, (_, i) => ({ kind: 'yellow', clock: i + "'", typeText: 'Yellow Card', teamId: '359', players: ['P' + i] }));
    const tight = () => page.evaluate(() => document.querySelector('#sheet').classList.contains('tight'));
    const roll = async y => { await page.evaluate(v => { document.querySelector('#sheetBody').scrollTop = v; }, y); await page.waitForTimeout(450); };
    await openSheet(page, match(), { timeline: many(40) });
    const h = () => page.evaluate(() => document.querySelector('#sheetHero').getBoundingClientRect().height);
    const full = await h();
    await roll(300);
    assert.equal(await tight(), true);
    assert.ok(await h() < full - 30, 'it gives the room back');
    assert.equal(await page.locator('#sheetHero .v').isVisible(), true, 'and keeps the score');
    await roll(0);
    assert.equal(await tight(), false);
    // Folding a header over a list that then has nothing left to scroll sends
    // it back to the top, which unfolds the header, and round again.
    const room = await page.evaluate(() => document.querySelector('.hfold').offsetHeight);
    await page.evaluate(r => {
      const b = document.querySelector('#sheetBody');
      b.innerHTML = '<div style="flex:0 0 auto;height:' + (b.clientHeight + r - 10) + 'px"></div>';
    }, room);
    await roll(9999);
    assert.equal(await tight(), false, 'a short list is left alone');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the biggest text on the smallest phone still fits', async () => {
    const { ctx, page, errors } = await open({ viewport: { width: 320, height: 700 } });
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const row = { name: 'Matthew Gilkes', out: 'c †Bartlett-Fraser b Venkataraghavan-Smith', runs: '129', balls: '104', fours: '10', sixes: '14', sr: '165.0' };
    await openSheet(page, cricketMatch(), { card: { allotted: 20, innings: [
      { innings: 1, abbr: 'ST', name: 'Sydney Thunder', runs: 205, wickets: 8, overs: '20', runRate: 10, batting: { rows: [row] } }] } });
    await page.evaluate(() => document.documentElement.style.setProperty('--ts', '1.35'));
    await page.waitForTimeout(200);
    const out = await page.evaluate(() => {
      const past = (sel, box) => [...document.querySelectorAll(sel)].filter(n =>
        n.getBoundingClientRect().right > document.querySelector(box).getBoundingClientRect().right + 0.5).map(n => n.textContent);
      // Words are drawn past a button's own edge, so the text is measured.
      const spill = [...document.querySelectorAll('#sheetSeg button')].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.textContent);
      return [...past('#sheetBody td, #sheetBody th', '#sheetBody .panel'), ...past('#sheetSeg button', '#sheetSeg'), ...spill];
    });
    assert.deepEqual(out, []);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a closed setting says what it is set to', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.tabbar');
    await page.click('.tabbar button[data-view="alerts"]');
    assert.equal(await page.locator('.fold[open]').count(), 0);
    const before = await page.textContent('#atFootball');
    await page.locator('.fold summary').filter({ hasText: 'Football alerts' }).click();
    await page.locator('#swFootball .sw').first().click();
    assert.notEqual(await page.textContent('#atFootball'), before, 'and keeps up as it changes');
    assert.equal(await page.textContent('#atQuiet'), 'Off');
    assert.equal(await page.textContent('#atTheme'), 'Dark');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a four and a six are told apart', async () => {
    const { ctx, page } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const ball = (over, runs) => ({ over, runs, wicket: false, text: 'x', score: '' });
    await openSheet(page, cricketMatch(), { balls: [ball(1.3, 6), ball(1.2, 4), ball(1.1, 1)] });
    await page.locator('#sheetSeg button').filter({ hasText: 'Commentary' }).click();
    await page.waitForSelector('.ball.r6');
    // Not merely different: they were 17% and 19% of the same lime. A six is
    // the solid colour and a four is a tint of it.
    const solid = s => page.$eval(s, n => {
      const c = document.createElement('canvas').getContext('2d');
      c.fillStyle = getComputedStyle(n).backgroundColor; c.fillRect(0, 0, 1, 1);
      return c.getImageData(0, 0, 1, 1).data[3] === 255;
    });
    assert.equal(await solid('.ball.r6'), true);
    assert.equal(await solid('.ball.r4'), false);
    await ctx.close();
  });

  test('the smallest text can be read, in both themes', async () => {
    for (const theme of ['dark', 'light']) {
      const { ctx, page } = await open();
      await seed(page, {});
      await page.addInitScript(t => localStorage.setItem('sportsTheme', t), theme);
      board = { events: [match()], at: new Date().toISOString() };
      await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
      await page.waitForSelector('.mrow');
      const ratios = await page.evaluate(() => {
        const rgb = v => {
          const d = document.createElement('i'); d.style.color = 'var(' + v + ')'; document.body.append(d);
          const c = document.createElement('canvas').getContext('2d');
          c.fillStyle = getComputedStyle(d).color; c.fillRect(0, 0, 1, 1); d.remove();
          return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const lum = c => c.map(x => x / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
          .reduce((a, x, i) => a + x * [0.2126, 0.7152, 0.0722][i], 0);
        const ratio = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        return ['--label-2', '--label-3'].flatMap(ink => ['--bg', '--surface'].map(on => [ink + ' on ' + on, ratio(ink, on)]));
      });
      ratios.forEach(([what, r]) => assert.ok(r >= 4.5, theme + ': ' + what + ' is ' + r.toFixed(2)));
      await ctx.close();
    }
  });

  test('a sport filter with nothing in it says which, and offers the way back', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1', 'cricket/8044'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');

    await page.locator('#sportSeg button', { hasText: 'Cricket' }).click();
    await page.waitForSelector('.empty');
    const said = (await page.textContent('.empty')).replace(/\s+/g, ' ');
    // "Nothing here" with three tabs on screen leaves you guessing which one
    // is hiding your matches.
    assert.match(said, /no cricket matches/i);
    await page.click('#showAll');
    await page.waitForSelector('.mrow');
    assert.equal(await page.locator('.empty').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a tab with one line in it does not leave the sheet empty under it', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['soccer/eng.1'] }, null);
    board = { events: [match({ id: '401', clock: "67'" })], at: new Date().toISOString() };
    // A match ESPN has no timeline for: the tab is one sentence saying so.
    await page.route('**/sports/match*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ timeline: null }),
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.click('.mrow');
    await page.waitForSelector('#sheet.open');
    await page.waitForSelector('.sheet-b .panel.lone', { timeout: 5000 }).catch(() => {});
    const fit = await page.evaluate(() => {
      const body = document.querySelector('.sheet-b');
      const panel = body.querySelector('.panel');
      return { lone: panel.classList.contains('lone'),
        share: panel.getBoundingClientRect().height / body.getBoundingClientRect().height };
    });
    assert.equal(fit.lone, true, 'the lone card is marked as such');
    assert.ok(fit.share > 0.8, 'and takes the room it was left, got ' + fit.share.toFixed(2));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a 429 from the edge does not replace the app with the words Too Many Requests', async () => {
    /* A phone on a carrier's shared address can collect somebody else's rate
       limit. fetch() does not throw on a 429 -- it resolves with the error
       response -- so the worker used to hand that page straight to the
       screen, blanking a fully cached app. The cached scoreboard wins. */
    const { ctx, page, errors } = await open();
    await seed(page, {}, {
      at: new Date().toISOString(),
      events: [match({ id: 'cached', line: 'CACHED 2-2 ROW' })],
    });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 25000 });

    // Every navigation from here on is refused the way Cloudflare refuses one.
    await ctx.route('**/sports.html', r =>
      r.fulfill({ status: 429, contentType: 'text/plain', body: 'Too Many Requests' }));

    await page.goto(site.base + '/sports.html', { waitUntil: 'load', timeout: 25000 });
    await page.waitForTimeout(1500);
    assert.equal(await page.title(), 'Live Scores', 'the app came from the cache');
    assert.ok(!(await page.content()).includes('Too Many Requests'),
      'the raw refusal never reaches the screen');
    assert.ok(await page.locator('.tabbar').count() > 0, 'and it is the whole app, not a fragment');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a 404 is still a 404, not a stale page served over it', async () => {
    // Only "cannot serve this right now" falls back. A file that is genuinely
    // gone must not be answered with an old copy of something else.
    const { ctx, page, errors } = await open();
    await seed(page, {});
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 25000 });
    const code = await page.evaluate(async base =>
      (await fetch(base + '/sports-manifest.json?x=1')).status, site.base);
    assert.equal(code, 200, 'the cached shell file still answers');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a fault in the page is reported once, and a lost signal is not', async () => {
    const { ctx, page } = await open({ serviceWorkers: 'block' });
    const sent = [];
    await ctx.route('**/sports/client-error', r => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    assert.deepEqual(sent, [], 'an ordinary start reports nothing');
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) Promise.reject(new Error('boom'));
      Promise.reject(new TypeError('Load failed'));
      setTimeout(() => { throw new Error('bang'); });
    });
    await page.waitForTimeout(500);
    assert.deepEqual(sent.map(s => s.where).sort(), ['promise', 'window']);
    assert.equal(sent.find(s => s.where === 'promise').message, 'boom');
    await ctx.close();
  });

  test('an app script that will not even parse still gets reported', async () => {
    const { ctx, page } = await open({ serviceWorkers: 'block' });
    const sent = [];
    await ctx.route('**/sports/client-error', r => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { ok: true } }); });
    await ctx.route('**/sports.html', async r => {
      const res = await r.fetch();
      await r.fulfill({ response: res, body: (await res.text()).replace('const API = location.origin;', 'const API = = 1;') });
    });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForTimeout(500);
    assert.match((sent[0] || {}).message || 'nothing sent', /SyntaxError/);
    await ctx.close();
  });

  /* ---- the screens you only see when something is slow, broken or empty ---- */
  const never = r => new Promise(() => {});                  // a server still waking up

  test('the last board is on screen before the server has said a word', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await ctx.route('**/sports/**', never);
    await seed(page, {}, { at: new Date(Date.now() - 5 * H).toISOString(), events: [match()] });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow', { timeout: 2000 });
    // Five hours old is not "1 live", whatever it was then.
    assert.match(await page.locator('#hsub').innerText(), /Updating/);
    assert.doesNotMatch(await page.locator('#hsub').innerText(), /live/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('with no board to show it shows it is loading, then why it is slow', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await ctx.route('**/sports/**', never);
    await seed(page, {}, null);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.sk', { timeout: 2000 });
    assert.equal(await page.locator('.skw .note').isVisible(), false);
    await page.waitForSelector('.skw .note:not([hidden])', { timeout: 7000 });
    assert.match(await page.locator('.skw .note').innerText(), /Waking the server/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a server that fails says so inside one card, and an old board owns up to its age', async () => {
    const down = r => r.fulfill({ status: 503, body: 'Service unavailable' });
    let { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await ctx.route('**/sports/my-board*', down);
    await seed(page, {}, null);
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.empty #boardRetry');
    const s = await page.evaluate(() => {
      const c = document.querySelector('.empty').getBoundingClientRect();
      const p = document.querySelector('.empty p').getBoundingClientRect();
      const b = document.querySelector('#boardRetry').getBoundingClientRect();
      return { under: b.top - p.bottom, off: Math.abs((b.left + b.right) / 2 - (c.left + c.right) / 2),
        page: document.body.getBoundingClientRect().height, screen: innerHeight };
    });
    assert.ok(s.under >= 12, 'the button is below the words, got ' + s.under);
    assert.ok(s.off < 2, 'and in the middle, off by ' + s.off);
    assert.ok(s.page >= s.screen - 1, 'the page reaches the bottom of the screen');
    await ctx.unroute('**/sports/my-board*');
    await page.click('#boardRetry');
    await page.waitForSelector('.mrow');
    assert.deepEqual(errors, []);
    await ctx.close();

    ({ ctx, page, errors } = await open({ serviceWorkers: 'block' }));
    await ctx.route('**/sports/my-board*', down);
    await seed(page, {}, { at: new Date(Date.now() - 9 * 60e3).toISOString(), events: [match()] });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => /Last update/.test(document.querySelector('#hsub').textContent), null, { timeout: 5000 });
    assert.doesNotMatch(await page.locator('#hsub').innerText(), /live/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('dark screens get the crest drawn for them, and the plain one where there is none', async () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const E = 'https://a.espncdn.com/i/teamlogos/soccer/';
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await ctx.route('https://a.espncdn.com/**', r => r.request().url().includes('500-dark/999')
      ? r.fulfill({ status: 404, body: '' }) : r.fulfill({ contentType: 'image/png', body: PNG }));
    const sides = match().teams;
    board = { at: new Date().toISOString(), events: [match({ state: 'pre', teams: [
      { ...sides[0], logo: E + '500/367.png' }, { ...sides[1], logo: E + '500/999.png' }] })] };
    await seed(page, {});
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.waitForTimeout(500);
    const srcs = () => page.$$eval('.mrow img.logo', is => is.map(i => i.getAttribute('src').split('soccer/')[1]));
    assert.deepEqual(await srcs(), ['500-dark/367.png', '500/999.png'], 'a missing dark one is not a missing crest');
    await page.evaluate(() => applyTheme('light'));
    await page.waitForTimeout(200);
    assert.deepEqual(await srcs(), ['500/367.png', '500/999.png']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  /* ---- Following ---- */
  const openFollow = async (prefs, routes = {}) => {
    const o = await open({ serviceWorkers: 'block' });
    for (const [path, json] of Object.entries(routes)) await o.ctx.route('**' + path + '*', r =>
      r.fulfill({ json: typeof json === 'function' ? json(new URL(r.request().url())) : json }));
    await seed(o.page, prefs);
    await o.page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await o.page.click('.tabbar button[data-view="follow"]');
    await o.page.waitForTimeout(500);
    return o;
  };
  const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('sportsPrefs')));

  test('taking a team or a tournament off can be undone, picks and place included', async () => {
    const { ctx, page, errors } = await openFollow({
      leagues: ['soccer/eng.1', 'soccer/esp.1', 'cricket/8044'], teams: { 'soccer/eng.1': ['359'] },
      teamMode: { 'soccer/eng.1': 'only' }, follow: { football: ['359', '360'], cricket: [] } });
    await page.locator('#myComps .frw-x').first().click();
    assert.deepEqual((await stored(page)).leagues, ['soccer/esp.1', 'cricket/8044']);
    await page.click('.toast button');
    let p = await stored(page);
    assert.deepEqual(p.leagues, ['soccer/eng.1', 'soccer/esp.1', 'cricket/8044']);
    assert.deepEqual([p.teams['soccer/eng.1'], p.teamMode['soccer/eng.1']], [['359'], 'only']);
    await page.waitForTimeout(600);
    await page.locator('#myTeams .frw-x').first().click();
    assert.deepEqual((await stored(page)).follow.football, ['360']);
    await page.click('.toast button');
    assert.deepEqual((await stored(page)).follow.football, ['359', '360']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a tournament’s teams open under its own row, not below every other one', async () => {
    const { ctx, page, errors } = await openFollow(
      { leagues: ['soccer/eng.1', 'soccer/esp.1', 'soccer/ita.1', 'soccer/ger.1', 'soccer/fra.1', 'cricket/8044'] },
      { '/sports/teams': { teams: [{ id: '359', name: 'Arsenal' }] } });
    assert.deepEqual(await page.$$eval('#myComps > h3', hs => hs.map(h => h.textContent)), ['Football', 'Cricket']);
    await page.locator('#myComps .frw-b').first().click();
    await page.waitForSelector('.tp');
    const gap = await page.evaluate(() => document.querySelector('.cfilter').getBoundingClientRect().top -
      document.querySelector('.frw.open').getBoundingClientRect().bottom);
    assert.ok(gap >= 0 && gap < 30, 'right under the chip that was tapped, got ' + gap);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the tournaments you follow say when they are next on, soonest first, and the idle ones wait behind one line', async () => {
    const day = n => new Date(Date.now() + n * 86400000).toISOString();
    const ids = ['soccer/eng.1', 'soccer/esp.1', 'soccer/ita.1', 'soccer/ger.1', 'soccer/fra.1', 'cricket/8048'];
    const { ctx, page, errors } = await openFollow({ leagues: ids }, {
      '/sports/my-board': () => ({ at: day(0), events: [], comps: { [ids[0]]: { at: day(3) }, [ids[1]]: { at: day(1) },
        [ids[2]]: { live: 2 }, [ids[3]]: {}, [ids[4]]: {}, [ids[5]]: {} } }) });
    await page.waitForSelector('#myComps .fold');
    const rows = await page.$$eval('#myComps > .frows .frw-t', rs => rs.map(r => r.innerText.replace(/\s+/g, ' ')));
    assert.equal(rows.length, 3);
    assert.match(rows[0], /2 live now/);
    assert.match(rows[1], /Tomorrow/);
    assert.match(await page.locator('#myComps .fold summary').innerText(), /^3 with nothing coming up/);
    // Folded is not stuck: one of them can still be let go of.
    await page.click('#myComps .fold summary');
    await page.locator('#myComps .fold .frw-x').first().click();
    assert.equal((await stored(page)).leagues.length, 5);
    assert.ok(await page.locator('#myComps .frw').count() === 5);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a tournament’s badge changes with the theme while the page is open', async () => {
    const pic = id => 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" id="' + id + '" width="9" height="9"/>';
    const { ctx, page, errors } = await openFollow({ leagues: ['soccer/eng.1'] }, {
      '/sports/my-board': () => ({ at: new Date().toISOString(), events: [], comps: { 'soccer/eng.1': { logo: pic('day'), dark: pic('night') } } }) });
    await page.waitForSelector('#myComps img');
    for (const [theme, want] of [['dark', /night/], ['light', /day/], ['dark', /night/]]) {
      await page.evaluate(t => applyTheme(t), theme);
      assert.match(await page.getAttribute('#myComps img', 'src'), want, theme);
    }
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('what can be added stays folded, is listed once, and can be searched', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: 'cricket/9' + i, label: 'Series ' + i, live: i === 19 ? 2 : 0 }));
    const { ctx, page, errors } = await openFollow({ leagues: ['soccer/eng.1'] }, {
      '/sports/leagues': { leagues: [{ id: 'soccer/eng.1', group: 'Football', label: 'Premier League' },
        { id: 'cricket/8044', group: 'Cricket', label: 'Big Bash League' }] },
      '/sports/series': u => ({ series: u.searchParams.get('sport') === 'football'
        ? [{ id: 'soccer/eng.1', label: 'English Premier League' }]
        : [{ id: 'cricket/1', label: 'Big Bash League' }, ...many] }) });
    assert.equal(await page.locator('#compSearch').isVisible(), false);
    await page.click('#addComps > summary');
    const list = () => page.$$eval('#catalogue .chip', cs => cs.map(c => c.textContent.trim()));
    const first = await list();
    assert.equal(first[0], 'Series 19 2 live', 'what is live leads');
    assert.equal(first.length, 6, 'and it is a short list: ' + first);
    assert.equal(first.filter(l => l === 'Big Bash League').length, 1);
    assert.ok(!first.some(l => /Premier/.test(l)), 'nothing already followed is offered');
    await page.fill('#compSearch', 'series 17');
    assert.deepEqual(await list(), ['Series 17']);
    await page.click('#catalogue .chip');
    assert.deepEqual((await stored(page)).leagues, ['soccer/eng.1', 'cricket/917']);
    assert.match(await page.locator('#myComps').innerText(), /Series 17/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('one search covers both sports and tells two sides with one name apart', async () => {
    const { ctx, page, errors } = await openFollow({ leagues: [], follow: { football: ['6'], cricket: [] } }, {
      '/sports/search-teams': u => (assert.equal(u.searchParams.get('sport'), 'all'), { teams: [
        { id: '6', sport: 'cricket', name: 'India' }, { id: '382', sport: 'football', name: 'Manchester City' },
        { id: '19257', sport: 'football', name: 'Manchester City', women: true }] }) });
    await page.fill('#teamSearch', 'in');
    await page.waitForSelector('.res');
    assert.deepEqual(await page.$$eval('.res small', s => s.map(x => x.textContent)), ['Cricket', 'Football', 'Football · Women']);
    assert.equal(await page.locator('.res .plus').first().innerText(), '＋', 'football’s number 6 is somebody else');
    await page.locator('.res').first().click();
    const names = await page.$$eval('#myTeams .frw-t b', cs => cs.map(c => c.textContent));
    assert.deepEqual(names, ['India', 'Football team'], 'and does not take India’s name');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a long alert history does not bury the switches', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await seed(page, {});
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.evaluate(async () => (await caches.open('sports-cfg')).put('/__alerts', new Response(JSON.stringify(
      Array.from({ length: 12 }, (_, i) => ({ id: String(i), title: 'Goal ' + i, at: Date.now() - i * 60000 }))))));
    await page.click('.tabbar button[data-view="alerts"]');
    await page.waitForSelector('.aitem');
    assert.equal(await page.locator('.aitem').count(), 5);
    await page.click('.more');
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.aitem').count(), 12);
    assert.equal(await page.locator('.more').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('in Safari, which has no notifications to ask about, the app still runs', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    await page.addInitScript(() => { delete window.Notification; delete window.PushManager; });
    await openSheet(page, match({ state: 'in' }), { timeline: [], stats: null, form: null });
    assert.equal(await page.evaluate(() => typeof Notification), 'undefined');
    // Coming back to it has to refresh what is open, which is below the check.
    const asked = page.waitForRequest(/\/sports\/match\?/, { timeout: 5000 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await asked;
    assert.equal(await page.evaluate(() => registerPush()), false);
    await page.click('#sheetClose');
    await page.evaluate(() => document.querySelector('[data-view="alerts"]').click());
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a club is known by its last word, and a country by all of them', async () => {
    const { ctx, page } = await open();
    await seed(page, {});
    await page.goto(site.base + '/sports.html');
    const said = names => page.evaluate(ns => ns.map(name => teamWord({ name, abbr: 'XX' }, 'cricket')), names);
    assert.deepEqual(await said(['Sydney Thunder', 'Sri Lanka', 'New Zealand Women', 'India Women', 'India A', 'West Indies', 'India']),
      ['Thunder', 'Sri Lanka', 'New Zealand Women', 'India Women', 'India A', 'West Indies', 'India']);
    await ctx.close();
  });

  test('the catch-up is asked for by name, even before the app knows it is signed up', async () => {
    const { ctx, page } = await open();
    await page.route('**/sports/prefs?*', async r => { await new Promise(go => setTimeout(go, 1500)); return r.continue().catch(() => {}); });
    await seed(page, { follow: { football: ['359'], cricket: [] } });
    const asked = page.waitForRequest(/\/sports\/recap\?/);
    await page.goto(site.base + '/sports.html');
    const id = new URL((await asked).url()).searchParams.get('userId');
    assert.ok(id);
    assert.equal(id, await page.evaluate(() => uid));
    assert.equal(await page.evaluate(() => subscribed), false, 'it was asked before the answer came');
    await ctx.close();
  });

  test('up to speed: a card with two parts, a page with them all, and a cross that lasts', async () => {
    const { ctx, page, errors } = await open();
    const e = match({ state: 'post' }), part = (id, title, text, by = 'ai') => ({ id, title, text, by, rows: [e] });
    let asked = 0;
    await page.route('**/sports/recap*', r => { asked += 1; return r.fulfill({ json: { at: new Date().toISOString(), day: '2027-01-01T00:30:00.000Z', pending: asked === 1,
      parts: [part('yesterday', 'Yesterday', 'Liverpool beat Chelsea 3–0.'), part('today', 'Today', asked === 1 ? 'Plain words.' : 'Arsenal are the ones to watch.'), { ...part('tomorrow', 'Tomorrow', '', 'app'), said: 'Arsenal play Chelsea.' }, part('week', 'The last 7 days', 'Arsenal won twice.')] } }); });
    await page.clock.install({ time: new Date(2027, 0, 1, 9, 0) });
    await seed(page, {});
    await page.goto(site.base + '/sports.html');
    await page.waitForSelector('#recap:not([hidden])');
    const card = async () => (await page.locator('#recap').innerText()).replace(/\s+/g, ' ');
    assert.match(await card(), /Up to speed Yesterday Liverpool beat Chelsea 3–0\. Today Plain words\./);
    await page.clock.runFor(6000);
    await page.waitForFunction(() => /ones to watch/.test(document.querySelector('#recap').innerText));
    await page.click('.rc-go');
    await page.waitForSelector('.rcp');
    assert.deepEqual(await page.$$eval('.rcp h3', hs => hs.map(h => h.textContent)), ['Yesterday', 'Today', 'Tomorrow', 'The last 7 days']);
    assert.equal(await page.locator('.rcp').nth(2).locator(':scope > p').count(), 0, 'nothing worth adding is not added');
    assert.equal(await page.locator('.rcp').nth(2).locator('.rcr').count(), 1);
    assert.match(await page.locator('.rcn').innerText(), /Written by AI/);
    await page.locator('.rcr').first().click();
    await page.waitForFunction(() => !!openEvent);
    await page.click('#sheetBack');
    assert.equal(await page.locator('.rcp').count(), 4, 'back to the page it came from');
    await page.click('#sheetClose');
    await page.clock.runFor(1000);
    await page.click('#recap .x');
    assert.equal(await page.locator('#recap').isVisible(), false);
    await page.evaluate(() => drawBoard());
    assert.equal(await page.locator('#recap').isVisible(), false, 'and it stays closed');
    await page.clock.setFixedTime(new Date(2027, 0, 1, 18, 0));
    await page.evaluate(() => drawBoard());
    assert.match(await card(), /Today .* Tomorrow Arsenal play Chelsea\./, 'the evening has one of its own');
    await page.evaluate(() => { showSheet(false); openById(null, 'recap'); });
    assert.equal(await page.locator('#sheetTitle').innerText(), 'Up to speed', 'which is where its alert opens');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the morning list has a switch and an hour, and remembers both', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    await seed(page, { follow: { football: ['359'], cricket: ['6'] } });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.click('.tabbar button[data-view="alerts"]');
    assert.equal(await page.locator('#atMorning').innerText(), '8am and 9pm', 'on for a phone that never chose');
    await page.locator('details:has(#morningRow) summary').click();
    await page.selectOption('#morningAt', '6');
    assert.equal(await page.locator('#atMorning').innerText(), '6am and 9pm');
    const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('sportsPrefs')).morning);
    assert.deepEqual(await kept(), { on: true, at: 6 });
    await page.locator('#morningRow [role="switch"], #morningRow button, #morningRow input').first().click();
    assert.deepEqual(await kept(), { on: false, at: 6 });
    assert.equal(await page.locator('#atMorning').innerText(), '9pm');
    assert.equal(await page.locator('#morningMore').isVisible(), false);
    await page.locator('#eveningRow [role="switch"], #eveningRow button, #eveningRow input').first().click();
    assert.equal(await page.locator('#atMorning').innerText(), 'Off');
    const names = await page.$$eval('#swFootball, #swCricket', hs => hs.map(h => h.textContent).join());
    for (const n of ['Line-ups', 'Toss', 'Tight finish']) assert.ok(names.includes(n), n);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the catch-up card gives a cricket result in words, and opens the match', async () => {
    const { ctx, page, errors } = await open({ serviceWorkers: 'block' });
    const was = [cricketMatch({ id: 'done' }), cricketMatch({ id: 'on', line: 'before' })];
    board = { at: new Date().toISOString(), events: [
      cricketMatch({ id: 'done', state: 'post', summary: 'Strikers won by 18 runs', line: 'ST 205/8 (20 ov, target 224) | AS 223/3' }),
      cricketMatch({ id: 'on' })] };
    await seed(page, { leagues: ['cricket/8044'] }, { at: new Date(Date.now() - 3 * H).toISOString(), events: was });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('#away li');
    assert.deepEqual(await page.$$eval('#away li', ls => ls.map(l => l.textContent.trim())),
      ['ST v AS Strikers won by 18 runs', 'ST v AS now ST 205/8']);
    await page.locator('#away li button').first().click();
    await page.waitForSelector('#sheet.open, #sheet[open], .sheet.on', { timeout: 3000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  /* ---- a long board, and what is yours on it ---- */
  const inDays = (n, h = 15) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, 0, 0, 0); return d.toISOString(); };
  const pre = (id, day, home, away, over = {}) => match({ id, state: 'pre', clock: '', detail: '', date: inDays(day),
    teams: [home, away].map((t, i) => ({ id: t, name: 'Team ' + t, short: 'Team ' + t, abbr: 'T' + t, score: '', home: !i, logo: '' })), ...over });
  const TABLE = { table: { name: 'PL', groups: [{ name: 'Premier League', rows: [
    { rank: 1, id: '359', name: 'Arsenal', played: '17', diff: '+14', points: '38', note: 'Champions League' },
    { rank: 2, id: '20', name: 'Team 20', played: '17', diff: '+3', points: '25', note: '' },
    { rank: 3, id: '21', name: 'Team 21', played: '17', diff: '-12', points: '13', note: 'Relegation' }] }] } };
  const boardOf = async (prefs, evs, routes = {}) => {
    const o = await open({ serviceWorkers: 'block' });
    for (const [path, json] of Object.entries(routes)) await o.ctx.route('**' + path + '*', r => r.fulfill({ json }));
    board = { at: new Date().toISOString(), events: evs };
    await seed(o.page, prefs);
    await o.page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await o.page.waitForSelector('.mrow');
    return o;
  };

  test('your teams lead each day, and later days fold up everything else', async () => {
    const later = ['10', '11', '12', '13'].map((t, i) => pre('l' + i, 5, t, t + '0'));
    const { ctx, page, errors } = await boardOf({ follow: { football: ['359'], cricket: [] } },
      [pre('a', 1, '1', '2'), pre('b', 1, '359', '3'), ...later, pre('mine', 5, '4', '359')]);
    const ids = () => page.$$eval('.mrow', rs => rs.map(r => r.dataset.id));
    assert.deepEqual(await ids(), ['b', 'a', 'mine'], 'tomorrow whole with yours on top, then only yours');
    assert.deepEqual(await page.$$eval('.side:has(.you) .nm', ns => ns.map(n => n.textContent.trim())), ['Team 359', 'Team 359']);
    assert.match(await page.locator('.dayfold').innerText(), /4 more matches/);
    await page.click('.dayfold');
    assert.equal((await ids()).length, 7);
    await page.evaluate(() => loadBoard());
    await page.waitForTimeout(300);
    assert.equal((await ids()).length, 7, 'and a refresh does not shut it again');
    await page.click('.dayfold');
    assert.equal((await ids()).length, 3);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a league’s name opens its table and all of its matches', async () => {
    const { ctx, page, errors } = await boardOf({ follow: { football: ['359'], cricket: [] } },
      [match({ id: '401' }), ...['10', '11', '12'].map((t, i) => pre('l' + i, 5, t, t + '0')), cricketMatch({ id: '9001' })],
      { '/sports/standings': TABLE });
    await page.locator('.card-h').first().click();
    await page.waitForSelector('#sheet.open .tbl');
    assert.equal(await page.locator('#sheetTitle').innerText(), 'Premier League');
    assert.equal(await page.locator('.tbl tr.me').innerText().then(t => /Arsenal/.test(t)), true);
    assert.deepEqual(await page.$$eval('.zkey span', z => z.map(x => x.textContent)), ['Champions League', 'Relegation']);
    const right = await page.evaluate(() => innerWidth - document.querySelector('#sheetClose').getBoundingClientRect().right);
    assert.ok(right < 30, 'the cross is in its corner, got ' + right);
    await page.locator('#sheetSeg button').nth(1).click();
    assert.equal(await page.locator('#sheetBody .mrow').count(), 4, 'folded days included, cricket not');
    await page.locator('#sheetBody .mrow').first().click();
    await page.waitForSelector('#sheetHero .hero');
    assert.match(await page.locator('#sheetTitle').innerText(), /Arsenal/);
    await page.click('#sheetClose');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a preview says where both sides stand and what they did, and offers no empty tab', async () => {
    const g = (result, score, opponent) => ({ result, score, opponent, opponentAbbr: opponent.slice(0, 3).toUpperCase(), home: true, date: inDays(-3) });
    const ev = pre('p', 1, '20', '21');
    const { ctx, page, errors } = await boardOf({}, [ev], { '/sports/standings': TABLE, '/sports/match': { event: ev, lineups: null, stats: null,
      form: { form: [{ id: '20', name: 'Team 20', short: 'T20', games: [g('L', '1-0', 'Everton')] }, { id: '21', name: 'Team 21', short: 'T21', games: [g('W', '2-1', 'Fulham')] }],
        head: { summary: 'T20 leads series 3-1-1' } } } });
    await page.click('.mrow');
    await page.waitForSelector('.fg');
    await page.waitForSelector('#sheetBody .tbl');
    assert.equal(await page.locator('#sheetBody .tbl tbody tr').count(), 2);
    assert.deepEqual(await page.$$eval('.fg b', b => b.map(x => x.textContent)), ['0–1', '2–1'], 'a defeat reads as one');
    assert.match(await page.locator('#sheetBody').innerText(), /Head to head: T20 leads 3-1-1/);
    const tabs = () => page.locator('#sheetSeg button').allTextContents();
    assert.deepEqual(await tabs(), ['Preview', 'Table']);
    // The one you are reading stays, even if its data goes missing.
    await page.evaluate(() => { sheetTab = 'lineups'; drawSheet(openEvent, openDetail); });
    assert.deepEqual(await tabs(), ['Preview', 'Line-ups', 'Table']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the last hour before kick-off counts down', async () => {
    const at = m => ({ date: new Date(Date.now() + m * 60000 - 5000).toISOString() });
    const { ctx, page, errors } = await boardOf({}, [pre('s', 0, '1', '2', at(25)), pre('t', 0, '3', '4', at(300))]);
    assert.match(await page.locator('.mrow[data-id="s"] .soon').innerText(), /^in 25 min$/);
    assert.equal(await page.locator('.soon').count(), 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const done = (id, d, home, away, score, over = {}) => {
    const e = pre(id, d, home, away, { state: 'post', detail: 'FT', ...over });
    e.teams.forEach((t, i) => { t.score = String(score[i]); });
    return e;
  };
  const TEAM = { team: { sport: 'football', id: '359', name: 'Arsenal', short: 'Arsenal', abbr: 'ARS', logo: '', colour: 'ef0107', league: 'soccer/eng.1', standing: '1st · Premier League' },
    last: [done('w', -3, '5', '359', [1, 2], { res: 'W' }), done('x', -8, '359', '6', [0, 3], { res: 'L' })], next: [pre('n', 2, '359', '7'), pre('o', 9, '8', '359')] };

  test('a badge for each of your teams says how it did and when it plays, and opens its page', async () => {
    const { ctx, page, errors } = await boardOf({ follow: { football: ['359'], cricket: [] } }, [pre('a', 0, '1', '2')],
      { '/sports/my-teams': { teams: [{ ...TEAM, last: TEAM.last.slice(0, 1), next: TEAM.next.slice(0, 1) }] }, '/sports/team': TEAM, '/sports/standings': TABLE });
    await page.waitForSelector('.tbadge[data-team]');
    const say = (await page.locator('.tbadge[data-team]').innerText()).split(/\s*\n\s*/);
    assert.deepEqual(say.slice(0, 3), ['ARS', 'W', 'Arsenal']);
    assert.match(say[3], /\d/, 'and when the next one is');
    await page.click('.tbadge[data-team]');
    await page.waitForSelector('.trow');
    assert.equal(await page.locator('#sheetTitle').innerText(), 'Arsenal');
    await page.waitForFunction(() => document.querySelectorAll('.trow').length === 4);
    assert.match((await page.locator('.trow').first().innerText()).replace(/\s+/g, ' '), /Team 5 .*Away 2–1 W/, 'the last match, its own goals first');
    assert.match(await page.locator('.thero').innerText(), /1st · Premier League/);
    await page.waitForFunction(() => /Table/i.test(document.querySelector('#sheetSeg').textContent));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a team playing now shows its score on the badge, off the board', async () => {
    const live = pre('n', 0, '359', '7', { state: 'in', detail: "60'", clock: "60'" });
    live.teams[0].score = '2'; live.teams[1].score = '1';
    const { ctx, page, errors } = await boardOf({ follow: { football: ['359'], cricket: [] } }, [live], { '/sports/my-teams': { teams: [TEAM] } });
    await page.waitForSelector('.tbadge.live');
    assert.match(await page.locator('.tbadge.live .tb-w').innerText(), /^2–1$/);
    await page.evaluate(() => { prefs.hideScores = true; drawBoard(); });
    assert.equal(await page.locator('.tbadge[data-team]').innerText().then(t => /2–1|\bW\b/.test(t)), false, 'unless you hide scores');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a crest opens its team, the arrow goes back to the match, the cross closes it all', async () => {
    const ev = pre('p', 1, '20', '21');
    const { ctx, page, errors } = await boardOf({}, [ev], { '/sports/standings': TABLE, '/sports/match': { event: ev, lineups: null, stats: null }, '/sports/team': TEAM });
    await page.click('.mrow');
    await page.waitForSelector('#sheetHero .hcrest');
    assert.equal(await page.locator('#sheetBack').isVisible(), false);
    await page.locator('#sheetHero .hcrest').first().click();
    await page.waitForSelector('.trow');
    await page.locator('.fol').click();
    assert.deepEqual((await stored(page)).follow.football, ['20'], 'followed from its own page');
    await page.click('#sheetBack');
    await page.waitForSelector('#sheetHero .bigscore');
    assert.equal(await page.locator('#sheetBack').isVisible(), false, 'nothing behind the first');
    await page.locator('#sheetHero .hcrest').first().click();
    await page.click('#sheetClose');
    await page.waitForTimeout(400);
    await page.click('.mrow');
    assert.equal(await page.locator('#sheetBack').isVisible(), false, 'closing forgets the way back');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a team page that will not load says so and can be tried again', async () => {
    let up = false;
    const { ctx, page, errors } = await boardOf({}, [pre('p', 1, '20', '21')]);
    await ctx.route('**/sports/team?*', r => r.fulfill({ status: up ? 200 : 502, json: up ? TEAM : { error: 'x' } }));
    await page.evaluate(() => openTeam('football:359', { name: 'Arsenal' }));
    await page.waitForSelector('#teamRetry');
    up = true;
    await page.click('#teamRetry');
    await page.waitForSelector('.trow');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a full round shows yours and a few, and last night comes before tomorrow', async () => {
    const round = Array.from({ length: 9 }, (_, i) => pre('r' + i, 1, String(20 + i), String(40 + i)));
    const { ctx, page, errors } = await boardOf({ follow: { football: ['28'], cricket: [] } },
      [...round, pre('far', 6, '1', '2'), done('last', 0, '3', '4', [1, 0], { date: new Date(Date.now() - 60000).toISOString() })]);
    const ids = () => page.$$eval('.mrow', rs => rs.map(r => r.dataset.id));
    assert.deepEqual(await ids(), ['last', 'r8', 'r0', 'r1', 'far']);
    await page.click('.cardmore');
    assert.equal((await ids()).length, 11);
    await page.evaluate(() => loadBoard());
    await page.waitForTimeout(300);
    assert.equal((await ids()).length, 11, 'and it stays open');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const STUDY = { ask: false, catchUp: { by: 'app', lines: ['Away lead 1–0 after 30 minutes.', 'The goal: Nine Three 11′.'] }, analysis: { kind: 'football', sides: ['359', '363'], xg: [0.2, 0.9], worth: null,
    pressure: { bars: Array.from({ length: 30 }, (_, i) => (i < 15 ? 50 : -80)), halves: [] },
    shots: [{ team: '363', who: 'Nine Three', clock: '11′', x: 92, y: 30, xg: 0.48, goal: true, own: false, on: true, at: 10 }, { team: '359', who: 'Home One', clock: '20′', x: 80, y: 50, xg: 0.05, goal: false, own: false, on: false, at: 19 }],
    goals: [{ team: '363', who: 'Nine Three', clock: '11′', at: 10, own: false, xg: 0.48, end: { x: 100, y: 47 },
      steps: [{ who: 'Back One', x: 60, y: 50, how: 'pass' }, { who: 'Wide Two', x: 80, y: 10, how: 'cross' }, { who: 'Nine Three', x: 92, y: 30, how: 'goal' }] }] } };
  const FB = (over = {}) => ({ id: 'f1', league: 'soccer/eng.1', leagueLabel: 'Premier League', sport: 'football', state: 'in', clock: "30'", detail: "30'", title: '', name: 'Arsenal v Chelsea', date: new Date().toISOString(),
    teams: [{ id: '359', name: 'Arsenal', abbr: 'ARS', home: true, score: '0' }, { id: '363', name: 'Chelsea', abbr: 'CHE', score: '1' }], ...over });
  const GOAL = { timeline: [{ id: '1', kind: 'goal', typeText: 'Goal', clock: "11'", teamId: '363', players: ['Nine Three', 'Wide Two'], score: '0–1' }], commentary: null, lineups: null, stats: null };
  const withStudy = async (study, prefs = {}, opts = {}) => {
    const o = await open({ serviceWorkers: 'block', ...opts });
    await seed(o.page, prefs);
    await o.page.route('**/sports/analysis*', r => r.fulfill({ json: study }));
    return o;
  };

  test('a goal in the timeline can be watched again, and a refresh does not stop it', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB(), GOAL);
    await page.click('.tlw');
    assert.equal(await page.locator('#sheetSeg button[aria-selected="true"]').innerText(), 'ANALYSIS');
    assert.equal(await page.evaluate(() => playing), true, 'playing at once');
    await page.evaluate(() => { window.was = document.querySelector('#gBall'); drawSheet(openEvent, openDetail); });
    assert.equal(await page.evaluate(() => document.querySelector('#gBall') === window.was), true);
    await page.waitForSelector('.play.again:visible');
    const [cx, cy] = await page.evaluate(() => ['cx', 'cy'].map(k => Number(document.querySelector('#gBall').getAttribute(k))));
    assert.ok(Math.abs(cy) < 1 && Math.abs(cx - 0.53 * 340) < 1, 'in the net, on its own side: ' + cx + ',' + cy);
    assert.equal(await page.locator('.move').innerText(), 'One →\nTwo →\nThree');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a phone that asks for less motion gets the move drawn and not played', async () => {
    const { ctx, page, errors } = await withStudy(STUDY, {}, { reducedMotion: 'reduce' });
    await openSheet(page, FB(), GOAL);
    await page.click('.tlw');
    assert.equal(await page.evaluate(() => playing), false);
    assert.ok(await page.locator('#gShot').getAttribute('d'));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a finger on the pressure chart reads a minute, and one on the map reads a shot', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB(), GOAL);
    await page.click('#sheetSeg button:has-text("Analysis")');
    assert.deepEqual(await page.$$eval('.catch p', ps => ps.map(x => x.textContent)), STUDY.catchUp.lines);
    assert.equal(await page.locator('.ask').count(), 0, 'no box for questions nobody can answer');
    const chart = page.locator('[data-scrub="press"]');
    await chart.scrollIntoViewIfNeeded();
    const b = await chart.boundingBox();
    await chart.click({ position: { x: b.width * 20.5 / 90, y: 40 } });
    assert.match(await page.locator('.panel:has([data-scrub="press"]) [data-say]').innerText(), /^21′ Chelsea well on top$/, 'room is kept for the hour still to play');
    await page.click('[data-shots="363"]');
    await page.locator('[data-map] circle[data-i]').first().click({ force: true });
    assert.match(await page.locator('.panel:has([data-map]) [data-say]').innerText(), /Nine Three 11′ · goal · 48% chance of scoring/);
    await page.click('[data-shots="359"]');
    assert.equal(await page.locator('[data-map] circle[data-i]').count(), 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a question being typed survives a refresh, and its answer is text and not markup', async () => {
    const { ctx, page, errors } = await withStudy({ ...STUDY, ask: true });
    let sent = null;
    await page.route('**/sports/ask', r => { sent = r.request().postDataJSON(); r.fulfill({ json: { answer: 'Nine Three <img src=x onerror=alert(1)>' } }); });
    await openSheet(page, FB(), GOAL);
    await page.click('#sheetSeg button:has-text("Analysis")');
    await page.fill('#askQ', 'Who sco');
    await page.evaluate(() => drawSheet(openEvent, openDetail));
    await page.type('#askQ', 'red?');
    await page.press('#askQ', 'Enter');
    await page.waitForSelector('.said-ai');
    assert.equal(sent.question, 'Who scored?');
    assert.deepEqual(Object.keys(sent).sort(), ['id', 'league', 'question', 'userId']);
    assert.equal(await page.locator('.said-ai span').innerText(), 'Nine Three <img src=x onerror=alert(1)>');
    assert.equal(await page.locator('.said-ai img').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a T20 shows its chances and its race, and a match with neither has no Analysis tab', async () => {
    const overs = n => Array.from({ length: n }, (_, i) => [i + 1, (i + 1) * 8, i === 2 ? 1 : 0]);
    const study = { ask: false, catchUp: null, analysis: { kind: 'cricket', sides: ['1', '2'], worth: null, race: [{ n: 1, team: '1', overs: overs(20) }, { n: 2, team: '2', overs: overs(5) }],
      win: { team: '1', overs: 20, points: [...overs(20).map(o => [1, o[0], 50]), ...overs(5).map(o => [2, o[0], 50 + o[0] * 5])], turns: [{ inn: 2, over: 3, to: '1', by: 12, runs: 4, outs: ['Ann Bat'] }] } } };
    const { ctx, page, errors } = await withStudy(study);
    const ev = { id: 'c1', league: 'cricket/8048', sport: 'cricket', state: 'in', title: '9th Match', name: 'A v B', date: new Date().toISOString(),
      teams: [{ id: '1', name: 'Alpha', abbr: 'ALP', score: '160/1' }, { id: '2', name: 'Beta', abbr: 'BET', score: '40/1' }] };
    await openSheet(page, ev, { card: null, balls: [] });
    await page.click('#sheetSeg button:has-text("Analysis")');
    assert.match((await page.locator('.odds').innerText()).replace(/\s+/g, ' '), /75% Alpha 25% Beta/);
    assert.match((await page.locator('.swing').innerText()).replace(/\s+/g, ' '), /Bat out Chase, over 3 · 4 runs \+12% ALP/);
    const race = page.locator('[data-scrub="race"]'), b = await race.boundingBox();
    await race.click({ position: { x: b.width * 0.25, y: 30 } });
    assert.match(await page.locator('.panel:has([data-scrub="race"]) [data-say]').innerText(), /Over 5 ALP 40\/1 · BET 40\/1/);
    await page.route('**/sports/analysis*', r => r.fulfill({ json: { analysis: null, catchUp: null, ask: false } }));
    await openSheet(page, { ...ev, id: 'c2' }, { card: null, balls: [] });
    assert.equal(await page.locator('#sheetSeg button:has-text("Analysis")').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('listening reads each new ball once, and closing the match stops it', async () => {
    const { ctx, page, errors } = await withStudy({ analysis: null, catchUp: null, ask: false });
    await page.addInitScript(() => {
      window.heard = []; window.stops = 0;
      window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } };
      Object.defineProperty(window, 'speechSynthesis', { value: { speak: u => window.heard.push(u.text), cancel: () => { window.stops += 1; } } });
    });
    const ball = (seq, over, text) => ({ seq, over, runs: 1, text, score: '9/1', innings: '1' });
    const ev = { id: 'c1', league: 'cricket/8048', sport: 'cricket', state: 'in', title: '9th Match', name: 'A v B', date: new Date().toISOString(),
      teams: [{ id: '1', name: 'Alpha', abbr: 'ALP', score: '9/1 (1.4 ov)' }, { id: '2', name: 'Beta', abbr: 'BET', score: '' }] };
    await openSheet(page, ev, { card: null, balls: [ball(2, '1.2', 'Second ball'), ball(1, '1.1', 'First ball')] });
    await page.click('#sheetSeg button:has-text("Commentary")');
    await page.click('[data-listen]');
    assert.deepEqual(await page.evaluate(() => window.heard), ['Alpha 9 for 1', 'Second ball']);
    await page.route('**/sports/match*', r => r.fulfill({ json: { event: ev, card: null, balls: [ball(3, '1.3', 'Third ball'), ball(2, '1.2', 'Second ball'), ball(1, '1.1', 'First ball')] } }));
    await page.evaluate(async () => { await loadDetail(openEvent); await loadDetail(openEvent); });
    assert.deepEqual(await page.evaluate(() => window.heard.slice(2)), ['Third ball']);
    assert.equal(await page.locator('[data-listen]').getAttribute('aria-pressed'), 'true');
    const before = await page.evaluate(() => window.stops);
    await page.click('#sheetClose');
    assert.ok(await page.evaluate(() => window.stops) > before && !(await page.evaluate(() => listening)));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a finished match says it was a good one, and a hidden one says how good without the score', async () => {
    const ended = (id, a, b) => done(id, 0, a, b, [3, 2], { date: new Date(Date.now() - 3600000).toISOString() });
    const routes = { '/sports/worth': { worth: { g: { score: 9.1, why: [] }, q: { score: 3.2, why: [] } } } };
    const { ctx, page, errors } = await boardOf({}, [ended('g', '1', '2'), ended('q', '3', '4')], routes);
    await page.waitForSelector('.mworth');
    assert.deepEqual(await page.$$eval('.mworth', ws => ws.map(w => w.textContent)), ['Great match']);
    await page.evaluate(() => { prefs.hideScores = true; revealed.clear(); drawBoard(); });
    assert.deepEqual((await page.$$eval('.mworth', ws => ws.map(w => w.textContent))).sort(), ['Great match 9.1', 'Quiet match 3.2']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // A real finger: down, along in steps, and up.
  const drag = async (page, [x0, y0], [x1, y1]) => {
    const c = await page.context().newCDPSession(page);
    const send = (type, at) => c.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
    await send('touchStart', [x0, y0]);
    for (let i = 1; i <= 8; i++) { await send('touchMove', [x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8]); await page.waitForTimeout(12); }
    await send('touchEnd');
    await page.waitForTimeout(450);
  };
  const tabNow = page => page.locator('#sheetSeg button[aria-selected="true"]').innerText();

  test('a swipe turns to the next tab, but not from a chart, and not past the last', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB(), GOAL);
    await drag(page, [330, 650], [120, 655]);
    assert.equal(await tabNow(page), 'ANALYSIS');
    await page.locator('[data-scrub="press"]').scrollIntoViewIfNeeded();
    const b = await page.locator('[data-scrub="press"]').boundingBox();
    await drag(page, [b.x + b.width * .7, b.y + 30], [b.x + 30, b.y + 32]);
    assert.equal(await tabNow(page), 'ANALYSIS', 'a finger on a chart is reading it');
    await page.evaluate(() => { document.querySelector('#sheetBody').scrollTop = 0; });
    await drag(page, [120, 600], [330, 600]);
    assert.equal(await tabNow(page), 'TIMELINE');
    await drag(page, [120, 600], [330, 600]);
    assert.equal(await tabNow(page), 'TIMELINE');
    assert.equal(await page.evaluate(() => document.querySelector('#sheetBody').style.transform), '');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('pulled down far enough the sheet goes away, and a little pull springs back', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB(), GOAL);
    const isOpen = () => page.evaluate(() => document.querySelector('#sheet').classList.contains('open'));
    await drag(page, [200, 200], [200, 230]);
    assert.equal(await isOpen(), true);
    await drag(page, [200, 200], [200, 620]);
    assert.equal(await isOpen(), false);
    assert.equal(await page.evaluate(() => document.querySelector('#sheet').style.transform), '', 'and it can come back up');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a live header says who is ahead, and leads to why; a finished one does not', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB(), GOAL);
    assert.equal(await page.locator('.now').innerText(), 'Chelsea on top, last 10 minutes');
    await page.click('.now');
    assert.equal(await tabNow(page), 'ANALYSIS');
    await openSheet(page, FB({ id: 'f2', state: 'post', clock: '', detail: 'FT' }), GOAL);
    assert.equal(await page.locator('.now').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a crowd of substitutions is one line under the moments, and stays open once opened', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    const sub = i => ({ id: 's' + i, kind: 'sub', typeText: 'Substitution', clock: 60 + i + "'", teamId: '359', players: ['On ' + i, 'Off ' + i] });
    await openSheet(page, FB(), { ...GOAL, timeline: [...[5, 4, 3, 2, 1].map(sub), ...GOAL.timeline] });
    assert.equal(await page.locator('.tlr:visible').count(), 1, 'the goal');
    assert.match((await page.locator('.subs summary').innerText()).replace(/\s+/g, ' '), /Substitutions 5/);
    await page.click('.subs summary');
    await page.evaluate(() => drawSheet(openEvent, openDetail));
    assert.equal(await page.locator('.subs .tlr:visible').count(), 5);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the AI is asked when its lines are about to be read, and the charts do not wait', async () => {
    const { ctx, page, errors } = await withStudy({ ...STUDY, ask: true });
    let asked = 0, answer;
    await page.route('**/sports/catch-up*', r => { asked += 1; answer = () => r.fulfill({ json: { catchUp: { by: 'ai', lines: ['One.', 'Two.'] } } }); });
    await openSheet(page, FB(), GOAL);
    await page.evaluate(() => { subscribed = true; });
    assert.equal(asked, 0, 'a match that is only opened costs nothing');
    await page.click('#sheetSeg button:has-text("Analysis")');
    await page.waitForSelector('.catch .wait');
    assert.ok(await page.locator('[data-scrub="press"]').count());
    await page.waitForSelector('.catch p', { timeout: 5000 });
    assert.equal(await page.locator('.catch p').first().innerText(), STUDY.catchUp.lines[0], 'its own lines when the AI is slow');
    await answer();
    await page.waitForSelector('.catch .by');
    assert.deepEqual(await page.$$eval('.catch p', ps => ps.map(x => x.textContent)), ['One.', 'Two.']);
    assert.equal(asked, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a match is shared as a picture, and changing your mind is not an error', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await page.addInitScript(() => {
      window.shared = [];
      navigator.canShare = () => true;
      navigator.share = async x => { const f = x.files[0]; const i = await createImageBitmap(f); window.shared.push([f.name, f.type, i.width, i.height]); throw new DOMException('no', 'AbortError'); };
    });
    await openSheet(page, FB(), GOAL);
    await page.click('#sheetShare');
    await page.waitForFunction(() => window.shared.length && !document.querySelector('#sheetShare').disabled);
    assert.deepEqual(await page.evaluate(() => window.shared), [['Arsenal v Chelsea.png', 'image/png', 1080, 1080]]);
    assert.equal(await page.locator('.toast').count(), 0);
    await page.evaluate(() => openTeam('football:359', { name: 'Arsenal' }));
    assert.equal(await page.locator('#sheetShare').isVisible(), false, 'a team is not a match');
    assert.deepEqual(errors.filter(x => !/404/.test(x)), []);
    await ctx.close();
  });

  test('with nothing live, the next match of yours leads the page and counts down', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: ['359'] } });
    const pre = (id, hours, ids = ['359', '363']) => match({ id, state: 'pre', clock: '', detail: '', date: new Date(Date.now() + hours * 3600000 - 20000).toISOString(),
      teams: match().teams.map((t, i) => ({ ...t, id: ids[i], score: '' })) });
    board = { at: new Date().toISOString(), events: [pre('other', 1, ['1', '2']), pre('mine', 27), pre('later', 60)] };
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.nextup');
    assert.match((await page.locator('.nextup').innerText()).replace(/\s+/g, ' '), /Arsenal Your next match 1 ?d ?3 ?h .* Chelsea/);
    await page.click('.nextup');
    await page.waitForSelector('#sheet.open');
    assert.equal(await page.evaluate(() => openEvent.id), 'mine');
    await page.click('#sheetClose');
    // Something being played is the better use of the room.
    board = { at: new Date().toISOString(), events: [match({ id: 'on' }), pre('mine', 27)] };
    await page.evaluate(() => loadBoard(true));
    await page.waitForSelector('#livestrip .ltile');
    assert.equal(await page.locator('#nextup').isVisible(), false);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('only the first tab has the whole header', async () => {
    const { ctx, page, errors } = await withStudy(STUDY);
    await openSheet(page, FB({ venue: 'Emirates Stadium, London' }), GOAL);
    const tall = () => page.evaluate(() => document.querySelector('.hfold').getBoundingClientRect().height);
    const was = await tall();
    assert.ok(was > 30);
    await page.click('#sheetSeg button:has-text("Analysis")');
    await page.waitForTimeout(400);
    assert.ok(await tall() < 2);
    await page.click('#sheetSeg button:has-text("Timeline")');
    await page.waitForTimeout(400);
    assert.equal(await tall(), was);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a football preview says who is favourite and who scores, and the chances are in the header\'s order', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const pre = match({ state: 'pre', clock: '', detail: '', date: new Date(Date.now() + 7200000).toISOString() });
    const who = i => ({ ...pre.teams[i], player: 'Striker ' + i, played: 18, goals: 9 - i, assists: i });
    await openSheet(page, pre, { chances: { home: 21, draw: 24, away: 55 }, scorers: [who(0), who(1)] });
    const text = (await page.locator('.fav').innerText()).replace(/\s+/g, ' ');
    assert.match(text, /Chelsea are favourites 21% Arsenal 24% Draw 55% Chelsea/);
    const say = (await page.locator('#sheetBody').innerText()).replace(/\s+/g, ' ');
    assert.match(say, /Striker 0 18 matches 9 .*Striker 1 18 matches · 1 assist 8/);
    await page.evaluate(() => { openDetail.chances = { home: 38, draw: 27, away: 35 }; drawSheet(openEvent, openDetail); });
    assert.match(await page.locator('.fav').innerText(), /Too close to call/);
    await page.evaluate(() => { openDetail.chances = null; openDetail.scorers = null; drawSheet(openEvent, openDetail); });
    assert.equal(await page.locator('.fav').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the home side is first on the pitch, and each side keeps its colour in the stats', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    const man = n => ({ id: String(n), name: 'Player ' + n, short: 'P' + n, jersey: String(n), pos: '' });
    const side = (homeAway, name) => ({ id: homeAway, name, abbr: name.slice(0, 3), homeAway, formation: '4-4-2', starters: [man(1), man(2)], bench: [] });
    const t = match().teams;
    await openSheet(page, match(), { timeline: [], lineups: [side('away', 'Chelsea'), side('home', 'Arsenal')],
      stats: { home: t[0], away: t[1], rows: [{ name: 'shots', label: 'Shots', home: '3', away: '9', homeNum: 3, awayNum: 9, unit: '' }] } });
    await page.click('#sheetSeg button:has-text("Line-ups")');
    assert.deepEqual(await page.$$eval('#sheetBody .fmt b', bs => bs.map(b => b.textContent)), ['Arsenal', 'Chelsea']);
    const box = async q => (await page.locator(q).boundingBox()).y;
    assert.ok(await box('.phalf.home') < await box('.phalf.visitors'));
    await page.click('#sheetSeg button:has-text("Stats")');
    const [want, got] = await page.evaluate(() => {
      const c = v => { const i = document.createElement('i'); i.style.color = 'var(' + v + ')'; document.body.appendChild(i); return getComputedStyle(i).color; };
      return [[c('--side-a'), c('--side-b')], ['.bl i', '.br i'].map(q => getComputedStyle(document.querySelector('.stbars ' + q)).backgroundColor)];
    });
    assert.deepEqual(got, want);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a cricket preview has what each side did lately', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { leagues: ['cricket/8044'] }, null);
    const pre = cricketMatch({ state: 'pre', summary: '', date: new Date(Date.now() + 7200000).toISOString() });
    pre.teams = pre.teams.map((t, i) => ({ ...t, id: String(501 + i), score: '' }));
    const [us, them] = pre.teams;
    let asked = 0;
    await page.route('**/sports/team?*', r => { asked += 1; const mine = /501/.test(decodeURIComponent(r.request().url()));
      return r.fulfill({ json: { team: {}, next: [], last: mine ? [{ id: 'p1', league: 'cricket/8044', sport: 'cricket', state: 'post', res: 'W', date: new Date(Date.now() - 86400000 * 2).toISOString(),
        teams: [{ ...us, score: '201/5' }, { ...them, score: '150 (18.2/20 ov, target 202)' }] }] : [] } }); });
    await openSheet(page, pre, {});
    await page.waitForSelector('.fchips');
    assert.equal(await page.locator('.fg').count(), 1);
    assert.equal(await page.locator('.fg').getAttribute('aria-label'), 'Won 201/5 against ' + them.name);
    await page.evaluate(() => drawSheet(openEvent, openDetail));
    assert.equal(asked, 2, 'each side once');
    assert.equal(await page.locator('#sheetBody [data-w]').count(), 2, 'under who you think will win');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const json = body => r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(typeof body === 'function' ? body(new URL(r.request().url())) : body) });
  const ahead = (id, hours, over = {}) => match({ id, state: 'pre', clock: '', detail: '', date: new Date(Date.now() + hours * H).toISOString(),
    teams: match().teams.map(t => ({ ...t, score: '' })), ...over });
  const norm = async loc => (await loc.innerText()).replace(/\s+/g, ' ').trim();

  test('any day can be picked, its own matches come, and today brings the board back', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: ['359'], cricket: [] } });
    const asked = [];
    await page.route('**/sports/day?*', json(u => {
      asked.push([Number(u.searchParams.get('from')), Number(u.searchParams.get('to'))]);
      const on = new Date(asked.at(-1)[0] + 15 * H).toISOString();
      return { missing: [], events: [match({ id: 'mine', state: 'post', clock: '', detail: 'FT', date: on }),
        match({ id: 'other', league: 'soccer/bel.1', leagueLabel: 'Belgian Pro League', state: 'post', clock: '', detail: 'FT', date: on,
          teams: match().teams.map((t, i) => ({ ...t, id: '9' + i, name: 'Club ' + i })) })] };
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('#livestrip .ltile');
    assert.equal(await norm(page.locator('.days [aria-pressed="true"]')), 'Today ' + new Date().getDate());
    await page.locator('.days button').nth(2).tap();
    await page.waitForSelector('.dayfold');
    const from = await page.evaluate(() => midnight(Date.now(), -1));
    assert.deepEqual(asked, [[from, await page.evaluate(() => midnight(Date.now()))]]);
    assert.equal(await page.locator('#livestrip').isVisible(), false, 'what is on now is not part of that day');
    assert.match(await norm(page.locator('#hsub')), /2 matches/);
    assert.equal(await page.locator('.mrow').count(), 1);
    assert.match(await norm(page.locator('.dayfold')), /1 other match Belgian Pro League/);
    await page.tap('.dayfold');
    assert.equal(await page.locator('.mrow').count(), 2);
    // The calendar reaches the days the row does not.
    await page.evaluate(() => { const i = document.querySelector('.anyday input'); i.value = isoDay(midnight(Date.now(), -40)); i.dispatchEvent(new Event('change')); });
    await page.waitForFunction(() => document.querySelectorAll('.days button').length === 12);
    assert.equal(await page.evaluate(() => dayAt), await page.evaluate(() => midnight(Date.now(), -40)));
    await page.locator('.days button').first().tap();
    await page.waitForSelector('#livestrip .ltile');
    assert.equal(await page.evaluate(() => dayAt), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a day that will not load says so and can be tried again', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    let down = true;
    await page.route('**/sports/day?*', r => (down ? r.fulfill({ status: 502, body: '{}' }) : json({ events: [], missing: ['cricket'] })(r)));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.days button');
    await page.locator('.days button').nth(5).tap();
    await page.waitForSelector('#dayRetry');
    down = false;
    await page.tap('#dayRetry');
    await page.waitForSelector('#board .empty b:has-text("No matches")');
    assert.match(await norm(page.locator('#board')), /The cricket of that day could not be loaded/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const SEASON = () => {
    const teams = Array.from({ length: 10 }, (_, i) => ({ id: i ? String(500 + i) : '359', name: i ? 'Club ' + i : 'Arsenal', short: i ? 'Club ' + i : 'Arsenal', logo: '',
      played: 17, gd: 10 - 2 * i, pts: 36 - 3 * i, attack: 1.2 - i * .04, defence: .8 + i * .04 }));
    return { season: { league: 'soccer/eng.1', season: 2026, spread: .08, home: 1.5, away: 1.2, zones: { up: false, top: 4, down: 2 }, teams,
      left: [[1, 0, '401', new Date(Date.now() + 2 * H).toISOString()], [2, 3, '402', new Date(Date.now() + 30 * H).toISOString()], [8, 9, '', '']] } };
  };

  test('the season is played out, the chances add up, and a result you choose moves them', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: ['505'], cricket: [] } });
    await page.route('**/sports/season?*', json(SEASON()));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.evaluate(() => openLeague('soccer/eng.1', 'Premier League'));
    await page.click('#sheetSeg button:has-text("Predictor")');
    await page.waitForSelector('.odds');
    const { sums, same, lost } = await page.evaluate(() => {
      const s = seasons['soccer/eng.1'].season, r = playOut(s), add = k => Math.round(r.reduce((t, x) => t + x[k], 0));
      played.clear();
      return { sums: [add('win'), add('top'), add('down')], same: JSON.stringify(r) === JSON.stringify(playOut(s)), lost: playOut(s, { 401: 'h' })[0].win < r[0].win };
    });
    assert.deepEqual(sums, [100, 400, 200]);
    assert.ok(same, 'the same question has the same answer');
    assert.ok(lost);
    assert.match(await norm(page.locator('.odds thead')), /TEAM WIN IT TOP 4 GO DOWN POINTS/i);
    assert.equal(await page.locator('.odds tbody tr').count(), 6, 'the top six, with yours among them');
    await page.tap('[data-pred="all"]');
    assert.equal(await page.locator('.odds tbody tr').count(), 10);
    await page.tap('[data-what="401"][data-say="h"]');
    assert.match(await norm(page.locator('#sheetBody')), /Biggest change: .* to .*%/);
    assert.ok(await page.locator('.odds td small').count() > 0);
    await page.tap('[data-pred="clear"]');
    assert.equal(await page.locator('.odds td small').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a league with no predictor is not offered one', async () => {
    const { ctx, page } = await open();
    await seed(page, {});
    await page.route('**/sports/standings?*', json({ table: { groups: [{ name: '', rows: [{ rank: 1, id: '359', name: 'Arsenal', played: 1, points: 3 }] }] } }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    await page.evaluate(() => openLeague('soccer/eng.1', 'Premier League'));
    await page.waitForSelector('#sheetBody .tbl');
    await page.waitForTimeout(300);
    assert.deepEqual(await page.$$eval('#sheetSeg button', bs => bs.map(b => b.textContent)), ['Table', 'Matches']);
    await ctx.close();
  });

  test('a score is called in the preview, kept, taken back, and the stakes are beside it', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, {});
    await page.route('**/sports/season?*', json(SEASON()));
    await openSheet(page, ahead('401', 2), { chances: { home: 55, draw: 24, away: 21 } });
    assert.match(await norm(page.locator('#sheetBody')), /What is at stake .*Chance to .* Win .* Lose/);
    const plus = i => page.tap('[data-pick="401"][data-i="' + i + '"][data-by="1"]');
    await plus(1); await plus(1); await plus(0);
    const kept = () => page.evaluate(() => (JSON.parse(localStorage.getItem('sportsPrefs')).picks || {})['401']);
    assert.deepEqual((await kept()).s, [1, 2]);
    assert.match(await norm(page.locator('#sheetBody')), /Saved\. The bookmakers say Arsenal\./);
    await page.tap('[data-pick="401"][data-i="1"][data-by="-1"]'); await page.tap('[data-pick="401"][data-i="1"][data-by="-1"]');
    assert.match(await norm(page.locator('#sheetBody')), /The bookmakers say Arsenal too/);
    await page.tap('[data-off]');
    assert.equal(await kept(), undefined);
    // Once it has started there is nothing to press, only what you said.
    await plus(0);
    await page.evaluate(() => { openEvent.state = 'post'; openEvent.teams[0].score = '1'; openEvent.teams[1].score = '0'; drawSheet(openEvent, { ...openDetail, timeline: [] }); });
    assert.equal(await page.locator('#sheetBody [data-pick]').count(), 0);
    assert.match(await norm(page.locator('.said')), /You said 1–0 \+3 points/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('predictions are settled from the real result and set against the bookmakers', async () => {
    const { ctx, page, errors } = await open();
    const ago = h => new Date(Date.now() - h * H).toISOString(), said = (d, s, more) => ({ l: 'soccer/eng.1', d, n: ['Arsenal', 'Chelsea'], g: ['', ''], s, ...more });
    await seed(page, { picks: { 11: said(ago(30), [1, 0]), 12: said(ago(50), [2, 0]), 13: said(ago(70), [0, 1]), 14: said(ago(1), [0, 0]),
      15: { l: 'cricket/8044', d: ago(90), n: ['Sydney Thunder', 'Adelaide Strikers'], g: [], w: '1' } } });
    board = { at: new Date().toISOString(), events: [ahead('401', 3), cricketMatch({ id: 'c1', state: 'pre', date: new Date(Date.now() + 5 * H).toISOString() })] };
    const asked = [];
    await page.route('**/sports/match?*', json(u => {
      const id = u.searchParams.get('id'); asked.push(id);
      return id === '15' ? { event: { ...cricketMatch({ id, state: 'post', summary: 'Thunder won by 6 wickets' }), winner: '1' } }
        : { event: match({ id, state: 'post' }), chances: id === '11' ? { home: 20, draw: 20, away: 60 } : { home: 60, draw: 20, away: 20 } };
    }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => pickTally().done === 4);
    assert.deepEqual(asked.sort(), ['11', '12', '13', '15'], 'not the one still being played');
    assert.match(await norm(page.locator('#predict')), /Your predictions 5 points · 1 waiting · 2 more to predict/);
    await page.tap('.pgo');
    await page.waitForSelector('.pkrow');
    await page.tap('.pk-w [data-w="2"]');
    assert.equal(await page.evaluate(() => prefs.picks.c1.n[0]), 'Adelaide Strikers');
    await page.click('#sheetSeg button:has-text("How you did")');
    const text = await norm(page.locator('#sheetBody'));
    assert.match(text, /^5 points from 4 matches 3 right, 1 exact score/);
    assert.match(text, /Level with the bookmakers You 2 of 3 Bookmakers 2 of 3/);
    assert.match(text, /Waiting/);
    await page.locator('.pdone').nth(1).tap();
    await page.waitForFunction(() => openEvent && openDetail);
    await page.click('#sheetBack');
    assert.equal(await norm(page.locator('#sheetTitle')), 'Your predictions');
    assert.equal(await page.locator('.pdone').count(), 5);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  /* -- how the league got here, the whole draw, and the calendar -- */
  const LEAGUE = { table: { groups: [{ name: '', rows: Array.from({ length: 4 }, (_, i) => ({ rank: i + 1, id: i ? String(500 + i) : '359', name: i ? 'Club ' + i : 'Arsenal', played: 12, win: 1, draw: 1, loss: 1, diff: 0, points: 20 - i })) }] } };
  /** Four sides, each meeting the others home and away twice: the lower number wins at home, and away games are drawn. */
  const STORY = () => {
    const s = SEASON(), story = [];
    s.season.teams = s.season.teams.slice(0, 4);
    for (let w = 0; w < 2; w++) for (let h = 0; h < 4; h++) for (let a = 0; a < 4; a++) if (h !== a) story.push([h, a, h < a ? 2 : 1, h < a ? 0 : 1, new Date(Date.UTC(2026, 8, 6 + story.length * 4)).toISOString().slice(0, 10)]);
    return { season: { ...s.season, story, left: [[1, 0, '401', new Date(Date.now() + 2 * H).toISOString()]], zones: { up: false, top: 1, down: 1 } } };
  };
  const leaguePage = async (prefs, id, label, routes) => {
    const o = await open();
    await seed(o.page, prefs);
    for (const [at, body] of Object.entries(routes)) await o.page.route('**' + at + '*', json(body));
    await o.page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await o.page.waitForSelector('.mrow');
    await o.page.evaluate(([i, l]) => openLeague(i, l), [id, label]);
    return o;
  };

  test('a table can be read at home, away and lately, and the race is drawn week by week', async () => {
    const { ctx, page, errors } = await leaguePage({ follow: { football: ['502'], cricket: [] } }, 'soccer/eng.1', 'Premier League', { '/sports/standings?': LEAGUE, '/sports/season?': STORY() });
    await page.waitForSelector('[data-cut="h"]');
    await page.tap('[data-cut="h"]');
    assert.match(await norm(page.locator('.tbl tbody tr').first()), /^1 Arsenal 6 .*18$/, 'six at home, all won');
    await page.tap('[data-cut="a"]');
    assert.match(await norm(page.locator('.tbl tbody tr').first()), /^1 Arsenal 6 .*6$/, 'and six away, all drawn');
    await page.tap('[data-cut="6"]');
    assert.equal(await page.locator('.tbl tbody tr').count(), 4);
    assert.match(await norm(page.locator('.tbl tbody tr').first()), /^1 \S.* 6 /);
    await page.click('#sheetSeg button:has-text("Race")');
    await page.waitForSelector('.rsels');
    assert.equal(await page.locator('.rl').count(), 2, 'yours and the leaders');
    assert.equal(await page.locator('.rrest path').count(), 2);
    assert.match(await norm(page.locator('[data-say]')), /^Now Club 2 3rd, 30 points · Arsenal 1st, 36 points$/);
    const box = await page.locator('.scrub').boundingBox();
    await page.mouse.move(box.x + 2, box.y + 20);
    assert.match(await norm(page.locator('[data-say]')), /^(?!Now).*\d Club 2 \d/, 'a finger on the chart says where they were');
    await page.selectOption('[data-race="1"]', '3');
    assert.match(await norm(page.locator('[data-say]')), /Club 3/);
    assert.equal(await page.locator('[data-race="0"] option[value="3"]').getAttribute('disabled'), '', 'not itself against itself');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  const side = (id, name, score = null, over = {}) => ({ id, name, short: name, abbr: name.slice(0, 3).toUpperCase(), logo: '', legs: [score], score, pens: null, ...over });
  const tie = (id, a, b, winner = '', over = {}) => ({ id, date: new Date(Date.now() + 48 * H).toISOString(), state: winner ? 'post' : 'pre', legs: [id], teams: [a, b], winner, ...over });
  const CUP = () => {
    const q = [0, 1, 2, 3].map(i => tie('q' + i, side('1' + i, 'Home ' + i, 2), side('2' + i, 'Away ' + i, 0), '1' + i));
    q[0].teams[0] = side('359', 'Arsenal', 3, { legs: [1, 2], pens: 4 }); q[0].teams[1] = side('20', 'Away 0', 3, { legs: [2, 1], pens: 2 }); q[0].winner = '359'; q[0].legs = ['q0', 'q0b'];
    return { cup: { league: 'soccer/eng.league_cup', season: 2026, old: false, over: false, winner: '', rounds: [
      { slug: 'quarterfinals', name: 'Quarter-finals', ties: q },
      { slug: 'semifinals', name: 'Semi-finals', ties: [tie('401', side('359', 'Arsenal'), side('11', 'Home 1')), tie('s1', side('12', 'Home 2'), side('13', 'Home 3'))] }] } };
  };

  test('a cup shows its whole draw, says who went through, and opens a tie', async () => {
    const { ctx, page, errors } = await leaguePage({ follow: { football: ['359'], cricket: [] } }, 'soccer/eng.league_cup', 'League Cup', { '/sports/standings?': { table: null }, '/sports/cup?': CUP() });
    await page.waitForSelector('.tree');
    assert.equal(await page.locator('.tree .tie').count(), 7, 'four, two and the final');
    assert.equal(await page.locator('.tree .tie.none').count(), 1, 'the final has nobody in it yet');
    assert.equal(await page.locator('.tree .tie.me').count(), 2);
    assert.equal(await page.locator('[data-tie="q0"]').getAttribute('aria-label'), 'Arsenal 3, Away 0 3, Arsenal through on penalties');
    assert.equal(await page.locator('.krow').count(), 2, 'the round being played is the one listed');
    await page.click('.pick:has-text("Quarter-finals")');
    assert.match(await norm(page.locator('.krow').first()), /Arsenal 3 Away 0 3 1–2, 2–1 · Arsenal won 4–2 on penalties/);
    await page.click('.pick:has-text("Semi-finals")');
    await page.tap('.krow[data-tie="401"]');
    await page.waitForFunction(() => openEvent && String(openEvent.id) === '401');
    await page.click('#sheetBack');
    assert.equal(await page.locator('.tree').count(), 1);
    await page.evaluate(() => { prefs.hideScores = true; drawLeague(); });
    assert.equal(await norm(page.locator('.tree')), '', 'no score is shown to somebody hiding them');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a cup that has not got to its quarter-finals is a list of ties and not a tree', async () => {
    const cup = CUP();
    cup.cup.rounds = [{ slug: 'third-round', name: 'Third round', ties: Array.from({ length: 32 }, (_, i) => tie('t' + i, side('6' + i, 'Home ' + i), side('7' + i, 'Away ' + i))) }];
    cup.cup.rounds[0].ties[20].teams[1] = side('359', 'Arsenal');
    const { ctx, page } = await leaguePage({ follow: { football: ['359'], cricket: [] } }, 'soccer/eng.fa', 'FA Cup', { '/sports/standings?': { table: null }, '/sports/cup?': cup });
    await page.waitForSelector('.krow');
    assert.equal(await page.locator('.tree').count(), 0);
    assert.match(await norm(page.locator('.krow').first()), /Home 20 Arsenal/, 'yours first');
    await ctx.close();
  });

  const BASH = () => ({ season: { league: 'cricket/8044', sport: 'cricket', season: 2026, spread: .35, zones: { up: false, top: 4, second: 2, down: 0 },
    teams: ['Sydney Sixers', 'Perth Scorchers', 'Brisbane Heat', 'Sydney Thunder', 'Melbourne Stars', 'Hobart Kings', 'Adelaide Kings'].map((name, i) => ({ id: String(900 + i), name, short: 'T' + i, abbr: 'T' + i, logo: '', pts: 12 - 2 * i, played: 6, gd: .6 - .2 * i, rate: .05 - .02 * i })),
    left: [[3, 4, '1529', new Date(Date.now() + 3 * H).toISOString()], [0, 6, '1530', new Date(Date.now() + 30 * H).toISOString()]] } });

  test('a Twenty20 league is played out too, without draws, and its matches can be called', async () => {
    const { ctx, page, errors } = await leaguePage({ follow: { football: [], cricket: ['903'] } }, 'cricket/8044', 'Big Bash League', { '/sports/standings?': { table: null }, '/sports/season?': BASH() });
    await page.waitForSelector('.odds');
    assert.match(await norm(page.locator('.odds thead')), /TEAM TOP 2 TOP 4 POINTS/i);
    assert.match(await norm(page.locator('.odds tbody')), /Sixers.*T5.*T6/, 'two sides called Kings are told apart');
    assert.equal(await page.locator('.wif').first().locator('button').count(), 2);
    const sums = await page.evaluate(() => { const r = playOut(seasons['cricket/8044'].season); return ['two', 'top'].map(k => Math.round(r.reduce((t, x) => t + x[k], 0))); });
    assert.deepEqual(sums, [200, 400]);
    await page.tap('[data-what="1529"][data-say="a"]');
    assert.match(await norm(page.locator('#sheetBody')), /Biggest change: .* to finish top 4, .*%/);
    await page.evaluate(row => {
      const e = { ...row, teams: [{ id: '903', name: 'Sydney Thunder', abbr: 'T3' }, { id: '904', name: 'Melbourne Stars', abbr: 'T4' }] };
      tables['cricket/8044'] = { table: { groups: [{ name: '', rows: [{ rank: 4, id: '903', name: 'Sydney Thunder', points: 6, played: 6 }, { rank: 5, id: '904', name: 'Melbourne Stars', points: 4, played: 6 }] }] }, at: Date.now() };
      openMatch(e, { event: e });
    }, { id: '1529', sport: 'cricket', league: 'cricket/8044', leagueLabel: 'Big Bash League', state: 'pre', date: new Date(Date.now() + 3 * H).toISOString(), title: '27th Match', summary: '', detail: '' });
    const body = page.locator('#sheetBody');
    await page.waitForFunction(() => /reach the finals/.test(document.querySelector('#sheetBody').textContent));
    assert.match(await norm(body), /Your prediction .*What is at stake .*Chance to reach the finals/, 'a league with a table used to hide the first');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the calendar is a real link by the time it can be tapped, and asks for a team first', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: [], cricket: [] } });
    const sent = [];
    await page.route('**/sports/calendar', async r => { sent.push(r.request().postDataJSON()); await r.fulfill({ status: 200, contentType: 'application/json', body: '{"path":"/sports/calendar/abc.ics"}' }); });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.evaluate(() => setView('alerts'));
    await page.click('#calFold summary');
    await page.waitForFunction(() => /Follow a team first/.test(document.querySelector('#calNote').textContent));
    assert.equal(sent.length, 0);
    await page.evaluate(() => { prefs.follow.football = ['359']; document.querySelector('#calFold').open = false; });
    await page.waitForTimeout(100);
    await page.click('#calFold summary');
    await page.waitForFunction(() => document.querySelector('#calGo').href);
    assert.equal(await page.locator('#calGo').getAttribute('href'), site.base.replace(/^http/, 'webcal') + '/sports/calendar/abc.ics');
    assert.equal(await page.locator('#calGo').getAttribute('aria-disabled'), null);
    assert.match(await page.locator('#calNote').textContent(), /Subscribe/);
    assert.ok(sent[0].userId);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('predictions are one of the badges where there are badges, and stay there when the teams are read again', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: ['359'], cricket: [] } });
    board = { at: new Date().toISOString(), events: [ahead('401', 3)] };
    await page.route('**/sports/my-teams?*', json({ teams: [{ team: { sport: 'football', id: '359', name: 'Arsenal', short: 'Arsenal', logo: '' }, last: [], next: [] }] }));
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForFunction(() => teamInfo['football:359']);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.pgo-b').count(), 1);
    assert.match(await norm(page.locator('.trail > :last-child')), /^Predict 1 to call$/);
    assert.equal(await page.locator('#predict').isVisible(), false, 'and not a card as well');
    await page.tap('.pgo-b');
    await page.waitForSelector('.pkrow');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('a new icon is set up by one paste, with the names of teams that are in no fixture', async () => {
    const { ctx, page, errors } = await open();
    await seed(page, { follow: { football: ['359'], cricket: ['335978'] }, picks: { 401: { l: 'soccer/eng.1', d: new Date(Date.now() + 3 * H).toISOString(), n: ['Arsenal', 'Chelsea'], g: ['', ''], s: [2, 1] } } });
    await page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await page.waitForSelector('.mrow');
    const code = await page.evaluate(() => { teamNames['cricket:335978'] = { name: 'Delhi Capitals', logo: 'https://a.espncdn.com/x.png' }; return makeSetupCode(); });
    const was = await page.evaluate(() => uid);
    await page.evaluate(() => localStorage.clear());
    await ctx.close();

    const fresh = await open();
    await seed(fresh.page, { leagues: [], follow: { football: [], cricket: [] } });
    await fresh.page.goto(site.base + '/sports.html', { waitUntil: 'load' });
    await fresh.page.waitForSelector('#boardPaste');
    const paste = t => fresh.page.evaluate(x => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => x } }); }, t);
    await paste('hello');
    await fresh.page.tap('#boardPaste');
    await fresh.page.waitForFunction(() => /not a setup code/.test(document.querySelector('#boardPasteNote').textContent));
    await paste(code);
    await fresh.page.tap('#boardPaste');
    await fresh.page.waitForFunction(() => prefs.follow.cricket.length === 1);
    assert.equal(await fresh.page.evaluate(() => uid), was);
    assert.deepEqual(await fresh.page.evaluate(() => prefs.picks[401].s), [2, 1], 'and what you predicted');
    await fresh.page.evaluate(() => setView('follow'));
    assert.match(await norm(fresh.page.locator('#myTeams')), /Delhi Capitals/);
    assert.deepEqual([...errors, ...fresh.errors], []);
    await fresh.ctx.close();
  });
});
