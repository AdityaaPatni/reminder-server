/* Hit Aditya — a stress-relief game.
   Built for Khushboo, at Aditya's own request and expense.

   Two modes share one canvas: WHACK (he pops out of holes for 60 seconds) and
   BAG (one Aditya, no timer, hit him until he apologises properly). His face is
   whatever photo you give it, kept in localStorage; with no photo it falls back
   to a drawn cartoon so the game is never broken, just less personal. */
(function () {
'use strict';

/* ── Stage ─────────────────────────────────────────────────────────────── */
const W = 400, H = 640;                 // logical size; the stage is scaled to fit
const CW = 400, CH = 468;               // canvas area inside it
const stage = document.getElementById('stage');
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const $ = id => document.getElementById(id);

(function sizeCanvas() {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = CW * dpr; canvas.height = CH * dpr;
  canvas.style.width = CW + 'px'; canvas.style.height = CH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
})();

function fitStage() {
  const s = Math.min(window.innerWidth / W, window.innerHeight / H);
  stage.style.transform = 'translate(-50%,-50%) scale(' + s + ')';
}
fitStage();
addEventListener('resize', fitStage);
addEventListener('orientationchange', () => setTimeout(fitStage, 150));

/* Pointer position in canvas coordinates, whatever the stage is scaled to. */
function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  const t = (e.touches && e.touches[0]) || e;
  return { x: (t.clientX - r.left) * (CW / r.width), y: (t.clientY - r.top) * (CH / r.height) };
}

/* ── Saved state ───────────────────────────────────────────────────────── */
const KEY_FACE = 'hit.face', KEY_STATS = 'hit.stats';
const stats = (() => {
  const base = { totalHits: 0, bestWhack: 0, bestBag: 0, lessons: 0 };
  try { return Object.assign(base, JSON.parse(localStorage.getItem(KEY_STATS) || '{}')); }
  catch (_) { return base; }
})();
function saveStats() { try { localStorage.setItem(KEY_STATS, JSON.stringify(stats)); } catch (_) {} }

/* ── His face ──────────────────────────────────────────────────────────── */
const DEFAULT_FACE = './aditya.jpg';   // him, pink hat and all
let faceImg = null, faceReady = false;
function loadFace() {
  let src = null;
  try { src = localStorage.getItem(KEY_FACE); } catch (_) {}
  if (!src) src = DEFAULT_FACE;
  faceReady = false; faceImg = null;
  const im = new Image();
  im.onload = () => { faceImg = im; faceReady = true; drawMenuFace(); };
  im.onerror = () => { drawMenuFace(); };
  im.src = src;
}

/* The cartoon stand-in: deliberately a bit smug, so a missing photo still
   reads as a character rather than a broken image. */
function cartoonFace(c, r) {
  c.fillStyle = '#e3a977'; c.beginPath(); c.arc(0, 0, r, 0, 7); c.fill();
  c.fillStyle = '#1b1620';                                   // hair
  c.beginPath(); c.arc(0, -r * .28, r * .88, Math.PI * 1.04, Math.PI * 1.96); c.fill();
  c.fillRect(-r * .86, -r * .42, r * 1.72, r * .3);
  c.fillStyle = '#fff';                                      // eyes
  c.beginPath(); c.ellipse(-r * .33, -r * .04, r * .17, r * .13, 0, 0, 7); c.fill();
  c.beginPath(); c.ellipse(r * .33, -r * .04, r * .17, r * .13, 0, 0, 7); c.fill();
  c.fillStyle = '#20161a';
  c.beginPath(); c.arc(-r * .31, -r * .03, r * .075, 0, 7); c.fill();
  c.beginPath(); c.arc(r * .35, -r * .03, r * .075, 0, 7); c.fill();
  c.strokeStyle = '#1b1620'; c.lineWidth = r * .1; c.lineCap = 'round';
  c.beginPath(); c.moveTo(-r * .52, -r * .28); c.lineTo(-r * .16, -r * .22); c.stroke();
  c.beginPath(); c.moveTo(r * .52, -r * .28); c.lineTo(r * .16, -r * .22); c.stroke();
  c.strokeStyle = '#c98b5c'; c.lineWidth = r * .07;          // nose
  c.beginPath(); c.moveTo(0, -r * .02); c.lineTo(r * .07, r * .22); c.lineTo(-r * .05, r * .25); c.stroke();
  c.fillStyle = '#2a1d22';                                   // moustache
  c.beginPath(); c.ellipse(0, r * .38, r * .3, r * .1, 0, 0, 7); c.fill();
  c.strokeStyle = '#7d4b36'; c.lineWidth = r * .08;          // mouth
  c.beginPath(); c.arc(0, r * .42, r * .26, .25, Math.PI - .25); c.stroke();
}

/* Draws his head at (x,y). o: {rot, sx, sy, dmg, bruises, ko, sweat, alpha} */
function drawHead(x, y, r, o) {
  o = o || {};
  ctx.save();
  ctx.globalAlpha = o.alpha == null ? 1 : o.alpha;
  ctx.translate(x, y);
  ctx.rotate(o.rot || 0);
  ctx.scale(o.sx || 1, o.sy || 1);

  ctx.save();
  ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.closePath(); ctx.clip();
  if (faceReady && faceImg) {
    // cover-crop, so a photo that is not square still fills the circle
    const k = (r * 2) / Math.max(1, Math.min(faceImg.width, faceImg.height));
    const sw = faceImg.width * k, sh = faceImg.height * k;
    ctx.drawImage(faceImg, -sw / 2, -sh / 2, sw, sh);
  } else {
    cartoonFace(ctx, r);
  }
  // redness builds with damage, so the photo itself looks like it is suffering
  if (o.dmg) {
    ctx.globalAlpha = Math.min(.2, o.dmg * .002) * (o.alpha == null ? 1 : o.alpha);
    ctx.fillStyle = '#ff2d2d'; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
    ctx.globalAlpha = o.alpha == null ? 1 : o.alpha;
  }
  (o.bruises || []).forEach(b => {
    const g = ctx.createRadialGradient(b.x * r, b.y * r, 0, b.x * r, b.y * r, b.r * r);
    g.addColorStop(0, b.c + '.26)'); g.addColorStop(.55, b.c + '.12)'); g.addColorStop(1, b.c + '0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(b.x * r, b.y * r, b.r * r, 0, 7); ctx.fill();
  });
  ctx.restore();

  ctx.lineWidth = Math.max(2, r * .035);
  ctx.strokeStyle = 'rgba(0,0,0,.45)';
  ctx.beginPath(); ctx.arc(0, 0, r - ctx.lineWidth / 2, 0, 7); ctx.stroke();

  if (o.ko) {                                                 // X eyes, drawn over everything
    ctx.lineCap = 'round';
    [-1, 1].forEach(s => {
      const ex = s * r * .3, ey = -r * .06, k = r * .1;
      [['#fff', r * .105], ['#17121c', r * .055]].forEach(([col, lw]) => {
        ctx.strokeStyle = col; ctx.lineWidth = lw;
        ctx.beginPath(); ctx.moveTo(ex - k, ey - k); ctx.lineTo(ex + k, ey + k); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ex + k, ey - k); ctx.lineTo(ex - k, ey + k); ctx.stroke();
      });
    });
  }
  if (o.dmg > 40) {                                           // sticking plasters
    ctx.save(); ctx.translate(-r * .52, r * .3); ctx.rotate(-.5);
    ctx.font = (r * .45) + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('🩹', 0, 0); ctx.restore();
  }
  if (o.dmg > 75) {
    ctx.save(); ctx.translate(r * .5, -r * .5); ctx.rotate(.7);
    ctx.font = (r * .4) + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('🩹', 0, 0); ctx.restore();
  }
  if (o.stars) {                                              // dazed, circling stars
    ctx.font = (r * .32) + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let i = 0; i < 5; i++) {
      const a = o.stars * 3.2 + i * (Math.PI * 2 / 5);
      ctx.globalAlpha = .85 + Math.sin(a) * .15;
      ctx.fillText('⭐', Math.cos(a) * r * 1.02, -r * .96 + Math.sin(a) * r * .26);
    }
    ctx.globalAlpha = 1;
  }
  if (o.sweat) {                                              // panic drops
    ctx.fillStyle = 'rgba(130,200,255,.9)';
    for (let i = 0; i < 2; i++) {
      const a = -1.1 + i * 2.2, dx = Math.cos(a) * r * 1.05, dy = Math.sin(a) * r * .5 - r * .45 + (o.sweat % 1) * r * .5;
      ctx.beginPath(); ctx.ellipse(dx, dy, r * .07, r * .11, 0, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
}

/* Small circular portrait on the menu, so you can see whose face is loaded. */
function drawMenuFace() {
  const host = $('menuFace');
  let mc = host.querySelector('canvas');
  if (!mc) { mc = document.createElement('canvas'); mc.width = mc.height = 232; host.appendChild(mc); }
  const m = mc.getContext('2d');
  m.setTransform(1, 0, 0, 1, 0, 0); m.clearRect(0, 0, 232, 232);
  m.save(); m.translate(116, 116);
  if (faceReady && faceImg) {
    m.save(); m.beginPath(); m.arc(0, 0, 116, 0, 7); m.clip();
    m.drawImage(faceImg, -116, -116, 232, 232); m.restore();
  } else { cartoonFace(m, 112); }
  m.restore();
}

/* ── Sound ─────────────────────────────────────────────────────────────── */
let actx = null, muted = false;
function audio() {
  if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
  if (actx && actx.state === 'suspended') actx.resume();
  return actx;
}
function noiseBurst(dur, freq, q, gain) {
  const a = audio(); if (!a || muted) return;
  const n = Math.floor(a.sampleRate * dur);
  const buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.2);
  const src = a.createBufferSource(); src.buffer = buf;
  const bp = a.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
  const g = a.createGain(); g.gain.value = gain;
  src.connect(bp); bp.connect(g); g.connect(a.destination); src.start();
}
function tone(f0, f1, dur, gain, type) {
  const a = audio(); if (!a || muted) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(f0, a.currentTime);
  o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), a.currentTime + dur);
  g.gain.setValueAtTime(gain, a.currentTime);
  g.gain.exponentialRampToValueAtTime(.0008, a.currentTime + dur);
  o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + dur + .02);
}
function yelp(up) {                                   // his "ow", pitched by how hard it was
  const a = audio(); if (!a || muted) return;
  const o = a.createOscillator(), g = a.createGain(), f = a.createBiquadFilter();
  f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 3;
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(260 + up * 120, a.currentTime);
  o.frequency.exponentialRampToValueAtTime(520 + up * 200, a.currentTime + .07);
  o.frequency.exponentialRampToValueAtTime(180, a.currentTime + .22);
  g.gain.setValueAtTime(.001, a.currentTime);
  g.gain.exponentialRampToValueAtTime(.1, a.currentTime + .02);
  g.gain.exponentialRampToValueAtTime(.001, a.currentTime + .24);
  o.connect(f); f.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + .26);
}
function buzz() { tone(240, 90, .22, .07, 'square'); }
function whoosh() { noiseBurst(.16, 700, .8, .09); }
function sparkle() { [880, 1320, 1760].forEach((f, i) => setTimeout(() => tone(f, f * 1.5, .16, .05, 'triangle'), i * 55)); }

