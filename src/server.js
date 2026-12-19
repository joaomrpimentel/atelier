#!/usr/bin/env node
// Servidor HTTP do Atelier: app web, API do board, sync em tempo real (SSE).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, getBoard, listBoards, flushAll, HttpError } from './board.js';
import { snapshot, contactSheet } from './render.js';
import { routes } from './registry.js';
import './features/index.js';
import { geminiConfig, geminiGenerate, searchRefs, fetchImage } from './services.js';

try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* sem .env */ }

export const PORT = Number(process.env.ATELIER_PORT) || 4777;
const HOST = '127.0.0.1';
const PUBLIC = path.join(ROOT, 'public');
const STATIC_TYPES = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ttf: 'font/ttf',
  woff2: 'font/woff2',
};

// Arquivos de public/, sem sair da pasta.
function staticFile(pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_-]+)*\.[a-z0-9]+$/.test(rel)) return null;
  const type = STATIC_TYPES[rel.split('.').pop()];
  const p = path.join(PUBLIC, rel);
  if (!type || !p.startsWith(PUBLIC + path.sep) || !fs.existsSync(p)) return null;
  return { p, type, immutable: /^(fonts\/|cork\.png$)/.test(rel) };
}
const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

function send(res, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'content-type': type, ...headers });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function readBody(req, limit = 40 * 1024 * 1024) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new HttpError(413, 'corpo grande demais');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'esperado application/json');
  const buf = await readBody(req);
  try { return buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { throw new HttpError(400, 'JSON inválido'); }
}

