// Scores — a Home Screen widget for iPhone, to be run by Scriptable.
//
// iOS will only draw a widget from a native app extension, which a web app on
// the Home Screen is not. Scriptable is the way round that: it is a native app
// whose widget runs a script you supply, so this file is the widget.
//
// Setting it up, once:
//   1. Install Scriptable from the App Store (free).
//   2. Open it, tap +, paste this whole file in, and name it "Scores".
//   3. Long-press the Home Screen, tap +, find Scriptable, add any size.
//   4. Long-press the new widget, Edit Widget:
//        Script    -> Scores
//        Parameter -> your code, from the app under Alerts > Home Screen widget
//
// Small shows the one match that matters most, medium three, large six. They
// are in the same order the app puts them in: live first, then today's, then
// whatever is next. Tapping a match opens it.

const API = 'https://reminder-push-server.onrender.com';

// The app's own palette, so the widget does not look like a different product
// sitting next to it.
const C = {
  bg: new Color('#000000'),
  card: new Color('#1c1c1e'),
  label: new Color('#ffffff'),
  label2: new Color('#ebebf5', 0.6),
  label3: new Color('#ebebf5', 0.3),
  live: new Color('#30d158'),
  accent: new Color('#0a84ff'),
};

const SIZE = config.runsInWidget ? config.widgetFamily : 'medium';
const ROWS = { small: 1, medium: 3, large: 6 }[SIZE] || 3;

/* ------------------------------------------------------------------ data -- */

/** Crests change about never, so they are kept on disk rather than refetched
 *  on every redraw. iOS gives a widget a few seconds and no more. */
async function crest(url) {
  if (!url) return null;
  const fm = FileManager.local();
  const dir = fm.joinPath(fm.cacheDirectory(), 'scores-crests');
  if (!fm.fileExists(dir)) fm.createDirectory(dir, true);
  const name = url.split('/').slice(-2).join('-').replace(/[^\w.-]/g, '');
  const file = fm.joinPath(dir, name);
  if (fm.fileExists(file)) {
    try { return fm.readImage(file); } catch (e) { /* refetch it */ }
  }
  try {
    const img = await new Request(url).loadImage();
    try { fm.writeImage(file, img); } catch (e) { /* a cache miss is survivable */ }
    return img;
  } catch (e) { return null; }
}

/** The last answer, kept so a widget that wakes with no signal shows the
 *  scores it had rather than an error. */
function remembered(board) {
  const fm = FileManager.local();
  const file = fm.joinPath(fm.cacheDirectory(), 'scores-widget.json');
  if (board) {
    try { fm.writeString(file, JSON.stringify({ at: Date.now(), board })); } catch (e) { /* ignore */ }
    return board;
  }
  try {
    const saved = JSON.parse(fm.readString(file));
    return saved && saved.board ? saved.board : null;
  } catch (e) { return null; }
}

async function fetchBoard(code) {
  const req = new Request(`${API}/sports/widget?user=${encodeURIComponent(code)}&n=${ROWS}`);
  req.timeoutInterval = 20;            // Render's free tier can be slow to wake
  const board = await req.loadJSON();
  if (!board || !Array.isArray(board.matches)) throw new Error('no scores in the answer');
  return remembered(board);
}

/* ------------------------------------------------------------------ draw -- */

const txt = (on, s, size, color, bold) => {
  const t = on.addText(String(s == null ? '' : s));
  t.font = bold ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = color;
  t.lineLimit = 1;
  return t;
};

/** When a match is on, in as few characters as a tile can spare. */
function whenText(m) {
  if (m.live) return m.when || 'Live';
  if (m.done) return m.when || 'Final';
  const d = new Date(m.when);
  if (isNaN(d)) return m.when || '';
  const df = new DateFormatter();
  df.useNoDateStyle();
  df.useShortTimeStyle();
  const today = new Date().toDateString() === d.toDateString();
  if (today) return df.string(d);
  const day = new DateFormatter();
  day.dateFormat = 'E';
  return `${day.string(d)} ${df.string(d)}`;
}