/* ── Weapons ───────────────────────────────────────────────────────────── */
const WEAPONS = {
  hand:    { emoji: '🖐️', mult: 1,   dmg: 5,  reach: 1.00, shake: 5,  vib: 18,
             hit() { noiseBurst(.07, 1500, .9, .34); tone(200, 70, .1, .16); } },
  slipper: { emoji: '🩴', mult: 1.6, dmg: 7, reach: 1.06, shake: 8,  vib: 28,
             hit() { noiseBurst(.055, 2900, 1.4, .4); tone(320, 90, .09, .17); } },
  pan:     { emoji: '🍳', mult: 2.2, dmg: 10, reach: 1.22, shake: 13, vib: 52,
             hit() { noiseBurst(.04, 2200, 1, .25);
                     [523, 791, 1187, 1560].forEach((f, i) => tone(f, f * .97, .55 - i * .07, .07 - i * .012, 'sine')); } },
  pin:     { emoji: '🥖', mult: 1.9, dmg: 9, reach: 1.12, shake: 10, vib: 40,
             hit() { noiseBurst(.05, 900, 1.2, .34); tone(150, 55, .16, .2, 'triangle'); } },
};
let weapon = 'slipper';
function W_() { return WEAPONS[weapon]; }
function buzzPhone(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {} }

/* ── What he says ──────────────────────────────────────────────────────── */
const BASE_OWS = ['OW!', 'OOF!', 'AAH!', 'NOT THE FACE!', 'OKAY OKAY!', 'SORRY!', 'I DESERVED THAT',
  'FAIR ENOUGH', 'YOU WERE RIGHT', "I'LL DO THE DISHES", 'MY BAD!', 'POINT TAKEN',
  'ARE WE OK NOW?', 'NOT THE CHAPPAL', 'HAAYE!', 'MAIN SORRY HOON', 'NOT THE HAT!'];
const BASE_PLEAS = ['I said sorry…', 'Can we talk about this?', 'You are right, as usual.',
  'Should I order food?', 'I love you though?', 'Flowers are on the way.',
  'This is very fair, actually.', 'Can I keep the hat on?'];

