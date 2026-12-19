// História: fichas de personagem e cenas numeradas.
// Tipos `character` e `scene`, snapshot SVG de ambos e ferramentas MCP
// (character_upsert, scene_upsert, story_outline, story_arrange).
import { registerItemType, registerRenderer, registerTool } from '../registry.js';
import { estimateTextHeight, newId, GAP } from '../board.js';

const CHAR_W = 340;
const SCENE_W = 300;
const PORTRAIT = { w: 92, h: 116 };
const PAD = 18;
// resvg usa a primeira família que encontrar: Liberation Serif vem antes.
const SERIF = "'Liberation Serif', 'DejaVu Serif', Georgia, serif";

// Traços podem chegar como lista ou como texto separado por vírgula (edição inline).
export const traitsOf = (d) => (Array.isArray(d?.traits) ? d.traits : String(d?.traits || '').split(/[,;\n]/))
  .map((t) => String(t).trim()).filter(Boolean);
const paletteOf = (d) => (Array.isArray(d?.palette) ? d.palette : []).filter((c) => /^#[0-9a-f]{3,8}$/i.test(String(c)));
const chipRows = (traits, w) => {
  if (!traits.length) return 0;
  let rows = 1, x = 0;
  for (const t of traits) {
    const cw = t.length * 6.6 + 22;
    if (x && x + cw > w) { rows++; x = 0; }
    x += cw + 6;
  }
  return rows;
};

// Alturas estimadas (o navegador mede e corrige quando o board está aberto).
function characterHeight(it) {
  const d = it.data || {};
  const nameLines = Math.max(1, Math.ceil(String(d.name || '').length / 14));
  const head = Math.max(PORTRAIT.h, 34 * nameLines + 26 + (paletteOf(d).length ? 26 : 0));
  const summary = d.summary ? estimateTextHeight(d.summary, CHAR_W, 13.5, PAD) - PAD * 2 + 14 : 0;
  const chips = chipRows(traitsOf(d), CHAR_W - PAD * 2) * 28;
  return Math.round(PAD + head + summary + (chips ? chips + 12 : 0) + PAD);
}
function sceneHeight(it) {
  const d = it.data || {};
  const w = it.w || SCENE_W;
  const title = Math.max(1, Math.ceil(String(d.title || '').length / Math.floor((w - PAD * 2) / 12))) * 30;
  const text = d.text ? estimateTextHeight(d.text, w, 13.5, PAD) - PAD * 2 + 10 : 0;
  const cast = (d.characters || []).length ? 42 : 0;
  return Math.round(PAD + 20 + title + text + cast + PAD);
}

registerItemType('character', { w: CHAR_W, h: (it) => characterHeight(it) });
registerItemType('scene', { w: SCENE_W, h: (it) => sceneHeight(it) });

// ---------- snapshot ----------
function portraitHref(board, src) {
  if (!src) return null;
  try {
    const { buf, mime } = board.readAsset(src);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch { return null; }
}

function silhouette(x, y, w, h) {
  const cx = x + w / 2;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#efe8dc"/>`
    + `<circle cx="${cx}" cy="${y + h * 0.4}" r="${w * 0.17}" fill="none" stroke="#b9ab97" stroke-width="1.4"/>`
    + `<path d="M${x + w * 0.2} ${y + h} C${x + w * 0.22} ${y + h * 0.66} ${x + w * 0.78} ${y + h * 0.66} ${x + w * 0.8} ${y + h}" fill="none" stroke="#b9ab97" stroke-width="1.4"/>`;
}

function serifText(lines, x, y, fs, color, ctx, italic = false) {
  return lines.map((l, i) => `<text x="${x}" y="${y + fs + i * fs * 1.12}" font-size="${fs}" fill="${color}" font-family="${SERIF}"${italic ? ' font-style="italic"' : ''}>${ctx.esc(l)}</text>`).join('');
}

function card(it, h, by, ctx) {
  return `<rect x="${it.x}" y="${it.y + 3}" width="${it.w}" height="${h}" rx="3" fill="#3c2612" fill-opacity="0.12"/>`
    + `<rect x="${it.x}" y="${it.y}" width="${it.w}" height="${h}" rx="3" fill="#fffdf8" stroke="${by ? '#c9cbf2' : '#e4ddd0'}" stroke-width="1"/>`
    + (by ? `<path d="M${it.x + 1.5} ${it.y + 6} V${it.y + h - 6}" stroke="${ctx.CLAUDE}" stroke-width="3" stroke-linecap="round"/>` : '');
}

registerRenderer('character', (it, ctx) => {
  const d = it.data || {};
  const by = it.author === 'claude';
  const out = [];
  const px = it.x + PAD, py = it.y + PAD;
  const href = portraitHref(ctx.board, d.portrait);
  if (href) {
    out.push(`<clipPath id="pc-${it.id}"><rect x="${px}" y="${py}" width="${PORTRAIT.w}" height="${PORTRAIT.h}" rx="2"/></clipPath>`);
    out.push(`<image x="${px}" y="${py}" width="${PORTRAIT.w}" height="${PORTRAIT.h}" href="${href}" preserveAspectRatio="xMidYMid slice" clip-path="url(#pc-${it.id})"/>`);
  } else out.push(silhouette(px, py, PORTRAIT.w, PORTRAIT.h));
  const tx = px + PORTRAIT.w + 16, tw = it.w - PAD - (tx - it.x);
  const nameLines = ctx.wrap(d.name || 'Sem nome', tw, 24).slice(0, 3);
  out.push(serifText(nameLines, tx, py - 4, 30, ctx.INK, ctx));
  let y = py + nameLines.length * 33.6 + 4;
  if (d.role) {
    out.push(`<text x="${tx}" y="${y + 10}" font-size="10" letter-spacing="1.6" fill="#74685b" font-family="${ctx.FONT}">${ctx.esc(String(d.role).toUpperCase())}</text>`);
    y += 22;
  }
  paletteOf(d).slice(0, 8).forEach((c, i) => {
    out.push(`<circle cx="${tx + 7 + i * 20}" cy="${y + 10}" r="7" fill="${ctx.esc(c)}" stroke="#2a2420" stroke-opacity="0.15"/>`);
  });
  y = Math.max(py + PORTRAIT.h, y + (paletteOf(d).length ? 22 : 0)) + 14;
  if (d.summary) {
    const lines = ctx.wrap(d.summary, it.w - PAD * 2, 13.5);
    out.push(ctx.textBlock(lines, px, y - 4, 13.5, '#3a322b'));
    y += lines.length * 13.5 * 1.45 + 10;
  }
  let cx = px;
  for (const t of traitsOf(d)) {
    const cw = t.length * 6.9 + 22;
    if (cx > px && cx + cw > it.x + it.w - PAD) { cx = px; y += 28; }
    out.push(`<rect x="${cx}" y="${y}" width="${cw}" height="22" rx="11" fill="none" stroke="#2a2420" stroke-opacity="0.2"/>`);
    out.push(`<text x="${cx + 11}" y="${y + 15}" font-size="11.5" fill="#4a4038" font-family="${ctx.FONT}">${ctx.esc(t)}</text>`);
    cx += cw + 6;
  }
  if (traitsOf(d).length) y += 22;
  // Altura medida pelo navegador; cresce se o texto renderizado aqui ocupar mais.
  const h = Math.max(it.h || characterHeight(it), y - it.y + PAD);
  out.unshift(card(it, h, by, ctx));
  out.push(ctx.aiBadge(it, it.x + 12, it.y - 9));
  return out.join('');
});

registerRenderer('scene', (it, ctx) => {
  const d = it.data || {};
  const by = it.author === 'claude';
  const out = [];
  const x = it.x + PAD;
  let y = it.y + PAD;
  out.push(serifText([`Cena ${d.order ?? '?'}`], x, y - 6, 16, '#8a7a66', ctx, true));
  if (d.beat) out.push(`<text x="${it.x + it.w - PAD}" y="${y + 7}" text-anchor="end" font-size="9.5" letter-spacing="1.5" fill="#9a6b1c" font-family="${ctx.FONT}">${ctx.esc(String(d.beat).toUpperCase())}</text>`);
  y += 20;
  const title = ctx.wrap(d.title || 'Sem título', it.w - PAD * 2, 21);
  out.push(serifText(title, x, y - 4, 25, ctx.INK, ctx));
  y += title.length * 28 + 8;
  if (d.text) {
    const lines = ctx.wrap(d.text, it.w - PAD * 2, 13.5);
    out.push(ctx.textBlock(lines, x, y - 4, 13.5, '#3a322b'));
    y += lines.length * 13.5 * 1.45 + 10;
  }
  const { items } = ctx.board.state;
  const cast = (d.characters || []).map((id) => items[id]).filter((c) => c?.type === 'character');
  cast.slice(0, 8).forEach((c, i) => {
    const cx = x + 14 + i * 26, cy = y + 16;
    const href = portraitHref(ctx.board, c.data?.portrait);
    out.push(`<circle cx="${cx}" cy="${cy}" r="14" fill="#efe8dc" stroke="#fffdf8" stroke-width="2"/>`);
    if (href) {
      out.push(`<clipPath id="av-${it.id}-${i}"><circle cx="${cx}" cy="${cy}" r="13"/></clipPath>`);
      out.push(`<image x="${cx - 13}" y="${cy - 13}" width="26" height="26" href="${href}" preserveAspectRatio="xMidYMid slice" clip-path="url(#av-${it.id}-${i})"/>`);
    } else out.push(`<text x="${cx}" y="${cy + 5}" text-anchor="middle" font-size="14" fill="#5b4f43" font-family="${SERIF}">${ctx.esc(initials(c.data?.name))}</text>`);
  });
  if (cast.length) {
    const names = cast.map((c) => c.data?.name || '?').join(', ');
    out.push(`<text x="${x + 14 + Math.min(cast.length, 8) * 26 + 2}" y="${y + 20}" font-size="11" fill="#74685b" font-family="${ctx.FONT}">${ctx.esc(names.length > 34 ? `${names.slice(0, 33)}…` : names)}</text>`);
    y += 32;
  }
  out.unshift(card(it, Math.max(it.h || sceneHeight(it), y - it.y + PAD), by, ctx));
  out.push(ctx.aiBadge(it, it.x + 12, it.y - 9));
  return out.join('');
});

export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

// ---------- MCP ----------
const BOARD = { type: 'string', description: 'Nome do board (padrão: main).' };
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const characters = (state) => Object.values(state.items).filter((i) => i.type === 'character');
const scenes = (state) => Object.values(state.items).filter((i) => i.type === 'scene')
  .sort((a, b) => (Number(a.data?.order) || 0) - (Number(b.data?.order) || 0) || a.x - b.x);

function findCharacter(state, ref) {
  if (!ref) return null;
  const byId = state.items[ref];
  if (byId?.type === 'character') return byId;
  const n = norm(ref);
  const list = characters(state);
  return list.find((c) => norm(c.data?.name) === n)
    || list.find((c) => norm(c.data?.name).split(/\s+/).includes(n))
    || null;
}

async function resolvePortrait(a, ctx, state) {
  if (a.portrait_item) {
    const it = state.items[a.portrait_item];
    if (!it?.src) throw new Error(`portrait_item ${a.portrait_item} não é uma imagem do board`);
    return it.src;
  }
  if (a.image_path) return (await ctx.uploadPath(ctx.b(a), a.image_path)).src;
  if (a.image_url) {
    const { fetchImage } = await import('../services.js');
    const img = await fetchImage(a.image_url);
    return (await ctx.api(`/${ctx.b(a)}/assets`, { method: 'POST', raw: img.buf, type: img.mime })).src;
  }
  return undefined;
}

async function ops(ctx, a, list) {
  return ctx.api(`/${ctx.b(a)}/ops`, { method: 'POST', body: { ops: list, origin: 'claude' } });
}

registerTool({
  name: 'character_upsert',
  description: 'Cria ou atualiza uma FICHA DE PERSONAGEM no board (retrato, nome, papel, resumo, traços, paleta). Use em worldbuilding, roteiro, personagens de jogo, mascotes, personas: sempre que a conversa definir quem é alguém da história. Sem id, procura personagem com o mesmo nome e atualiza; se não houver, cria. Retrato: portrait_item (id de imagem já no board, ex: uma gerada com image_generate), image_path ou image_url. Passe só os campos que mudam ao atualizar.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      id: { type: 'string', description: 'Id do personagem a atualizar (opcional).' },
      name: { type: 'string' },
      role: { type: 'string', description: 'Papel curto: protagonista, mentora, antagonista, NPC ferreiro...' },
      summary: { type: 'string', description: 'Duas ou três frases: quem é, o que quer, o que esconde.' },
      traits: { type: 'array', items: { type: 'string' }, description: 'Traços curtos (visuais e de personalidade).' },
      palette: { type: 'array', items: { type: 'string' }, description: 'Cores-chave em hex (#rrggbb).' },
      portrait_item: { type: 'string', description: 'Id de uma imagem do board pra usar como retrato.' },
      image_path: { type: 'string' },
      image_url: { type: 'string' },
      near: { type: 'string', description: 'Id de item: cria ao lado dele.' },
      side: { type: 'string', enum: ['right', 'below'] },
    },
  },
  run: async (a, ctx) => {
    const state = await ctx.api(`/${ctx.b(a)}`);
    const cur = a.id ? state.items[a.id] : findCharacter(state, a.name);
    if (a.id && cur?.type !== 'character') throw new Error(`personagem ${a.id} não encontrado`);
    const data = {};
    for (const k of ['name', 'role', 'summary']) if (a[k] != null) data[k] = String(a[k]);
    // Achado pelo nome: não reescreve o nome (evita trocar "Tomo" por "tomo").
    if (cur && !a.id) delete data.name;
    if (a.traits) data.traits = traitsOf({ traits: a.traits });
    if (a.palette) data.palette = paletteOf({ palette: a.palette });
    const portrait = await resolvePortrait(a, ctx, state);
    if (portrait) data.portrait = portrait;
    if (cur) {
      const h = characterHeight({ ...cur, data: { ...cur.data, ...data } });
      await ops(ctx, a, [{ op: 'patch', kind: 'item', id: cur.id, value: { data, h: Math.max(h, cur.h || 0) } }]);
      return [ctx.text({ id: cur.id, updated: Object.keys(data) })];
    }
    if (!data.name) throw new Error('name é obrigatório pra criar um personagem');
    const spec = { type: 'character', data, near: a.near, side: a.side };
    if (!a.near) {
      // Elenco fica junto: ao lado do último personagem criado.
      const last = characters(state).sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0))[0];
      if (last) spec.near = last.id;
    }
    const r = await ctx.api(`/${ctx.b(a)}/add`, { method: 'POST', body: { items: [spec], origin: 'claude' } });
    const it = r.items[0];
    return [ctx.text({ id: it.id, created: true, x: it.x, y: it.y })];
  },
});

