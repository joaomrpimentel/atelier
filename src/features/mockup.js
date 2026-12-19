// Mockups: HTML vivo no board (HUDs, menus, telas de app, landing pages).
// O HTML (gerado por IA) fica em assets/<sha1>.html e é servido com CSP restritiva
// + sandbox, sem acesso à rede nem à origem do app. Um Chrome headless (se houver)
// tira o screenshot que vira miniatura no snapshot e volta pro Claude conferir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';
import { registerItemType, registerRenderer, registerTool, registerRoute } from '../registry.js';

// ---------- dispositivos ----------
// Moldura ao redor da tela, em px do board: { top, right, bottom, left }.
export const DEVICES = {
  desktop: { vw: 1280, vh: 800, w: 520, inset: [30, 1, 1, 1] },
  mobile: { vw: 390, vh: 844, w: 260, inset: [10, 10, 10, 10] },
  none: { vw: 1280, vh: 800, w: 480, inset: [0, 0, 0, 0] },
};
const devOf = (d) => DEVICES[d] ? d : 'desktop';

function screenRect(it) {
  const [t, r, b, l] = DEVICES[devOf(it.data?.device)].inset;
  return { x: it.x + l, y: it.y + t, w: Math.max(1, it.w - l - r), h: Math.max(1, it.h - t - b) };
}

function heightFor(w, device, vw, vh) {
  const [t, r, b, l] = DEVICES[device].inset;
  return Math.round(t + b + ((w - l - r) * vh) / vw);
}

const clampInt = (v, lo, hi, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);

registerItemType('mockup', {
  w: DEVICES.desktop.w,
  h: (it) => {
    const device = devOf(it.data?.device);
    return heightFor(it.w, device, it.data?.vw || DEVICES[device].vw, it.data?.vh || DEVICES[device].vh);
  },
});

// ---------- arquivos ----------
const HTML_RE = /^[a-f0-9]{16}\.html$/;
const MAX_HTML = 15 * 1024 * 1024;

function saveHtml(board, html) {
  const buf = Buffer.from(String(html), 'utf8');
  if (buf.length > MAX_HTML) throw new Error('HTML grande demais (máx 15 MB)');
  const name = `${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.html`;
  const p = path.join(board.assetsDir, name);
  if (!fs.existsSync(p)) fs.writeFileSync(p, buf);
  return `assets/${name}`;
}

