// JSON Canvas 1.0 (https://jsoncanvas.org/spec/1.0/), o formato aberto do Obsidian Canvas.
// - Exporta/importa boards (rotas HTTP + ferramentas MCP).
// - A cada gravação, mantém boards/<nome>/<nome>.canvas atualizado: a pasta do board
//   abre direto como (ou dentro de) um vault do Obsidian.
// Fidelidade: cada nó/aresta leva uma propriedade extra "atelier" com o item original.
// Leitores de JSON Canvas ignoram campos desconhecidos; na volta, o Atelier restaura o item
// exatamente e aplica por cima o que foi mudado fora (posição, tamanho, texto, cor).
import fs from 'node:fs';
import path from 'node:path';
import { DATA, GAP, bbox, newId, isType, saveHooks, listBoards } from '../board.js';
import { registerRoute, registerTool } from '../registry.js';

const IMG_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const ASSET_RE = /^assets\/[a-zA-Z0-9._-]+$/;
const int = (n, d = 0) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : d);

// Cores preset do JSON Canvas (1 vermelho … 6 roxo) → tons de papel do Atelier.
const PRESET_TINTS = { 1: '#f6d6d0', 2: '#f8e2c8', 3: '#f7efc4', 4: '#dcebd2', 5: '#d3eaea', 6: '#e4dbf1' };

// Cor CSS → hex (#rrggbb), quando der pra interpretar sem browser.
export function cssToHex(c) {
  if (c == null) return undefined;
  const s = String(c).trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    const h = m[1];
    if (h.length === 3 || h.length === 4) return `#${h.slice(0, 3).split('').map((x) => x + x).join('')}`;
    if (h.length === 6 || h.length === 8) return `#${h.slice(0, 6)}`;
    return undefined;
  }
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  if (m) return `#${m.slice(1, 4).map((v) => Math.max(0, Math.min(255, Math.round(+v))).toString(16).padStart(2, '0')).join('')}`;
  const named = { white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', pink: '#ffc0cb' };
  return named[s];
}

function canvasColorToCss(c) {
  if (c == null || c === '') return undefined;
  const s = String(c);
  return PRESET_TINTS[s] || (/^#[0-9a-f]{3,8}$/i.test(s) ? s : undefined);
}

// ---------- Atelier → markdown ----------

const quote = (s) => String(s).split('\n').map((l) => `> ${l}`).join('\n');

function inlineValue(v) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map(inlineValue).join(', ');
  const head = v.name || v.title || v.label;
  const rest = Object.entries(v).filter(([k, x]) => x != null && x !== '' && !(head && ['name', 'title', 'label'].includes(k)));
  const body = rest.map(([k, x]) => `${k}: ${inlineValue(x)}`).join('; ');
  return head ? (body ? `**${head}** (${body})` : `**${head}**`) : body;
}

const isAsset = (v) => typeof v === 'string' && ASSET_RE.test(v);

// Renderização legível dos campos estruturados de tipos customizados (personagem, cena…).
export function dataToMarkdown(it, prefix = '') {
  const data = it.data && typeof it.data === 'object' ? it.data : {};
  const textLines = it.text ? String(it.text).split('\n') : [];
  const fromData = data.name || data.title;
  const title = fromData || textLines[0] || it.type;
  // Blocos separados por linha em branco (markdown); listas ficam juntas no bloco.
  const out = [`# ${String(title).replace(/\n/g, ' ')}`, `*${it.type}*`];
  for (const k of ['thumb', 'portrait', 'image', 'cover']) if (isAsset(data[k])) out.push(`![[${prefix}${data[k]}]]`);
  const used = new Set(['name', 'title', 'thumb', 'portrait', 'image', 'cover']);
  const line = (k, v) => `**${k}:** ${v}`;
  for (const [k, v] of Object.entries(data)) {
    if (used.has(k) || v == null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) out.push([`**${k}:**`, ...v.map((x) => `- ${inlineValue(x)}`)].join('\n'));
    } else if (typeof v === 'object') {
      const ent = Object.entries(v).filter(([, x]) => x != null && x !== '');
      if (ent.length) out.push([`**${k}:**`, ...ent.map(([kk, x]) => `- ${kk}: ${inlineValue(x)}`)].join('\n'));
    } else if (typeof v === 'string' && v.includes('\n')) {
      out.push(`**${k}:**\n${v}`);
    } else {
      out.push(line(k, v));
    }
  }
  const rest = (fromData ? textLines : textLines.slice(1)).join('\n').trim();
  if (rest) out.push(rest);
  return out.join('\n\n');
}

