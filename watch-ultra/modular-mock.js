// Modular Ultra style face. Ticks are sampled along the real rounded-rect
// screen path in-browser, which is what makes the edge scale hug the corners.
const { chromium } = require('playwright');
const path = require('path');

const W = 410, H = 502;

const THEMES = {
  day:   { bg:'#000000', tick:'#8A8A8A', tickHot:'#FFFFFF', accent:'#5AC8FA',
           ink:'#FFFFFF', tile:'#1C1C1E', sub:'#8A8A8A', teal:'#40DFC8' },
  night: { bg:'#000000', tick:'#7A1F1F', tickHot:'#FF3B30', accent:'#FF3B30',
           ink:'#FF3B30', tile:'#1A0808', sub:'#8E2626', teal:'#FF3B30' },
};

function html(t, time, date) {
  const RX = 74;              // Ultra display corner radius
  const INSET = 7, LI = 22;   // LI: extra inset for the corner label path
  const x0 = INSET, y0 = INSET, w = W - INSET*2, h = H - INSET*2;
  const edge = `M ${x0+RX} ${y0} H ${x0+w-RX} A ${RX} ${RX} 0 0 1 ${x0+w} ${y0+RX} `
             + `V ${y0+h-RX} A ${RX} ${RX} 0 0 1 ${x0+w-RX} ${y0+h} `
             + `H ${x0+RX} A ${RX} ${RX} 0 0 1 ${x0} ${y0+h-RX} `
             + `V ${y0+RX} A ${RX} ${RX} 0 0 1 ${x0+RX} ${y0} Z`;

  return `<html><head><style>
    body{margin:0;background:#000}
    text{font-family:'Inter Display',Inter,sans-serif;}
  </style></head><body>
  <svg id="s" xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="${t.bg}"/>
    <path id="edge" d="${edge}" fill="none" stroke="none"/>
    <path id="topPath" d="M ${x0+LI} ${y0+h/2} V ${y0+RX} A ${RX-LI} ${RX-LI} 0 0 1 ${x0+RX} ${y0+LI} H ${x0+w-RX} A ${RX-LI} ${RX-LI} 0 0 1 ${x0+w-LI} ${y0+RX} V ${y0+h/2}" fill="none" stroke="none"/>
    <path id="botPath" d="M ${x0+LI} ${y0+h/2} V ${y0+h-RX} A ${RX-LI} ${RX-LI} 0 0 0 ${x0+RX} ${y0+h-LI} H ${x0+w-RX} A ${RX-LI} ${RX-LI} 0 0 0 ${x0+w-LI} ${y0+h-RX} V ${y0+h/2}" fill="none" stroke="none"/>
    <g id="ticks"></g>

    <!-- Corner labels ride the screen edge, upright on both halves. -->
    <text font-size="13" font-weight="800" letter-spacing="1.5" fill="${t.sub}">
      <textPath href="#topPath" startOffset="31%">VITALS</textPath></text>
    <text font-size="13" font-weight="800" letter-spacing="1.5" fill="${t.sub}" text-anchor="end">
      <textPath href="#topPath" startOffset="69%">TRAINING</textPath></text>
    <text font-size="13" font-weight="800" letter-spacing="1.5" fill="${t.accent}">
      <textPath href="#botPath" startOffset="31%">TYPICAL</textPath></text>
    <text font-size="13" font-weight="800" letter-spacing="1.5" fill="${t.accent}" text-anchor="end">
      <textPath href="#botPath" startOffset="69%">STEADY</textPath></text>

    <circle cx="205" cy="38" r="7" fill="none" stroke="${t.sub}" stroke-width="2"/>
    <line x1="200" y1="43" x2="210" y2="33" stroke="${t.sub}" stroke-width="2"/>

    <text x="205" y="81" fill="${t.ink}" font-size="22" font-weight="800" text-anchor="middle" letter-spacing="0.4">${date}</text>
    <text x="205" y="148" fill="${t.ink}" font-size="92" font-weight="800" text-anchor="middle" dominant-baseline="central" letter-spacing="-2" transform="translate(205 148) scale(0.76 1) translate(-205 -148)">${time}</text>

    <!-- Readiness tile -->
    <rect x="44" y="198" width="322" height="104" rx="24" fill="${t.tile}"/>
    <path d="M 70 266 A 36 36 0 0 1 142 266" fill="none" stroke="#3A3A3C" stroke-width="11" stroke-linecap="round"/>
    <path d="M 70 266 A 36 36 0 0 1 95 232" fill="none" stroke="${t.teal}" stroke-width="11" stroke-linecap="round"/>
    <circle cx="97" cy="231" r="6" fill="${t.teal}"/>
    <text x="106" y="266" fill="${t.ink}" font-size="30" font-weight="800" text-anchor="middle">8</text>
    <text x="162" y="242" fill="${t.ink}" font-size="21" font-weight="700">Readiness</text>
    <text x="162" y="272" fill="${t.teal}" font-size="21" font-weight="700">Go For It</text>

    <!-- Bottom complication row -->
    <circle cx="106" cy="398" r="45" fill="${t.tile}"/>
    <path d="M 106 374 c -3.5 -7.5 -14 -5.5 -14 2 c 0 6.5 9 11.5 14 15.5 c 5 -4 14 -9 14 -15.5 c 0 -7.5 -10.5 -9.5 -14 -2 z" fill="#FF375F"/>
    <text x="106" y="412" fill="${t.ink}" font-size="30" font-weight="800" text-anchor="middle">62</text>
    <text x="106" y="431" fill="#FF375F" font-size="13" font-weight="800" text-anchor="middle">BPM</text>

    <circle cx="205" cy="398" r="45" fill="${t.tile}"/>
    <circle cx="212" cy="378" r="6.5" fill="#30D158"/>
    <path d="M 190 418 L 202 402 L 215 409 L 226 392" stroke="#30D158" stroke-width="5.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>

    <circle cx="304" cy="398" r="45" fill="${t.tile}"/>
    <circle cx="304" cy="398" r="33" fill="none" stroke="#3A3A3C" stroke-width="8"/>
    <path d="M 304 365 A 33 33 0 0 1 332 414" fill="none" stroke="#FF9F0A" stroke-width="8" stroke-linecap="round"/>
    <path d="M 304 365 A 33 33 0 0 0 276 414" fill="none" stroke="#FFD60A" stroke-width="8" stroke-linecap="round"/>
    <text x="304" y="404" fill="${t.ink}" font-size="28" font-weight="800" text-anchor="middle">4</text>
    <circle cx="304" cy="422" r="5" fill="#FFD60A"/>

  </svg>
  <script>
    // Walk the screen outline and drop inward-pointing ticks along it.
    const p = document.getElementById('edge');
    const L = p.getTotalLength();
    const g = document.getElementById('ticks');
    const N = 124;
    for (let i = 0; i < N; i++) {
      const d = (i / N) * L;
      const a = p.getPointAtLength(d);
      const b = p.getPointAtLength((d + 1.5) % L);
      let nx = (b.y - a.y), ny = -(b.x - a.x);
      const m = Math.hypot(nx, ny) || 1; nx /= m; ny /= m;
      const hot = i % 8 === 0;
      const len = hot ? 13 : 7;
      const ln = document.createElementNS('http://www.w3.org/2000/svg','line');
      ln.setAttribute('x1', a.x); ln.setAttribute('y1', a.y);
      ln.setAttribute('x2', a.x + nx*len); ln.setAttribute('y2', a.y + ny*len);
      ln.setAttribute('stroke', hot ? '${t.tickHot}' : '${t.tick}');
      ln.setAttribute('stroke-width', hot ? 2.6 : 1.5);
      g.appendChild(ln);
    }
  </script></body></html>`;
}

(async () => {
  const b = await chromium.launch();
  for (const [name, theme] of [['modular-day', THEMES.day], ['modular-night', THEMES.night]]) {
    const pg = await b.newPage({ viewport:{width:W,height:H}, deviceScaleFactor:2 });
    await pg.setContent(html(theme, '10:09', 'WED APR 1'), { waitUntil:'load' });
    await pg.evaluate(() => document.fonts.ready);
    await pg.screenshot({ path: path.join(__dirname,'mock',name+'.png') });
    await pg.close(); console.log('wrote', name);
  }
  await b.close();
})();
