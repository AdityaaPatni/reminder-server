'use strict';
/** Matches as a calendar that a phone can subscribe to (RFC 5545). */

const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/([;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
const stamp = t => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/** No line over 75 bytes, and no character cut in two. */
function fold(line) {
  const out = [];
  let now = '', size = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (size + n > 74) { out.push(now); now = ' '; size = 1; }
    now += c; size += n;
  }
  return [...out, now].join('\r\n');
}

/** How long to keep free. A Test is down for its first day; the rest of it may never happen. */
function hoursOf(ev) {
  if (ev.sport !== 'cricket') return 2;
  const said = (ev.title || '') + ' ' + (ev.leagueLabel || '');
  return /\btest\b|first.class|trophy|shield|championship/i.test(said) && !/t20|odi|one.day/i.test(said) ? 7 : /odi|one.day|50|list a|hazare/i.test(said) ? 8 : 4;
}

function calendar(events, { name = 'My matches', origin = '', linkTo = () => '/sports.html', now = Date.now() } = {}) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Live Scores//Matches//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + esc(name), 'NAME:' + esc(name), 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H'];
  for (const ev of events) {
    const at = Date.parse(ev.date), teams = ev.sport === 'football' ? [...ev.teams].sort((a, b) => (b.home ? 1 : 0) - (a.home ? 1 : 0)) : ev.teams;
    if (!Number.isFinite(at) || teams.length !== 2) continue;
    const word = t => (ev.sport === 'football' && t.short) || t.name || t.abbr, [a, b] = teams;
    const scored = ev.state === 'post' && ev.sport === 'football' && a.score !== '' && b.score !== '' && a.score !== undefined;
    lines.push('BEGIN:VEVENT', 'UID:' + String(ev.sport) + '-' + String(ev.id).replace(/[^\w-]/g, '') + '@live-scores', 'DTSTAMP:' + stamp(now), ...(ev.noTime && ev.state === 'pre' ? ['DTSTART;VALUE=DATE:' + stamp(at).slice(0, 8)] : ['DTSTART:' + stamp(at), 'DTEND:' + stamp(at + hoursOf(ev) * 3600000)]),
      'SUMMARY:' + esc(scored ? `${word(a)} ${a.score}\u2013${b.score} ${word(b)}` : `${word(a)} v ${word(b)}`),
      'DESCRIPTION:' + esc([[ev.leagueLabel, ev.title].filter(Boolean).join(', '), ev.state === 'post' && ev.sport === 'cricket' ? ev.summary : ''].filter(Boolean).join('\n')));
    if (ev.venue) lines.push('LOCATION:' + esc(String(ev.venue).replace(/ \u00b7 /g, ', ')));
    if (origin) lines.push('URL:' + origin + linkTo(ev));
    lines.push('END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}

module.exports = { calendar, fold, hoursOf };