// Texto do nó "text" do JSON Canvas pra cada item que vira texto.
function itemMarkdown(it, prefix) {
  if (it.type === 'note') return String(it.text || '');
  if (it.type === 'text') return `# ${String(it.text || '').replace(/\n/g, ' ')}`;
  if (it.type === 'prompt') {
    let s = `**Prompt**\n\n${it.text || ''}`;
    if (it.meta?.said) s += `\n\n${quote(`*pedido:* ${it.meta.said}`)}`;
    return s;
  }
  return dataToMarkdown(it, prefix);
}

// Lado da caixa a por onde a aresta sai em direção a b.
function sideToward(a, b) {
  const dx = (b.x + b.width / 2) - (a.x + a.width / 2);
  const dy = (b.y + b.height / 2) - (a.y + a.height / 2);
  const nx = dx / Math.max(1, (a.width + b.width) / 2);
  const ny = dy / Math.max(1, (a.height + b.height) / 2);
  if (Math.abs(nx) >= Math.abs(ny)) return dx >= 0 ? 'right' : 'left';
  return dy >= 0 ? 'bottom' : 'top';
}

// Estado do board → documento JSON Canvas. prefix: prefixo dos caminhos de arquivo
// (relativo à raiz do vault; '' quando o .canvas fica na pasta do board).
export function toCanvas(state, { prefix = '' } = {}) {
  const items = Object.values(state.items || {})
    .sort((a, b) => (a.type === 'frame' ? -1 : 0) - (b.type === 'frame' ? -1 : 0) || (a.z || 0) - (b.z || 0) || (a.createdAt || 0) - (b.createdAt || 0));
  const nodes = [];
  const byId = {};
  for (const it of items) {
    const n = { id: it.id, x: int(it.x), y: int(it.y), width: Math.max(1, int(it.w, 260)), height: Math.max(1, int(it.h, 120)) };
    if (it.type === 'image' && it.src) {
      n.type = 'file';
      n.file = `${prefix}${it.src}`;
    } else if (it.type === 'frame') {
      n.type = 'group';
      if (it.text) n.label = String(it.text);
    } else {
      n.type = 'text';
      n.text = itemMarkdown(it, prefix);
    }
    const color = cssToHex(it.color);
    if (color) n.color = color;
    n.atelier = structuredClone(it);
    nodes.push(n);
    byId[it.id] = n;
  }
  const edges = [];
  for (const e of Object.values(state.edges || {})) {
    const a = byId[e.from], b = byId[e.to];
    if (!a || !b) continue;
    const o = { id: e.id, fromNode: e.from, fromSide: sideToward(a, b), toNode: e.to, toSide: sideToward(b, a), toEnd: 'arrow' };
    const color = cssToHex(e.color);
    if (color) o.color = color;
    if (e.label) o.label = String(e.label);
    o.atelier = structuredClone(e);
    edges.push(o);
  }
  return { nodes, edges };
}

// ---------- JSON Canvas → Atelier ----------

function parseCanvas(doc) {
  if (typeof doc === 'string') {
    try { doc = JSON.parse(doc); } catch { throw new Error('arquivo .canvas não é JSON válido'); }
  }
  if (!doc || typeof doc !== 'object') throw new Error('documento JSON Canvas inválido');
  return { nodes: Array.isArray(doc.nodes) ? doc.nodes : [], edges: Array.isArray(doc.edges) ? doc.edges : [] };
}