const PLACEHOLDER = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Mockup</title>
<style>
  html,body{margin:0;height:100%}
  body{display:grid;place-items:center;background:#f6f1e7;color:#2a2420;font-family:'Instrument Serif',Georgia,serif}
  body::before{content:'';position:fixed;inset:24px;border:1px dashed rgba(42,36,32,.25);border-radius:14px}
  main{text-align:center;max-width:780px;padding:0 48px}
  h1{font-weight:400;font-style:italic;font-size:96px;margin:0 0 20px;letter-spacing:-.01em}
  p{font:24px/1.55 system-ui,sans-serif;color:#74685b;margin:0}
  b{font-weight:600;color:#5b5bd6}
</style></head>
<body><main><h1>Mockup em branco</h1>
<p>Selecione este card e peça ao <b>Claude</b> a interface que você imagina: um HUD de jogo, um menu, a tela de um app, uma landing page.</p></main></body></html>`;

// Esc dentro do iframe avisa o board pra sair do modo interativo.
const ESC_SCRIPT = `<script>addEventListener('keydown',function(e){if(e.key==='Escape')parent.postMessage({atelier:'mockup-esc'},'*')},true)</script>`;

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ');

// ---------- Chrome headless ----------
let chromePath;
export function findChrome() {
  if (chromePath !== undefined) return chromePath;
  const cands = [];
  if (process.env.ATELIER_CHROME) cands.push(process.env.ATELIER_CHROME);
  const names = ['google-chrome-stable', 'chromium', 'chromium-browser', 'google-chrome'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) for (const n of names) cands.push(path.join(dir, n));
  if (process.platform === 'darwin') cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  chromePath = cands.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) || null;
  return chromePath;
}

// Uma captura por vez: cada Chrome é pesado.
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function execChrome(args) {
  return new Promise((resolve, reject) => {
    execFile(findChrome(), args, { timeout: 45e3, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error(`chrome falhou: ${err.message}\n${String(stderr).slice(-400)}`)) : resolve(stdout)));
  });
}

// Screenshot de uma URL num viewport exato vw×vh (escala s → PNG de vw*s × vh*s).
// A janela do headless tem tamanho mínimo e desconta barras, então a página vai num
// iframe de tamanho exato dentro de uma página hospedeira, e o PNG é recortado.
function capture(url, vw, vh, scale = 1) {
  return enqueue(async () => {
    if (!findChrome()) throw new Error('Chrome/Chromium não encontrado (defina ATELIER_CHROME)');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-shot-'));
    try {
      const out = path.join(tmp, 'shot.png');
      const host = path.join(tmp, 'host.html');
      fs.writeFileSync(host, `<!doctype html><html><body style="margin:0;background:#fff;overflow:hidden"><iframe src="${url.replace(/"/g, '&quot;')}" sandbox="allow-scripts" style="border:0;display:block;width:${vw}px;height:${vh}px"></iframe></body></html>`);
      const args = [
        '--headless=new', '--disable-gpu', '--hide-scrollbars', '--mute-audio', '--no-first-run', '--no-default-browser-check',
        '--disable-extensions', '--disable-background-networking', '--disable-sync', '--disable-features=Translate,MediaRouter',
        `--user-data-dir=${path.join(tmp, 'profile')}`,
        `--force-device-scale-factor=${scale}`,
        `--window-size=${Math.max(vw, 520)},${vh + 240}`,
        '--virtual-time-budget=2500',
        `--screenshot=${out}`,
      ];
      if (process.getuid?.() === 0) args.push('--no-sandbox');
      args.push(`file://${host}`);
      await execChrome(args);
      const full = fs.readFileSync(out);
      return crop(full, Math.round(vw * scale), Math.round(vh * scale));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
}

function crop(png, W, H) {
  const fw = png.readUInt32BE(16), fh = png.readUInt32BE(20);
  if (fw === W && fh === H) return png;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><image x="0" y="0" width="${fw}" height="${fh}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  return new Resvg(svg, { imageRendering: 1 }).render().asPng();
}

// ---------- miniaturas ----------
const pending = new Map(); // `${board}/${id}` -> Promise
const mockupUrl = (port, board, html) => `http://127.0.0.1:${port}/api/${encodeURIComponent(board.name)}/mockups/${html.slice('assets/'.length)}`;

function renderThumb(board, id, port) {
  const key = `${board.name}/${id}`;
  const it = board.state.items[id];
  if (!it?.data?.html || !findChrome()) return Promise.resolve(null);
  const { html } = it.data;
  const device = devOf(it.data.device);
  const vw = it.data.vw || DEVICES[device].vw, vh = it.data.vh || DEVICES[device].vh;
  const p = capture(mockupUrl(port, board, html), vw, vh, 1).then((buf) => {
    const asset = board.saveAsset(buf, 'image/png');
    const cur = board.state.items[id];
    // Só grava se o HTML não mudou nesse meio tempo.
    if (cur?.data?.html === html) board.apply([{ op: 'patch', kind: 'item', id, value: { data: { thumb: asset.src } } }], 'render');
    return { buf, src: asset.src };
  }).catch((e) => { console.error('[atelier] miniatura do mockup falhou:', e.message); return null; })
    .finally(() => { if (pending.get(key) === p) pending.delete(key); });
  pending.set(key, p);
  return p;
}

