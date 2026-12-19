// Briefing: a camada de tradução entre a pessoa e a IA.
// - `choice`: pergunta visual ("Qual traço?") com opções marcadas ✓ / ✕ pela pessoa.
// - `bible`: seções da bíblia do projeto (paleta, regras, referências, glossário, estilo).
// - Ferramentas MCP pra perguntar por escolhas, ler o gosto da pessoa, manter a bíblia,
//   registrar a tradução "você disse → pra IA" e gerar imagens já guiadas pela bíblia.
import fs from 'node:fs';
import path from 'node:path';
import { registerItemType, registerRenderer, registerRoute, registerTool } from '../registry.js';
import { HttpError } from '../board.js';
import { EXT_MIME } from '../images.js';
import { fetchImage, geminiConfig, geminiGenerate } from '../services.js';

// ---------- modelo ----------
export const SECTIONS = ['estilo', 'paleta', 'regras', 'referências', 'glossário'];
const SECTION_ALIAS = { referencias: 'referências', glossario: 'glossário', palette: 'paleta', rules: 'regras', style: 'estilo', references: 'referências', glossary: 'glossário' };
export const normSection = (s) => {
  const k = String(s || '').trim().toLowerCase();
  return SECTIONS.includes(k) ? k : SECTION_ALIAS[k] || null;
};
const SECTION_TITLE = { estilo: 'Estilo', paleta: 'Paleta', regras: 'Regras', 'referências': 'Referências', 'glossário': 'Glossário' };

// Layout compartilhado (estimativa do servidor ≈ CSS do front).
const PAD = 18, GAPT = 10, MIN_TILE = 132;
export function choiceLayout(it) {
  const opts = it.data?.options || [];
  const hasImg = opts.some((o) => o.src);
  const inner = it.w - PAD * 2;
  const cols = hasImg ? Math.max(1, Math.min(opts.length || 1, Math.floor((inner + GAPT) / (MIN_TILE + GAPT)))) : 0;
  const tile = hasImg ? (inner - GAPT * (cols - 1)) / cols : 0;
  return { opts, hasImg, inner, cols, tile };
}

function wrapCount(text, width, fs) {
  const cpl = Math.max(4, Math.floor(width / (fs * 0.5)));
  return String(text || '').split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / cpl)), 0);
}

function choiceHeight(it) {
  const { opts, hasImg, inner, cols, tile } = choiceLayout(it);
  let h = PAD + 16 + wrapCount(it.data?.question, inner, 26) * 30 + 26;
  if (hasImg) {
    const rows = Math.ceil(opts.length / cols);
    h += rows * (tile + 40) + (rows - 1) * GAPT;
  } else {
    // chips em linhas
    let x = 0, rows = opts.length ? 1 : 0;
    for (const o of opts) {
      const cw = 44 + String(o.label || '').length * 7.9;
      if (x && x + cw > inner) { rows++; x = 0; }
      x += cw + 8;
    }
    h += rows * 40 + (opts.length ? 0 : 40);
  }
  return Math.round(h + 44);
}

function bibleHeight(it) {
  const d = it.data || {};
  const s = normSection(d.section) || 'estilo';
  let h = 96;
  if (s === 'paleta') h += Math.ceil((d.colors?.length || 1) / 2) * 62;
  else if (s === 'regras') h += Math.max(d.do?.length || 1, d.dont?.length || 1) * 40 + 30;
  else if (s === 'referências') h += Math.ceil((d.refs?.length || 1) / 3) * 118;
  else h += wrapCount(d.text, it.w - 80, 15) * 23 + 10;
  return Math.round(h);
}

registerItemType('choice', { w: 520, h: (it) => choiceHeight(it) });
registerItemType('bible', { w: 400, h: (it) => bibleHeight(it) });

// ---------- bíblia compilada ----------
const bySection = (items) => {
  const out = {};
  for (const it of items.filter((i) => i.type === 'bible').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    const s = normSection(it.data?.section);
    if (s && !out[s]) out[s] = it;
  }
  return out;
};

const lines = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => String(x).trim()).filter(Boolean);

