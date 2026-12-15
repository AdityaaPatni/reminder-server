'use strict';
/* The three things that only exist in a browser: opening with no signal, the
   catch-up strip, and the record of alerts the worker keeps. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { serve, match, LEAGUES, seed, playwright } = require('./harness.js');

const pw = playwright();
const H = 3600 * 1000;

describe('the app in a browser', { skip: pw ? false : 'playwright is not installed' }, () => {
  let site, browser;

  before(async () => {
    site = await serve({
      '/sports/leagues': LEAGUES,
      '/sports/prefs': { subscribed: false, prefs: {} },
      '/sports/my-board': () => ({ events: [match()], at: new Date().toISOString() }),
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
    assert.deepEqual(shelf, ['/scores-180.png', '/scores-192.png', '/sports-manifest.json', '/sports.html']);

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
});