// ---------- rotas ----------
function cleanData(body, cur = {}) {
  const device = body.device != null ? devOf(body.device) : devOf(cur.device);
  const out = { device };
  if (body.title != null) out.title = String(body.title).slice(0, 200);
  const deviceChanged = body.device != null && devOf(body.device) !== devOf(cur.device);
  out.vw = clampInt(body.viewport_w ?? body.vw, 240, 3840, deviceChanged ? DEVICES[device].vw : cur.vw || DEVICES[device].vw);
  out.vh = clampInt(body.viewport_h ?? body.vh, 240, 4000, deviceChanged ? DEVICES[device].vh : cur.vh || DEVICES[device].vh);
  return out;
}

registerRoute(async (ctx) => {
  const { parts, method, url, req, send, readJson, HttpError } = ctx;
  if (parts[0] !== 'api' || ctx.sub !== 'mockups') return false;
  const board = ctx.board();
  const port = req.socket.localPort;
  const key = parts[3] || '';

  // GET /api/<b>/mockups/<sha>.html: o HTML, isolado (CSP + sandbox).
  if (method === 'GET' && HTML_RE.test(key)) {
    const p = path.join(board.assetsDir, key);
    if (!fs.existsSync(p)) throw new HttpError(404, 'mockup não encontrado');
    const html = fs.readFileSync(p, 'utf8');
    send(ctx.res, 200, html + ESC_SCRIPT, 'text/html; charset=utf-8', {
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    return true;
  }

  // GET /api/<b>/mockups/<id>/shot?width=&height=: screenshot novo, em PNG.
  if (method === 'GET' && key && parts[4] === 'shot') {
    const it = board.state.items[key];
    if (it?.type !== 'mockup') throw new HttpError(404, 'mockup não encontrado');
    if (!findChrome()) throw new HttpError(501, 'Chrome/Chromium não encontrado no servidor (defina ATELIER_CHROME)');
    const device = devOf(it.data?.device);
    const vw = it.data?.vw || DEVICES[device].vw;
    const vh = clampInt(url.searchParams.get('height'), 240, 6000, it.data?.vh || DEVICES[device].vh);
    const width = clampInt(url.searchParams.get('width'), 200, 3000, vw);
    const scale = Math.min(3, Math.max(0.2, width / vw));
    const buf = await capture(mockupUrl(port, board, it.data.html), vw, vh, Number(scale.toFixed(3)));
    send(ctx.res, 200, buf, 'image/png');
    return true;
  }

  if (method === 'GET') throw new HttpError(404, 'mockup não encontrado');
  if (method !== 'POST') throw new HttpError(405, 'método não suportado');
  const body = await readJson(req);
  const origin = body.origin === 'claude' ? 'claude' : 'user';

  // POST /api/<b>/mockups: cria. { html?, title?, device?, viewport_w?, viewport_h?, w?, x?, y?, near?, side?, anchor?, wait? }
  if (!key) {
    const data = cleanData(body);
    data.html = saveHtml(board, body.html || PLACEHOLDER);
    if (data.title == null) data.title = body.html ? 'Mockup' : 'Mockup em branco';
    const w = clampInt(body.w, 120, 4000, DEVICES[data.device].w);
    const spec = { type: 'mockup', w, h: heightFor(w, data.device, data.vw, data.vh), data };
    for (const k of ['x', 'y', 'near', 'side', 'anchor', 'parents']) if (body[k] != null) spec[k] = body[k];
    const [item] = board.addItems([spec], { origin });
    const job = renderThumb(board, item.id, port);
    const shot = body.wait ? await job : null;
    send(ctx.res, 200, { item: board.state.items[item.id], thumb: shot?.src || null, chrome: Boolean(findChrome()) });
    return true;
  }

  // POST /api/<b>/mockups/<id>: atualiza. { html?, title?, device?, viewport_w?, viewport_h?, wait? }
  if (!parts[4]) {
    const it = board.state.items[key];
    if (it?.type !== 'mockup') throw new HttpError(404, 'mockup não encontrado');
    const cur = it.data || {};
    const data = cleanData(body, cur);
    if (body.html != null) data.html = saveHtml(board, body.html);
    const value = { data };
    const geomChanged = data.device !== devOf(cur.device) || data.vw !== cur.vw || data.vh !== cur.vh;
    if (geomChanged) {
      value.w = body.device != null && data.device !== devOf(cur.device) ? DEVICES[data.device].w : it.w;
      value.h = heightFor(value.w, data.device, data.vw, data.vh);
    }
    const rerender = (data.html && data.html !== cur.html) || data.vw !== cur.vw || data.vh !== cur.vh || !cur.thumb;
    if (rerender) data.thumb = null;
    board.apply([{ op: 'patch', kind: 'item', id: key, value }], origin);
    const job = rerender ? renderThumb(board, key, port) : Promise.resolve(cur.thumb ? { src: cur.thumb } : null);
    const shot = body.wait ? await job : null;
    send(ctx.res, 200, { item: board.state.items[key], thumb: shot?.src || board.state.items[key].data?.thumb || null, chrome: Boolean(findChrome()) });
    return true;
  }
  throw new HttpError(404, 'rota não encontrada');
});

// ---------- snapshot ----------
let clipSeq = 0;
registerRenderer('mockup', (it, { board, esc, FONT, INK, CLAUDE, aiBadge }) => {
  const device = devOf(it.data?.device);
  const s = screenRect(it);
  const title = it.data?.title || 'Mockup';
  const by = it.author === 'claude';
  const out = [];
  const cid = `mk${++clipSeq}`;
  let rx = 3;
  if (device === 'desktop') {
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="10" fill="#fbf8f2" stroke="${by ? '#b9bbee' : '#d8d1c4'}" stroke-width="1"/>`);
    for (let i = 0; i < 3; i++) out.push(`<circle cx="${it.x + 15 + i * 13}" cy="${it.y + 15}" r="4" fill="#d9d1c4"/>`);
    out.push(`<text x="${it.x + it.w / 2}" y="${it.y + 19.5}" text-anchor="middle" font-size="12" fill="#74685b" font-family="${FONT}">${esc(title.length > 60 ? `${title.slice(0, 58)}…` : title)}</text>`);
  } else if (device === 'mobile') {
    rx = Math.min(30, it.w * 0.11);
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="${rx + 10}" fill="#1d1a18"/>`);
    out.push(`<rect x="${it.x + 0.5}" y="${it.y + 0.5}" width="${it.w - 1}" height="${it.h - 1}" rx="${rx + 9.5}" fill="none" stroke="#4a443e" stroke-width="1"/>`);
  } else {
    out.push(`<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="3" fill="#fff"/>`);
  }
  out.push(`<clipPath id="${cid}"><rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${device === 'desktop' ? 0 : rx}"/></clipPath>`);
  let href = null;
  if (it.data?.thumb) {
    try {
      const { buf, mime } = board.readAsset(it.data.thumb);
      href = `data:${mime};base64,${buf.toString('base64')}`;
    } catch { /* miniatura ausente */ }
  }
  if (href) {
    out.push(`<image x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" href="${href}" preserveAspectRatio="xMidYMin slice" clip-path="url(#${cid})"/>`);
  } else {
    out.push(`<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="#efe9de" clip-path="url(#${cid})"/>`);
    const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
    out.push(`<text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="${Math.max(12, Math.min(28, s.w / 14))}" font-style="italic" fill="${INK}" font-family="Georgia, 'DejaVu Serif', serif">${esc(title)}</text>`);
    out.push(`<text x="${cx}" y="${cy + 18}" text-anchor="middle" font-size="10" letter-spacing="1.5" fill="#74685b" font-family="${FONT}">MOCKUP HTML · SEM MINIATURA</text>`);
  }
  if (device !== 'desktop') out.push(`<text x="${it.x + 2}" y="${it.y - 9}" font-size="13" font-style="italic" fill="${INK}" font-family="Georgia, 'DejaVu Serif', serif">${esc(title)}</text>`);
  if (by) out.push(`<rect x="${it.x - 2}" y="${it.y - 2}" width="${it.w + 4}" height="${it.h + 4}" rx="${device === 'mobile' ? rx + 12 : 11}" fill="none" stroke="${CLAUDE}" stroke-width="2"/>`);
  // Sem barra de título, o selo vai pra direita (o título fica acima, à esquerda).
  const bw = by ? 22 + 'CLAUDE'.length * 8.2 : 0;
  out.push(aiBadge(it, device === 'desktop' ? it.x + 56 : it.x + it.w - bw - 14, it.y - 9));
  return out.join('');
});

// ---------- ferramentas MCP ----------
const BOARD = { type: 'string', description: 'Nome do board (padrão: o board atual).' };
const HTML_HELP = 'HTML COMPLETO e autocontido (<!doctype html>, CSS e JS inline). Sem rede: fontes externas, CDNs, fetch e imagens remotas são bloqueados pela CSP. Use fontes do sistema (system-ui, Georgia, monospace) e SVG/CSS pra ícones e ilustrações. Imagens do board: data: URI, ou caminho relativo "../assets/<arquivo>" (o src que aparece no board_read). Desenhe pro viewport lógico (desktop 1280×800, mobile 390×844) e use 100vw/100vh com cuidado: o card mostra a primeira dobra.';

async function screenshotOf(ctx, board, thumb) {
  if (thumb) {
    try { return (await ctx.api(`/${board}/assets/${thumb.slice('assets/'.length)}`)).buf; } catch { /* cai no snapshot */ }
  }
  return null;
}

async function result(ctx, a, r, verb) {
  const board = ctx.b(a);
  const { item } = r;
  const shot = await screenshotOf(ctx, board, r.thumb);
  const info = { id: item.id, title: item.data?.title, device: item.data?.device, viewport: `${item.data?.vw}×${item.data?.vh}`, x: item.x, y: item.y, w: item.w, h: item.h, html: item.data?.html };
  if (shot) return [ctx.image(shot), ctx.text({ ...info, note: `${verb}. Acima, o screenshot (${info.viewport}): confira e corrija com mockup_update se algo saiu errado.` })];
  const snap = await ctx.api(`/${board}/snapshot?ids=${item.id}&labels=0&max=1024`);
  return [ctx.image(snap.buf), ctx.text({ ...info, note: `${verb}, mas sem screenshot: ${r.chrome ? 'a captura falhou' : 'Chrome/Chromium não encontrado no servidor (defina ATELIER_CHROME)'}. O usuário vê o HTML ao vivo no board.` })];
}

registerTool({
  name: 'mockup_create',
  description: `Cria um MOCKUP VIVO no board: uma interface em HTML (HUD de jogo, menu, tela de app, landing page, dashboard, componente) que roda num card com moldura de dispositivo, ao lado das referências. O usuário pode interagir com ele (duplo clique). Devolve o screenshot pra você conferir o próprio trabalho: olhe e corrija com mockup_update antes de dizer que terminou. html: ${HTML_HELP}`,
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      html: { type: 'string', description: 'Documento HTML completo e autocontido.' },
      title: { type: 'string', description: 'Título curto (aparece na moldura).' },
      device: { type: 'string', enum: ['desktop', 'mobile', 'none'], description: 'Moldura: desktop (janela, 1280×800), mobile (celular, 390×844) ou none (sem moldura). Padrão desktop.' },
      viewport_w: { type: 'number', description: 'Largura lógica do viewport em px CSS (padrão pelo device). Ex: 1920 pra HUD 16:9 full HD.' },
      viewport_h: { type: 'number', description: 'Altura lógica do viewport (padrão pelo device). Ex: 1080.' },
      w: { type: 'number', description: 'Largura do card no board (padrão: desktop 520, mobile 260). A altura segue a proporção do viewport.' },
      near: { type: 'string', description: 'Id de item existente: posiciona ao lado dele (ex: a referência que inspirou).' },
      side: { type: 'string', enum: ['right', 'below'] },
      parents: { type: 'array', items: { type: 'string' }, description: 'Ids que ganham seta apontando pro mockup (referências usadas).' },
    },
    required: ['html'],
  },
  run: async (a, ctx) => {
    const r = await ctx.api(`/${ctx.b(a)}/mockups`, {
      method: 'POST',
      body: { html: a.html, title: a.title, device: a.device, viewport_w: a.viewport_w, viewport_h: a.viewport_h, w: a.w, near: a.near, side: a.side, parents: a.parents, origin: 'claude', wait: true },
    });
    return result(ctx, a, r, 'Mockup criado');
  },
});

