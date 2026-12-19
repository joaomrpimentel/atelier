// Gera public/cork.png: textura de cortiça aglomerada, procedural e sem emenda.
// Grânulos irregulares (polígonos com raio variável) em tons de cortiça + grão fino.
// Uso: node scripts/cork.js [--preview arquivo.png]
import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const S = 512;
let seed = 1337;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);

const BASE = '#c7a27a';
// [cor, peso]
const TONES = [['#b8916a', 26], ['#d4b38c', 24], ['#c39b72', 22], ['#a98159', 12], ['#dcbf9a', 9], ['#9c7752', 4], ['#e8d2b2', 2]];
const total = TONES.reduce((n, [, w]) => n + w, 0);
const tone = () => { let r = rnd() * total; for (const [c, w] of TONES) if ((r -= w) < 0) return c; return TONES[0][0]; };

function granule(cx, cy, r) {
  const n = 5 + Math.floor(rnd() * 4);
  const rot = rnd() * Math.PI * 2;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    const rr = r * (0.55 + rnd() * 0.6);
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr * (0.7 + rnd() * 0.4)]);
  }
  return pts;
}

const shapes = [];
const COUNT = 11000;
for (let i = 0; i < COUNT; i++) {
  const r = 1.1 + rnd() ** 2.4 * 5.2; // muitos pequenos, poucos grandes
  const x = rnd() * S, y = rnd() * S;
  const pts = granule(x, y, r);
  const fill = tone();
  const op = (0.45 + rnd() * 0.45).toFixed(2);
  // Cópias deslocadas nas bordas: tile sem costura.
  for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
    if (x + dx < -10 || x + dx > S + 10 || y + dy < -10 || y + dy > S + 10) continue;
    shapes.push(`<polygon points="${pts.map(([px, py]) => `${(px + dx).toFixed(1)},${(py + dy).toFixed(1)}`).join(' ')}" fill="${fill}" fill-opacity="${op}"/>`);
  }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}">
  <filter id="grain" x="0" y="0" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="7" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 0.25  0 0 0 0 0.16  0 0 0 0 0.08  2.4 0 0 0 -1.25"/>
  </filter>
  <filter id="shade" x="0" y="0" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency="0.012" numOctaves="2" seed="3" stitchTiles="stitch"/>
    <feColorMatrix type="matrix" values="0 0 0 0 0.45  0 0 0 0 0.30  0 0 0 0 0.17  1.2 0 0 0 -0.5"/>
  </filter>
  <rect width="100%" height="100%" fill="${BASE}"/>
  ${shapes.join('')}
  <rect width="100%" height="100%" filter="url(#shade)" opacity="0.18"/>
  <rect width="100%" height="100%" filter="url(#grain)" opacity="0.35"/>
</svg>`;

const png = new Resvg(svg).render().asPng();
fs.writeFileSync(new URL('../public/cork.png', import.meta.url), png);

const i = process.argv.indexOf('--preview');
if (i > 0) {
  const b64 = png.toString('base64');
  const tiles = [0, 1].flatMap((x) => [0, 1].map((y) => `<image x="${x * S}" y="${y * S}" width="${S}" height="${S}" href="data:image/png;base64,${b64}"/>`)).join('');
  const prev = `<svg xmlns="http://www.w3.org/2000/svg" width="${S * 2}" height="${S * 2}">${tiles}
    <rect x="200" y="300" width="300" height="110" rx="3" fill="#fffdf8"/>
    <text x="222" y="350" font-size="18" font-family="Liberation Sans" fill="#2b2a33">Nota de papel na cortiça</text></svg>`;
  fs.writeFileSync(process.argv[i + 1], new Resvg(prev).render().asPng());
}
console.log(`cork.png ${png.length} bytes`);