/* She picks what he did; he apologises for that specifically. */
const GRIEVANCES = {
  reply: { emoji: '📵', label: "Didn't reply for hours", crime: 'Left her on read',
    ows: ['PHONE WAS ON SILENT', 'I SAW IT LATE!', 'ONE BLUE TICK!', 'BATTERY DIED!', 'I WAS DRIVING!'],
    pleas: ['My phone was in my pocket…', 'I was going to reply, I promise.',
            'Notifications off, not my heart.', 'I have turned the sound on now.'] },
  friends: { emoji: '🍻', label: 'Was out with his friends', crime: 'Chose the boys',
    ows: ['IT WAS ONE HOUR!', 'THEY INVITED ME!', "I DIDN'T EVEN ENJOY", 'I MISSED YOU THERE'],
    pleas: ['They are boring without you.', 'I only talked about you.',
            'I came home early. Ish.', 'I am blocking all of them.'] },
  calm: { emoji: '🗣️', label: 'Said "you\'re overreacting"', crime: 'Said the forbidden sentence',
    ows: ['I TAKE IT BACK!', 'YOU ARE NOT OVERREACTING', 'WORST SENTENCE EVER', 'I HEAR YOU!'],
    pleas: ['That was the wrong thing to say.', 'You are reacting perfectly.',
            'I will never say it again.', 'Delete it from the record.'] },
  forgot: { emoji: '🎂', label: 'Forgot something important', crime: 'Forgot. Again.',
    ows: ['I HAD A REMINDER!', 'I WAS GOING TO!', 'THE DATE MOVED?', 'I AM SO SORRY'],
    pleas: ['I set a reminder. For next year.', 'Let me make it up to you.',
            'I remembered. Just late.', 'The cake is on its way.'] },
  because: { emoji: '😤', label: 'Just because. No reason.', crime: 'Existed, loudly',
    ows: ['WHAT DID I DO?', 'OKAY, VALID', 'NO QUESTIONS ASKED', 'I ACCEPT THIS'],
    pleas: ['You do not need a reason.', 'Take all the time you need.',
            'This is self-care, really.', 'I am here for whatever this is.'] },
};
let grievance = 'because';
const PEACE = {
  reply: "I've turned my notifications back on. All of them. Even the group ones. I'm sorry I left you sitting there.",
  friends: "They can wait. You shouldn't have to. Next time I come home when I said I would — and I'd rather be with you anyway.",
  calm: "You weren't overreacting. You were telling me something and I was being dense about it. I'm sorry.",
  forgot: "I forgot the date. I didn't forget you. Let me make it up properly, not with a text.",
  because: "You don't need a reason, and you still don't. I'm sorry for whatever it was. I'm on your side.",
};
const pick = a => a[Math.floor(Math.random() * a.length)];
function ows()  { const g = GRIEVANCES[grievance]; return Math.random() < .5 ? pick(g.ows)   : pick(BASE_OWS); }
function plea() { const g = GRIEVANCES[grievance]; return Math.random() < .5 ? pick(g.pleas) : pick(BASE_PLEAS); }
const RANKS = [
  [0,     'MILDLY ANNOYED',   'He got off easy. Try the chappal next time.'],
  [1800,  'PROPERLY CROSS',   'He has learned something today.'],
  [4500,  'FULLY VENTED',     'He is apologising to the ceiling.'],
  [8500,  'UNSTOPPABLE',      'Aditya has filed a formal complaint. It was denied.'],
  [14000, 'KHUSHBOO SUPREME', 'He is never doing that again. Whatever it was.'],
];

/* ── Effects ───────────────────────────────────────────────────────────── */
let parts = [], pops = [], shake = 0, flash = 0, rings = [], swings = [], flyers = [];
function flyer(x, y, emoji, size) {
  flyers.push({ x, y, emoji, size: size || 34, t: 0, life: 1.5,
    vx: (Math.random() - .5) * 320, vy: -230 - Math.random() * 160, rot: 0,
    vrot: (Math.random() - .5) * 16 });
}
function burst(x, y, n, hue) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 7, sp = 60 + Math.random() * 230;
    parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 60, r: 2 + Math.random() * 4,
      life: .5 + Math.random() * .45, t: 0, hue: hue == null ? 350 : hue });
  }
}
function pop(x, y, text, size, color, life) {
  let sz = size || 20;
  ctx.save();
  ctx.font = '900 ' + sz + 'px "Arial Black",Impact,sans-serif';
  let w = ctx.measureText(text).width * 1.25;        // allow for the pop's grow-in
  if (w > CW - 16) { sz = Math.max(11, sz * (CW - 16) / w); w = CW - 16; }
  ctx.restore();
  pops.push({ x: Math.max(8 + w / 2, Math.min(CW - 8 - w / 2, x)), y: Math.max(42, y),
    text, size: sz, color: color || '#fff', t: 0, life: life || .8 });
  while (pops.length > 7) pops.shift();
}
function ring(x, y, r0, color) { rings.push({ x, y, r: r0, t: 0, life: .34, color: color || '#fff' }); }
function swing(x, y) { swings.push({ x, y, t: 0, life: .22, emoji: W_().emoji }); }

function stepFx(dt) {
  parts = parts.filter(p => (p.t += dt) < p.life);
  parts.forEach(p => { p.vy += 820 * dt; p.x += p.vx * dt; p.y += p.vy * dt; });
  pops = pops.filter(p => (p.t += dt) < p.life);
  pops.forEach(p => { p.y -= 52 * dt; });
  rings = rings.filter(r => (r.t += dt) < r.life);
  swings = swings.filter(s => (s.t += dt) < s.life);
  flyers = flyers.filter(f => (f.t += dt) < f.life);
  flyers.forEach(f => { f.vy += 760 * dt; f.x += f.vx * dt; f.y += f.vy * dt; f.rot += f.vrot * dt; });
  if (shake > 0) shake = Math.max(0, shake - dt * 42);
  if (flash > 0) flash = Math.max(0, flash - dt * 3.4);
}
function drawFx() {
  rings.forEach(r => {
    const k = r.t / r.life;
    ctx.strokeStyle = r.color; ctx.globalAlpha = (1 - k) * .85;
    ctx.lineWidth = 5 * (1 - k) + 1;
    ctx.beginPath(); ctx.arc(r.x, r.y, r.r + k * 58, 0, 7); ctx.stroke();
    ctx.globalAlpha = 1;
  });
  parts.forEach(p => {
    ctx.globalAlpha = Math.max(0, 1 - p.t / p.life);
    ctx.fillStyle = 'hsl(' + p.hue + ',95%,' + (p.hue === 48 ? 62 : 66) + '%)';
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  });
  ctx.globalAlpha = 1;
  swings.forEach(s => {
    const k = s.t / s.life;
    ctx.save(); ctx.translate(s.x, s.y);
    ctx.rotate(-.9 + k * 1.8); ctx.globalAlpha = 1 - k * .7;
    ctx.font = (54 - k * 14) + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(s.emoji, 0, 0); ctx.restore(); ctx.globalAlpha = 1;
  });
  flyers.forEach(f => {
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rot);
    ctx.globalAlpha = Math.max(0, 1 - Math.pow(f.t / f.life, 3));
    ctx.font = f.size + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(f.emoji, 0, 0); ctx.restore(); ctx.globalAlpha = 1;
  });
  pops.forEach(p => {
    const k = p.t / p.life;
    ctx.globalAlpha = Math.max(0, 1 - k * k);
    ctx.font = '900 ' + (p.size * (1 + (1 - k) * .22)) + 'px ' + '"Arial Black",Impact,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,.65)';
    ctx.strokeText(p.text, p.x, p.y); ctx.fillStyle = p.color; ctx.fillText(p.text, p.x, p.y);
    ctx.globalAlpha = 1;
  });
}

