// Estado dos boards: itens, conexões, persistência em disco e broadcast (SSE).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { imageSize, MIME_EXT } from './images.js';
import { itemTypes } from './registry.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = process.env.ATELIER_DATA ? path.resolve(process.env.ATELIER_DATA) : path.join(ROOT, 'boards');

export const BUILTIN_TYPES = ['image', 'note', 'text', 'frame', 'prompt'];
export const isType = (t) => BUILTIN_TYPES.includes(t) || Boolean(itemTypes[t]);
export const GAP = 32;
export const CAPTION_H = 44;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const newId = () => crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, '').slice(0, 6) || newId();

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const ASSET_RE = /^assets\/[a-zA-Z0-9._-]+$/;

const boards = new Map();

// Ganchos chamados depois de cada gravação do board: (board) => void. Erros são só logados.
export const saveHooks = [];

export function getBoard(name) {
  if (!NAME_RE.test(name || '')) throw new HttpError(400, `nome de board inválido: ${name}`);
  let b = boards.get(name);
  if (!b) { b = new Board(name); boards.set(name, b); }
  return b;
}

export function listBoards() {
  fs.mkdirSync(DATA, { recursive: true });
  return fs.readdirSync(DATA, { withFileTypes: true })
    .filter((d) => d.isDirectory() && NAME_RE.test(d.name))
    .map((d) => d.name);
}

export function flushAll() {
  for (const b of boards.values()) b.saveNow();
}

// Altura estimada de um bloco de texto (o browser corrige depois medindo o DOM).
export function estimateTextHeight(text = '', w = 240, fs = 14, pad = 14) {
  const cpl = Math.max(8, Math.floor((w - pad * 2) / (fs * 0.55)));
  const lines = String(text).split('\n').reduce((n, p) => n + Math.max(1, Math.ceil(p.length / cpl)), 0);
  return Math.round(pad * 2 + lines * fs * 1.45);
}

// Caixa ocupada no canvas (imagem inclui a legenda abaixo).
export function footprint(it) {
  return { x: it.x, y: it.y, w: it.w, h: it.h + (it.type === 'image' ? CAPTION_H : 0) };
}

function overlaps(a, list) {
  return list.some((b) => a.x < b.x + b.w + GAP && a.x + a.w + GAP > b.x && a.y < b.y + b.h + GAP && a.y + a.h + GAP > b.y);
}

// Busca espiral a partir da âncora até achar espaço livre.
export function place(item, obstacles, anchor) {
  const me = footprint(item);
  const step = 40;
  for (let r = 0; r < 120; r++) {
    const cands = [];
    if (r === 0) cands.push([0, 0]);
    else for (let i = -r; i <= r; i++) cands.push([i, -r], [i, r], [-r, i], [r, i]);
    cands.sort((a, b) => (a[0] ** 2 + 1.6 * a[1] ** 2 + (a[0] < 0 ? r : 0)) - (b[0] ** 2 + 1.6 * b[1] ** 2 + (b[0] < 0 ? r : 0)));
    for (const [dx, dy] of cands) {
      const c = { ...me, x: Math.round(anchor.x + dx * step), y: Math.round(anchor.y + dy * step) };
      if (!overlaps(c, obstacles)) return { x: c.x, y: c.y };
    }
  }
  return { x: Math.round(anchor.x), y: Math.round(anchor.y) };
}