registerTool({
  name: 'scene_upsert',
  description: 'Cria ou atualiza uma CENA numerada da história (título, texto, personagens presentes, beat). Use pra estruturar narrativa, roteiro, storyboard, quest de jogo, sequência de um vídeo. characters aceita ids ou nomes de personagens já criados com character_upsert. Sem id, cria; sem order, vira a próxima cena. Cenas novas ficam em sequência ao lado da anterior. Depois de várias cenas, use story_arrange pra organizar.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      id: { type: 'string', description: 'Id da cena a atualizar (opcional).' },
      order: { type: 'number', description: 'Número da cena (1, 2, 3...). Padrão: última + 1.' },
      title: { type: 'string' },
      text: { type: 'string', description: 'O que acontece. Curto: 1 a 4 frases.' },
      characters: { type: 'array', items: { type: 'string' }, description: 'Ids ou nomes dos personagens em cena.' },
      beat: { type: 'string', description: 'Função na estrutura: abertura, incidente, virada, clímax, desfecho...' },
      near: { type: 'string' },
      side: { type: 'string', enum: ['right', 'below'] },
    },
  },
  run: async (a, ctx) => {
    const state = await ctx.api(`/${ctx.b(a)}`);
    const cur = a.id ? state.items[a.id] : null;
    if (a.id && cur?.type !== 'scene') throw new Error(`cena ${a.id} não encontrada`);
    const data = {};
    for (const k of ['title', 'text', 'beat']) if (a[k] != null) data[k] = String(a[k]);
    if (a.order != null) data.order = Number(a.order);
    const missing = [];
    if (a.characters) {
      data.characters = [];
      for (const ref of a.characters) {
        const c = findCharacter(state, ref);
        if (c) { if (!data.characters.includes(c.id)) data.characters.push(c.id); } else missing.push(ref);
      }
    }
    const note = missing.length ? { not_found: missing, hint: 'crie com character_upsert e chame scene_upsert de novo com o id da cena' } : {};
    if (cur) {
      const h = sceneHeight({ ...cur, data: { ...cur.data, ...data } });
      await ops(ctx, a, [{ op: 'patch', kind: 'item', id: cur.id, value: { data, h: Math.max(h, cur.h || 0) } }]);
      return [ctx.text({ id: cur.id, updated: Object.keys(data), ...note })];
    }
    const list = scenes(state);
    if (data.order == null) data.order = list.reduce((m, s) => Math.max(m, Number(s.data?.order) || 0), 0) + 1;
    if (!data.title) data.title = `Cena ${data.order}`;
    const spec = { type: 'scene', data, near: a.near, side: a.side };
    if (!a.near && list.length) {
      // Ao lado da cena anterior na ordem (ou antes da primeira, se for a menor).
      const prev = [...list].reverse().find((s) => (Number(s.data?.order) || 0) <= data.order) || list[0];
      spec.near = prev.id;
    }
    const r = await ctx.api(`/${ctx.b(a)}/add`, { method: 'POST', body: { items: [spec], origin: 'claude' } });
    const it = r.items[0];
    return [ctx.text({ id: it.id, order: data.order, created: true, ...note })];
  },
});