/* ── Game state ────────────────────────────────────────────────────────── */
let mode = null, running = false, score = 0, hits = 0, combo = 0, bestCombo = 0,
    comboTimer = 0, rage = 0, fever = 0, timeLeft = 0, last = 0;

function setHud() {
  $('score').textContent = Math.round(score);
  $('combo').textContent = combo > 1 ? 'x' + combo : '';
  $('rageFill').style.width = (mode === 'bag' ? bag.dmg : rage) + '%';
  if (mode === 'whack') $('timer').textContent = Math.max(0, Math.ceil(timeLeft));
}
function addCombo() {
  combo++; comboTimer = 1.7;
  if (combo > bestCombo) bestCombo = combo;
  const el = $('combo');
  el.style.transform = 'scale(1.5)';
  setTimeout(() => { el.style.transform = 'scale(1)'; }, 100);
}
function breakCombo() { combo = 0; comboTimer = 0; }
function comboMult() { return 1 + Math.min(combo, 20) * 0.1; }

/* ── Mode: WHACK ───────────────────────────────────────────────────────── */
const ROWS = [{ y: 148, s: .72 }, { y: 278, s: .88 }, { y: 412, s: 1.04 }];
const holes = [];
ROWS.forEach((row, ri) => {
  for (let ci = 0; ci < 3; ci++) {
    holes.push({ x: 200 + (ci - 1) * 122 * row.s, y: row.y, s: row.s, ri,
      state: 'idle', t: 0, up: 0, kind: 'normal', armour: 0, hitT: 0, wait: Math.random() * 1.2 });
  }
});
const whack = { spawnT: 0, elapsed: 0 };

function resetWhack() {
  holes.forEach(h => { h.state = 'idle'; h.up = 0; h.t = 0; h.wait = Math.random() * .4; h.armour = 0; });
  whack.spawnT = .15; whack.elapsed = 0; timeLeft = 60;
}
function pickKind() {
  const r = Math.random();
  if (r < .07) return 'gold';
  if (r < .16) return 'chai';
  if (r < .25 && whack.elapsed > 12) return 'helmet';
  return 'normal';
}
function spawnMole() {
  const free = holes.filter(h => h.state === 'idle' && h.wait <= 0);
  if (!free.length) return;
  const h = free[Math.floor(Math.random() * free.length)];
  h.kind = pickKind();
  h.armour = h.kind === 'helmet' ? 1 : 0;
  h.state = 'rising'; h.t = 0;
  const p = Math.min(1, whack.elapsed / 45);
  h.hold = (1.3 - p * .52) * (h.kind === 'gold' ? .7 : 1);
}
function stepWhack(dt) {
  whack.elapsed += dt;
  timeLeft -= dt;
  const p = Math.min(1, whack.elapsed / 40);
  const upNow = holes.filter(h => h.state === 'rising' || h.state === 'up').length;
  const cap = fever > 0 ? 6 : 3 + Math.round(p * 2);
  const floor = fever > 0 ? 4 : 2;
  whack.spawnT -= dt;
  if (upNow < floor) { spawnMole(); whack.spawnT = .12; }   // never leave her nothing to hit
  else if (whack.spawnT <= 0) {
    whack.spawnT = (fever > 0 ? .2 : .46 - p * .22) * (.7 + Math.random() * .6);
    if (upNow < cap) spawnMole();
  }
  holes.forEach(h => {
    h.t += dt;
    if (h.wait > 0) h.wait -= dt;
    if (h.state === 'rising') {
      h.up = Math.min(1, h.t / .17);
      if (h.up >= 1) { h.state = 'up'; h.t = 0; }
    } else if (h.state === 'up') {
      if (h.t > h.hold) { h.state = 'falling'; h.t = 0; }
    } else if (h.state === 'falling') {
      h.up = Math.max(0, 1 - h.t / .2);
      if (h.up <= 0) { h.state = 'idle'; h.wait = .16 + Math.random() * .4; h.t = 0; }
    } else if (h.state === 'bonk') {
      h.up = Math.max(0, 1 - Math.max(0, h.t - .16) / .22);
      if (h.t > .4) { h.state = 'idle'; h.up = 0; h.wait = .18 + Math.random() * .42; h.t = 0; }
    }
  });
  if (timeLeft <= 0) endWhack();
}
function headR(h) { return 45 * h.s; }
function headPos(h) { return { x: h.x, y: h.y - h.up * headR(h) * 1.12 }; }

