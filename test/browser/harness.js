'use strict';
/* A browser test that depends on what ESPN is serving today is a test that
   fails on a quiet Tuesday for no reason. Everything the page asks the server
   for is answered from fixtures here, so these run the same in January as in
   June, and on a machine with no network at all. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND = path.join(__dirname, '../../frontend');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml',
};

/** Serves the real frontend; every /sports/* call is answered from `routes`. */
function serve(routes = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const hit = Object.keys(routes).find(p => url.pathname === p);
    // A route can take the response itself, for anything that is not one JSON
    // answer and done with: a stream the page holds open, say. It is handed the
    // response and the URL and owns both from then on.
    if (hit && routes[hit] && routes[hit].raw) {
      routes[hit].raw(res, url, req);
      return;
    }
    if (hit) {
      // Read what the phone sent, so a route can answer differently for a
      // GET and a POST and a test can assert on what was saved. A handler
      // that only wants the URL carries on ignoring the rest.
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        let sent = null;
        if (chunks.length) {
          try { sent = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
        }
        const body = typeof routes[hit] === 'function'
          ? routes[hit](url, sent, req) : routes[hit];
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(body));
      });
      return;
    }
    // Asked for by every page that follows a team; most tests are not about it.
    if (url.pathname === '/sports/my-teams') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"teams":[]}');
    }
    if (url.pathname === '/sports/recap') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"parts":[]}');
    }
    if (url.pathname === '/sports/cup') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"cup":null}');
    }
    if (url.pathname === '/sports/season' || url.pathname === '/sports/day') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(url.pathname === '/sports/day' ? '{"events":[],"missing":[]}' : '{"season":null}');
    }
    if (url.pathname.startsWith('/sports/')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end('{"error":"not stubbed"}');
    }
    const file = path.join(FRONTEND, url.pathname === '/' ? 'sports.html' : url.pathname);
    if (!file.startsWith(FRONTEND) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('no');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      server, base: 'http://127.0.0.1:' + server.address().port,
      stop: () => new Promise(r => server.close(r)),
    }));
  });
}

/** A football match in the shape /sports/my-board returns. */
const match = (over = {}) => ({
  id: '401', league: 'soccer/eng.1', leagueLabel: 'Premier League', sport: 'football',
  venue: 'Emirates Stadium · London, England',
  city: 'London',
  state: 'in', date: new Date().toISOString(), desc: '', detail: "67'", clock: "67'",
  period: 1, summary: '', line: 'ARS 1-0 CHE', fixture: 'Arsenal v Chelsea', name: 'Arsenal v Chelsea',
  teams: [
    { id: '359', name: 'Arsenal', abbr: 'ARS', score: '1', wickets: null, home: true, logo: '', colour: 'ef0107', colour2: '063672' },
    { id: '363', name: 'Chelsea', abbr: 'CHE', score: '0', wickets: null, home: false, logo: '', colour: '034694', colour2: 'ffffff' },
  ],
  ...over,
});

/** A cricket match, the shape the board actually receives one in. */
const cricketMatch = (over = {}) => ({
  id: '9001', league: 'cricket/8044', leagueLabel: 'Big Bash League', sport: 'cricket',
  venue: 'Manuka Oval, Canberra \u00b7 Australia',
  city: 'Canberra',
  state: 'in', date: new Date().toISOString(), desc: '', detail: 'Live', clock: '',
  period: 2, summary: 'Thunder need 24 runs', line: 'Sydney Thunder 205/8',
  fixture: 'Sydney Thunder v Adelaide Strikers', name: 'Sydney Thunder v Adelaide Strikers',
  teams: [
    { id: '1', name: 'Sydney Thunder', short: 'ST', abbr: 'ST', score: '205/8 (20 ov, target 224)', wickets: 8, batting: true, home: true, logo: '', colour: '92d300', colour2: '000000' },
    { id: '2', name: 'Adelaide Strikers', short: 'AS', abbr: 'AS', score: '223/3', wickets: 3, batting: false, home: false, logo: '', colour: '0091d2', colour2: 'ffffff' },
  ],
  ...over,
});

const LEAGUES = {
  leagues: [
    { id: 'soccer/eng.1', group: 'Football', label: 'Premier League' },
    { id: 'cricket/24286', group: 'Cricket', label: 'Test series' },
  ],
};

/** What a phone has in localStorage before the page loads. */
const seed = (page, prefs = {}, board = null) => page.addInitScript(([p, b]) => {
  localStorage.setItem('sportsUserId', 'test-uid');
  localStorage.setItem('sportsTheme', 'dark');
  localStorage.setItem('sportsPrefs', JSON.stringify(p));
  if (b) localStorage.setItem('sportsBoardCache', JSON.stringify(b));
}, [{
  leagues: ['soccer/eng.1'], teams: {}, teamMode: {}, matches: [],
  follow: { football: [], cricket: [] }, hideScores: false, digestMinutes: 0,
  enabled: false, quiet: { on: false, from: 23, to: 7 }, tz: 0, ...prefs,
}, board]);

/** Playwright is not a dependency of the server; skip rather than fail. */
function playwright() {
  try { return require('playwright'); } catch (_) { return null; }
}

module.exports = { serve, match, cricketMatch, LEAGUES, seed, playwright };