export function compileBible(board) {
  const items = board.items();
  const secs = bySection(items);
  const d = (s) => secs[s]?.data || {};
  const style = String(d('estilo').text || '').trim();
  const colors = (d('paleta').colors || []).filter((c) => c?.hex);
  const dos = lines(d('regras').do), donts = lines(d('regras').dont);
  const gloss = String(d('glossário').text || '').trim();

  // Gosto revelado nas escolhas.
  const choices = items.filter((i) => i.type === 'choice').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const prefs = [];
  const refs = [];
  const seen = new Set();
  const addRef = (r) => { if (r.src && !seen.has(r.src)) { seen.add(r.src); refs.push(r); } };
  for (const r of d('referências').refs || []) addRef({ src: r.src, label: r.label || '', license: r.license || '', source: r.source || '', from: secs['referências'].id });
  for (const c of choices) {
    const picks = c.data?.picks || {};
    const opts = c.data?.options || [];
    const yes = opts.filter((o) => picks[o.id] === 'yes'), no = opts.filter((o) => picks[o.id] === 'no');
    if (!yes.length && !no.length) continue;
    prefs.push({ question: c.data?.question || '', yes: yes.map((o) => o.label), no: no.map((o) => o.label) });
    for (const o of yes) addRef({ src: o.src, label: o.label, license: o.license || '', source: o.source || '', from: c.id });
  }

  const pt = [];
  if (style) pt.push(`ESTILO\n${style}`);
  if (colors.length) pt.push(`PALETA\n${colors.map((c) => `- ${c.name ? `${c.name} ` : ''}${c.hex}`).join('\n')}`);
  if (dos.length) pt.push(`FAZER\n${dos.map((x) => `- ${x}`).join('\n')}`);
  if (donts.length) pt.push(`EVITAR\n${donts.map((x) => `- ${x}`).join('\n')}`);
  if (gloss) pt.push(`GLOSSÁRIO\n${gloss}`);
  if (prefs.length) pt.push(`ESCOLHAS DA PESSOA\n${prefs.map((p) => `- ${p.question}${p.yes.length ? ` → sim: ${p.yes.join(', ')}` : ''}${p.no.length ? ` · não: ${p.no.join(', ')}` : ''}`).join('\n')}`);
  if (refs.length) pt.push(`REFERÊNCIAS APROVADAS (${refs.length})\n${refs.map((r) => `- ${r.src}${r.label ? ` · ${r.label}` : ''}${r.license ? ` (${r.license})` : ''}`).join('\n')}`);

  // Bloco compacto pra anexar a prompts de geração.
  const sfx = [];
  if (style) sfx.push(`Style: ${style.replace(/\s*\n\s*/g, ' ')}`);
  if (colors.length) sfx.push(`Palette: ${colors.map((c) => `${c.name ? `${c.name} ` : ''}${c.hex}`).join(', ')}`);
  if (dos.length) sfx.push(`Do: ${dos.join('; ')}`);
  if (donts.length) sfx.push(`Avoid: ${donts.join('; ')}`);
  if (gloss) sfx.push(`Glossary: ${lines(gloss).join('; ')}`);
  const liked = prefs.flatMap((p) => p.yes), disliked = prefs.flatMap((p) => p.no);
  if (liked.length) sfx.push(`The person liked: ${liked.join(', ')}`);
  if (disliked.length) sfx.push(`The person rejected: ${disliked.join(', ')}`);

  return {
    text: pt.length ? pt.join('\n\n') : '(bíblia vazia: nenhuma seção nem escolha marcada ainda)',
    prompt_suffix: sfx.join('\n'),
    refs,
    sections: Object.fromEntries(Object.entries(secs).map(([k, v]) => [k, v.id])),
    preferences: prefs,
  };
}

