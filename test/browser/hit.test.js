'use strict';
/* The game at /hit/. Three things can quietly break it and none of them show
   up in a unit test: his face failing to load, the board going empty so there
   is nothing to hit, and the bag never reaching a knockout. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { serve, playwright } = require('./harness.js');
const fs = require('node:fs');
const path = require('node:path');

const pw = playwright();

describe('hit aditya', { skip: pw ? false : 'playwright is not installed' }, () => {
  let site, browser;

  before(async () => { site = await serve(); browser = await pw.chromium.launch(); });
  after(async () => { await browser.close(); await site.stop(); });

  /** Opens the game with its test hook on, and collects anything it throws. */
  const open = async () => {
    const ctx = await browser.newContext({ ...pw.devices['iPhone 13'], colorScheme: 'dark' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('crash', () => errors.push('the page crashed'));
    await page.goto(site.base + '/hit/index.html?test=1');
    await page.waitForFunction(() => !!window.__test);
    return { ctx, page, errors };
  };

  const tapper = async page => {
    const box = await page.locator('#c').boundingBox();
    return (x, y) => page.touchscreen.tap(box.x + x * (box.width / 400), box.y + y * (box.height / 468));
  };

  /* The bundled photo is optional: without it the game draws a cartoon and she
     can still set his face from her own camera roll. Both paths must work. */
  test('it opens with a face on the menu, bundled photo or not', async () => {
    const { ctx, page, errors } = await open();
    const bundled = fs.existsSync(path.join(__dirname, '../../frontend/hit/aditya.jpg'));
    if (bundled) {
      const face = await page.evaluate(() => new Promise(res => {
        const im = new Image();
        im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
        im.onerror = () => res(null);
        im.src = './aditya.jpg';
      }));
      assert.ok(face && face.w > 100 && face.w === face.h, 'the bundled face should load and be square');
    }
    await page.waitForTimeout(400);
    const drawn = await page.evaluate(() => {
      const c = document.querySelector('#menuFace canvas');
      if (!c) return 0;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let on = 0;
      for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 10) on++;
      return on;
    });
    assert.ok(drawn > 50, 'the menu should show a face either way');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('she is never left with nothing to hit', async () => {
    const { ctx, page, errors } = await open();
    await page.click('#go-play');
    await page.click('.why[data-g="calm"]');
    await page.click('#m-whack');
    await page.waitForTimeout(700);
    const samples = [];
    for (let i = 0; i < 10; i++) {
      samples.push((await page.evaluate(() => window.__test.moles())).length);
      await page.waitForTimeout(160);
    }
    assert.ok(samples.every(n => n > 0), 'he should always be up somewhere: ' + samples.join(','));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('hitting him scores and builds a combo; missing breaks it', async () => {
    const { ctx, page, errors } = await open();
    await page.click('#go-play');
    await page.click('.why[data-g="reply"]');
    await page.click('#m-whack');
    await page.waitForTimeout(600);
    const tap = await tapper(page);

    for (let i = 0; i < 6; i++) {
      const m = await page.evaluate(() => window.__test.moles());
      if (m.length) await tap(m[0].x, m[0].y);
      await page.waitForTimeout(110);
    }
    const hit = await page.evaluate(() => window.__test.state());
    assert.ok(hit.hits >= 4, 'most taps on a live mole should land: ' + hit.hits);
    assert.ok(hit.score > 0 && hit.combo > 1);

    await tap(200, 14);                       // well above every hole: a certain miss
    await page.waitForTimeout(120);
    assert.equal((await page.evaluate(() => window.__test.state())).combo, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the bag reaches a knockout, and the lesson is remembered', async () => {
    const { ctx, page, errors } = await open();
    await page.click('#go-play');
    await page.click('.why[data-g="forgot"]');
    await page.click('#m-bag');
    await page.click('.tool[data-w="pan"]');
    await page.waitForTimeout(300);
    const tap = await tapper(page);

    let st = null;
    for (let i = 0; i < 40; i++) {
      st = await page.evaluate(() => window.__test.state());
      if (st.ko > 0) break;
      const c = await page.evaluate(() => window.__test.bagAt());
      await tap(c.x + Math.cos(i * 0.9) * 40, c.y + Math.sin(i * 0.9) * 40);
      await page.waitForTimeout(90);
    }
    assert.ok(st.ko > 0, 'he should eventually learn his lesson');
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('hit.stats') || '{}'));
    assert.equal(saved.lessons, 1);
    assert.ok(saved.totalHits > 5);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  test('the result names the thing she was actually angry about', async () => {
    const { ctx, page, errors } = await open();
    await page.click('#go-play');
    await page.click('.why[data-g="friends"]');
    await page.click('#m-bag');
    await page.waitForTimeout(250);
    const tap = await tapper(page);
    const c = await page.evaluate(() => window.__test.bagAt());
    await tap(c.x, c.y);
    await page.waitForTimeout(150);
    await page.click('#quit');
    await page.waitForTimeout(250);

    assert.match(await page.textContent('#r-crime'), /Chose the boys/);
    await page.click('#r-peace');
    await page.waitForTimeout(250);
    assert.ok(await page.locator('#s-peace.on').count(), 'accepting the apology opens the peace screen');
    assert.match(await page.textContent('#peaceQuote'), /They can wait/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });
});
