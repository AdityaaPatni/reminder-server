// Renders Ultra-style ("Wayfinder-inspired") watch wallpapers at every modern
// Apple Watch resolution. Pure geometry: no numbers that could be mistaken for
// a live sensor reading, because a photo watch face cannot carry live data.
const { chromium } = require('playwright');
const path = require('path');

const SIZES = [
  { name: '38mm-series3',      w: 272, h: 340 },
  { name: '42mm-series3',      w: 312, h: 390 },
  { name: '40mm-series4-6-se', w: 324, h: 394 },
  { name: '44mm-series4-6-se', w: 368, h: 448 },
  { name: '41mm-series7-9',    w: 352, h: 430 },
  { name: '45mm-series7-9',    w: 396, h: 484 },
  { name: '42mm-series10-11',  w: 374, h: 446 },
  { name: '46mm-series10-11',  w: 416, h: 496 },
  { name: '49mm-ultra',        w: 410, h: 502 },
];

const THEMES = {
  day:   { dim: '#3A3A3A', mid: '#9A9A9A', hot: '#FF7A1A', hotDim: '#8A3C06', num: '#D8D8D8' },
  night: { dim: '#401010', mid: '#8E2222', hot: '#FF2E2E', hotDim: '#7A1515', num: '#C23030' },
};

const D2R = Math.PI / 180;

function svg(w, h, t) {
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2;
  const P = (ang, r) => [cx + Math.cos(ang * D2R) * r, cy + Math.sin(ang * D2R) * r];
  const out = [];

  out.push(`<rect width="${w}" height="${h}" fill="#000000"/>`);

  // Outer minute ring, full circle. The lower sweep (4 o'clock through 8)
  // burns orange; the top stays grey so the system clock has a quiet field.
  const rOut = R * 0.930;
  for (let m = 0; m < 60; m++) {
    const ang = m * 6 - 90;
    const quarter = m % 15 === 0;
    const five = m % 5 === 0;
    const lower = ang >= 25 && ang <= 155;
    const len = quarter ? R * 0.080 : five ? R * 0.052 : R * 0.028;
    const sw = quarter ? R * 0.019 : five ? R * 0.013 : R * 0.0085;
    let col;
    if (lower) col = five ? t.hot : t.hotDim;
    else col = quarter ? t.hot : five ? t.mid : t.dim;
    const [x1, y1] = P(ang, rOut);
    const [x2, y2] = P(ang, rOut - len);
    out.push(`<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${col}" stroke-width="${sw.toFixed(2)}" stroke-linecap="round"/>`);
  }

  // Hour numerals 3 through 9, clockwise past 6. The 10/11/12/1/2 slots are
  // deliberately empty: that is where the Photos face draws the real time.
  const fs = R * 0.135;
  for (let hr = 3; hr <= 9; hr++) {
    const ang = hr * 30 - 90;
    const [x, y] = P(ang, R * 0.700);
    const col = hr === 6 ? t.hot : t.num;
    out.push(`<text x="${x.toFixed(2)}" y="${y.toFixed(2)}" fill="${col}" font-family="Inter Display, Inter, sans-serif" font-size="${fs.toFixed(2)}" font-weight="700" text-anchor="middle" dominant-baseline="central" letter-spacing="-0.02em">${hr}</text>`);
  }

  // Faint dashed horizon ring and a centre crosshair, for instrument feel.
  out.push(`<circle cx="${cx}" cy="${cy}" r="${(R * 0.395).toFixed(2)}" fill="none" stroke="${t.dim}" stroke-width="${(R * 0.006).toFixed(2)}" stroke-dasharray="${(R * 0.022).toFixed(2)} ${(R * 0.042).toFixed(2)}"/>`);
  for (const a of [0, 90, 180, 270]) {
    const [x1, y1] = P(a, R * 0.395 - R * 0.035);
    const [x2, y2] = P(a, R * 0.395 + R * 0.035);
    out.push(`<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${t.mid}" stroke-width="${(R * 0.008).toFixed(2)}" stroke-linecap="round"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${out.join('')}</svg>`;
}

(async () => {
  const outDir = path.join(__dirname, 'wallpapers');
  const browser = await chromium.launch();
  for (const variant of ['day', 'night']) {
    for (const s of SIZES) {
      const page = await browser.newPage({
        viewport: { width: s.w, height: s.h },
        deviceScaleFactor: 2,
      });
      const markup = svg(s.w, s.h, THEMES[variant]);
      await page.setContent(
        `<html><body style="margin:0;background:#000">${markup}</body></html>`,
        { waitUntil: 'load' }
      );
      await page.evaluate(() => document.fonts.ready);
      const file = path.join(outDir, `ultra-${variant}-${s.name}-${s.w}x${s.h}.png`);
      await page.screenshot({ path: file, omitBackground: false });
      await page.close();
      console.log('wrote', path.basename(file));
    }
  }
  await browser.close();
})();