function tapWhack(x, y) {
  let got = null, gotD = 1e9;
  holes.forEach(h => {
    if (h.state !== 'rising' && h.state !== 'up') return;
    const p = headPos(h), r = headR(h) * W_().reach * 1.18;
    const d = Math.hypot(x - p.x, y - p.y);
    if (d < r && d < gotD) { got = h; gotD = d; }
  });
  swing(x, y - 8);
  if (!got) {                                       // a miss costs the combo, nothing else
    whoosh(); breakCombo(); ring(x, y, 6, 'rgba(255,255,255,.3)');
    pop(x, y - 26, 'MISS', 15, 'rgba(255,255,255,.45)');
    return;
  }
  const p = headPos(got), w = W_();

  if (got.armour > 0) {                             // helmet flies off first
    got.armour = 0;
    noiseBurst(.05, 3200, 2, .3);
    [1046, 1568].forEach(f => tone(f, f * .96, .45, .055));
    burst(p.x, p.y - headR(got) * .6, 10, 205);
    pop(p.x, p.y - headR(got) - 16, 'HELMET OFF!', 15, '#8fd4ff');
    ring(p.x, p.y, headR(got) * .6, 'rgba(140,210,255,.8)');
    shake = Math.max(shake, 6); buzzPhone(14);
    return;
  }

  w.hit(); yelp(Math.min(1, combo / 12)); buzzPhone(w.vib);
  addCombo(); hits++; stats.totalHits++;
  shake = Math.max(shake, w.shake + Math.min(8, combo));
  got.state = 'bonk'; got.t = 0;
  if (Math.random() < .3) flyer(p.x, p.y, Math.random() < .5 ? '🕶️' : '🧢', headR(got) * .8);

  let base = 40;
  let colour = '#fff', label = null;
  if (got.kind === 'gold') { base = 220; colour = '#ffc83d'; label = 'GOLDEN!'; sparkle(); }
  if (got.kind === 'chai') { base = 90; colour = '#8fe3a0'; label = '+3 SEC'; timeLeft += 3; sparkle(); }
  const gained = Math.round(base * w.mult * comboMult() * (fever > 0 ? 2 : 1));
  score += gained;

  burst(p.x, p.y, got.kind === 'gold' ? 26 : 16, got.kind === 'gold' ? 48 : 350);
  ring(p.x, p.y, headR(got) * .5, got.kind === 'gold' ? '#ffc83d' : '#ff2d55');
  if (label) pop(p.x, p.y - headR(got) - 12, label, 19, colour, .9);
  else if (combo % 4 === 1 || Math.random() < .22) pop(p.x, p.y - headR(got) - 12, ows(), 15, '#fff', .7);
  pop(p.x, p.y + 8, '+' + gained, 15, '#ffe9a0', .55);
  flash = Math.max(flash, got.kind === 'gold' ? .8 : .35);

  if (fever <= 0) {
    rage = Math.min(100, rage + 9);
    if (rage >= 100) { fever = 7; rage = 100; flash = 1; sparkle(); pop(200, 90, 'RAGE MODE!', 30, '#ff2d55'); }
  }
}