registerTool({
  name: 'mockup_update',
  description: `Atualiza um mockup existente: novo HTML (documento completo, substitui o anterior), título, moldura ou viewport. Devolve o screenshot novo pra conferir. Pra partir do HTML atual, leia com mockup_view include_html=true. html: ${HTML_HELP}`,
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      id: { type: 'string' },
      html: { type: 'string', description: 'Documento HTML completo e autocontido.' },
      title: { type: 'string' },
      device: { type: 'string', enum: ['desktop', 'mobile', 'none'] },
      viewport_w: { type: 'number' },
      viewport_h: { type: 'number' },
    },
    required: ['id'],
  },
  run: async (a, ctx) => {
    const r = await ctx.api(`/${ctx.b(a)}/mockups/${encodeURIComponent(a.id)}`, {
      method: 'POST',
      body: { html: a.html, title: a.title, device: a.device, viewport_w: a.viewport_w, viewport_h: a.viewport_h, origin: 'claude', wait: true },
    });
    return result(ctx, a, r, 'Mockup atualizado');
  },
});

registerTool({
  name: 'mockup_view',
  description: 'Screenshot novo, em alta resolução, de um mockup do board (pra ver detalhes, ou ver o que o usuário mudou). width: largura do PNG (padrão = viewport lógico). height: altura lógica do viewport pra ver além da primeira dobra (ex: 2400 numa landing page). include_html: devolve também o código-fonte atual.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      id: { type: 'string' },
      width: { type: 'number', description: 'Largura do PNG em px (200–3000).' },
      height: { type: 'number', description: 'Altura lógica do viewport em px CSS (padrão: a do mockup).' },
      include_html: { type: 'boolean' },
    },
    required: ['id'],
  },
  run: async (a, ctx) => {
    const board = ctx.b(a);
    const sum = await ctx.api(`/${board}/summary?ids=${encodeURIComponent(a.id)}`);
    const it = sum.items[0];
    if (it?.type !== 'mockup') throw new Error(`mockup não encontrado: ${a.id}`);
    const out = [];
    const q = new URLSearchParams();
    if (a.width) q.set('width', String(a.width));
    if (a.height) q.set('height', String(a.height));
    try {
      out.push(ctx.image((await ctx.api(`/${board}/mockups/${encodeURIComponent(a.id)}/shot?${q}`)).buf));
    } catch (e) {
      out.push(ctx.image((await ctx.api(`/${board}/snapshot?ids=${it.id}&labels=0&max=1600`)).buf), ctx.text(`Sem screenshot ao vivo (${e.message}); acima, a miniatura do board.`));
    }
    const info = { id: it.id, title: it.data?.title, device: it.data?.device, viewport: `${it.data?.vw}×${it.data?.vh}`, html: it.data?.html };
    out.push(ctx.text(info));
    if (a.include_html) {
      const src = (await ctx.api(`/${board}/mockups/${it.data.html.slice('assets/'.length)}`)).buf.toString('utf8');
      out.push(ctx.text(src.slice(0, src.lastIndexOf(ESC_SCRIPT) >= 0 ? src.lastIndexOf(ESC_SCRIPT) : src.length)));
    }
    return out;
  },
});
