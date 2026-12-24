// Wayfinder-style dial, built to proportions measured from Apple's own
// reference render of the face. Ring radii are fractions of the screen
// half-width, so the dial scales to any watch size.
const { chromium } = require('playwright');
const path = require('path');

const W = 410, H = 502, CX = W/2, CY = H/2, R = W/2;
const D2R = Math.PI/180;
const P = (a,r) => [CX + Math.cos(a*D2R)*r, CY + Math.sin(a*D2R)*r];
const f = n => n.toFixed(2);

// Measured from the reference, normalised to screen half-width.
const GRAD_OUT   = 1.000 * R;
const WHITE_OUT  = 0.821 * R;
const WHITE_IN   = 0.676 * R;
const ORANGE_OUT = 0.670 * R;
const ORANGE_IN  = 0.568 * R;

const THEMES = {
  day: { band:'#EDEDED', bandInk:'#000000', accent:'#FC4000', grad:'#9A9A9A',
         gradHot:'#FC4000', hand:'#FFFFFF', ink:'#FFFFFF', dim:'#8A8A8A' },
  night: { band:'#2A0A0A', bandInk:'#FF3B30', accent:'#FF3B30', grad:'#6E1C1C',
           gradHot:'#FF3B30', hand:'#FF3B30', ink:'#FF3B30', dim:'#8E2626' },
};

function annulus(rOut, rIn, fill) {
  const mid = (rOut + rIn) / 2, wdt = rOut - rIn;
  return `<circle cx="${CX}" cy="${CY}" r="${f(mid)}" fill="none" stroke="${fill}" stroke-width="${f(wdt)}"/>`;
}