registerTool({
  name: 'story_outline',
  description: 'Resumo da história no board: personagens (nome, papel, traços) e cenas em ordem com quem aparece em cada uma. Use antes de continuar uma narrativa, checar coerência, ou escrever a partir do que o usuário montou.',
  inputSchema: { type: 'object', properties: { board: BOARD } },
  run: async (a, ctx) => {
    const state = await ctx.api(`/${ctx.b(a)}`);
    const cast = characters(state);
    const sc = scenes(state);
    if (!cast.length && !sc.length) return [ctx.text('Nenhum personagem ou cena neste board ainda.')];
    const name = (id) => state.items[id]?.data?.name || `#${id}`;
    const lines = [`# Personagens (${cast.length})`];
    for (const c of cast) {
      const d = c.data || {};
      const tr = traitsOf(d);
      lines.push(`- ${d.name || 'Sem nome'} #${c.id}${d.role ? ` — ${d.role}` : ''}${d.portrait ? ' [retrato]' : ''}`);
      if (d.summary) lines.push(`  ${d.summary}`);
      if (tr.length) lines.push(`  traços: ${tr.join(', ')}`);
      if (paletteOf(d).length) lines.push(`  paleta: ${paletteOf(d).join(' ')}`);
    }
    lines.push('', `# Cenas (${sc.length})`);
    for (const s of sc) {
      const d = s.data || {};
      const who = (d.characters || []).map(name);
      lines.push(`${d.order ?? '?'}. ${d.title || 'Sem título'} #${s.id}${d.beat ? ` [${d.beat}]` : ''}${who.length ? ` — com ${who.join(', ')}` : ''}`);
      if (d.text) lines.push(`   ${d.text.replace(/\n/g, '\n   ')}`);
    }
    return [ctx.text(lines.join('\n'))];
  },
});