// ---------- rotas ----------
// POST /api/<board>/briefing/asset {url}         → baixa imagem pros assets do board
// GET  /api/<board>/briefing/bible               → bíblia compilada
// POST /api/<board>/briefing/generate {prompt, refs, refSrcs, aspect, near, caption, origin}
registerRoute(async (ctx) => {
  const { parts, method, sub, send, readJson } = ctx;
  if (parts[0] !== 'api' || sub !== 'briefing') return false;
  const board = ctx.board();
  const act = parts[3];
  if (method === 'GET' && act === 'bible') { send(ctx.res, 200, compileBible(board)); return true; }
  if (method !== 'POST') throw new HttpError(405, 'método não suportado');
  const body = await readJson(ctx.req);
  if (act === 'asset') {
    const img = await fetchImage(body.url);
    send(ctx.res, 200, board.saveAsset(img.buf, img.mime));
    return true;
  }
  if (act === 'generate') {
    const { prompt, caption, refs = [], refSrcs = [], aspect, near, side, origin = 'user', said } = body;
    if (!prompt) throw new HttpError(400, 'prompt vazio');
    const { items } = board.state;
    const refItems = refs.map((id) => items[id]).filter((it) => it?.type === 'image');
    const srcs = [...new Set([...refItems.map((it) => it.src), ...refSrcs])];
    const imgs = srcs.map((s) => { try { return board.readAsset(s); } catch { return null; } }).filter(Boolean);
    const out = await geminiGenerate({ prompt, refs: imgs, aspect });
    const asset = board.saveAsset(out.buf, out.mime);
    const parents = refs.filter((id) => items[id]);
    const cap = caption || said || prompt;
    const [item] = board.addItems([{
      type: 'image', ...asset, w: 320, near: near || parents[0], side: side || 'below',
      caption: cap.length > 70 ? `${cap.slice(0, 67)}…` : cap,
      meta: { prompt, model: out.model, guided: 'bíblia', ...(said ? { said } : {}) },
      parents,
    }], { origin });
    send(ctx.res, 200, { item, text: out.text, refsUsed: srcs.length });
    return true;
  }
  throw new HttpError(404, 'rota não encontrada');
});

// ---------- snapshot (SVG) ----------
// resvg desiste de listas longas de fontes: mantenha curta.
const SERIF = "'Liberation Serif', serif";
const PAPER = '#fffdf8';
const YES = '#2f7d55', NO = '#b0412e';

