'use strict';
/** The worker, run with a stand-in phone: an alert shows, and opens its story. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');

function phone(windows = []) {
  const on = {}, shown = [], opened = [], dropped = [];
  const self = { addEventListener: (k, f) => { on[k] = f; }, skipWaiting() {}, registration: { showNotification: async (title, o) => shown.push({ title, ...o }) },
    clients: { claim() {}, matchAll: async () => windows, openWindow: async u => opened.push(u) } };
  const ctx = { self, URL, location: { origin: 'https://s.test' }, caches: { keys: async () => ['news-shell-v1', 'news-shell-v10', 'sports-shell-v1', 'sports-cfg'], delete: async n => dropped.push(n), open: async () => ({}) } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/news/sw.js'), 'utf8'), ctx);
  const fire = async (k, e) => { let p; on[k]({ ...e, waitUntil: x => { p = x; } }); await p; };
  return { fire, shown, opened, dropped };
}

test('an alert shows its news, and one with nothing in it still shows', async () => {
  const p = phone();
  await p.fire('push', { data: { json: () => ({ title: 'T', body: 'B', url: '/news/#abc', tag: 'x' }) } }); await p.fire('push', { data: null });
  assert.equal(p.shown[0].title, 'T'); assert.equal(p.shown[0].body, 'B'); assert.equal(p.shown[1].title, 'News');
});

test('tapping it opens the story, in the app if that is open and not in SCORES', async () => {
  const n = { close() {}, data: { url: '/news/#abc' } }, got = [];
  const shut = phone([{ url: 'https://s.test/sports.html', focus: () => assert.fail('that is the other app') }]);
  await shut.fire('notificationclick', { notification: n }); assert.deepEqual(shut.opened, ['https://s.test/news/#abc']);
  const up = phone([{ url: 'https://s.test/news/', focus: async () => {}, postMessage: m => got.push(m.open) }]);
  await up.fire('notificationclick', { notification: n }); assert.deepEqual(got, ['abc']); assert.deepEqual(up.opened, []);
});

test('only its own old cache is cleared', async () => { const p = phone(); await p.fire('activate', {}); assert.deepEqual(p.dropped, ['news-shell-v1']); });