function drawHole(h, front) {
  const rx = 52 * h.s, ry = 17 * h.s, lip = 7 * h.s;
  if (!front) {
    ctx.fillStyle = '#060509';
    ctx.beginPath(); ctx.ellipse(h.x, h.y, rx, ry, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3 * h.s;
    ctx.beginPath(); ctx.ellipse(h.x, h.y, rx, ry, 0, 0, 7); ctx.stroke();
  } else {
    // the near lip, clipped to the bottom half, so he rises out from behind it
    ctx.save();
    ctx.beginPath(); ctx.rect(h.x - rx - lip - 2, h.y, (rx + lip + 2) * 2, ry + lip + 4); ctx.clip();
    const g = ctx.createLinearGradient(0, h.y, 0, h.y + ry + lip);
    g.addColorStop(0, '#59456f'); g.addColorStop(1, '#241b32');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(h.x, h.y, rx + lip, ry + lip, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#060509';
    ctx.beginPath(); ctx.ellipse(h.x, h.y, rx, ry, 0, 0, 7); ctx.fill();
    ctx.restore();
  }
}
function drawWhack() {
  // floor
  const fg = ctx.createLinearGradient(0, 60, 0, CH);
  fg.addColorStop(0, '#1b1528'); fg.addColorStop(1, '#0d0a14');
  ctx.fillStyle = fg; ctx.fillRect(0, 0, CW, CH);
  if (fever > 0) { ctx.fillStyle = 'rgba(255,45,85,' + (.1 + Math.sin(whack.elapsed * 14) * .05) + ')'; ctx.fillRect(0, 0, CW, CH); }

  const g2 = GRIEVANCES[grievance], banner = g2.emoji + '  ' + g2.crime.toUpperCase();
  ctx.save();
  ctx.font = '700 12px -apple-system,Segoe UI,Arial,sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const bw = ctx.measureText(banner).width + 26;
  ctx.fillStyle = 'rgba(255,255,255,.055)';
  if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(200 - bw / 2, 8, bw, 24, 12); ctx.fill(); }
  ctx.fillStyle = 'rgba(255,142,163,.8)';
  ctx.fillText(banner, 200, 21);
  ctx.restore();

  holes.forEach(h => {                                   // soft ground under each hole
    const rg = ctx.createRadialGradient(h.x, h.y, 10, h.x, h.y, 86 * h.s);
    rg.addColorStop(0, 'rgba(0,0,0,.5)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.ellipse(h.x, h.y + 4 * h.s, 86 * h.s, 30 * h.s, 0, 0, 7); ctx.fill();
  });

  holes.slice().sort((a, b) => a.y - b.y).forEach(h => {
    drawHole(h, false);
    if (h.up > 0) {
      const p = headPos(h), r = headR(h);
      ctx.save();
      ctx.beginPath(); ctx.rect(h.x - r * 2.4, 0, r * 4.8, h.y + 15 * h.s); ctx.clip();
      const bonk = h.state === 'bonk' ? Math.max(0, 1 - h.t / .18) : 0;
      drawHead(p.x, p.y + bonk * r * .3, r, {
        rot: bonk * .5 * (h.ri % 2 ? 1 : -1),
        sx: 1 + bonk * .3, sy: 1 - bonk * .28,
        dmg: h.state === 'bonk' ? 34 : 0,
        sweat: h.kind === 'chai' ? whack.elapsed : 0,
      });
      if (h.kind === 'gold') {                               // golden Aditya
        ctx.globalAlpha = .35; ctx.fillStyle = '#ffc83d';
        ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
        ctx.strokeStyle = '#ffc83d'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 4, 0, 7); ctx.stroke();
      }
      if (h.armour > 0) {                                    // cricket helmet
        ctx.fillStyle = '#20242e';
        ctx.beginPath(); ctx.arc(p.x, p.y - r * .12, r * 1.04, Math.PI * 1.02, Math.PI * 1.98); ctx.fill();
        ctx.fillStyle = '#2d323e'; ctx.fillRect(p.x - r * 1.04, p.y - r * .2, r * 2.08, r * .16);
        ctx.strokeStyle = '#0d0f14'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(p.x - r * .85, p.y + r * .3); ctx.lineTo(p.x + r * .85, p.y + r * .3); ctx.stroke();
      }
      if (h.kind === 'chai') {
        ctx.font = (r * .95) + 'px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('☕', p.x + r * 1.05, p.y + r * .35);
      }
      ctx.restore();
    }
    drawHole(h, true);
  });
}
function endWhack() {
  running = false;
  timeLeft = 0;
  if (score > stats.bestWhack) stats.bestWhack = Math.round(score);
  saveStats();
  showResult();
}

/* ── Mode: RAGE BAG ────────────────────────────────────────────────────── */
const bag = { x: 0, y: 0, vx: 0, vy: 0, rot: 0, vrot: 0, dmg: 0, bruises: [], ko: 0,
  round: 1, say: '', sayT: 0, squash: 0, bob: 0 };
const BAG_X = 200, BAG_Y = 228, BAG_R = 120;

function resetBag(full) {
  bag.x = bag.y = bag.vx = bag.vy = bag.rot = bag.vrot = 0;
  bag.dmg = 0; bag.bruises = []; bag.ko = 0; bag.squash = 0;
  bag.say = ''; bag.sayT = 0;
  if (full) bag.round = 1;
}
function stepBag(dt) {
  bag.bob += dt;
  if (bag.ko > 0) {
    bag.ko -= dt;
    bag.vrot *= .965; bag.rot += bag.vrot * dt;
    if (bag.ko < 2.4) { bag.rot += (0 - bag.rot) * 3.4 * dt; bag.vrot *= .9; }
    bag.y += (0 - bag.y) * 4 * dt;
    bag.x += (0 - bag.x) * 4 * dt;
    bag.squash = Math.max(0, bag.squash - dt * 4.2);
    if (bag.ko <= 0) { bag.round++; resetBag(false); pop(200, 150, 'ROUND ' + bag.round, 26, '#8fe3a0'); }
    return;
  }
  // spring back to centre
  const k = 150, damp = 7.5;
  bag.vx += (-bag.x * k - bag.vx * damp) * dt;
  bag.vy += (-bag.y * k - bag.vy * damp) * dt;
  bag.x += bag.vx * dt; bag.y += bag.vy * dt;
  bag.vrot += (-bag.rot * 120 - bag.vrot * 7) * dt;
  bag.rot += bag.vrot * dt;
  // keep him legible however fast she goes
  bag.rot = Math.max(-.55, Math.min(.55, bag.rot));
  bag.x = Math.max(-72, Math.min(72, bag.x));
  bag.y = Math.max(-54, Math.min(54, bag.y));
  bag.squash = Math.max(0, bag.squash - dt * 4.2);
  if (bag.sayT > 0) bag.sayT -= dt;
}
function tapBag(x, y) {
  if (bag.ko > 0) return;
  const cx = BAG_X + bag.x, cy = BAG_Y + bag.y, w = W_();
  const d = Math.hypot(x - cx, y - cy);
  swing(x, y - 8);
  if (d > BAG_R * w.reach * 1.1) {
    whoosh(); breakCombo();
    pop(x, y - 26, 'MISS', 15, 'rgba(255,255,255,.45)');
    return;
  }
  w.hit(); yelp(Math.min(1, bag.dmg / 70)); buzzPhone(w.vib);
  addCombo(); hits++; stats.totalHits++;
  const gained = Math.round(30 * w.mult * comboMult());
  score += gained;
  shake = Math.max(shake, w.shake + Math.min(10, combo)); flash = Math.max(flash, .3);

  // knock him away from where he was hit
  const a = Math.atan2(cy - y, cx - x) || 0;
  const force = 70 + w.dmg * 7;
  bag.vx += Math.cos(a) * force; bag.vy += Math.sin(a) * force * .6;
  bag.vrot += (x < cx ? 1 : -1) * (1.6 + w.dmg * .09);
  bag.squash = 1;

  const lx = (x - cx) / BAG_R, ly = (y - cy) / BAG_R;
  if (bag.bruises.length < 12) {
    bag.bruises.push({ x: Math.max(-.7, Math.min(.7, lx)), y: Math.max(-.7, Math.min(.7, ly)),
      r: .2 + Math.random() * .12, c: Math.random() < .5 ? 'rgba(126,42,160,' : 'rgba(180,36,54,' });
  }
  bag.dmg = Math.min(100, bag.dmg + w.dmg * (1 + combo * .012) / (1 + (bag.round - 1) * .3));
  burst(x, y, 14, 350); ring(x, y, 12, '#ff2d55');
  if (combo === 4 || combo === 9 || combo === 16) flyer(cx, cy - BAG_R * .3, '🕶️', 44);
  if (combo % 3 === 1 || Math.random() < .25) pop(x, y - 34, ows(), 16, '#fff', .7);
  pop(cx, cy + BAG_R * .62, '+' + gained, 15, '#ffe9a0', .55);
  if (combo > 2 && Math.random() < .35) { bag.say = plea(); bag.sayT = 2.2; }
  if (bag.dmg >= 100) knockOut();
}
function knockOut() {
  bag.ko = 3.4; bag.vrot = 5; stats.lessons++; saveStats();
  score += 500;
  sparkle(); buzzPhone([40, 60, 40, 60, 120]);
  for (let i = 0; i < 60; i++) burst(200, 200, 1, [340, 48, 300, 160][i % 4]);
  for (let i = 0; i < 7; i++) flyer(90 + Math.random() * 220, 180 + Math.random() * 60,
    ['💐', '🌹', '🍫', '💐'][i % 4], 32);
  pop(200, 120, 'LESSON LEARNED', 27, '#ffc83d');
  pop(200, 158, '#' + stats.lessons, 22, '#8fe3a0');
  bag.say = 'I am SO sorry. 💐';
  bag.sayT = 3.4;
}
function drawBag(dt) {
  const g = ctx.createRadialGradient(200, 200, 20, 200, 200, 340);
  g.addColorStop(0, '#2a1d3d'); g.addColorStop(1, '#0b0a12');
  ctx.fillStyle = g; ctx.fillRect(0, 0, CW, CH);

  // shadow
  ctx.fillStyle = 'rgba(0,0,0,.4)';
  ctx.beginPath(); ctx.ellipse(BAG_X + bag.x * .5, 398, 96 - Math.abs(bag.y) * .12, 17, 0, 0, 7); ctx.fill();

  const bobY = Math.sin(bag.bob * 1.8) * 4;
  const sq = bag.squash;
  drawHead(BAG_X + bag.x, BAG_Y + bag.y + bobY, BAG_R, {
    rot: bag.rot, sx: 1 + sq * .22, sy: 1 - sq * .2,
    dmg: bag.dmg, bruises: bag.bruises, ko: bag.ko > 0,
    stars: bag.ko > 0 ? bag.bob : 0,
    sweat: bag.dmg > 45 ? bag.bob : 0,
  });

  if (bag.sayT > 0 && bag.say) {                       // speech bubble
    const txt = bag.say;
    ctx.font = '600 15px ' + '-apple-system,Segoe UI,Arial,sans-serif';
    const w = ctx.measureText(txt).width + 26;
    const bx = BAG_X - w / 2, by = 36;
    ctx.globalAlpha = Math.min(1, bag.sayT);
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(bx, by, w, 34, 14); ctx.fill(); }
    else ctx.fillRect(bx, by, w, 34);
    ctx.beginPath(); ctx.moveTo(BAG_X - 8, by + 33); ctx.lineTo(BAG_X + 10, by + 33);
    ctx.lineTo(BAG_X, by + 46); ctx.fill();
    ctx.fillStyle = '#1b1620'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, BAG_X, by + 17);
    ctx.globalAlpha = 1;
  }
  if (bag.ko > 0) {
    ctx.font = '700 13px -apple-system,Segoe UI,Arial,sans-serif';
    ctx.fillStyle = '#8b86a8'; ctx.textAlign = 'center';
    ctx.fillText('he is rethinking his behaviour…', 200, 440);
  } else {
    ctx.font = '700 12px -apple-system,Segoe UI,Arial,sans-serif';
    ctx.fillStyle = 'rgba(139,134,168,.75)'; ctx.textAlign = 'center';
    ctx.fillText('ROUND ' + bag.round + ' · TAP HIS FACE', 200, 444);
  }
}