function imgHref(board, src) {
  try {
    const { buf, mime } = board.readAsset(src);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

const checkPath = (cx, cy, r) => `M${cx - r * 0.45} ${cy + r * 0.02} L${cx - r * 0.1} ${cy + r * 0.36} L${cx + r * 0.48} ${cy - r * 0.34}`;
const crossPath = (cx, cy, r) => `M${cx - r * 0.36} ${cy - r * 0.36} L${cx + r * 0.36} ${cy + r * 0.36} M${cx + r * 0.36} ${cy - r * 0.36} L${cx - r * 0.36} ${cy + r * 0.36}`;
function mark(kind, cx, cy, r) {
  if (!kind) return '';
  const fill = kind === 'yes' ? YES : NO;
  const d = kind === 'yes' ? checkPath(cx, cy, r) : crossPath(cx, cy, r);
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#fff" stroke-width="2"/><path d="${d}" stroke="#fff" stroke-width="${r * 0.26}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;
}

registerRenderer('choice', (it, { board, esc, wrap, textBlock, aiBadge, FONT, INK }) => {
  const { opts, hasImg, inner, cols, tile } = choiceLayout(it);
  const picks = it.data?.picks || {};
  const out = [];
  const x0 = it.x + PAD;
  let y = it.y + PAD;
  const body = [];
  body.push(`<text x="${x0}" y="${y + 10}" font-size="10" font-weight="700" letter-spacing="1.6" fill="#9a8f80" font-family="${FONT}">PERGUNTA${it.data?.multi === false ? ' · ESCOLHA UMA' : ''}</text>`);
  y += 18;
  const q = wrap(it.data?.question || 'Pergunta', inner, 26 * 0.86);
  q.forEach((l, i) => body.push(`<text x="${x0}" y="${y + 26 + i * 30}" font-size="27" fill="${INK}" font-family="${SERIF}">${esc(l)}</text>`));
  y += q.length * 30 + 22;
  if (hasImg) {
    opts.forEach((o, i) => {
      const c = i % cols, r = Math.floor(i / cols);
      const tx = x0 + c * (tile + GAPT), ty = y + r * (tile + 40 + GAPT);
      const p = picks[o.id];
      const href = o.src && imgHref(board, o.src);
      const clip = `cc-${it.id}-${i}`;
      body.push(`<clipPath id="${clip}"><rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="4"/></clipPath>`);
      body.push(`<rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="4" fill="#ece6dc"/>`);
      if (href) body.push(`<image x="${tx}" y="${ty}" width="${tile}" height="${tile}" href="${href}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})"${p === 'no' ? ' opacity="0.35"' : ''}/>`);
      if (p === 'no') body.push(`<rect x="${tx}" y="${ty}" width="${tile}" height="${tile}" rx="4" fill="${PAPER}" fill-opacity="0.35"/>`);
      if (p) body.push(`<rect x="${tx - 1.5}" y="${ty - 1.5}" width="${tile + 3}" height="${tile + 3}" rx="5" fill="none" stroke="${p === 'yes' ? YES : NO}" stroke-width="3"/>`);
      body.push(mark(p, tx + tile - 16, ty + 16, 13));
      const lab = wrap(o.label || '', tile, 12.5).slice(0, 2);
      body.push(textBlock(lab, tx, ty + tile + 3, 12.5, p === 'no' ? '#a89c8c' : INK, p === 'yes' ? 600 : 400));
    });
  } else {
    let cx = x0, cy = y;
    for (const o of opts) {
      const p = picks[o.id];
      const cw = (p ? 44 : 30) + String(o.label || '').length * 7.9;
      if (cx > x0 && cx + cw > x0 + inner) { cx = x0; cy += 40; }
      const fill = p === 'yes' ? YES : p === 'no' ? '#f3ece4' : PAPER;
      const stroke = p === 'yes' ? YES : p === 'no' ? '#d9b7ab' : '#d8cfc2';
      body.push(`<rect x="${cx}" y="${cy}" width="${cw}" height="32" rx="16" fill="${fill}" stroke="${stroke}" stroke-width="1.3"/>`);
      // símbolo desenhado (glifos ✓/✕ trocam a fonte no resvg)
      const tx = cx + (p ? 30 : 14);
      if (p) body.push(`<path d="${p === 'yes' ? checkPath(cx + 17, cy + 16, 10) : crossPath(cx + 17, cy + 16, 10)}" stroke="${p === 'yes' ? '#fff' : NO}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`);
      body.push(`<text x="${tx}" y="${cy + 21}" font-size="13.5" fill="${p === 'yes' ? '#fff' : p === 'no' ? NO : INK}" font-family="${FONT}">${esc(o.label || '')}</text>`);
      if (p === 'no') body.push(`<path d="M${tx} ${cy + 16.5} h${String(o.label || '').length * 7.2}" stroke="${NO}" stroke-opacity=".6" stroke-width="1.2"/>`);
      cx += cw + 8;
    }
  }
  const h = Math.max(it.h, choiceHeight(it));
  const n = { yes: 0, no: 0 };
  for (const o of opts) if (picks[o.id]) n[picks[o.id]]++;
  const foot = n.yes + n.no ? `${n.yes} sim · ${n.no} não` : 'sem resposta ainda';
  out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${h}" rx="3" fill="${PAPER}" stroke="#ddd3c4" stroke-width="1.2"/>`);
  if (it.author === 'claude') out.push(`<path d="M${it.x + 1.5} ${it.y + 6} V${it.y + h - 6}" stroke="#5b5bd6" stroke-width="3" stroke-linecap="round"/>`);
  out.push(...body);
  out.push(`<text x="${x0}" y="${it.y + h - 14}" font-size="11" font-style="italic" fill="#9a8f80" font-family="${SERIF}">${esc(foot)}</text>`);
  out.push(aiBadge(it, it.x + 12, it.y - 9));
  return out.join('');
});

registerRenderer('bible', (it, { board, esc, wrap, textBlock, aiBadge, FONT, INK }) => {
  const d = it.data || {};
  const s = normSection(d.section) || 'estilo';
  const h = Math.max(it.h, bibleHeight(it));
  const x0 = it.x + 44, inner = it.w - 62;
  const out = [];
  out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${h}" rx="3" fill="#fbf7ee" stroke="#d9cdb8" stroke-width="1.2"/>`);
  // lombada costurada + margem
  out.push(`<rect x="${it.x}" y="${it.y}" width="22" height="${h}" rx="3" fill="#6b2d2a"/>`);
  for (let yy = it.y + 14; yy < it.y + h - 8; yy += 18) out.push(`<path d="M${it.x + 11} ${yy} v8" stroke="#e9dfc9" stroke-width="1.4" stroke-linecap="round"/>`);
  out.push(`<path d="M${it.x + 34} ${it.y} V${it.y + h}" stroke="#e2a69a" stroke-width="1"/>`);
  out.push(`<text x="${x0}" y="${it.y + 24}" font-size="10" font-weight="700" letter-spacing="1.6" fill="#9a8f80" font-family="${FONT}">BÍBLIA DO PROJETO</text>`);
  out.push(`<text x="${x0}" y="${it.y + 58}" font-size="30" font-style="italic" fill="${INK}" font-family="${SERIF}">${esc(SECTION_TITLE[s])}</text>`);
  let y = it.y + 80;
  if (s === 'paleta') {
    const colW = inner / 2;
    (d.colors || []).forEach((c, i) => {
      const cx = x0 + (i % 2) * colW, cy = y + Math.floor(i / 2) * 62;
      out.push(`<rect x="${cx}" y="${cy}" width="46" height="46" rx="3" fill="${esc(c.hex)}" stroke="rgba(0,0,0,.12)"/>`);
      out.push(`<text x="${cx + 56}" y="${cy + 20}" font-size="16" fill="${INK}" font-family="${SERIF}">${esc(c.name || '')}</text>`);
      out.push(`<text x="${cx + 56}" y="${cy + 38}" font-size="11" fill="#8a7f70" font-family="'DejaVu Sans Mono', monospace">${esc(c.hex)}</text>`);
    });
  } else if (s === 'regras') {
    const colW = inner / 2;
    [['Fazer', d.do, YES, 'yes'], ['Evitar', d.dont, NO, 'no']].forEach(([title, list, color, kind], k) => {
      const cx = x0 + k * colW;
      out.push(`<text x="${cx}" y="${y + 12}" font-size="11" font-weight="700" letter-spacing="1.4" fill="${color}" font-family="${FONT}">${title.toUpperCase()}</text>`);
      let yy = y + 26;
      for (const item of lines(list)) {
        out.push(mark(kind, cx + 7, yy + 9, 7));
        const l = wrap(item, colW - 30, 13).slice(0, 3);
        out.push(textBlock(l, cx + 20, yy - 1, 13, INK));
        yy += Math.max(1, l.length) * 19 + 8;
      }
    });
  } else if (s === 'referências') {
    const tw = (inner - 16) / 3;
    (d.refs || []).forEach((r, i) => {
      const cx = x0 + (i % 3) * (tw + 8), cy = y + Math.floor(i / 3) * 118;
      const href = r.src && imgHref(board, r.src);
      out.push(`<rect x="${cx}" y="${cy}" width="${tw}" height="${tw}" fill="#fff" stroke="#e5dccd"/>`);
      if (href) out.push(`<image x="${cx + 4}" y="${cy + 4}" width="${tw - 8}" height="${tw - 8}" href="${href}" preserveAspectRatio="xMidYMid slice"/>`);
      if (r.label) out.push(textBlock(wrap(r.label, tw, 11).slice(0, 1), cx, cy + tw + 1, 11, '#6b6058'));
    });
  } else {
    const l = wrap(d.text || '', inner, 15 * 0.9);
    l.forEach((ln, i) => out.push(`<text x="${x0}" y="${y + 18 + i * 23}" font-size="16" fill="${INK}" font-family="${SERIF}">${esc(ln)}</text>`));
  }
  out.push(aiBadge(it, it.x + 30, it.y - 9));
  return out.join('');
});

// ---------- MCP ----------
const BOARD = { type: 'string', description: 'Nome do board (padrão: main).' };

async function resolveImage(ctx, bn, o) {
  if (o.image_url) {
    const a = await ctx.api(`/${bn}/briefing/asset`, { method: 'POST', body: { url: o.image_url } });
    return { src: a.src, source: o.source || o.image_url };
  }
  if (o.image_path) {
    const abs = path.resolve(o.image_path);
    if (!fs.existsSync(abs)) throw new Error(`arquivo não encontrado: ${o.image_path}`);
    const ext = path.extname(abs).slice(1).toLowerCase();
    const a = await ctx.api(`/${bn}/assets`, { method: 'POST', raw: fs.readFileSync(abs), type: EXT_MIME[ext] });
    return { src: a.src };
  }
  if (o.item_id) {
    const s = await ctx.api(`/${bn}/summary?ids=${encodeURIComponent(o.item_id)}`);
    const it = s.items[0];
    if (!it?.src) throw new Error(`item ${o.item_id} não é uma imagem do board`);
    return { src: it.src, license: it.meta?.license, source: it.meta?.source, label: it.caption };
  }
  return {};
}

const snap = async (ctx, bn, id) => ctx.api(`/${bn}/snapshot?ids=${id}&labels=0&max=1100`).then((r) => ctx.image(r.buf)).catch(() => null);

registerTool({
  name: 'briefing_ask',
  description: 'Faz uma pergunta VISUAL de múltipla escolha no board (card "choice"): a pessoa marca ✓ (quero) ou ✕ (não quero) em cada opção. Use SEMPRE que a pessoa não souber descrever o que quer ("algo mais… sei lá", "não sei o nome desse estilo") ou quando a conversa pedir gosto estético (traço, paleta, luz, enquadramento, época, tom): em vez de perguntas abertas, mostre 3 a 6 opções concretas, de preferência com imagens (refs_search → image_url, com license/source). Depois leia as respostas com briefing_answers. Opções curtas e contrastantes ensinam mais que opções parecidas.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      question: { type: 'string', description: 'Pergunta curta, no idioma da pessoa. Ex: "Qual traço tem mais a cara da história?"' },
      options: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'Nome curto da opção (ex: "Aquarela solta", "Linha clara").' },
            image_url: { type: 'string', description: 'URL de imagem (ex: resultado do refs_search).' },
            image_path: { type: 'string', description: 'Caminho local de imagem.' },
            item_id: { type: 'string', description: 'Id de uma imagem que já está no board.' },
            license: { type: 'string' },
            source: { type: 'string' },
          },
          required: ['label'],
        },
      },
      multi: { type: 'boolean', description: 'Pode marcar mais de um ✓ (padrão true). false = escolha única.' },
      near: { type: 'string', description: 'Id de item: coloca a pergunta ao lado dele.' },
      w: { type: 'number', description: 'Largura do card (padrão: cabe ~3 imagens por linha).' },
    },
    required: ['question', 'options'],
  },
  run: async (a, ctx) => {
    const bn = ctx.b(a);
    const options = [];
    for (const [i, o] of (a.options || []).entries()) {
      const img = await resolveImage(ctx, bn, o);
      const opt = { id: `o${i + 1}`, label: String(o.label || img.label || `Opção ${i + 1}`) };
      if (img.src) opt.src = img.src;
      const lic = o.license || img.license, src = o.source || img.source;
      if (lic) opt.license = String(lic);
      if (src) opt.source = String(src);
      options.push(opt);
    }
    if (!options.length) throw new Error('passe ao menos uma opção');
    const hasImg = options.some((o) => o.src);
    const cols = Math.min(options.length, options.length === 4 ? 4 : 3);
    const w = a.w || (hasImg ? Math.max(380, cols * 150 + (cols - 1) * GAPT + PAD * 2) : 460);
    const data = { question: a.question, options, picks: {}, multi: a.multi !== false };
    const r = await ctx.api(`/${bn}/add`, { method: 'POST', body: { items: [{ type: 'choice', data, w, near: a.near }], origin: 'claude' } });
    const id = r.items[0].id;
    const img = await snap(ctx, bn, id);
    return [...(img ? [img] : []), ctx.text({ id, options: options.map(({ id: oid, label, src }) => ({ id: oid, label, src })), next: 'Peça pra pessoa marcar ✓/✕ no card e depois chame briefing_answers.' })];
  },
});