registerTool({
  name: 'story_arrange',
  description: 'Organiza as cenas da esquerda pra direita pela ordem dentro de um frame "História" (cria o frame se não existir) e liga cenas consecutivas com setas. with_cast: põe as fichas de personagem numa fileira acima das cenas. Use depois de criar ou reordenar cenas.',
  inputSchema: {
    type: 'object',
    properties: {
      board: BOARD,
      per_row: { type: 'number', description: 'Cenas por linha antes de quebrar (padrão 5).' },
      with_cast: { type: 'boolean', description: 'Incluir os personagens no frame, acima das cenas (padrão false).' },
    },
  },
  run: async (a, ctx) => {
    const state = await ctx.api(`/${ctx.b(a)}`);
    const sc = scenes(state);
    if (!sc.length) throw new Error('nenhuma cena no board; crie com scene_upsert');
    const cast = a.with_cast ? characters(state) : [];
    const perRow = Math.max(1, Math.min(12, Number(a.per_row) || 5));
    const gapX = 56, gapY = 64, inset = 48;
    let frame = Object.values(state.items).find((i) => i.type === 'frame' && norm(i.text) === 'historia');

    // Tamanho do conteúdo.
    const castH = cast.length ? Math.max(...cast.map((c) => c.h || 200)) : 0;
    const castW = cast.reduce((w, c) => w + c.w, 0) + Math.max(0, cast.length - 1) * 32;
    const rows = [];
    for (let i = 0; i < sc.length; i += perRow) rows.push(sc.slice(i, i + perRow));
    const rowW = rows.map((r) => r.reduce((w, s) => w + s.w, 0) + (r.length - 1) * gapX);
    const rowH = rows.map((r) => Math.max(...r.map((s) => s.h || 160)));
    const contentW = Math.max(castW, ...rowW);
    const contentH = (cast.length ? castH + gapY : 0) + rowH.reduce((h, x) => h + x, 0) + (rows.length - 1) * gapY;
    const fw = contentW + inset * 2, fh = contentH + inset * 2;

    // Origem: frame existente, ou onde as cenas já estão (se não colidir com outras coisas).
    const mine = new Set([...sc, ...cast].map((i) => i.id));
    if (frame) mine.add(frame.id);
    let ox, oy;
    if (frame) ({ x: ox, y: oy } = frame);
    else {
      ox = Math.min(...sc.map((s) => s.x)) - inset;
      oy = Math.min(...sc.map((s) => s.y)) - inset - (cast.length ? castH + gapY : 0);
      const others = Object.values(state.items).filter((i) => !mine.has(i.id) && i.type !== 'frame');
      const hit = (x, y) => others.some((o) => x < o.x + o.w + GAP && x + fw + GAP > o.x && y - 40 < o.y + (o.h || 0) + GAP && y + fh + GAP > o.y);
      if (hit(ox, oy)) {
        const all = Object.values(state.items).filter((i) => !mine.has(i.id));
        oy = Math.max(...all.map((i) => i.y + (i.h || 0) + (i.type === 'image' ? 44 : 0))) + 120;
        ox = Math.min(...all.map((i) => i.x));
      }
    }
    const list = [];
    if (frame) list.push({ op: 'patch', kind: 'item', id: frame.id, value: { w: Math.max(frame.w, fw), h: Math.max(frame.h, fh) } });
    else {
      frame = { id: newId(), type: 'frame', text: 'História', x: Math.round(ox), y: Math.round(oy), w: fw, h: fh, z: 0, author: 'claude', createdAt: Date.now() };
      list.push({ op: 'put', kind: 'item', value: frame });
    }
    let y = oy + inset;
    if (cast.length) {
      let x = ox + inset;
      for (const c of cast) { list.push({ op: 'patch', kind: 'item', id: c.id, value: { x: Math.round(x), y: Math.round(y) } }); x += c.w + 32; }
      y += castH + gapY;
    }
    rows.forEach((r, ri) => {
      let x = ox + inset;
      for (const s of r) { list.push({ op: 'patch', kind: 'item', id: s.id, value: { x: Math.round(x), y: Math.round(y) } }); x += s.w + gapX; }
      y += rowH[ri] + gapY;
    });

    // Setas: remove as antigas da história e liga as consecutivas.
    const ids = new Set(sc.map((s) => s.id));
    for (const e of Object.values(state.edges)) {
      if (e.role === 'story' || (ids.has(e.from) && ids.has(e.to) && !e.label)) list.push({ op: 'del', kind: 'edge', id: e.id });
    }
    for (let i = 1; i < sc.length; i++) list.push({ op: 'put', kind: 'edge', value: { id: newId(), from: sc[i - 1].id, to: sc[i].id, role: 'story' } });

    await ops(ctx, a, list);
    return [ctx.text({ frame: frame.id, scenes: sc.map((s) => s.id), cast: cast.map((c) => c.id), arrows: sc.length - 1 })];
  },
});