/* ── Loop ──────────────────────────────────────────────────────────────── */
function frame(ts) {
  requestAnimationFrame(frame);
  const dt = Math.min(.05, (ts - last) / 1000 || 0);
  last = ts;
  if (!mode) return;

  if (running) {
    if (comboTimer > 0) { comboTimer -= dt; if (comboTimer <= 0) breakCombo(); }
    if (fever > 0) { fever -= dt; rage = Math.max(0, (fever / 7) * 100); }
    else if (rage > 0) rage = Math.max(0, rage - dt * 7);
    if (mode === 'whack') stepWhack(dt); else stepBag(dt);
  }
  stepFx(dt);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, CW, CH);
  ctx.save();
  if (shake > 0) ctx.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake);
  if (mode === 'whack') drawWhack(); else drawBag(dt);
  drawFx();
  ctx.restore();
  if (flash > 0) {
    ctx.fillStyle = 'rgba(255,255,255,' + (flash * .3) + ')';
    ctx.fillRect(0, 0, CW, CH);
  }
  setHud();
}
requestAnimationFrame(frame);

/* ── Input ─────────────────────────────────────────────────────────────── */
function onTap(e) {
  if (!running) return;
  e.preventDefault();
  const list = e.changedTouches ? Array.from(e.changedTouches) : [e];
  list.forEach(t => {
    const r = canvas.getBoundingClientRect();
    const x = (t.clientX - r.left) * (CW / r.width), y = (t.clientY - r.top) * (CH / r.height);
    if (x < 0 || y < 0 || x > CW || y > CH) return;
    if (mode === 'whack') tapWhack(x, y); else tapBag(x, y);
  });
}
canvas.addEventListener('touchstart', onTap, { passive: false });
canvas.addEventListener('mousedown', e => { if (!('ontouchstart' in window)) onTap(e); });
canvas.addEventListener('contextmenu', e => e.preventDefault());

document.querySelectorAll('.tool').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('.tool').forEach(o => o.classList.remove('sel'));
  b.classList.add('sel');
  weapon = b.dataset.w;
  noiseBurst(.03, 1200, 1, .12);
}));

/* ── Screens ───────────────────────────────────────────────────────────── */
function show(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('on'));
  $('s-' + id).classList.add('on');
}
function refreshMenu() {
  $('menuStats').innerHTML = (stats.totalHits ? 'He has taken <b>' + stats.totalHits + '</b> hits so far'
                                              : 'He has taken <b>0</b> hits. Yet.') +
    (stats.bestWhack ? '<br>Best round: <b>' + stats.bestWhack + '</b>' : '') +
    (stats.lessons ? '<br>Lessons learned: <b>' + stats.lessons + '</b>' : '');
  $('menuStats').innerHTML += '';
}
function startMode(m) {
  mode = m; score = 0; hits = 0; combo = 0; bestCombo = 0; comboTimer = 0;
  rage = 0; fever = 0; parts = []; pops = []; rings = []; swings = []; flyers = []; shake = 0; flash = 0;
  if (m === 'whack') { resetWhack(); $('timer').style.display = ''; $('scoreLbl').textContent = 'Score'; }
  else { resetBag(true); $('timer').style.display = 'none'; $('scoreLbl').textContent = 'Score'; }
  show('game');
  running = true;
  audio();
  setHud();
}
function showResult() {
  const rank = RANKS.slice().reverse().find(r => score >= r[0]) || RANKS[0];
  $('r-score').textContent = Math.round(score);
  $('r-rank').textContent = rank[1];
  $('r-note').textContent = rank[2];
  $('r-hits').textContent = hits;
  $('r-combo').textContent = bestCombo;
  $('r-best').textContent = mode === 'bag' ? stats.bestBag : stats.bestWhack;
  const g = GRIEVANCES[grievance];
  $('r-crime').innerHTML = 'Charged with: <b>' + g.emoji + ' ' + g.crime + '</b>';
  show('result');
  refreshMenu();
  sparkle();
}

$('go-play').addEventListener('click', () => { audio(); show('why'); });
document.querySelectorAll('.why').forEach(b => b.addEventListener('click', () => {
  grievance = b.dataset.g; noiseBurst(.03, 1200, 1, .12); show('modes');
}));
$('back-why').addEventListener('click', () => show('menu'));
$('go-face').addEventListener('click', () => { openFace(); });
$('back-menu').addEventListener('click', () => show('why'));
$('m-whack').addEventListener('click', () => startMode('whack'));
$('m-bag').addEventListener('click', () => startMode('bag'));
$('quit').addEventListener('click', () => {
  running = false;
  if (mode === 'bag' && score > stats.bestBag) stats.bestBag = Math.round(score);
  if (mode === 'whack' && score > stats.bestWhack) stats.bestWhack = Math.round(score);
  saveStats();
  if (score > 0) showResult();
  else { mode = null; show('menu'); refreshMenu(); }
});
$('r-again').addEventListener('click', () => startMode(mode || 'whack'));
$('r-menu').addEventListener('click', () => { mode = null; show('menu'); refreshMenu(); });
$('r-peace').addEventListener('click', () => {
  const host = $('peaceFace');
  let pc = host.querySelector('canvas');
  if (!pc) { pc = document.createElement('canvas'); pc.width = pc.height = 300; host.appendChild(pc); }
  const m = pc.getContext('2d');
  m.setTransform(1, 0, 0, 1, 0, 0); m.clearRect(0, 0, 300, 300);
  m.save(); m.translate(150, 150);
  m.beginPath(); m.arc(0, 0, 150, 0, 7); m.clip();
  if (faceReady && faceImg) m.drawImage(faceImg, -150, -150, 300, 300);
  else { cartoonFace(m, 146); }
  m.restore();
  m.font = '64px serif'; m.textAlign = 'center'; m.textBaseline = 'middle';
  m.fillText('💐', 232, 236);
  $('peaceQuote').innerHTML = '"' + PEACE[grievance] + '"' +
    '<br><br><span style="color:#8b86a8;font-size:12.5px">He took ' + hits +
    ' hits for this and says it was completely fair.</span>';
  sparkle(); buzzPhone([18, 70, 18]);
  show('peace');
});
$('p-done').addEventListener('click', () => { mode = null; show('menu'); refreshMenu(); });
$('p-again').addEventListener('click', () => startMode(mode || 'whack'));
$('r-share').addEventListener('click', () => {
  const txt = 'Charge: ' + GRIEVANCES[grievance].crime + '. I hit Aditya ' + hits +
    ' times, scored ' + Math.round(score) + ', rank ' + $('r-rank').textContent +
    '. He says he has learned his lesson.';
  if (navigator.share) navigator.share({ text: txt }).catch(() => {});
  else if (navigator.clipboard) { navigator.clipboard.writeText(txt).catch(() => {}); pop(200, 200, 'COPIED', 20, '#8fe3a0'); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && running) running = false; });