registerTool({
  name: 'briefing_answers',
  description: 'Lê as respostas das perguntas visuais (cards "choice"): para cada opção, se a pessoa marcou yes (✓), no (✕) ou nada. Use depois de briefing_ask, antes de escrever prompts, pra aprender o gosto da pessoa. Traduza os ✓ em palavras concretas (técnica, luz, paleta, época) e registre o que ficou decidido com bible_update.',
  inputSchema: { type: 'object', properties: { board: BOARD, ids: { type: 'array', items: { type: 'string' }, description: 'Só estes cards (padrão: todos).' } } },
  run: async (a, ctx) => {
    const st = await ctx.api(`/${ctx.b(a)}`);
    let list = Object.values(st.items).filter((i) => i.type === 'choice');
    if (a.ids?.length) list = list.filter((i) => a.ids.includes(i.id));
    list.sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
    if (!list.length) return [ctx.text('Nenhum card de escolha no board. Crie um com briefing_ask.')];
    const out = list.map((c) => {
      const picks = c.data?.picks || {};
      const options = (c.data?.options || []).map((o) => ({ id: o.id, label: o.label, pick: picks[o.id] || null, ...(o.src ? { src: o.src } : {}), ...(o.license ? { license: o.license } : {}) }));
      const yes = options.filter((o) => o.pick === 'yes').map((o) => o.label);
      const no = options.filter((o) => o.pick === 'no').map((o) => o.label);
      return { id: c.id, question: c.data?.question, answered: Boolean(yes.length || no.length), summary: `✓ ${yes.join(', ') || '—'}  ✕ ${no.join(', ') || '—'}`, options };
    });
    return [ctx.text(out)];
  },
});