async function generate(board, body) {
  const { prompt, refs = [], aspect, caption, near, side, x, y, w, origin = 'user', promptCard } = body;
  if (!prompt) throw new HttpError(400, 'prompt vazio');
  const { items } = board.state;
  const refImgs = refs.map((id) => items[id]).filter((it) => it?.type === 'image').map((it) => board.readAsset(it.src));
  const out = await geminiGenerate({ prompt, refs: refImgs, aspect });
  const asset = board.saveAsset(out.buf, out.mime);
  const parents = [...new Set([...refs, ...(promptCard ? [promptCard] : [])])].filter((id) => items[id]);
  const [item] = board.addItems([{
    type: 'image', ...asset, x, y, w: w || 320, near: near || promptCard, side: near ? side : side || 'below',
    caption: caption ?? (prompt.length > 70 ? `${prompt.slice(0, 67)}…` : prompt),
    meta: { prompt, model: out.model },
    parents,
  }], { origin });
  return { item, text: out.text };
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method;

  const file = method === 'GET' && parts[0] !== 'api' && staticFile(url.pathname);
  if (file) {
    return send(res, 200, fs.readFileSync(file.p), file.type, { 'cache-control': file.immutable ? 'public, max-age=86400' : 'no-cache' });
  }
  if (parts[0] !== 'api') throw new HttpError(404, 'não encontrado');

  // Rotas das features. ctx.board() resolve /api/<board>/... só quando a rota precisa
  // (getBoard cria a pasta do board, então não chame à toa).
  {
    const ctx = { req, res, url, parts, method, board: () => getBoard(parts[1]), sub: parts[2] || '', send, readJson, readBody, HttpError };
    for (const r of routes) if (await r(ctx)) return;
  }

  if (parts[1] === 'health') return send(res, 200, { ok: true, app: 'atelier', pid: process.pid });
  if (parts[1] === 'config') return send(res, 200, { gemini: geminiConfig() });
  if (parts[1] === 'boards') return send(res, 200, { boards: listBoards() });
  if (parts[1] === 'refs' && method === 'GET') {
    const results = await searchRefs({
      q: url.searchParams.get('q'),
      n: Number(url.searchParams.get('n')) || 12,
      commercial: url.searchParams.get('commercial') === '1',
      page: Number(url.searchParams.get('page')) || 1,
    });
    let sheet = null;
    if (url.searchParams.get('sheet') === '1' && results.length) {
      const thumbs = await Promise.all(results.map((r) => fetchImage(r.thumbnail || r.url).catch(() => null)));
      sheet = contactSheet(thumbs).toString('base64');
    }
    return send(res, 200, { results, sheet });
  }

  const board = getBoard(parts[1]);
  const sub = parts[2] || '';

  if (method === 'GET' && sub === '') return send(res, 200, board.state);
  if (method === 'GET' && sub === 'summary') {
    const ids = url.searchParams.get('ids');
    return send(res, 200, board.summary(ids ? ids.split(',') : null));
  }
  if (method === 'GET' && sub === 'events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'hello', rev: board.state.rev })}\n\n`);
    board.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
    req.on('close', () => { clearInterval(ping); board.clients.delete(res); });
    return;
  }
  if (method === 'GET' && sub === 'assets' && parts[3]) {
    const p = board.assetPath(`assets/${parts[3]}`);
    if (!fs.existsSync(p)) throw new HttpError(404, 'asset não encontrado');
    const ext = path.extname(p).slice(1);
    return send(res, 200, fs.readFileSync(p), `image/${ext === 'jpg' ? 'jpeg' : ext}`, { 'cache-control': 'public, max-age=31536000, immutable' });
  }
  if (method === 'GET' && sub === 'snapshot') {
    const ids = url.searchParams.get('ids');
    const snap = snapshot(board, {
      ids: ids ? ids.split(',') : null,
      frame: url.searchParams.get('frame'),
      view: url.searchParams.get('view') === '1',
      maxPx: url.searchParams.get('max'),
      labels: url.searchParams.get('labels') !== '0',
    });
    return send(res, 200, snap.png, 'image/png', { 'x-atelier-count': String(snap.count) });
  }
  if (method === 'GET' && sub === 'presence') return send(res, 200, board.presence);

  if (method !== 'POST') throw new HttpError(405, 'método não suportado');

  if (sub === 'assets') {
    const buf = await readBody(req);
    return send(res, 200, board.saveAsset(buf, req.headers['content-type']));
  }
  const body = await readJson(req);
  if (sub === 'ops') return send(res, 200, { ops: board.apply(body.ops, body.origin || 'user'), rev: board.state.rev });
  if (sub === 'presence') {
    board.presence = { selection: body.selection || [], viewport: body.viewport || null, at: Date.now() };
    board.broadcast({ type: 'presence', presence: board.presence });
    return send(res, 200, { ok: true });
  }
  if (sub === 'add') {
    const specs = [];
    for (const s of body.items || []) {
      if (s.url && !s.src) {
        const img = await fetchImage(s.url);
        const asset = board.saveAsset(img.buf, img.mime);
        specs.push({ ...s, ...asset, type: 'image', source: s.source || s.url });
      } else specs.push(s);
    }
    const items = board.addItems(specs, { layout: body.layout, origin: body.origin || 'user' });
    return send(res, 200, { items });
  }
  if (sub === 'generate') return send(res, 200, await generate(board, body));
  throw new HttpError(404, 'rota não encontrada');
}

export function start(port = PORT, { quiet = false } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      // Bloqueia acesso de outros sites (CSRF / DNS rebinding): só localhost.
      if (!LOCAL_HOST_RE.test(req.headers.host || '')) throw new HttpError(403, 'host não permitido');
      const origin = req.headers.origin;
      if (origin && !LOCAL_HOST_RE.test(origin.replace(/^https?:\/\//, ''))) throw new HttpError(403, 'origem não permitida');
      await route(req, res);
    } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error('[atelier]', e);
      if (!res.headersSent) send(res, status, { error: e.message });
      else res.end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      if (!quiet) console.error(`[atelier] http://localhost:${port}`);
      resolve(server);
    });
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flushAll(); process.exit(0); });
process.on('exit', flushAll);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch((e) => { console.error(`[atelier] não subiu: ${e.message}`); process.exit(1); });
}