async function sideRow(on, side, big, dim) {
  const row = on.addStack();
  row.centerAlignContent();
  row.spacing = 6;

  const img = await crest(side.logo);
  if (img) {
    const i = row.addImage(img);
    i.imageSize = new Size(big ? 20 : 16, big ? 20 : 16);
  } else {
    // No crest on record: a fixed-width blank keeps the names in a column
    // instead of letting one row start further left than the next.
    const ph = row.addStack();
    ph.size = new Size(big ? 20 : 16, big ? 20 : 16);
  }

  txt(row, big ? side.name : side.abbr, big ? 15 : 13,
    dim ? C.label2 : C.label, true);
  row.addSpacer();
  txt(row, side.score || '–', big ? 15 : 13, dim ? C.label2 : C.label, true);
}

async function matchStack(on, m, big) {
  const card = on.addStack();
  card.layoutVertically();
  card.spacing = big ? 6 : 3;
  card.url = API + m.url;              // a tap opens that match

  const head = card.addStack();
  head.centerAlignContent();
  head.spacing = 4;
  if (m.live) {
    const dot = head.addStack();
    dot.size = new Size(6, 6);
    dot.cornerRadius = 3;
    dot.backgroundColor = C.live;
  }
  txt(head, whenText(m), big ? 12 : 10, m.live ? C.live : C.label3, true);
  head.addSpacer();
  txt(head, m.league, big ? 12 : 10, C.label3, false);

  // A side that is not batting, in a match where the other one is, is shown
  // quieter: it says at a glance who is in.
  const anyBatting = m.a.batting || m.b.batting;
  await sideRow(card, m.a, big, anyBatting && !m.a.batting);
  await sideRow(card, m.b, big, anyBatting && !m.b.batting);

  if (big && m.note) txt(card, m.note, 12, C.label2, false);
}

function message(widget, title, body) {
  widget.addSpacer();
  const t = widget.addText(title);
  t.font = Font.semiboldSystemFont(15);
  t.textColor = C.label;
  t.centerAlignText();
  const b = widget.addText(body);
  b.font = Font.systemFont(12);
  b.textColor = C.label2;
  b.centerAlignText();
  widget.addSpacer();
}

async function build(code) {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(12, 12, 12, 12);
  w.url = API + '/sports.html';

  if (!code) {
    message(w, 'No code yet',
      'Long-press this widget, Edit Widget, and put your code in Parameter. ' +
      'The app has it under Alerts.');
    return w;
  }

  let board = null, stale = false;
  try {
    board = await fetchBoard(code);
  } catch (e) {
    board = remembered(null);
    stale = true;
  }

  if (!board) {
    message(w, 'No scores', 'Could not reach the server, and nothing is saved yet.');
    return w;
  }
  if (!board.matches.length) {
    message(w, 'Nothing on', 'None of what you follow is playing right now.');
    return w;
  }

  const big = SIZE === 'small';
  const shown = board.matches.slice(0, ROWS);
  for (let i = 0; i < shown.length; i++) {
    if (i) {
      w.addSpacer(6);
      const rule = w.addStack();
      rule.size = new Size(0, 1);
      rule.backgroundColor = C.card;
      w.addSpacer(6);
    }
    await matchStack(w, shown[i], big);
  }

  w.addSpacer();
  const foot = w.addStack();
  foot.centerAlignContent();
  const when = new DateFormatter();
  when.useNoDateStyle();
  when.useShortTimeStyle();
  txt(foot, (stale ? 'Last seen ' : 'Updated ') + when.string(new Date(board.at)), 9, C.label3, false);
  foot.addSpacer();
  if (board.live) txt(foot, board.live + ' live', 9, C.live, true);

  // Live matches are worth a quick redraw; a quiet board is not. iOS treats
  // this as a hint and will do as it pleases, but asking costs nothing.
  w.refreshAfterDate = new Date(Date.now() + (board.live ? 2 : 15) * 60 * 1000);
  return w;
}

/* ------------------------------------------------------------------ run --- */

const code = (args.widgetParameter || '').trim();
const widget = await build(code);

if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  // Run from inside Scriptable: show what the medium tile would look like.
  await widget.presentMedium();
}
Script.complete();