/* ── Face setup ────────────────────────────────────────────────────────── */
const crop = $('crop'), cctx = crop.getContext('2d');
let srcImg = null, zoom = 1, offX = 0, offY = 0, dragging = false, lastPt = null, pinch0 = null;
const CROP = 250, OUT = 360;

function clampPan() {
  if (!srcImg) return;
  const base = Math.max(CROP / srcImg.width, CROP / srcImg.height) * zoom;
  const dw = srcImg.width * base, dh = srcImg.height * base;
  const mx = Math.max(0, (dw - CROP) / 2), my = Math.max(0, (dh - CROP) / 2);
  offX = Math.max(-mx, Math.min(mx, offX));
  offY = Math.max(-my, Math.min(my, offY));
}
function paintCrop(target, size) {
  const c = target || cctx, S = size || CROP;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, S, S);
  if (!srcImg) return;
  const k = S / CROP;
  const base = Math.max(CROP / srcImg.width, CROP / srcImg.height) * zoom * k;
  const dw = srcImg.width * base, dh = srcImg.height * base;
  c.save();
  c.beginPath(); c.arc(S / 2, S / 2, S / 2, 0, 7); c.clip();
  c.drawImage(srcImg, S / 2 - dw / 2 + offX * k, S / 2 - dh / 2 + offY * k, dw, dh);
  c.restore();
}
function openFace() {
  show('face');
  if (!srcImg) {
    let stored = null; try { stored = localStorage.getItem(KEY_FACE); } catch (_) {}
    if (stored) {
      const im = new Image();
      im.onload = () => { srcImg = im; zoom = 1; offX = offY = 0; $('zoom').value = 100; $('cropHint').style.display = 'none'; paintCrop(); };
      im.src = stored;
    }
  } else { $('cropHint').style.display = 'none'; paintCrop(); }
}
$('pick').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  const fr = new FileReader();
  fr.onload = () => {
    const im = new Image();
    im.onload = () => {
      srcImg = im; zoom = 1; offX = offY = 0; $('zoom').value = 100;
      $('cropHint').style.display = 'none'; paintCrop();
    };
    im.src = fr.result;
  };
  fr.readAsDataURL(f);
});
$('zoom').addEventListener('input', e => { zoom = e.target.value / 100; clampPan(); paintCrop(); });

function cropPt(e) { const t = (e.touches && e.touches[0]) || e; return { x: t.clientX, y: t.clientY }; }
crop.addEventListener('touchstart', e => {
  if (e.touches.length === 2) {
    pinch0 = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY), z: zoom };
  } else { dragging = true; lastPt = cropPt(e); }
  e.preventDefault();
}, { passive: false });
crop.addEventListener('touchmove', e => {
  e.preventDefault();
  const r = crop.getBoundingClientRect(), sc = CROP / r.width;
  if (e.touches.length === 2 && pinch0) {
    const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    zoom = Math.max(1, Math.min(3.2, pinch0.z * (d / pinch0.d)));
    $('zoom').value = Math.round(zoom * 100);
  } else if (dragging && lastPt) {
    const p = cropPt(e);
    offX += (p.x - lastPt.x) * sc; offY += (p.y - lastPt.y) * sc; lastPt = p;
  }
  clampPan(); paintCrop();
}, { passive: false });
crop.addEventListener('touchend', () => { dragging = false; pinch0 = null; });
crop.addEventListener('mousedown', e => { dragging = true; lastPt = cropPt(e); e.preventDefault(); });
addEventListener('mousemove', e => {
  if (!dragging || !lastPt) return;
  const r = crop.getBoundingClientRect(), sc = CROP / r.width;
  offX += (e.clientX - lastPt.x) * sc; offY += (e.clientY - lastPt.y) * sc;
  lastPt = { x: e.clientX, y: e.clientY };
  clampPan(); paintCrop();
});
addEventListener('mouseup', () => { dragging = false; });

$('saveFace').addEventListener('click', () => {
  if (!srcImg) { $('cropHint').textContent = 'Choose a photo of him first.'; return; }
  const out = document.createElement('canvas');
  out.width = out.height = OUT;
  paintCrop(out.getContext('2d'), OUT);
  let url;
  try { url = out.toDataURL('image/jpeg', .82); } catch (_) { url = null; }
  if (url) {
    try { localStorage.setItem(KEY_FACE, url); } catch (_) {}
    loadFace();
  }
  sparkle();
  show('menu'); refreshMenu();
});
$('clearFace').addEventListener('click', () => {
  try { localStorage.removeItem(KEY_FACE); } catch (_) {}
  srcImg = null; zoom = 1; offX = offY = 0;
  cctx.clearRect(0, 0, CROP, CROP);
  $('cropHint').style.display = ''; $('cropHint').textContent = 'Back to the pink hat.';
  loadFace();
});
$('back-face').addEventListener('click', () => { show('menu'); refreshMenu(); });

/* A hook for the browser test, off unless ?test=1 is asked for, so the shipped
   page keeps its internals to itself. */
if (/[?&]test=1/.test(location.search)) {
  window.__test = {
    moles: () => holes.filter(h => h.state === 'rising' || h.state === 'up')
                      .map(h => { const p = headPos(h); return { x: p.x, y: p.y, kind: h.kind, armour: h.armour }; }),
    bagAt: () => ({ x: BAG_X + bag.x, y: BAG_Y + bag.y }),
    state: () => ({ score, hits, combo, bestCombo, mode, fever, dmg: bag.dmg, round: bag.round, ko: bag.ko }),
  };
}

/* ── Boot ──────────────────────────────────────────────────────────────── */
loadFace();
refreshMenu();
if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {}));
}

})();