export function bbox(items) {
  if (!items.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const f = footprint(it);
    x0 = Math.min(x0, f.x); y0 = Math.min(y0, f.y);
    x1 = Math.max(x1, f.x + f.w); y1 = Math.max(y1, f.y + f.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

class Board {
  constructor(name) {
    this.name = name;
    this.dir = path.join(DATA, name);
    this.assetsDir = path.join(this.dir, 'assets');
    this.file = path.join(this.dir, 'board.json');
    fs.mkdirSync(this.assetsDir, { recursive: true });
    this.state = { items: {}, edges: {}, rev: 0 };
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.state = { items: s.items || {}, edges: s.edges || {}, rev: s.rev || 0 };
    } catch (e) {
      if (e.code !== 'ENOENT') console.error(`[atelier] falha lendo ${this.file}:`, e.message);
    }
    this.clients = new Set();
    this.presence = { selection: [], viewport: null, at: 0 };
    this.saveTimer = null;
  }

  items() { return Object.values(this.state.items); }

  apply(ops, origin = 'user') {
    const out = [];
    const { items, edges } = this.state;
    for (const o of ops || []) {
      const isEdge = o.kind === 'edge';
      const coll = isEdge ? edges : items;
      if (o.op === 'put') {
        const v = { ...o.value };
        if (!v.id) v.id = newId();
        if (isEdge ? !(items[v.from] && items[v.to]) : !isType(v.type)) continue;
        coll[v.id] = v;
        out.push({ op: 'put', kind: isEdge ? 'edge' : 'item', value: v });
      } else if (o.op === 'patch') {
        const cur = coll[o.id];
        if (!cur) continue;
        const { meta, data, ...rest } = o.value || {};
        Object.assign(cur, rest, { id: o.id });
        if (meta) cur.meta = { ...cur.meta, ...meta };
        if (data) cur.data = { ...cur.data, ...data };
        out.push({ op: 'put', kind: isEdge ? 'edge' : 'item', value: cur });
      } else if (o.op === 'del') {
        if (!coll[o.id]) continue;
        delete coll[o.id];
        out.push({ op: 'del', kind: isEdge ? 'edge' : 'item', id: o.id });
        if (!isEdge) {
          for (const e of Object.values(edges)) {
            if (e.from === o.id || e.to === o.id) {
              delete edges[e.id];
              out.push({ op: 'del', kind: 'edge', id: e.id });
            }
          }
        }
      }
    }
    if (!out.length) return out;
    this.state.rev++;
    this.scheduleSave();
    this.broadcast({ type: 'ops', ops: out, origin, rev: this.state.rev });
    return out;
  }

  broadcast(msg) {
    const data = `data: ${JSON.stringify(msg)}\n\n`;
    for (const res of this.clients) res.write(data);
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 250);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 1));
    fs.renameSync(tmp, this.file);
    for (const h of saveHooks) {
      try { h(this); } catch (e) { console.error('[atelier] save hook:', e.message); }
    }
  }

  saveAsset(buf, mimeHint) {
    const info = imageSize(buf);
    if (!info) throw new HttpError(415, 'arquivo não é uma imagem suportada (png, jpg, webp, gif)');
    const ext = MIME_EXT[info.mime] || MIME_EXT[mimeHint] || 'png';
    const name = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.${ext}`;
    const p = path.join(this.assetsDir, name);
    if (!fs.existsSync(p)) fs.writeFileSync(p, buf);
    return { src: `assets/${name}`, mime: info.mime, width: info.width, height: info.height };
  }

  assetPath(src) {
    if (!ASSET_RE.test(src || '')) throw new HttpError(400, `asset inválido: ${src}`);
    return path.join(this.dir, src);
  }

  readAsset(src) {
    const buf = fs.readFileSync(this.assetPath(src));
    return { buf, ...imageSize(buf) };
  }

  maxZ() {
    return this.items().reduce((m, it) => Math.max(m, it.z || 0), 0);
  }

  // Cria itens com tamanho e posição automáticos.
  // spec: { type, x?, y?, w?, h?, text?, caption?, color?, src?, near?, side?, parents?, meta? }
  addItems(specs, { layout = 'row', origin = 'user' } = {}) {
    const obstacles = this.items().filter((it) => it.type !== 'frame').map(footprint);
    const created = [];
    const edgeOps = [];
    let z = this.maxZ();
    let prev = null;
    for (const spec of specs) {
      const type = spec.type || (spec.src ? 'image' : 'note');
      if (!isType(type)) throw new HttpError(400, `tipo inválido: ${type}`);
      const it = {
        id: newId(),
        type,
        author: spec.author || origin,
        createdAt: Date.now(),
        z: type === 'frame' ? 0 : ++z,
      };
      for (const k of ['text', 'caption', 'color', 'src']) if (spec[k] != null) it[k] = String(spec[k]);
      it.meta = { ...(spec.meta || {}) };
      for (const k of ['license', 'source', 'creator', 'prompt', 'model']) if (spec[k] != null) it.meta[k] = String(spec[k]);
      if (!Object.keys(it.meta).length) delete it.meta;
      // Campos estruturados de tipos customizados (personagem, cena, escolha...).
      if (spec.data && typeof spec.data === 'object') it.data = structuredClone(spec.data);
      const custom = itemTypes[type];

      const dw = custom?.w || { image: 300, note: 260, text: 420, frame: 900, prompt: 300 }[type];
      it.w = Math.round(Number(spec.w) || dw);
      if (custom) {
        it.h = Math.round(Number(spec.h) || custom.h?.(it, spec) || estimateTextHeight(it.text, it.w));
      } else if (type === 'image') {
        if (!it.src) throw new HttpError(400, 'imagem sem src');
        let { width, height } = spec;
        if (!width || !height) ({ width, height } = this.readAsset(it.src));
        it.h = Math.round(Number(spec.h) || (width && height ? (it.w * height) / width : it.w));
      } else if (type === 'frame') {
        it.h = Math.round(Number(spec.h) || 600);
      } else if (type === 'text') {
        it.h = Math.round(Number(spec.h) || estimateTextHeight(it.text, it.w, 26, 4));
      } else {
        it.h = Math.round(Number(spec.h) || estimateTextHeight(it.text, it.w) + (type === 'prompt' ? 56 : 0));
      }

      if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) {
        it.x = Math.round(spec.x); it.y = Math.round(spec.y);
      } else if (spec.anchor && Number.isFinite(spec.anchor.x) && Number.isFinite(spec.anchor.y)) {
        // Ponto sugerido (ex: centro da tela): fica perto dele, sem sobrepor nada.
        Object.assign(it, place(it, obstacles, { x: spec.anchor.x - it.w / 2, y: spec.anchor.y - it.h / 2 }));
      } else {
        const anchor = this.anchorFor(spec, prev, it, layout, created);
        Object.assign(it, place(it, obstacles, anchor));
      }
      if (type !== 'frame') obstacles.push(footprint(it));
      created.push(it);
      prev = it;
      for (const pid of spec.parents || []) {
        edgeOps.push({ op: 'put', kind: 'edge', value: { id: newId(), from: pid, to: it.id } });
      }
    }
    this.apply([...created.map((v) => ({ op: 'put', kind: 'item', value: v })), ...edgeOps], origin);
    return created;
  }

  anchorFor(spec, prev, it, layout, created) {
    const { items } = this.state;
    const near = spec.near && (items[spec.near] || created.find((c) => c.id === spec.near));
    if (near) {
      const f = footprint(near);
      if ((spec.side || 'right') === 'below') return { x: near.x, y: f.y + f.h + GAP };
      return { x: near.x + near.w + GAP, y: near.y };
    }
    if (prev) {
      const f = footprint(prev);
      if (layout === 'column') return { x: prev.x, y: f.y + f.h + GAP };
      return { x: prev.x + prev.w + GAP, y: prev.y };
    }
    const vp = this.presence.viewport;
    if (vp && Date.now() - this.presence.at < 30 * 60e3) {
      return { x: vp.x + vp.w / 2 - it.w / 2, y: vp.y + vp.h / 2 - it.h / 2 };
    }
    const bb = bbox(this.items());
    return bb ? { x: bb.x + bb.w + GAP * 3, y: bb.y } : { x: 0, y: 0 };
  }

  // Resumo compacto pro Claude.
  summary(ids) {
    const pick = ids?.length ? ids.map((id) => this.state.items[id]).filter(Boolean) : this.items();
    const set = new Set(pick.map((i) => i.id));
    const items = pick
      .sort((a, b) => a.y - b.y || a.x - b.x)
      .map(({ id, type, x, y, w, h, text, caption, author, src, meta, color, ...rest }) => {
        const o = { id, type, x, y, w, h };
        if (text) o.text = text;
        if (caption) o.caption = caption;
        if (src) o.src = src;
        if (color) o.color = color;
        if (rest.data) o.data = rest.data;
        if (author === 'claude') o.by = 'claude';
        if (meta && Object.keys(meta).length) o.meta = meta;
        return o;
      });
    const edges = Object.values(this.state.edges)
      .filter((e) => set.has(e.from) || set.has(e.to))
      .map(({ id, from, to, label }) => (label ? { id, from, to, label } : { id, from, to }));
    return { board: this.name, rev: this.state.rev, items, edges, presence: this.presence };
  }
}
