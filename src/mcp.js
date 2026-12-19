#!/usr/bin/env node
// Servidor MCP (stdio) do Atelier: as ferramentas que o Claude usa no board.
// Fala com o servidor HTTP; se ele não estiver rodando, sobe um no mesmo processo.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { EXT_MIME } from './images.js';
import { tools as featureTools } from './registry.js';
import './features/index.js';

const PORT = Number(process.env.ATELIER_PORT) || 4777;
const BASE = `http://127.0.0.1:${PORT}`;
const DEFAULT_BOARD = process.env.ATELIER_BOARD || 'main';
const log = (...a) => console.error('[atelier-mcp]', ...a);

async function ensureServer() {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (r.ok) return;
  } catch { /* não está rodando */ }
  const { start } = await import('./server.js');
  await start(PORT, { quiet: true });
  log(`servidor iniciado em http://localhost:${PORT}`);
}

async function api(p, { method = 'GET', body, raw, type } = {}) {
  await ensureServer();
  const headers = {};
  let payload;
  if (raw) { payload = raw; headers['content-type'] = type || 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
  const r = await fetch(`${BASE}/api${p}`, { method, headers, body: payload });
  const ct = r.headers.get('content-type') || '';
  if (!r.ok) {
    const j = ct.includes('json') ? await r.json().catch(() => ({})) : {};
    throw new Error(j.error || `${r.status} ${r.statusText}`);
  }
  if (ct.includes('json')) return r.json();
  return { buf: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}

const b = (args) => encodeURIComponent(args.board || DEFAULT_BOARD);
const text = (t) => ({ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 1) });
const image = (buf) => ({ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' });

async function uploadPath(board, p) {
  const abs = path.resolve(p);
  const buf = fs.readFileSync(abs);
  const ext = path.extname(abs).slice(1).toLowerCase();
  return api(`/${board}/assets`, { method: 'POST', raw: buf, type: EXT_MIME[ext] });
}

const BOARD = { type: 'string', description: `Nome do board (padrão: ${DEFAULT_BOARD}).` };
const ITEM_FIELDS = {
  type: { type: 'string', enum: ['note', 'text', 'image', 'frame', 'prompt'], description: 'note: card de texto. text: título grande. image: imagem com legenda. frame: área/seção com título (text). prompt: card de prompt de geração (o usuário pode gerar ou soltar a imagem nele).' },
  text: { type: 'string', description: 'Conteúdo (note/text/prompt) ou título (frame).' },
  caption: { type: 'string', description: 'Legenda da imagem.' },
  image_path: { type: 'string', description: 'Caminho local de uma imagem pra colocar no board.' },
  image_url: { type: 'string', description: 'URL de imagem pra baixar e colocar no board.' },
  license: { type: 'string', description: 'Licença da imagem (ex: CC0, PD, CC BY 4.0).' },
  source: { type: 'string', description: 'Página de origem da imagem.' },
  creator: { type: 'string' },
  x: { type: 'number' }, y: { type: 'number' },
  w: { type: 'number', description: 'Largura (padrão: note 260, image 300, text 420, frame 900).' },
  h: { type: 'number', description: 'Altura (frame). Notas/imagens calculam sozinhas.' },
  color: { type: 'string', description: 'Cor de fundo do card (CSS).' },
  near: { type: 'string', description: 'Id de item existente: posiciona ao lado dele.' },
  side: { type: 'string', enum: ['right', 'below'], description: 'Lado em relação a near.' },
  parents: { type: 'array', items: { type: 'string' }, description: 'Ids de itens que ganham seta apontando pra este.' },
};

const TOOLS = [
  {
    name: 'board_read',
    description: 'Lê o board em JSON compacto: itens (id, tipo, posição, texto, legenda, metadados), conexões e o que o usuário está selecionando/vendo agora. Use antes de editar.',
    inputSchema: { type: 'object', properties: { board: BOARD, ids: { type: 'array', items: { type: 'string' }, description: 'Só estes itens (opcional).' } } },
    run: async (a) => [text(await api(`/${b(a)}/summary${a.ids?.length ? `?ids=${a.ids.join(',')}` : ''}`))],
  },
  {
    name: 'board_snapshot',
    description: 'Renderiza o board (ou parte) em PNG pra você VER. Sem argumentos: board inteiro. ids: região desses itens. frame: um frame. view: o que o usuário está vendo agora na tela. Rótulos #id ajudam a referenciar itens.',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD,
        ids: { type: 'array', items: { type: 'string' } },
        frame: { type: 'string' },
        view: { type: 'boolean' },
        max_px: { type: 'number', description: 'Maior lado do PNG (padrão 1600). Aumente pra ver detalhes de uma imagem.' },
        labels: { type: 'boolean', description: 'Mostrar #id (padrão true).' },
      },
    },
    run: async (a) => {
      const q = new URLSearchParams();
      if (a.ids?.length) q.set('ids', a.ids.join(','));
      if (a.frame) q.set('frame', a.frame);
      if (a.view) q.set('view', '1');
      if (a.max_px) q.set('max', String(a.max_px));
      if (a.labels === false) q.set('labels', '0');
      const { buf, headers } = await api(`/${b(a)}/snapshot?${q}`);
      return [image(buf), text(`${headers.get('x-atelier-count')} itens visíveis`)];
    },
  },
  {
    name: 'board_selection',
    description: 'O que o usuário selecionou agora no board (itens completos). Use quando ele disser "isso", "essa imagem", "esses cards".',
    inputSchema: { type: 'object', properties: { board: BOARD } },
    run: async (a) => {
      const p = await api(`/${b(a)}/presence`);
      if (!p.selection?.length) return [text({ selection: [], viewport: p.viewport, note: 'nada selecionado' })];
      return [text(await api(`/${b(a)}/summary?ids=${p.selection.join(',')}`))];
    },
  },
  {
    name: 'board_add',
    description: 'Adiciona itens ao board (notas, textos, imagens, frames, cards de prompt). Sem x/y, posiciona sozinho em espaço livre: perto de near, em sequência (layout), ou na área que o usuário está vendo. Retorna os ids criados.',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD,
        items: { type: 'array', items: { type: 'object', properties: ITEM_FIELDS } },
        layout: { type: 'string', enum: ['row', 'column'], description: 'Como encadear os itens sem posição (padrão row).' },
      },
      required: ['items'],
    },
    run: async (a) => {
      const specs = [];
      for (const it of a.items) {
        const { image_path, image_url, ...s } = it;
        if (image_path) Object.assign(s, await uploadPath(b(a), image_path), { type: 'image' });
        if (image_url) Object.assign(s, { url: image_url, type: 'image' });
        specs.push(s);
      }
      const r = await api(`/${b(a)}/add`, { method: 'POST', body: { items: specs, layout: a.layout, origin: 'claude' } });
      return [text(r.items.map(({ id, type, x, y, w, h }) => ({ id, type, x, y, w, h })))];
    },
  },
  {
    name: 'board_update',
    description: 'Altera itens existentes (texto, legenda, posição, tamanho, cor, meta). Passe só os campos que mudam.',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD,
        items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' }, caption: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' }, color: { type: 'string' }, meta: { type: 'object' } }, required: ['id'] } },
      },
      required: ['items'],
    },
    run: async (a) => {
      const ops = a.items.map(({ id, ...value }) => ({ op: 'patch', kind: 'item', id, value }));
      const r = await api(`/${b(a)}/ops`, { method: 'POST', body: { ops, origin: 'claude' } });
      return [text(`${r.ops.length} item(ns) atualizados`)];
    },
  },
  {
    name: 'board_delete',
    description: 'Remove itens (e suas conexões) ou conexões pelo id.',
    inputSchema: { type: 'object', properties: { board: BOARD, ids: { type: 'array', items: { type: 'string' } }, edge_ids: { type: 'array', items: { type: 'string' } } } },
    run: async (a) => {
      const ops = [...(a.ids || []).map((id) => ({ op: 'del', kind: 'item', id })), ...(a.edge_ids || []).map((id) => ({ op: 'del', kind: 'edge', id }))];
      const r = await api(`/${b(a)}/ops`, { method: 'POST', body: { ops, origin: 'claude' } });
      return [text(`${r.ops.length} removidos`)];
    },
  },
  {
    name: 'board_connect',
    description: 'Cria setas entre itens (fluxos, origem → derivado), com rótulo opcional.',
    inputSchema: {
      type: 'object',
      properties: { board: BOARD, edges: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } }, required: ['from', 'to'] } } },
      required: ['edges'],
    },
    run: async (a) => {
      const ops = a.edges.map((e) => ({ op: 'put', kind: 'edge', value: e }));
      const r = await api(`/${b(a)}/ops`, { method: 'POST', body: { ops, origin: 'claude' } });
      return [text(r.ops.map((o) => o.value.id))];
    },
  },
  {
    name: 'refs_search',
    description: 'Busca imagens de referência com licença aberta (Openverse: Wikimedia, museus, Flickr CC). Devolve uma folha de contato numerada pra você ver e a lista com url/licença. Depois use board_add com image_url + license + source.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Busca em inglês funciona melhor.' },
        n: { type: 'number', description: 'Quantidade (máx 20, padrão 12).' },
        commercial: { type: 'boolean', description: 'Só licenças que permitem uso comercial.' },
        page: { type: 'number' },
      },
      required: ['query'],
    },
    run: async (a) => {
      const q = new URLSearchParams({ q: a.query, n: String(a.n || 12), sheet: '1', page: String(a.page || 1) });
      if (a.commercial) q.set('commercial', '1');
      const r = await api(`/refs?${q}`);
      const list = r.results.map((x, i) => ({ i, title: x.title, license: x.license, creator: x.creator, provider: x.provider, url: x.url, source: x.source }));
      return [...(r.sheet ? [image(Buffer.from(r.sheet, 'base64'))] : []), text(list)];
    },
  },
  {
    name: 'image_generate',
    description: 'Gera uma imagem com o Gemini e coloca no board, com setas das referências até o resultado. refs: ids de imagens do board usadas como referência (pose, estilo, objeto). Para editar uma imagem existente, passe-a em refs e descreva a mudança. Falha se não houver GEMINI_API_KEY: nesse caso crie um card "prompt" com board_add pro usuário gerar manualmente.',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD,
        prompt: { type: 'string' },
        refs: { type: 'array', items: { type: 'string' } },
        aspect: { type: 'string', description: 'Ex: 1:1, 3:4, 4:3, 9:16, 16:9.' },
        caption: { type: 'string' },
        near: { type: 'string' },
        side: { type: 'string', enum: ['right', 'below'] },
        w: { type: 'number' },
        prompt_card: { type: 'string', description: 'Id do card de prompt de origem (opcional).' },
      },
      required: ['prompt'],
    },
    run: async (a) => {
      const r = await api(`/${b(a)}/generate`, {
        method: 'POST',
        body: { prompt: a.prompt, refs: a.refs || [], aspect: a.aspect, caption: a.caption, near: a.near, side: a.side, w: a.w, promptCard: a.prompt_card, origin: 'claude' },
      });
      const snap = await api(`/${b(a)}/snapshot?ids=${r.item.id}&labels=0&max=1024`);
      return [image(snap.buf), text({ id: r.item.id, model_text: r.text || undefined })];
    },
  },
];

TOOLS.push(...featureTools);
const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
const toolCtx = { api, b, text, image, uploadPath };

function reply(id, result) { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`); }
function fail(id, code, message) { process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notificação
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: params?.protocolVersion || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'atelier', version: '0.1.0' },
      instructions: 'Atelier: board visual compartilhado com o usuário (aberto em http://localhost:' + PORT + '). Leia com board_read/board_snapshot antes de mexer; prefira posicionamento automático; registre licença e fonte de toda referência externa.',
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (method === 'tools/call') {
    const tool = byName[params?.name];
    if (!tool) return fail(id, -32602, `ferramenta desconhecida: ${params?.name}`);
    try {
      return reply(id, { content: await tool.run(params.arguments || {}, toolCtx) });
    } catch (e) {
      return reply(id, { content: [text(`Erro: ${e.message}`)], isError: true });
    }
  }
  return fail(id, -32601, `método não suportado: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, 'parse error'); }
  handle(msg).catch((e) => { log(e); if (msg.id !== undefined) fail(msg.id, -32603, e.message); });
});
rl.on('close', () => process.exit(0));
