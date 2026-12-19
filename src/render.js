// Snapshot do board em PNG (SVG → resvg), pra o Claude enxergar o que existe no canvas.
import { Resvg } from '@resvg/resvg-js';
import { bbox, footprint, CAPTION_H } from './board.js';
import { renderers } from './registry.js';

const FONT = "Inter, 'Noto Sans', 'DejaVu Sans', 'Liberation Sans', Helvetica, Arial, sans-serif";
const INK = '#2b2a33';
const CLAUDE = '#5b5bd6';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function wrap(text, width, fs) {
  const cpl = Math.max(4, Math.floor(width / (fs * 0.55)));
  const lines = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (!word) continue;
      if (!line) line = word;
      else if ((line + ' ' + word).length <= cpl) line += ' ' + word;
      else { lines.push(line); line = word; }
      while (line.length > cpl) { lines.push(line.slice(0, cpl)); line = line.slice(cpl); }
    }
    lines.push(line);
  }
  return lines;
}

function textBlock(lines, x, y, fs, color = INK, weight = 400) {
  const lh = fs * 1.45;
  return lines.map((l, i) => `<text x="${x}" y="${y + fs + i * lh}" font-size="${fs}" font-weight="${weight}" fill="${color}" font-family="${FONT}">${esc(l)}</text>`).join('');
}

export function edgePoint(r, tx, ty) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const sx = dx ? r.w / 2 / Math.abs(dx) : Infinity;
  const sy = dy ? r.h / 2 / Math.abs(dy) : Infinity;
  const t = Math.min(sx, sy, 1);
  return [cx + dx * t, cy + dy * t];
}

function aiBadge(it, x, y) {
  const label = it.meta?.model ? 'GEMINI' : it.author === 'claude' ? 'CLAUDE' : null;
  if (!label) return '';
  const fill = label === 'GEMINI' ? 'url(#gem)' : CLAUDE;
  const w = 22 + label.length * 8.2;
  return `<rect x="${x}" y="${y}" width="${w}" height="17" rx="8.5" fill="${fill}"/><text x="${x + 8}" y="${y + 12.5}" font-size="10" font-weight="700" letter-spacing="0.7" fill="#fff" font-family="${FONT}">✦ ${label}</text>`;
}

function renderItem(board, it, labels, k) {
  const by = it.author === 'claude';
  const ai = Boolean(it.meta?.model) || by;
  const out = [];
  if (renderers[it.type]) {
    out.push(renderers[it.type](it, { board, esc, wrap, textBlock, aiBadge, FONT, INK, CLAUDE }));
  } else if (it.type === 'frame') {
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="14" fill="#ffffff" fill-opacity="0.45" stroke="#c8c5bd" stroke-width="1.5"/>`);
    out.push(textBlock([it.text || 'Frame'], it.x + 4, it.y - 26, 15, '#6b6860', 600));
  } else if (it.type === 'image') {
    let href = null;
    try {
      const { buf, mime } = board.readAsset(it.src);
      href = `data:${mime};base64,${buf.toString('base64')}`;
    } catch { /* asset ausente */ }
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="6" fill="#e9e6df"/>`);
    if (href) out.push(`<image x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" href="${href}" preserveAspectRatio="xMidYMid slice"/>`);
    if (ai) out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="6" fill="none" stroke="${it.meta?.model ? '#9b72cb' : CLAUDE}" stroke-width="2.5"/>`, aiBadge(it, it.x + 8, it.y + 8));
    const cap = [it.caption, it.meta?.license && !String(it.caption || '').includes(it.meta.license) ? `(${it.meta.license})` : ''].filter(Boolean).join(' ');
    if (cap) {
      const lines = wrap(cap, it.w, 12).slice(0, 2);
      out.push(textBlock(lines, it.x, it.y + it.h + 4, 12, '#4a4852'));
    }
  } else if (it.type === 'text') {
    out.push(textBlock(wrap(it.text, it.w, 26), it.x, it.y, 26, INK, 600));
    out.push(aiBadge(it, it.x + 2, it.y - 20));
  } else {
    const isPrompt = it.type === 'prompt';
    const top = isPrompt ? 26 : 0;
    const lines = wrap(it.text, it.w - 28, 14);
    const h = Math.max(it.h, 28 + top + lines.length * 14 * 1.45 + (isPrompt ? 30 : 0));
    const fill = it.color || (isPrompt ? '#fff8ea' : '#ffffff');
    const stroke = isPrompt ? '#ecd3a0' : by ? '#c9cbf2' : '#dad7cf';
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`);
    if (by) out.push(`<path d="M${it.x + 2} ${it.y + 8} V${it.y + h - 8}" stroke="${CLAUDE}" stroke-width="4" stroke-linecap="round"/>`);
    if (isPrompt) out.push(textBlock(['PROMPT'], it.x + 14, it.y + 10, 10, '#a77a1f', 700));
    out.push(textBlock(lines, it.x + 14, it.y + 14 + top, 14));
    out.push(aiBadge(it, it.x + 10, it.y - 9));
  }
  if (labels) {
    const fs = Math.max(11, 12 / k);
    const lw = fs * 0.62 * (it.id.length + 1) + 8;
    const ly = it.type === 'frame' ? it.y + 6 : it.y - fs - 8;
    const lx = it.type === 'frame' ? it.x + 6 : it.x + it.w - lw;
    out.push(`<rect x="${lx}" y="${ly}" width="${lw}" height="${fs + 6}" rx="4" fill="#111" fill-opacity="0.78"/>`);
    out.push(`<text x="${lx + 4}" y="${ly + fs + 1}" font-size="${fs}" fill="#fff" font-family="'DejaVu Sans Mono', 'Liberation Mono', monospace">#${esc(it.id)}</text>`);
  }
  return out.join('');
}

