// Generates the demo's playlist covers as SVG files (album covers are real; see fetch-music.mjs).
// usage: node site/tools/music-art.mjs site/src/edge/art/music
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const out = process.argv[2];
mkdirSync(out, {recursive: true});

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
const S = 600;
const grain = (id, o = .16) => `<filter id="${id}" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 ${o} 0"/></filter>`;
const blur = (id, d) => `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="${d}"/></filter>`;
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function label(top, bottom, color, align = 'start') {
  const x = align === 'end' ? S - 34 : 34;
  return `<g font-family="Helvetica Neue,Helvetica,Arial,sans-serif" fill="${color}" text-anchor="${align}">` +
    (top ? `<text x="${x}" y="52" font-size="17" font-weight="600" letter-spacing="4">${esc(top.toUpperCase())}</text>` : '') +
    (bottom ? `<text x="${x}" y="${S - 36}" font-size="30" font-weight="700" letter-spacing="-.5">${esc(bottom)}</text>` : '') + '</g>';
}
const wrap = (body, defs) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}"><defs>${defs}${grain('g')}</defs>${body}<rect width="${S}" height="${S}" filter="url(#g)"/></svg>`;

const styles = {
  orbs(p, r) {
    const [a, b, c, d, e] = p;
    let orbs = '';
    for (let i = 0; i < 4; i++) orbs += `<circle cx="${80 + r() * 440}" cy="${80 + r() * 440}" r="${110 + r() * 150}" fill="${[c, d, e, b][i]}" opacity="${.65 + r() * .3}"/>`;
    return wrap(`<rect width="${S}" height="${S}" fill="url(#bg)"/><g filter="url(#b)">${orbs}</g>
      <circle cx="${S / 2}" cy="${S / 2}" r="182" fill="none" stroke="${e}" stroke-opacity=".55" stroke-width="1.5"/>
      <circle cx="${S / 2 + 60}" cy="${S / 2 - 40}" r="62" fill="${a}" opacity=".85"/>`,
      `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>${blur('b', 60)}`);
  },
  sun(p, r) {
    const [a, b, c, d, e] = p;
    let cuts = '';
    for (let i = 0; i < 8; i++) { const y = 300 + i * 16 + i * i * 1.3; cuts += `<rect x="0" y="${y}" width="${S}" height="${2 + i * 1.6}" fill="black"/>`; }
    let lines = '';
    for (let i = -8; i <= 8; i++) lines += `<line x1="${S / 2 + i * 22}" y1="420" x2="${S / 2 + i * 120}" y2="${S}" stroke="${d}" stroke-opacity=".55" stroke-width="1.4"/>`;
    for (let i = 0; i < 7; i++) { const y = 420 + Math.pow(i / 6, 1.8) * 180; lines += `<line x1="0" y1="${y}" x2="${S}" y2="${y}" stroke="${d}" stroke-opacity=".5" stroke-width="1.4"/>`; }
    return wrap(`<rect width="${S}" height="${S}" fill="url(#sky)"/>
      <circle cx="${S / 2}" cy="270" r="190" fill="${c}" opacity=".35" filter="url(#b)"/>
      <circle cx="${S / 2}" cy="290" r="150" fill="url(#sun)" mask="url(#m)"/>
      <rect y="420" width="${S}" height="180" fill="${b}"/>${lines}`,
      `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset=".7" stop-color="${b}"/></linearGradient>
       <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${e}"/><stop offset="1" stop-color="${c}"/></linearGradient>
       <mask id="m"><rect width="${S}" height="${S}" fill="white"/>${cuts}<rect y="420" width="${S}" height="180" fill="black"/></mask>${blur('b', 40)}`);
  },
  waves(p, r) {
    const [a, b, c, d, e] = p, cols = [b, c, d, e, c, d];
    let bands = '';
    for (let k = 0; k < 6; k++) {
      const base = 150 + k * 70, amp = 30 + r() * 40, f = 1 + r() * 1.8, ph = r() * 6;
      let path = `M0 ${S}L0 ${base}`;
      for (let x = 0; x <= S; x += 20) path += `L${x} ${(base + Math.sin(x / S * Math.PI * f * 2 + ph) * amp).toFixed(1)}`;
      bands += `<path d="${path}L${S} ${S}Z" fill="${cols[k]}" opacity="${.55 + k * .08}"/>`;
    }
    return wrap(`<rect width="${S}" height="${S}" fill="${a}"/><circle cx="${420 - r() * 240}" cy="130" r="58" fill="${e}" opacity=".9"/>${bands}`, '');
  },
  bauhaus(p, r) {
    const [a, b, c, d, e] = p;
    return wrap(`<rect width="${S}" height="${S}" fill="${a}"/>
      <rect x="60" y="60" width="240" height="480" fill="${b}"/>
      <circle cx="300" cy="300" r="170" fill="${c}" opacity=".93"/>
      <path d="M300 130 A170 170 0 0 1 300 470 Z" fill="${d}"/>
      <rect x="380" y="70" width="150" height="150" fill="${e}" transform="rotate(${Math.round(r() * 30)} 455 145)"/>
      <circle cx="470" cy="470" r="46" fill="none" stroke="${e}" stroke-width="10"/>
      <line x1="40" y1="${400 + r() * 100}" x2="560" y2="${300 + r() * 100}" stroke="${b}" stroke-width="6"/>`, '');
  },
  rings(p, r) {
    const [a, b, c, d, e] = p;
    let rings = '';
    const cx = 220 + r() * 160, cy = 220 + r() * 160;
    for (let i = 14; i > 0; i--) rings += `<circle cx="${cx + i * 6}" cy="${cy - i * 4}" r="${i * 24}" fill="${i % 2 ? c : d}" opacity="${.18 + (14 - i) * .045}"/>`;
    return wrap(`<rect width="${S}" height="${S}" fill="url(#bg)"/>${rings}<circle cx="${cx}" cy="${cy}" r="30" fill="${e}"/>`,
      `<radialGradient id="bg" cx=".3" cy=".2" r="1"><stop offset="0" stop-color="${b}"/><stop offset="1" stop-color="${a}"/></radialGradient>`);
  },
  silk(p, r) {
    const [a, b, c, d, e] = p;
    let ribbons = '';
    for (let i = 0; i < 26; i++) {
      const y = -60 + i * 28, w = 40 + r() * 80;
      ribbons += `<path d="M-50 ${y} C 150 ${y - w} 350 ${y + w * 1.6} 650 ${y + 40}" fill="none" stroke="${[c, d, e][i % 3]}" stroke-width="${3 + (i % 4) * 3}" stroke-opacity="${.35 + r() * .5}"/>`;
    }
    return wrap(`<rect width="${S}" height="${S}" fill="url(#bg)"/><g filter="url(#b)">${ribbons}</g><g>${ribbons.replace(/stroke-width="\d+"/g, 'stroke-width="1"')}</g>`,
      `<linearGradient id="bg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>${blur('b', 9)}`);
  },
  mosaic(p, r) {
    const [a, b, c, d, e] = p, cols = [b, c, d, e, a];
    let tiles = '';
    const n = 6, s = S / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = i * s, y = j * s, col = cols[Math.floor(r() * 5)], k = Math.floor(r() * 4);
      tiles += `<rect x="${x}" y="${y}" width="${s}" height="${s}" fill="${cols[(i + j) % 5]}"/>`;
      if (k === 0) tiles += `<circle cx="${x + s / 2}" cy="${y + s / 2}" r="${s / 2.3}" fill="${col}"/>`;
      if (k === 1) tiles += `<path d="M${x} ${y}L${x + s} ${y}L${x} ${y + s}Z" fill="${col}"/>`;
      if (k === 2) tiles += `<path d="M${x} ${y + s}A${s} ${s} 0 0 1 ${x + s} ${y}L${x + s} ${y + s}Z" fill="${col}"/>`;
    }
    return wrap(tiles, '');
  },
  aurora(p, r) {
    const [a, b, c, d, e] = p;
    let curtains = '';
    for (let i = 0; i < 5; i++) {
      const x = r() * S, w = 90 + r() * 160;
      curtains += `<ellipse cx="${x}" cy="${180 + r() * 120}" rx="${w}" ry="${200 + r() * 120}" fill="${[c, d, e, c, d][i]}" opacity=".7" transform="rotate(${-25 + r() * 50} ${x} 300)"/>`;
    }
    let stars = '';
    for (let i = 0; i < 70; i++) stars += `<circle cx="${(r() * S).toFixed(0)}" cy="${(r() * 360).toFixed(0)}" r="${(r() * 1.6 + .3).toFixed(1)}" fill="#fff" opacity="${(.3 + r() * .7).toFixed(2)}"/>`;
    return wrap(`<rect width="${S}" height="${S}" fill="url(#bg)"/>${stars}<g filter="url(#b)">${curtains}</g>
      <path d="M0 520 L90 450 L160 490 L250 400 L340 470 L420 420 L520 480 L600 440 L600 600 L0 600Z" fill="${a}"/>`,
      `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>${blur('b', 45)}`);
  },
};