function dial(t, mode, hh, mm, ss) {
  const o = [`<rect width="${W}" height="${H}" fill="#000"/>`];

  // Outer graduation scale on black, running to the screen edge.
  for (let i = 0; i < 240; i++) {
    const ang = i * 1.5 - 90;
    const hot = i % 20 === 0;
    const len = hot ? 20 : (i % 10 === 0 ? 13 : 7);
    const [x1,y1] = P(ang, GRAD_OUT), [x2,y2] = P(ang, GRAD_OUT - len);
    o.push(`<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${hot?t.gradHot:t.grad}" stroke-width="${hot?3:1.4}" opacity="${hot?1:0.8}"/>`);
  }

  // White minute band.
  o.push(annulus(WHITE_OUT, WHITE_IN, t.band));

  // Minute ticks inked onto the band.
  for (let m = 0; m < 60; m++) {
    const ang = m*6 - 90, five = m % 5 === 0;
    const [x1,y1] = P(ang, WHITE_OUT - 2);
    const [x2,y2] = P(ang, WHITE_OUT - (five ? 9 : 5));
    o.push(`<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${t.bandInk}" stroke-width="${five?3:1.5}"/>`);
  }

  // Minute numerals 00..55, upright, condensed.
  const nr = WHITE_IN + (WHITE_OUT - WHITE_IN) * 0.40;
  for (let k = 0; k < 12; k++) {
    const label = mode === 'hour' ? String(k === 0 ? 12 : k) : String(k*5).padStart(2,'0');
    const [x,y] = P(k*30 - 90, nr);
    o.push(`<text x="${f(x)}" y="${f(y)}" fill="${t.bandInk}" font-family="Inter Display,Inter,sans-serif" font-size="23" font-weight="800" text-anchor="middle" dominant-baseline="central" letter-spacing="-0.04em" transform="translate(${f(x)} ${f(y)}) scale(0.80 1) translate(${f(-x)} ${f(-y)})">${label}</text>`);
  }

  // Orange separator ring.
  o.push(annulus(ORANGE_OUT, ORANGE_IN, t.accent));

  // Inner black dial furniture: date, two sub-dials, a compass rose.
  o.push(`<text x="${CX}" y="${f(CY-64)}" fill="${t.ink}" font-family="Inter Display,Inter,sans-serif" font-size="21" font-weight="800" text-anchor="middle" dominant-baseline="central" letter-spacing="0.02em">WED 1</text>`);
  o.push(`<circle cx="${f(CX-58)}" cy="${CY}" r="16" fill="#1C1C1E" stroke="${t.dim}" stroke-width="1"/>`);
  o.push(`<circle cx="${f(CX+58)}" cy="${CY}" r="16" fill="#30D158"/>`);
  for (const [lab, ang] of [['N',-90],['E',0],['S',90],['W',180]]) {
    const [x,y] = P(ang, 0).map(v=>v);
    o.push(`<text x="${f(CX + Math.cos(ang*D2R)*20)}" y="${f(CY+58 + Math.sin(ang*D2R)*20)}" fill="${t.dim}" font-family="Inter,sans-serif" font-size="11" font-weight="700" text-anchor="middle" dominant-baseline="central">${lab}</text>`);
  }

  // Hands.
  const mAng = (mm + ss/60)*6 - 90;
  const hAng = ((hh%12) + mm/60)*30 - 90;
  const sAng = ss*6 - 90;
  const hand = (ang, len, back, wdt, col) => {
    const [x2,y2] = P(ang, len), [x1,y1] = P(ang+180, back);
    return `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="#000" stroke-width="${wdt+5}" stroke-linecap="round"/>`
         + `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${col}" stroke-width="${wdt}" stroke-linecap="round"/>`;
  };
  o.push(hand(hAng, 126, 24, 12, t.hand));
  o.push(hand(mAng, 166, 28, 9, t.hand));
  o.push(hand(sAng, GRAD_OUT - 8, 158, 2.8, t.accent));
  o.push(`<circle cx="${CX}" cy="${CY}" r="8" fill="${t.accent}"/>`);
  o.push(`<circle cx="${CX}" cy="${CY}" r="3" fill="#000"/>`);

  // Corner complications, in the rectangle corners the dial does not reach.
  // Placeholders for layout: the app fills these from real sensors.
  const needle = (x,y,sz,col) =>
    `<path d="M ${x} ${y-sz} L ${x+sz*0.6} ${y+sz*0.8} L ${x} ${y+sz*0.35} L ${x-sz*0.6} ${y+sz*0.8} Z" fill="${col}"/>`;
  o.push(needle(50, 48, 11, t.accent));
  o.push(`<text x="40" y="76" fill="${t.accent}" font-family="Inter Display,Inter,sans-serif" font-size="22" font-weight="800" text-anchor="start">140\u00B0 SE</text>`);

  o.push(`<rect x="326" y="36" width="46" height="34" rx="14" fill="#15311D"/>`);
  o.push(`<circle cx="343" cy="48" r="4" fill="#30D158"/>`);
  o.push(`<path d="M 338 62 L 345 53 L 353 58 L 358 50" stroke="#30D158" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);

  o.push(`<circle cx="58" cy="446" r="15" fill="none" stroke="${t.accent}" stroke-width="3"/>`);
  o.push(`<path d="M 58 437 L 58 446 L 64 450" stroke="${t.accent}" stroke-width="3" fill="none" stroke-linecap="round"/>`);
  o.push(`<rect x="52" y="426" width="12" height="4" rx="2" fill="${t.accent}"/>`);

  o.push(`<text x="372" y="430" fill="#FF375F" font-family="Inter,sans-serif" font-size="15" font-weight="800" text-anchor="end" letter-spacing="0.06em">MUSIC</text>`);
  o.push(`<path d="M 352 446 L 352 462" stroke="#FF375F" stroke-width="3" stroke-linecap="round"/>`);
  o.push(`<path d="M 352 446 L 364 442 L 364 448 L 352 452 Z" fill="#FF375F"/>`);
  o.push(`<circle cx="348" cy="463" r="4.5" fill="#FF375F"/>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${o.join('')}</svg>`;
}

(async () => {
  const b = await chromium.launch();
  for (const [name, svg] of [
    ['wayfinder-day',   dial(THEMES.day,   'minute', 10, 9, 37)],
    ['wayfinder-night', dial(THEMES.night, 'minute', 10, 9, 37)],
    ['wayfinder-hour',  dial(THEMES.day,   'hour',   10, 9, 37)],
  ]) {
    const pg = await b.newPage({ viewport:{width:W,height:H}, deviceScaleFactor:2 });
    await pg.setContent(`<html><body style="margin:0;background:#000">${svg}</body></html>`,{waitUntil:'load'});
    await pg.evaluate(() => document.fonts.ready);
    await pg.screenshot({ path: path.join(__dirname,'mock',name+'.png') });
    await pg.close(); console.log('wrote', name);
  }
  await b.close();
})();