// Texto markdown → item Atelier (sem metadados prévios).
function textToItem(text) {
  const s = String(text ?? '');
  if (/^# [^\n]+$/.test(s.trim()) && s.trim().length <= 140) return { type: 'text', text: s.trim().slice(2) };
  const m = s.match(/^\*\*Prompt\*\*\s*\n+([\s\S]*)$/);
  if (m) {
    const lines = m[1].replace(/\s+$/, '').split('\n');
    let said = [];
    while (lines.length && /^>\s?/.test(lines[lines.length - 1])) said.unshift(lines.pop().replace(/^>\s?/, ''));
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const it = { type: 'prompt', text: lines.join('\n') };
    said = said.join('\n').replace(/^\*pedido:\*\s*/, '');
    if (said) it.meta = { said };
    return it;
  }
  return { type: 'note', text: s };
}

// Encontra uma imagem já salva em outro board (os nomes são hash do conteúdo).
function findAssetAnywhere(src) {
  if (!isAsset(src)) return null;
  try {
    for (const name of listBoards()) {
      const p = path.join(DATA, name, src);
      if (fs.existsSync(p)) return p;
    }
  } catch { /* sem pasta de dados */ }
  return null;
}

// Garante que o asset exista no board; tenta outros boards e o arquivo do canvas.
function ensureAsset(board, src, fileRef, resolveFile) {
  if (isAsset(src) && fs.existsSync(path.join(board.dir, src))) return { src };
  const tries = [];
  if (fileRef) tries.push(() => resolveFile(fileRef));
  if (src) tries.push(() => resolveFile(src));
  tries.push(() => { const p = findAssetAnywhere(src); return p && fs.readFileSync(p); });
  for (const t of tries) {
    let buf = null;
    try { buf = t(); } catch { buf = null; }
    if (!buf) continue;
    try { return board.saveAsset(buf); } catch { /* não é imagem */ }
  }
  return null;
}

// Converte o documento em itens/arestas do Atelier (ainda sem posição final nem ids definitivos).
// resolveFile(path) -> Buffer|null para nós "file" e imagens referenciadas.
export function fromCanvas(board, doc, { resolveFile = () => null } = {}) {
  const { nodes, edges } = parseCanvas(doc);
  const items = [];
  const warnings = [];
  let rank = 0;
  for (const n of nodes) {
    if (!n || typeof n !== 'object' || n.id == null) continue;
    const geo = { x: int(n.x), y: int(n.y), w: Math.max(20, int(n.width, 260)), h: Math.max(20, int(n.height, 120)) };
    const color = canvasColorToCss(n.color);
    const orig = n.atelier && typeof n.atelier === 'object' && n.atelier.type ? structuredClone(n.atelier) : null;
    let it;
    if (orig) {
      it = { ...orig, ...geo };
      // Edições feitas fora do Atelier (ex: no Obsidian) prevalecem.
      if (n.type === 'text' && typeof n.text === 'string' && n.text !== itemMarkdown(orig, '')) {
        if (['note', 'text', 'prompt'].includes(orig.type)) {
          const parsed = textToItem(n.text);
          it.text = orig.type === parsed.type ? parsed.text : n.text;
          if (parsed.meta?.said) it.meta = { ...it.meta, said: parsed.meta.said };
        }
      }
      if (n.type === 'group' && (n.label ?? '') !== (orig.text ?? '')) it.text = n.label ?? '';
      const origHex = cssToHex(orig.color);
      if ((n.color ?? undefined) !== origHex) { if (color) it.color = color; else delete it.color; }
      if (it.type === 'image') {
        const a = ensureAsset(board, orig.src, n.type === 'file' ? n.file : null, resolveFile);
        if (a) it.src = a.src;
        else {
          warnings.push(`imagem ausente: ${n.file || orig.src}`);
          it = { ...geo, type: 'note', text: `🖼 imagem ausente: ${n.file || orig.src}${orig.caption ? `\n${orig.caption}` : ''}`, author: orig.author, meta: orig.meta, h: Math.max(60, Math.min(geo.h, 140)) };
        }
      } else if (!isType(it.type)) {
        // Tipo customizado não instalado aqui: vira nota legível, guardando os dados.
        warnings.push(`tipo desconhecido "${orig.type}" importado como nota`);
        it = { ...it, type: 'note', text: n.text ?? dataToMarkdown(orig), meta: { ...orig.meta, originalType: orig.type } };
      }
      it._srcId = String(n.id);
    } else if (n.type === 'group') {
      it = { type: 'frame', text: n.label ?? '', ...geo };
    } else if (n.type === 'file') {
      const file = String(n.file || '');
      let asset = null;
      if (IMG_EXT_RE.test(file)) {
        let buf = null;
        try { buf = resolveFile(file); } catch { buf = null; }
        if (buf) { try { asset = board.saveAsset(buf); } catch { asset = null; } }
        if (!asset && isAsset(file)) asset = ensureAsset(board, file, null, resolveFile);
      }
      if (asset) {
        // Sem legenda: no JSON Canvas a altura do nó é só a imagem (evita invadir o vizinho).
        it = { type: 'image', src: asset.src, ...geo, meta: { source: file } };
        if (asset.width && asset.height) it.h = Math.round((geo.w * asset.height) / asset.width);
      } else {
        if (IMG_EXT_RE.test(file)) warnings.push(`imagem não encontrada: ${file}`);
        it = { type: 'note', text: `📎 ${file}${n.subpath ? n.subpath : ''}`, ...geo };
      }
    } else if (n.type === 'link') {
      it = { type: 'note', text: String(n.url || ''), ...geo, meta: { source: String(n.url || '') } };
    } else {
      it = { ...textToItem(n.text), ...geo };
    }
    if (!orig) {
      it.author = 'user';
      it.createdAt = Date.now();
      if (color) it.color = color;
    }
    it._srcId = String(n.id);
    it._rank = rank++;
    items.push(it);
  }
  const outEdges = [];
  for (const e of edges) {
    if (!e || e.fromNode == null || e.toNode == null) continue;
    const orig = e.atelier && typeof e.atelier === 'object' ? structuredClone(e.atelier) : {};
    const o = { ...orig, _srcId: String(e.id ?? ''), from: String(e.fromNode), to: String(e.toNode) };
    if (e.label != null && e.label !== '') o.label = String(e.label); else delete o.label;
    const c = canvasColorToCss(e.color);
    if ((e.color ?? undefined) !== cssToHex(orig.color)) { if (c) o.color = c; else delete o.color; }
    outEdges.push(o);
  }
  return { items, edges: outEdges, warnings };
}

// Importa no board. mode: 'merge' (ao lado do conteúdo existente) | 'replace'.
export function importCanvas(board, doc, { mode = 'merge', resolveFile, origin = 'user' } = {}) {
  if (!['merge', 'replace'].includes(mode)) throw new Error(`modo inválido: ${mode}`);
  const { items, edges, warnings } = fromCanvas(board, doc, { resolveFile });
  const existing = mode === 'replace' ? [] : board.items();
  const taken = new Set(existing.map((i) => i.id));
  const idMap = {};
  const ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
  for (const it of items) {
    let id = it.id && ID_RE.test(it.id) ? it.id : null; // só ids que vieram do próprio Atelier
    if (!id || taken.has(id)) id = newId();
    while (taken.has(id)) id = newId();
    taken.add(id);
    idMap[it._srcId] = id;
    it.id = id;
  }
  // Posição: no merge, o conteúdo importado vai à direita do que já existe.
  const ebb = bbox(existing);
  const ibb = bbox(items);
  let dx = 0, dy = 0;
  if (ebb && ibb) { dx = ebb.x + ebb.w + GAP * 4 - ibb.x; dy = ebb.y - ibb.y; }
  let z = existing.reduce((m, it) => Math.max(m, it.z || 0), 0);
  // A ordem dos nós no arquivo é a ordem de empilhamento (spec).
  for (const it of items) it.z = it.type === 'frame' ? 0 : ++z;
  const ops = [];
  if (mode === 'replace') for (const it of board.items()) ops.push({ op: 'del', kind: 'item', id: it.id });
  for (const it of items) {
    const { _srcId, _rank, ...v } = it;
    v.x = Math.round(v.x + dx); v.y = Math.round(v.y + dy);
    ops.push({ op: 'put', kind: 'item', value: v });
  }
  let edgeCount = 0;
  for (const e of edges) {
    const from = idMap[e.from], to = idMap[e.to];
    if (!from || !to) { warnings.push(`aresta ${e._srcId} aponta pra nó inexistente`); continue; }
    const { _srcId, ...v } = e;
    ops.push({ op: 'put', kind: 'edge', value: { ...v, id: newId(), from, to } });
    edgeCount++;
  }
  board.apply(ops, origin);
  const types = {};
  for (const it of items) types[it.type] = (types[it.type] || 0) + 1;
  return { mode, items: items.length, edges: edgeCount, types, ids: items.map((i) => i.id), warnings };
}

// ---------- arquivo sincronizado boards/<nome>/<nome>.canvas ----------

export const canvasFileOf = (board) => path.join(board.dir, `${board.name}.canvas`);
const lastWritten = new Map(); // nome -> conteúdo
const pending = new Map(); // nome -> { timer, board }

function writeCanvasFile(board) {
  const json = JSON.stringify(toCanvas(board.state), null, '\t');
  if (lastWritten.get(board.name) === json) return;
  const file = canvasFileOf(board);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, json);
  fs.renameSync(tmp, file);
  lastWritten.set(board.name, json);
}