function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

// opts: { ids?: string[], frame?: string, view?: boolean, maxPx?: number, labels?: boolean }
export function snapshot(board, opts = {}) {
  const all = board.items();
  const { items } = board.state;
  let region;
  if (opts.frame && items[opts.frame]) {
    const f = items[opts.frame];
    region = { x: f.x, y: f.y - 36, w: f.w, h: f.h + 36 };
  } else if (opts.ids?.length) {
    region = bbox(opts.ids.map((id) => items[id]).filter(Boolean));
  } else if (opts.view && board.presence.viewport) {
    region = { ...board.presence.viewport };
  } else {
    region = bbox(all);
  }
  if (!region) region = { x: 0, y: 0, w: 800, h: 500 };
  const pad = 40;
  region = { x: region.x - pad, y: region.y - pad - 20, w: region.w + pad * 2, h: region.h + pad * 2 + 20 };

  const maxPx = Math.min(Math.max(Number(opts.maxPx) || 1600, 256), 4096);
  const k = Math.min(2, maxPx / Math.max(region.w, region.h));
  const W = Math.max(1, Math.round(region.w * k));
  const H = Math.max(1, Math.round(region.h * k));

  const visible = all.filter((it) => intersects(footprint(it), region));
  const vis = new Set(visible.map((i) => i.id));
  visible.sort((a, b) => (a.type === 'frame' ? -1e9 : a.z || 0) - (b.type === 'frame' ? -1e9 : b.z || 0));

  const edges = Object.values(board.state.edges).filter((e) => vis.has(e.from) || vis.has(e.to)).map((e) => {
    const a = items[e.from], b = items[e.to];
    if (!a || !b) return '';
    const [x1, y1] = edgePoint(a, b.x + b.w / 2, b.y + b.h / 2);
    const [x2, y2] = edgePoint(b, a.x + a.w / 2, a.y + a.h / 2);
    let s = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#4b4fa8" stroke-width="1.6" marker-end="url(#arr)"/>`;
    if (e.label) s += textBlock([e.label], (x1 + x2) / 2 + 6, (y1 + y2) / 2 - 18, 12, '#4b4fa8', 600);
    return s;
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="${region.x} ${region.y} ${region.w} ${region.h}">
<defs><linearGradient id="gem"><stop offset="0" stop-color="#4285f4"/><stop offset=".55" stop-color="#9b72cb"/><stop offset="1" stop-color="#d96570"/></linearGradient><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#4b4fa8"/></marker></defs>
<rect x="${region.x}" y="${region.y}" width="${region.w}" height="${region.h}" fill="#f5f4f0"/>
${visible.filter((i) => i.type === 'frame').map((it) => renderItem(board, it, opts.labels, k)).join('\n')}
${edges.join('\n')}
${visible.filter((i) => i.type !== 'frame').map((it) => renderItem(board, it, opts.labels, k)).join('\n')}
</svg>`;
  return { png: toPng(svg), width: W, height: H, region, count: visible.length };
}

function toPng(svg) {
  const r = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'Liberation Sans', sansSerifFamily: 'Liberation Sans' }, imageRendering: 0 });
  return r.render().asPng();
}

// Folha de contato numerada com miniaturas (resultado de busca de referências).
export function contactSheet(thumbs, { cols = 4, cell = 240 } = {}) {
  const rows = Math.ceil(thumbs.length / cols) || 1;
  const W = cols * cell, H = rows * (cell + 24);
  const cells = thumbs.map((t, i) => {
    const x = (i % cols) * cell, y = Math.floor(i / cols) * (cell + 24);
    const img = t ? `<image x="${x + 6}" y="${y + 6}" width="${cell - 12}" height="${cell - 12}" href="data:${t.mime};base64,${t.buf.toString('base64')}" preserveAspectRatio="xMidYMid meet"/>` : `<rect x="${x + 6}" y="${y + 6}" width="${cell - 12}" height="${cell - 12}" fill="#ddd"/>`;
    return `${img}<rect x="${x + 6}" y="${y + 6}" width="34" height="22" fill="#111" fill-opacity=".8"/><text x="${x + 12}" y="${y + 22}" font-size="14" fill="#fff" font-family="${FONT}">${i}</text>`;
  });
  return toPng(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#f5f4f0"/>${cells.join('')}</svg>`);
}

export { CAPTION_H };