registerTool({
  name: 'bible_read',
  description: 'Lê a bíblia do projeto compilada: estilo, paleta (hex + nomes), regras Fazer/Evitar, glossário, escolhas da pessoa e referências aprovadas (imagens com ✓ e a seção Referências). Use antes de escrever qualquer prompt de imagem/texto pra manter consistência; `prompt_suffix` é um bloco pronto pra colar no fim do prompt.',
  inputSchema: { type: 'object', properties: { board: BOARD } },
  run: async (a, ctx) => {
    const r = await ctx.api(`/${ctx.b(a)}/briefing/bible`);
    return [ctx.text(r.text), ctx.text({ prompt_suffix: r.prompt_suffix, refs: r.refs.map(({ src, label, license }) => ({ src, label, license })), sections: r.sections })];
  },
});

registerTool({
  name: 'bible_update',
  description: 'Cria ou atualiza uma seção da bíblia do projeto (um card por seção, visível no board como página de caderno). Use quando algo ficar decidido: paleta escolhida, regras ("sempre luz de fim de tarde", "evitar preto puro"), descrição do estilo, glossário de nomes/termos do projeto, referências aprovadas. Os campos passados substituem os anteriores daquela seção.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      section: { type: 'string', enum: SECTIONS },
      colors: { type: 'array', items: { type: 'object', properties: { hex: { type: 'string' }, name: { type: 'string' } }, required: ['hex'] }, description: 'paleta' },
      do: { type: 'array', items: { type: 'string' }, description: 'regras: o que fazer' },
      dont: { type: 'array', items: { type: 'string' }, description: 'regras: o que evitar' },
      text: { type: 'string', description: 'estilo / glossário (glossário: uma entrada por linha, "termo: definição").' },
      refs: { type: 'array', items: { type: 'object', properties: { item_id: { type: 'string' }, image_url: { type: 'string' }, image_path: { type: 'string' }, label: { type: 'string' }, license: { type: 'string' }, source: { type: 'string' } } }, description: 'referências: imagens aprovadas.' },
      near: { type: 'string' },
    },
    required: ['section'],
  },
  run: async (a, ctx) => {
    const bn = ctx.b(a);
    const section = normSection(a.section);
    if (!section) throw new Error(`seção inválida: ${a.section}. Use: ${SECTIONS.join(', ')}`);
    const data = { section };
    if (a.colors) data.colors = a.colors.map((c) => ({ hex: String(c.hex).trim(), ...(c.name ? { name: String(c.name) } : {}) }));
    if (a.do) data.do = a.do.map(String);
    if (a.dont) data.dont = a.dont.map(String);
    if (a.text != null) data.text = String(a.text);
    if (a.refs) {
      data.refs = [];
      for (const r of a.refs) {
        const img = await resolveImage(ctx, bn, r);
        if (!img.src) continue;
        data.refs.push({ src: img.src, label: r.label || img.label || '', ...((r.license || img.license) ? { license: r.license || img.license } : {}), ...((r.source || img.source) ? { source: r.source || img.source } : {}) });
      }
    }
    const st = await ctx.api(`/${bn}`);
    const all = Object.values(st.items);
    const secs = bySection(all);
    let id = secs[section]?.id;
    if (id) {
      await ctx.api(`/${bn}/ops`, { method: 'POST', body: { ops: [{ op: 'patch', kind: 'item', id, value: { data } }], origin: 'claude' } });
    } else {
      const others = Object.values(secs);
      const near = a.near || others.sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0))[0]?.id;
      const r = await ctx.api(`/${bn}/add`, { method: 'POST', body: { items: [{ type: 'bible', data, near, side: near && !a.near ? 'right' : undefined }], origin: 'claude' } });
      id = r.items[0].id;
    }
    const img = await snap(ctx, bn, id);
    return [...(img ? [img] : []), ctx.text({ id, section })];
  },
});