function flushPending() {
  for (const [name, p] of pending) {
    clearTimeout(p.timer);
    try { writeCanvasFile(p.board); } catch (e) { console.error('[atelier] .canvas:', e.message); }
    pending.delete(name);
  }
}

let exiting = false;
saveHooks.push((board) => {
  if (exiting) { // gravação final no encerramento: sem timer
    try { writeCanvasFile(board); } catch (e) { console.error('[atelier] .canvas:', e.message); }
    return;
  }
  const p = pending.get(board.name);
  if (p) clearTimeout(p.timer);
  const timer = setTimeout(() => {
    pending.delete(board.name);
    try { writeCanvasFile(board); } catch (e) { console.error('[atelier] .canvas:', e.message); }
  }, 600);
  timer.unref?.();
  pending.set(board.name, { timer, board });
});
process.on('exit', () => { exiting = true; flushPending(); });

// ---------- HTTP ----------

// Resolve caminhos de arquivo vindos no corpo do import: { "<caminho>": base64 }.
function filesResolver(files) {
  if (!files || typeof files !== 'object') return () => null;
  const byBase = {};
  for (const k of Object.keys(files)) byBase[path.posix.basename(k)] ??= k;
  return (p) => {
    const k = files[p] != null ? p : byBase[path.posix.basename(String(p))];
    return k != null ? Buffer.from(files[k], 'base64') : null;
  };
}