// [file, style, seed, palette, top text, bottom text, text colour, align]
const covers = [
  // Playlists (no type, so the grid reads as art)
  ['pl-deep-focus', 'rings', 41, ['#0d1b2a', '#1b3a5c', '#5fa8d3', '#2a6f97', '#cae9ff']],
  ['pl-sunday-slow-burn', 'silk', 42, ['#3a1212', '#a33b20', '#ffb347', '#e86a33', '#ffe3b3']],
  ['pl-late-night-drive', 'sun', 43, ['#050816', '#141b45', '#ff3cac', '#784ba0', '#2b86c5']],
  ['pl-studio-warmup', 'bauhaus', 44, ['#efe6d8', '#1d3557', '#e63946', '#457b9d', '#f4a261']],
  ['pl-rainy-window', 'aurora', 7, ['#0e1a24', '#2b4655', '#88b7c9', '#4d7ea8', '#d9f0ff']],
  ['pl-morning-pages', 'waves', 46, ['#fff4e6', '#ffb4a2', '#e5989b', '#b5838d', '#ffcb69']],
  ['pl-heavy-rotation', 'orbs', 47, ['#2d0b4e', '#ff6a3d', '#ff2e88', '#ffd23f', '#7b2cbf']],
  ['pl-coffeehouse', 'mosaic', 48, ['#6f4e37', '#c8a27a', '#f3e9dc', '#a0522d', '#2f2a26']],
  ['pl-weekend-kitchen', 'mosaic', 49, ['#ffbe0b', '#fb5607', '#ff006e', '#8338ec', '#3a86ff']],
  ['pl-running-neon', 'silk', 50, ['#050505', '#101935', '#39ff14', '#00e5ff', '#ff00e5']],
  ['pl-golden-hour', 'orbs', 51, ['#ff9a3c', '#a1264f', '#ffd56b', '#ff6b6b', '#fff1c1']],
  ['pl-fresh-finds', 'waves', 52, ['#06231f', '#0b6e4f', '#08a045', '#6bbf59', '#ddb771']],
];
for (const [file, style, seed, palette, top, bottom, color, align] of covers) {
  let svg = styles[style](palette, rng(seed));
  if (top || bottom) svg = svg.replace('</svg>', label(top, bottom, color, align) + '</svg>');
  writeFileSync(join(out, file + '.svg'), svg);
}

console.log('wrote', covers.length, 'files to', out);