registerTool({
  name: 'prompt_translate',
  description: 'Registra no board a TRADUÇÃO de um pedido: o que a pessoa disse, com as palavras dela (`said`), e o prompt que você escreveu pra IA (`prompt`), já com repertório: técnica, referências de época/artista/movimento, luz, composição, paleta da bíblia. O card mostra "Você disse" acima de "Pra IA", pra pessoa aprender e corrigir. Use sempre que transformar um pedido vago em prompt. refs: ids de imagens do board que entram como referência (ganham seta).',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      said: { type: 'string', description: 'Palavras da pessoa, como ela disse.' },
      prompt: { type: 'string', description: 'O prompt traduzido.' },
      refs: { type: 'array', items: { type: 'string' } },
      near: { type: 'string' },
    },
    required: ['said', 'prompt'],
  },
  run: async (a, ctx) => {
    const bn = ctx.b(a);
    const r = await ctx.api(`/${bn}/add`, { method: 'POST', body: { items: [{ type: 'prompt', text: a.prompt, meta: { said: a.said }, parents: a.refs || [], near: a.near || a.refs?.[0], w: 340 }], origin: 'claude' } });
    return [ctx.text({ id: r.items[0].id, note: 'Card de prompt criado. A pessoa pode gerar pelo botão Gerar, ou você com image_generate_guided.' })];
  },
});

