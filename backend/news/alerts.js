'use strict';
/**
 * When the phone rings, and what it says.
 *
 * A summary in the morning and one in the evening, each holding the news and
 * not an invitation to come and read it. Between them, at most three stories a
 * day that many papers ran at once. Nothing at night.
 */
const { overlap, HOUR } = require('./rank');

const PER_DAY = 3, GAP = 2 * HOUR, QUIET_FROM = 22, QUIET_TO = 7, FRESH = 5 * HOUR;
const MANY = 5, MANY_INDORE = 3;      // papers it takes to interrupt somebody

/** The hour and the day where the phone is. */
function clock(tz, now) {
  const f = z => new Intl.DateTimeFormat('en-CA', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(now);
  let p; try { p = f(tz); } catch { p = f('Asia/Kolkata'); }
  const g = t => p.find(x => x.type === t).value;
  return { day: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')), minute: Number(g('minute')) };
}

/** Which summary is due. Up to two hours late, for a server that was asleep. */
function due(rec, now) {
  const c = clock(rec.prefs.tz, now);
  for (const kind of ['evening', 'morning']) {
    const at = rec.prefs[kind];
    if (at === null || (rec.sentOn || {})[kind] === c.day) continue;
    if (c.hour >= at && c.hour < at + 2) return { kind, day: c.day };
  }
  return null;
}

/**
 * The lead is the bold line; the other four are a line each. A lock screen cuts
 * the bold line at about 45 letters and wraps the rest, so a lead that is longer
 * goes below, whole.
 */
const BOLD = 46;
const summary = (five, kind) => ({
  title: five[0].short.length <= BOLD ? five[0].short : 'Hi Aditya, ' + (kind === 'morning' ? 'this morning’s news' : kind === 'evening' ? 'this evening’s news' : 'here’s the news'),
  body: five.slice(five[0].short.length <= BOLD ? 1 : 0).map(s => '• ' + s.short).join('\n'),
  tag: 'news:' + kind, url: '/news/',
});

/**
 * What happened in bold, the fact that matters under it, and last where it is
 * and how many papers have it, which is how sure it is.
 */
const WHERE = { indore: 'Indore', india: 'India', world: 'World', business: 'Business', tech: 'Tech & AI' };
function breaking(s) {
  const fits = s.short.length <= BOLD, names = s.outlets || [], where = s.because ? 'You follow ' + s.because : WHERE[s.topic] || 'News';
  const fact = fits ? s.line || (s.title !== s.short ? s.title : '') : s.title + (s.line ? (/[.!?।]$/.test(s.title) ? ' ' : '. ') + s.line : '');
  return { title: fits ? s.short : (s.because ? '' : 'Breaking: ') + where, body: [fact, [fits ? where : '', names.length > 1 ? names.length + ' papers' : names[0] || ''].filter(Boolean).join(', ')].filter(Boolean).join('\n'), tag: 'news:' + s.id, url: '/news/#' + s.id, at: broke(s) || s.first || 0 };
}

const told = (rec, s) => (rec.told || []).some(t => t.id === s.id || overlap(t.title, s.title) >= 0.55);

/**
 * When a story broke: the moment a second paper had it within three quarters of
 * an hour, or a third within four hours. Two are enough in Indore, which has
 * few. One paper alone is a story; papers racing each other is news breaking.
 */
function broke(s) {
  const r = s.reports || [], k = s.topic === 'indore' ? 2 : 3;
  if (r.length > 1 && r[1] - r[0] <= 0.75 * HOUR) return r[1];
  return r.length >= k && r[k - 1] - r[0] <= 4 * HOUR ? r[k - 1] : 0;
}

const quiet = (rec, now) => { const { hour } = clock(rec.prefs.tz, now); return hour >= QUIET_FROM || hour < QUIET_TO; };

function urgent(rec, list, now) {
  const c = clock(rec.prefs.tz, now), b = rec.breaks || {};
  if (!rec.prefs.breaking || quiet(rec, now)) return null;
  // All of it, each on its own, as it breaks.
  if (!rec.prefs.most) return list.filter(s => rec.prefs.topics.includes(s.topic) && broke(s) && now - broke(s) < 1.25 * HOUR && !told(rec, s)).sort((a, b) => broke(a) - broke(b))[0] || null;
  if (b.day === c.day && b.n >= Math.min(PER_DAY, rec.prefs.most)) return null;
  if (now - (b.at || 0) < GAP) return null;
  // Half an hour before a summary, it can wait for the summary.
  if (['morning', 'evening'].some(k => rec.prefs[k] !== null && c.hour === rec.prefs[k] - 1 && c.minute >= 30)) return null;
  return list.find(s => rec.prefs.topics.includes(s.topic) && s.line && s.outlets.length >= (s.topic === 'indore' ? MANY_INDORE : MANY)
    && now - s.first < FRESH && !told(rec, s)) || null;
}

function remember(rec, stories, now) {
  rec.told = [...(rec.told || []).filter(t => now - t.at < 48 * HOUR), ...stories.map(s => ({ id: s.id, title: s.title, at: now }))].slice(-40);
}

module.exports = { clock, quiet, due, summary, broke, breaking, urgent, remember, told };