registerRoute(async ({ req, res, url, parts, method, board, sub, send, readJson, HttpError }) => {
  if (parts.length !== 3) return false;
  if (method === 'GET' && sub === 'export.canvas') {
    const b = board();
    const prefix = (url.searchParams.get('prefix') || '').replace(/^\/+/, '');
    const json = JSON.stringify(toCanvas(b.state, { prefix: prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix }), null, '\t');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${b.name}.canvas"`, 'cache-control': 'no-store' });
    res.end(json);
    return true;
  }
  if (method === 'POST' && sub === 'import') {
    const body = await readJson(req);
    const doc = body && Array.isArray(body.nodes) ? body : body?.canvas;
    if (!doc || !Array.isArray(doc.nodes)) throw new HttpError(400, 'esperado um documento JSON Canvas ({ nodes, edges })');
    const mode = url.searchParams.get('mode') || body.mode || 'merge';
    if (!['merge', 'replace'].includes(mode)) throw new HttpError(400, `modo inválido: ${mode}`);
    const r = importCanvas(board(), doc, { mode, resolveFile: filesResolver(body.files), origin: body.origin || 'user' });
    send(res, 200, r);
    return true;
  }
  return false;
});

// ---------- MCP ----------

// Procura um arquivo citado no canvas: relativo à pasta do .canvas e às pastas acima
// (o Obsidian usa caminhos relativos à raiz do vault).
function findOnDisk(canvasDir, rel) {
  if (path.isAbsolute(rel)) return fs.existsSync(rel) ? rel : null;
  let dir = canvasDir;
  for (let i = 0; i < 8; i++) {
    const p = path.join(dir, rel);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    if (fs.existsSync(path.join(dir, '.obsidian'))) break; // raiz do vault
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function assetsUsed(doc) {
  const set = new Set();
  for (const n of doc.nodes) {
    const a = n.atelier;
    if (a?.src && isAsset(a.src)) set.add(a.src);
    for (const k of ['thumb', 'portrait', 'image', 'cover']) if (isAsset(a?.data?.[k])) set.add(a.data[k]);
  }
  return [...set];
}

registerTool({
  name: 'canvas_export',
  description: 'Exporta o board no formato aberto JSON Canvas (.canvas, o do Obsidian Canvas). O board já mantém boards/<nome>/<nome>.canvas sincronizado sozinho. Com path (pasta absoluta, ex: dentro de um vault do Obsidian) grava <path>/<board>.canvas e copia as imagens usadas pra <path>/assets/. Passe vault (raiz do vault) se path for uma subpasta, pra os caminhos de imagem ficarem certos no Obsidian.',
  inputSchema: {
    type: 'object',
    properties: {
      board: { type: 'string', description: 'Nome do board (padrão: o board padrão).' },
      path: { type: 'string', description: 'Pasta absoluta de destino (opcional).' },
      vault: { type: 'string', description: 'Raiz absoluta do vault do Obsidian que contém path (opcional).' },
    },
  },
  run: async (a, { api, b, text }) => {
    let prefix = '';
    if (a.path) {
      if (!path.isAbsolute(a.path)) throw new Error('path deve ser absoluto');
      if (a.vault) {
        const rel = path.relative(path.resolve(a.vault), path.resolve(a.path));
        if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('path precisa estar dentro do vault');
        prefix = rel ? `${rel.split(path.sep).join('/')}/` : '';
      }
    }
    // api() já devolve o JSON interpretado (content-type application/json).
    const doc = await api(`/${b(a)}/export.canvas${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`);
    const counts = { nodes: doc.nodes.length, edges: doc.edges.length, types: {} };
    for (const n of doc.nodes) counts.types[n.type] = (counts.types[n.type] || 0) + 1;
    const name = decodeURIComponent(b(a));
    if (!a.path) {
      return [text({ ...counts, file: path.join(DATA, name, `${name}.canvas`), note: 'arquivo sincronizado automaticamente; abra a pasta do board como vault no Obsidian' })];
    }
    const dir = path.resolve(a.path);
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
    const file = path.join(dir, `${name}.canvas`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(doc, null, '\t'));
    fs.renameSync(`${file}.tmp`, file);
    let copied = 0;
    const missing = [];
    for (const src of assetsUsed(doc)) {
      try {
        const r = await api(`/${b(a)}/${src}`);
        fs.writeFileSync(path.join(dir, src), r.buf);
        copied++;
      } catch { missing.push(src); }
    }
    return [text({ ...counts, file, assets_copied: copied, missing: missing.length ? missing : undefined })];
  },
});

registerTool({
  name: 'canvas_import',
  description: 'Importa um arquivo JSON Canvas (.canvas, ex: do Obsidian) pro board. Textos viram notas (ou títulos "# …"), grupos viram frames, imagens são copiadas pro board, links e outros arquivos viram notas. Arquivos exportados pelo Atelier voltam com fidelidade total. mode merge (padrão) põe à direita do conteúdo atual; replace substitui o board.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Caminho absoluto do arquivo .canvas.' },
      board: { type: 'string', description: 'Board de destino (padrão: o board padrão).' },
      mode: { type: 'string', enum: ['merge', 'replace'] },
    },
    required: ['path'],
  },
  run: async (a, { api, b, text }) => {
    const abs = path.resolve(a.path);
    const doc = parseCanvas(fs.readFileSync(abs, 'utf8'));
    const files = {};
    const want = new Set();
    for (const n of doc.nodes) {
      if (n?.type === 'file' && IMG_EXT_RE.test(String(n.file || ''))) want.add(String(n.file));
      if (n?.atelier?.src) want.add(n.atelier.src);
    }
    let bytes = 0;
    for (const rel of want) {
      const p = findOnDisk(path.dirname(abs), rel);
      if (!p) continue;
      const buf = fs.readFileSync(p);
      if ((bytes += buf.length) > 28 * 1024 * 1024) break;
      files[rel] = buf.toString('base64');
    }
    const r = await api(`/${b(a)}/import?mode=${encodeURIComponent(a.mode || 'merge')}`, { method: 'POST', body: { canvas: doc, files, origin: 'claude' } });
    const { ids, ...summary } = r;
    return [text({ ...summary, ids: ids.length > 40 ? `${ids.length} ids` : ids })];
  },
});