registerTool({
  name: 'image_generate_guided',
  description: 'Gera imagem com o Gemini JÁ GUIADA pela bíblia do projeto: anexa ao prompt o estilo, a paleta, as regras Fazer/Evitar e o gosto marcado nas escolhas, e manda as referências aprovadas (✓) como imagens de referência (até 4) junto com as refs que você passar. Prefira esta a image_generate quando o board tiver bíblia ou escolhas respondidas. Sem GEMINI_API_KEY, cria um card de prompt completo pra pessoa gerar no app do Gemini.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      prompt: { type: 'string' },
      said: { type: 'string', description: 'Opcional: as palavras da pessoa que originaram o prompt (aparece no card/legenda).' },
      refs: { type: 'array', items: { type: 'string' }, description: 'Ids de imagens do board.' },
      aspect: { type: 'string', description: 'Ex: 1:1, 3:4, 4:3, 9:16, 16:9.' },
      max_refs: { type: 'number', description: 'Máximo de referências aprovadas anexadas (padrão 4).' },
      near: { type: 'string' },
    },
    required: ['prompt'],
  },
  run: async (a, ctx) => {
    const bn = ctx.b(a);
    const bible = await ctx.api(`/${bn}/briefing/bible`);
    const full = bible.prompt_suffix ? `${a.prompt}\n\n${bible.prompt_suffix}` : a.prompt;
    const cap = Math.max(0, Math.min(8, a.max_refs ?? 4));
    const refSrcs = bible.refs.slice(0, cap).map((r) => r.src);
    const sent = { prompt: full, refs: a.refs || [], approved_refs: refSrcs };
    const cfg = await ctx.api('/config');
    if (!cfg.gemini?.enabled) {
      const r = await ctx.api(`/${bn}/add`, { method: 'POST', body: { items: [{ type: 'prompt', text: full, meta: a.said ? { said: a.said } : undefined, parents: a.refs || [], near: a.near || a.refs?.[0], w: 340 }], origin: 'claude' } });
      return [ctx.text({ generated: false, reason: 'sem GEMINI_API_KEY', prompt_card: r.items[0].id, sent, note: 'Criei um card de prompt com o prompt guiado completo. As referências aprovadas não vão junto no fluxo manual: a pessoa pode soltá-las no Gemini.' })];
    }
    const r = await ctx.api(`/${bn}/briefing/generate`, { method: 'POST', body: { prompt: full, said: a.said, caption: a.said || a.prompt, refs: a.refs || [], refSrcs, aspect: a.aspect, near: a.near, origin: 'claude' } });
    const img = await snap(ctx, bn, r.item.id);
    return [...(img ? [img] : []), ctx.text({ generated: true, id: r.item.id, sent, refs_used: r.refsUsed, model_text: r.text || undefined })];
  },
});
