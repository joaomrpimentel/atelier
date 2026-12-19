// Atelier — canvas infinito colaborativo (vanilla JS).
const params = new URLSearchParams(location.search);
const BOARD = params.get('b') || 'main';
const CAPTION_H = 44;

const $ = (s) => document.querySelector(s);
const vp = $('#viewport');
const world = $('#world');
const edgeLayer = $('#edge-layer');
const marqueeEl = $('#marquee');

let state = { items: {}, edges: {} };
let cam = JSON.parse(localStorage.getItem(`cam:${BOARD}`) || 'null') || { x: innerWidth / 2, y: innerHeight / 2, z: 1 };
let tool = 'select';
let selected = new Set();
let selectedEdge = null;
let editing = null; // { id, field, el, isNew }
let arrowFrom = null;
let spaceDown = false;
let config = { gemini: { enabled: false } };
const els = new Map();

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const assetUrl = (src) => `/api/${encodeURIComponent(BOARD)}/${src}`;

// ---------- API ----------
async function api(path, { method = 'GET', body, raw, type } = {}) {
  const opts = { method, headers: {} };
  if (raw) { opts.body = raw; opts.headers['content-type'] = type || 'application/octet-stream'; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const r = await fetch(`/api${path}`, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const bapi = (p, o) => api(`/${encodeURIComponent(BOARD)}${p}`, o);

function sendOps(ops) {
  if (!ops.length) return;
  applyOps(ops.map((o) => {
    if (o.op !== 'patch') return o;
    const cur = state.items[o.id] || {};
    const value = { ...cur, ...o.value };
    if (o.value.meta) value.meta = { ...cur.meta, ...o.value.meta };
    if (o.value.data) value.data = { ...cur.data, ...o.value.data };
    return { ...o, op: 'put', value };
  }), 'local');
  bapi('/ops', { method: 'POST', body: { ops, origin: 'user' } }).catch((e) => toast(e.message, 'err'));
}
const patch = (id, value) => ({ op: 'patch', kind: 'item', id, value });

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3200);
}

// ---------- câmera ----------
function applyCam() {
  world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`;
  vp.style.backgroundPosition = `${cam.x}px ${cam.y}px`;
  vp.style.backgroundSize = `${512 * cam.z}px ${512 * cam.z}px`;
  $('#zoom-label').textContent = `${Math.round(cam.z * 100)}%`;
  clearTimeout(applyCam.t);
  applyCam.t = setTimeout(() => {
    localStorage.setItem(`cam:${BOARD}`, JSON.stringify(cam));
    postPresence();
  }, 400);
}
const toWorld = (cx, cy) => ({ x: (cx - cam.x) / cam.z, y: (cy - cam.y) / cam.z });
function zoomAt(cx, cy, f) {
  const nz = Math.min(4, Math.max(0.05, cam.z * f));
  cam.x = cx - ((cx - cam.x) * nz) / cam.z;
  cam.y = cy - ((cy - cam.y) * nz) / cam.z;
  cam.z = nz;
  applyCam();
}
function fitView(items = Object.values(state.items)) {
  if (!items.length) { cam = { x: innerWidth / 2, y: innerHeight / 2, z: 1 }; return applyCam(); }
  const bb = bboxOf(items);
  const z = Math.min(2, Math.max(0.05, Math.min((innerWidth - 140) / bb.w, (innerHeight - 200) / bb.h)));
  cam = { z, x: innerWidth / 2 - (bb.x + bb.w / 2) * z, y: innerHeight / 2 - (bb.y + bb.h / 2) * z };
  applyCam();
}
function viewCenter() { return toWorld(innerWidth / 2, innerHeight / 2); }

function postPresence() {
  const tl = toWorld(0, 0);
  bapi('/presence', {
    method: 'POST',
    body: { selection: [...selected], viewport: { x: Math.round(tl.x), y: Math.round(tl.y), w: Math.round(innerWidth / cam.z), h: Math.round(innerHeight / cam.z) } },
  }).catch(() => {});
}
function setSelection(ids) {
  selected = new Set(ids);
  selectedEdge = null;
  render();
  clearTimeout(setSelection.t);
  setSelection.t = setTimeout(postPresence, 150);
}

// ---------- geometria ----------
function boxOf(it) {
  const el = els.get(it.id);
  const fixed = it.type === 'image' || it.type === 'frame' || types[it.type]?.autoHeight === false;
  const h = fixed || !el ? it.h : el.offsetHeight;
  return { x: it.x, y: it.y, w: it.w, h };
}
function bboxOf(items) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const it of items) {
    const b = boxOf(it);
    const h = b.h + (it.type === 'image' ? CAPTION_H : 0);
    const top = b.y - (it.type === 'frame' ? 44 : it.type === 'text' ? 24 : 0);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, top); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
function edgePoint(r, tx, ty) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const t = Math.min(dx ? r.w / 2 / Math.abs(dx) : Infinity, dy ? r.h / 2 / Math.abs(dy) : Infinity, 1);
  return [cx + dx * t, cy + dy * t];
}
const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

// ---------- render ----------
function applyOps(ops, origin) {
  const touched = [];
  for (const o of ops) {
    if (o.kind === 'edge') {
      if (o.op === 'del') delete state.edges[o.id];
      else state.edges[o.value.id] = o.value;
    } else if (o.op === 'del') {
      delete state.items[o.id];
      selected.delete(o.id);
    } else {
      if (editing?.id === o.value.id && origin !== 'local') continue; // não atropela edição em curso
      state.items[o.value.id] = o.value;
      touched.push(o.value.id);
    }
  }
  render();
  if (origin === 'claude') {
    for (const id of touched) els.get(id)?.classList.remove('flash'), void els.get(id)?.offsetWidth, els.get(id)?.classList.add('flash');
    const n = ops.filter((o) => o.op !== 'del' && o.kind !== 'edge').length;
    if (n) toast(`Claude mexeu em ${n} item${n > 1 ? 's' : ''}`, 'claude');
  }
}

// ---------- extensões (public/features/*.js) ----------
// types[name] = { build(el, it, atelier), sig?(it), autoHeight?: bool (padrão true), resizeH?: bool }
const types = {};
const customTools = {}; // id -> { create(p) -> spec | Promise<spec>, edit?: 'text' }

function badgeHtml(it) {
  const ai = aiSource(it);
  if (!ai) return '';
  const tip = ai.kind === 'gemini' && it.meta?.prompt ? `Gerado pelo Gemini. Prompt: ${it.meta.prompt}` : `Criado pelo ${ai.label}`;
  return `<span class="badge ${ai.kind}" title="${esc(tip)}"><i></i>${ai.label}</span>`;
}

function contentSig(it) {
  const def = types[it.type];
  if (def) return def.sig ? def.sig(it) : JSON.stringify([it.text, it.caption, it.src, it.data, it.meta, it.author]);
  return JSON.stringify([it.type, it.text, it.caption, it.src, it.meta?.license, it.meta?.model, it.meta?.said, it.author, config.gemini.enabled]);
}

// Origem IA: imagem gerada (Gemini, via API ou app) ou item criado pelo Claude.
function aiSource(it) {
  if (it.meta?.model) return { kind: 'gemini', label: 'Gemini' };
  if (it.author === 'claude') return { kind: 'claude', label: 'Claude' };
  return null;
}

function buildContent(el, it) {
  if (types[it.type]) return types[it.type].build(el, it, window.atelier);
  const ai = aiSource(it);
  const tip = ai?.kind === 'gemini' && it.meta?.prompt ? `Gerado pelo Gemini. Prompt: ${it.meta.prompt}` : ai ? `Criado pelo ${ai.label}` : '';
  const badge = ai ? `<span class="badge ${ai.kind}" title="${esc(tip)}"><i></i>${ai.label}</span>` : '';
  if (it.type === 'image') {
    const lic = it.meta?.license && !String(it.caption || '').includes(it.meta.license) ? ` <span class="lic">(${esc(it.meta.license)})</span>` : '';
    el.innerHTML = `<div class="img">${badge}<img src="${esc(assetUrl(it.src))}" alt="" draggable="false"></div><div class="cap" data-field="caption">${esc(it.caption || '')}${lic}</div><div class="rz"></div>`;
  } else if (it.type === 'frame') {
    el.innerHTML = `<div class="ftitle" data-field="text">${esc(it.text || 'Frame')}</div>${badge}<div class="rz"></div>`;
  } else if (it.type === 'prompt') {
    // Tradução visível: o que a pessoa disse → o prompt que vai pra IA.
    const said = it.meta?.said ? `<div class="psaid"><div class="plabel">VOCÊ DISSE</div><div class="said">${esc(it.meta.said)}</div></div>` : '';
    el.innerHTML = `${badge}${said}<div class="plabel">${said ? 'PRA IA' : 'PROMPT'}</div><div class="body" data-field="text">${esc(it.text)}</div>
      <div class="pbtns"><button data-act="copy">Copiar</button><button data-act="gen" ${config.gemini.enabled ? '' : 'disabled title="Configure GEMINI_API_KEY no .env, ou gere no app do Gemini e solte a imagem aqui"'}>Gerar</button></div><div class="rz"></div>`;
  } else {
    el.innerHTML = `${badge}<div class="body" data-field="text">${esc(it.text)}</div><div class="rz"></div>`;
  }
}

function renderItem(it) {
  let el = els.get(it.id);
  if (!el) {
    el = document.createElement('div');
    el.dataset.id = it.id;
    world.append(el);
    els.set(it.id, el);
  }
  el.className = `item ${it.type}${aiSource(it) ? ` ai ai-${aiSource(it).kind}` : ''}${selected.has(it.id) ? ' selected' : ''}${arrowFrom === it.id ? ' arrow-from' : ''}`;
  if (editing?.id !== it.id) {
    const sig = contentSig(it);
    if (el._sig !== sig) { buildContent(el, it); el._sig = sig; }
  }
  el.style.left = `${it.x}px`;
  el.style.top = `${it.y}px`;
  el.style.width = `${it.w}px`;
  el.style.zIndex = it.type === 'frame' ? 0 : 2 + (it.z || 0);
  if (it.type === 'image') {
    el.querySelector('.img').style.height = `${it.h}px`;
    el.querySelector(".rz").style.top = `${it.h + 2}px`;
  } else if (it.type === 'frame' || types[it.type]?.autoHeight === false) {
    el.style.height = `${it.h}px`;
  }
  if (it.color && it.type !== 'image') el.style.background = it.color;
}

function renderEdges() {
  const { items } = state;
  edgeLayer.innerHTML = Object.values(state.edges).map((e) => {
    const a = items[e.from], b = items[e.to];
    if (!a || !b) return '';
    const ra = boxOf(a), rb = boxOf(b);
    const [x1, y1] = edgePoint(ra, rb.x + rb.w / 2, rb.y + rb.h / 2);
    const [x2, y2] = edgePoint(rb, ra.x + ra.w / 2, ra.y + ra.h / 2);
    const label = e.label ? `<text x="${(x1 + x2) / 2 + 6}" y="${(y1 + y2) / 2 - 6}">${esc(e.label)}</text>` : '';
    return `<g data-edge="${e.id}" class="${selectedEdge === e.id ? 'sel' : ''}"><line class="vis" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" marker-end="url(#arr)"/><line class="hit" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>${label}</g>`;
  }).join('');
}

function render() {
  for (const [id, el] of els) if (!state.items[id]) { el.remove(); els.delete(id); }
  for (const it of Object.values(state.items)) renderItem(it);
  renderEdges();
  requestAnimationFrame(syncHeights);
}

// Notas crescem com o texto: grava a altura medida pra layout/snapshot do servidor.
function syncHeights() {
  const ops = [];
  for (const it of Object.values(state.items)) {
    const auto = ['note', 'text', 'prompt'].includes(it.type) || (types[it.type] && types[it.type].autoHeight !== false);
    if (!auto || editing?.id === it.id) continue;
    const el = els.get(it.id);
    if (el && Math.abs(el.offsetHeight - it.h) > 2) ops.push(patch(it.id, { h: el.offsetHeight }));
  }
  if (ops.length) {
    for (const o of ops) state.items[o.id].h = o.value.h;
    bapi('/ops', { method: 'POST', body: { ops, origin: 'layout' } }).catch(() => {});
    renderEdges();
  }
}

// ---------- criação ----------
async function addItems(items, opts = {}) {
  try {
    const r = await bapi('/add', { method: 'POST', body: { items, origin: 'user', ...opts } });
    return r.items;
  } catch (e) { toast(e.message, 'err'); return []; }
}

async function createAt(type, p) {
  const defaults = { note: [260, ''], text: [420, 'Título'], frame: [900, 'Frame'], prompt: [300, ''] };
  const [w, text] = defaults[type];
  const spec = { type, text, x: Math.round(p.x - (type === 'frame' ? 0 : w / 2)), y: Math.round(p.y - 20), w };
  if (type === 'frame') spec.h = 600;
  const [it] = await addItems([spec]);
  if (!it) return;
  state.items[it.id] = it;
  render();
  setSelection([it.id]);
  const el = els.get(it.id);
  startEdit(it.id, el.querySelector('[data-field="text"]'), true);
}

async function createCustom(tool, p) {
  const spec = await tool.create(p);
  if (!spec) return;
  if (!Number.isFinite(spec.x)) Object.assign(spec, { x: Math.round(p.x - (spec.w || 280) / 2), y: Math.round(p.y - 20) });
  const [it] = await addItems([spec]);
  if (!it) return;
  state.items[it.id] = it;
  render();
  setSelection([it.id]);
  if (tool.edit) startEdit(it.id, els.get(it.id)?.querySelector(`[data-field="${tool.edit}"]`), true);
}

async function uploadImage(file, p, extra = {}) {
  try {
    const asset = await bapi('/assets', { method: 'POST', raw: file, type: file.type });
    const w = Math.min(320, asset.width || 320);
    const spec = { type: 'image', ...asset, w, ...extra };
    if (p?.exact) Object.assign(spec, { x: Math.round(p.x - w / 2), y: Math.round(p.y - 40) });
    else if (p) spec.anchor = { x: p.x, y: p.y };
    return (await addItems([spec]))[0];
  } catch (e) { toast(e.message, 'err'); }
}

async function addImageUrl(url, p) {
  const it = (await addItems([{ type: 'image', url, ...(p?.exact ? { x: Math.round(p.x - 150), y: Math.round(p.y - 40) } : p ? { anchor: p } : {}) }]))[0];
  if (it) toast('Imagem adicionada. Lembre de anotar licença/fonte na legenda.');
}

function duplicateSelection() {
  const its = [...selected].map((id) => state.items[id]).filter(Boolean);
  if (!its.length) return;
  addItems(its.map(({ id, createdAt, z, author, ...rest }) => ({ ...rest, x: rest.x + 40, y: rest.y + 40 }))).then((r) => setSelection(r.map((i) => i.id)));
}

function deleteSelection() {
  const ops = [...selected].map((id) => ({ op: 'del', kind: 'item', id }));
  if (selectedEdge) ops.push({ op: 'del', kind: 'edge', id: selectedEdge });
  selected.clear();
  selectedEdge = null;
  sendOps(ops);
}

// ---------- edição de texto ----------
// data-field="text" edita it.text; data-field="data.name" edita it.data.name.
function getField(it, field) {
  return String((field.startsWith('data.') ? it.data?.[field.slice(5)] : it[field]) ?? '');
}

function startEdit(id, el, isNew = false) {
  if (!el) return;
  endEdit();
  const it = state.items[id];
  const field = el.dataset.field;
  editing = { id, field, el, isNew };
  el.textContent = getField(it, field);
  el.contentEditable = 'plaintext-only';
  el.focus();
  const range = document.createRange();
  range.selectNodeContents(el);
  if (!isNew) range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}

function endEdit() {
  if (!editing) return;
  const { id, field, el, isNew } = editing;
  editing = null;
  el.contentEditable = 'false';
  const it = state.items[id];
  if (!it) return;
  const value = el.innerText.replace(/\n$/, '').trim();
  els.get(id)._sig = null;
  if (!value && it.type === 'note' && isNew) return sendOps([{ op: 'del', kind: 'item', id }]);
  if (value !== getField(it, field)) sendOps([patch(id, field.startsWith('data.') ? { data: { [field.slice(5)]: value } } : { [field]: value })]);
  else render();
}

// ---------- ponteiro ----------
let drag = null;

vp.addEventListener('pointerdown', (e) => {
  if (e.target.closest('[contenteditable="plaintext-only"], [contenteditable="true"]')) return;
  if (e.target.closest('button')) return;
  if (editing) endEdit();
  $('#help').hidden = true;
  const p = toWorld(e.clientX, e.clientY);
  const itemEl = e.target.closest('.item');
  const id = itemEl?.dataset.id;
  const edgeG = e.target.closest('[data-edge]');

  if (e.button === 1 || spaceDown || (e.button === 0 && !itemEl && !edgeG && !e.shiftKey && tool === 'select')) {
    drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, moved: false };
    vp.classList.add('panning');
    vp.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;

  if (['note', 'text', 'frame', 'prompt'].includes(tool)) {
    createAt(tool, p);
    setTool('select');
    return;
  }
  if (customTools[tool]) {
    createCustom(customTools[tool], p);
    setTool('select');
    return;
  }
  if (tool === 'arrow') {
    if (!id) { arrowFrom = null; return render(); }
    if (!arrowFrom) { arrowFrom = id; return render(); }
    if (arrowFrom !== id) sendOps([{ op: 'put', kind: 'edge', value: { id: Math.random().toString(36).slice(2, 8), from: arrowFrom, to: id } }]);
    arrowFrom = null;
    setTool('select');
    return;
  }
  if (edgeG) {
    selected.clear();
    selectedEdge = edgeG.dataset.edge;
    return render();
  }
  if (itemEl) {
    if (e.shiftKey) {
      selected.has(id) ? selected.delete(id) : selected.add(id);
      setSelection([...selected]);
    } else if (!selected.has(id)) setSelection([id]);
    const it = state.items[id];
    if (e.target.classList.contains('rz')) {
      drag = { kind: 'resize', id, sx: p.x, sy: p.y, w: it.w, h: it.h, ratio: it.h / it.w };
    } else {
      const moving = new Set(selected);
      for (const sid of selected) {
        const f = state.items[sid];
        if (f?.type === 'frame') for (const o of Object.values(state.items)) if (o.id !== sid && inside(boxOf(o), boxOf(f))) moving.add(o.id);
      }
      drag = { kind: 'move', sx: p.x, sy: p.y, orig: [...moving].map((mid) => [mid, state.items[mid].x, state.items[mid].y]), moved: false };
    }
    vp.setPointerCapture(e.pointerId);
    return;
  }
  if (e.shiftKey) {
    drag = { kind: 'marquee', sx: e.clientX, sy: e.clientY, base: new Set(selected) };
    vp.setPointerCapture(e.pointerId);
  }
});

vp.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toWorld(e.clientX, e.clientY);
  if (drag.kind === 'pan') {
    cam.x = drag.cx + e.clientX - drag.sx;
    cam.y = drag.cy + e.clientY - drag.sy;
    drag.moved ||= Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3;
    applyCam();
  } else if (drag.kind === 'move') {
    const dx = Math.round(p.x - drag.sx), dy = Math.round(p.y - drag.sy);
    drag.moved ||= Math.abs(dx) + Math.abs(dy) > 1;
    for (const [id, ox, oy] of drag.orig) {
      const it = state.items[id];
      if (!it) continue;
      it.x = ox + dx; it.y = oy + dy;
      renderItem(it);
    }
    renderEdges();
  } else if (drag.kind === 'resize') {
    const it = state.items[drag.id];
    const w = Math.max(60, Math.round(drag.w + p.x - drag.sx));
    it.w = w;
    if (it.type === 'image') it.h = Math.round(w * drag.ratio);
    else if (it.type === 'frame' || types[it.type]?.autoHeight === false) it.h = Math.max(80, Math.round(drag.h + p.y - drag.sy));
    renderItem(it);
    renderEdges();
  } else if (drag.kind === 'marquee') {
    const x = Math.min(drag.sx, e.clientX), y = Math.min(drag.sy, e.clientY);
    Object.assign(marqueeEl.style, { left: `${x}px`, top: `${y}px`, width: `${Math.abs(e.clientX - drag.sx)}px`, height: `${Math.abs(e.clientY - drag.sy)}px` });
    marqueeEl.hidden = false;
    const a = toWorld(x, y), bz = toWorld(x + Math.abs(e.clientX - drag.sx), y + Math.abs(e.clientY - drag.sy));
    const r = { x: a.x, y: a.y, w: bz.x - a.x, h: bz.y - a.y };
    const hit = Object.values(state.items).filter((it) => {
      const b = boxOf(it);
      return b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y && !(it.type === 'frame' && !inside(b, r));
    }).map((it) => it.id);
    selected = new Set([...drag.base, ...hit]);
    for (const it of Object.values(state.items)) els.get(it.id)?.classList.toggle('selected', selected.has(it.id));
  }
});

function endDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  vp.classList.remove('panning');
  marqueeEl.hidden = true;
  if (d.kind === 'pan' && !d.moved && tool === 'select') { arrowFrom = null; setSelection([]); }
  if (d.kind === 'move' && d.moved) sendOps(d.orig.map(([id]) => state.items[id] && patch(id, { x: state.items[id].x, y: state.items[id].y })).filter(Boolean));
  if (d.kind === 'resize') { const it = state.items[d.id]; sendOps([patch(d.id, { w: it.w, h: it.h })]); }
  if (d.kind === 'marquee') setSelection([...selected]);
}
vp.addEventListener('pointerup', endDrag);
vp.addEventListener('pointercancel', endDrag);

vp.addEventListener('dblclick', (e) => {
  // Com pointer capture o Chrome entrega o dblclick ao #viewport: reenvia pro elemento sob o ponteiro.
  if (e.target === vp) {
    const real = document.elementFromPoint(e.clientX, e.clientY);
    if (real && real !== vp && vp.contains(real)) { real.dispatchEvent(new MouseEvent('dblclick', e)); return; }
  }
  const itemEl = e.target.closest('.item');
  if (!itemEl) {
    if (tool === 'select') createAt('note', toWorld(e.clientX, e.clientY));
    return;
  }
  const id = itemEl.dataset.id;
  const it = state.items[id];
  let field = e.target.closest('[data-field]');
  if (!field && it.type !== 'image') field = itemEl.querySelector('[data-field]');
  if (field) startEdit(id, field);
});

vp.addEventListener('wheel', (e) => {
  if (e.target.closest('[contenteditable="plaintext-only"]')) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0035)));
  else {
    const k = e.deltaMode ? 30 : 1;
    cam.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k;
    cam.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k;
    applyCam();
  }
}, { passive: false });

// Botões dos cards de prompt.
vp.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.closest('.item').dataset.id;
  const it = state.items[id];
  if (btn.dataset.act === 'copy') {
    await navigator.clipboard.writeText(it.text || '');
    toast('Prompt copiado. Gere no Gemini e solte a imagem no card.');
  } else if (btn.dataset.act === 'gen') {
    const refs = Object.values(state.edges).filter((ed) => ed.to === id && state.items[ed.from]?.type === 'image').map((ed) => ed.from);
    const el = els.get(id);
    el.classList.add('busy');
    btn.disabled = true;
    try {
      await bapi('/generate', { method: 'POST', body: { prompt: it.text, refs, promptCard: id, origin: 'user' } });
    } catch (err) { toast(err.message, 'err'); }
    el.classList.remove('busy');
    btn.disabled = false;
  }
});

// ---------- teclado ----------
const TOOL_KEYS = { v: 'select', n: 'note', t: 'text', f: 'frame', a: 'arrow', p: 'prompt' };
addEventListener('keydown', (e) => {
  if (editing) {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); endEdit(); }
    return;
  }
  if (e.target.closest?.('input, select, textarea')) return;
  if (e.key === ' ') { spaceDown = true; vp.classList.add('space'); e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return deleteSelection(); }
  if (e.key === 'Escape') { arrowFrom = null; setTool('select'); return setSelection([]); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); return duplicateSelection(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); return setSelection(Object.keys(state.items)); }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '0') return fitView(selected.size ? [...selected].map((id) => state.items[id]) : undefined);
  if (e.key === '=' || e.key === '+') return zoomAt(innerWidth / 2, innerHeight / 2, 1.2);
  if (e.key === '-') return zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.2);
  if (e.key === '?') { $('#help').hidden = !$('#help').hidden; return; }
  if (e.key === 'Enter' && selected.size === 1) {
    const id = [...selected][0];
    const f = els.get(id)?.querySelector('[data-field]');
    if (f) { e.preventDefault(); startEdit(id, f); }
    return;
  }
  const t = TOOL_KEYS[e.key.toLowerCase()];
  if (t) setTool(t);
});
addEventListener('keyup', (e) => { if (e.key === ' ') { spaceDown = false; vp.classList.remove('space'); } });

function setTool(t) {
  tool = t;
  if (t !== 'arrow') arrowFrom = null;
  vp.className = vp.className.replace(/\btool-\w+/g, '').trim();
  vp.classList.add(`tool-${t}`);
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('active', b.dataset.tool === t);
  render();
}

// ---------- colar / soltar ----------
const IMG_URL_RE = /^https?:\/\/\S+$/i;

addEventListener('paste', async (e) => {
  if (editing || e.target.closest?.('input, textarea')) return;
  const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
  const c = viewCenter();
  if (files.length) {
    e.preventDefault();
    for (const f of files) await uploadImage(f, c);
    return;
  }
  const t = e.clipboardData.getData('text').trim();
  if (!t) return;
  e.preventDefault();
  if (IMG_URL_RE.test(t) && /\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(t)) return addImageUrl(t, c);
  addItems([{ type: 'note', text: t, anchor: c }]);
});

let dropTarget = null;
vp.addEventListener('dragover', (e) => {
  e.preventDefault();
  const pr = e.target.closest('.item.prompt');
  if (pr !== dropTarget) { dropTarget?.classList.remove('drop-target'); dropTarget = pr; pr?.classList.add('drop-target'); }
});
vp.addEventListener('dragleave', (e) => { if (!vp.contains(e.relatedTarget)) { dropTarget?.classList.remove('drop-target'); dropTarget = null; } });
vp.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropTarget?.classList.remove('drop-target');
  dropTarget = null;
  const p = toWorld(e.clientX, e.clientY);
  const promptEl = e.target.closest('.item.prompt');
  const prompt = promptEl && state.items[promptEl.dataset.id];
  const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
  if (files.length) {
    let i = 0;
    for (const f of files) {
      if (prompt) {
        await uploadImage(f, null, { near: prompt.id, side: 'below', parents: [prompt.id], caption: prompt.text.slice(0, 70), meta: { prompt: prompt.text, model: 'manual' } });
      } else {
        await uploadImage(f, { x: p.x + i * 40, y: p.y + i * 40, exact: true });
        i++;
      }
    }
    return;
  }
  const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).split('\n')[0].trim();
  if (IMG_URL_RE.test(url)) addImageUrl(url, { ...p, exact: true });
});

// ---------- HUD ----------
for (const b of document.querySelectorAll('[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));
$('#zoom-in').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1.2);
$('#zoom-out').onclick = () => zoomAt(innerWidth / 2, innerHeight / 2, 1 / 1.2);
$('#zoom-label').onclick = () => fitView();
$('#help-btn').onclick = () => { $('#help').hidden = !$('#help').hidden; };
$('#add-image').onclick = () => $('#file-input').click();
$('#file-input').onchange = async (e) => {
  const c = viewCenter();
  for (const f of e.target.files) await uploadImage(f, c);
  e.target.value = '';
};
$('#board-select').onchange = (e) => {
  let name = e.target.value;
  if (name === '__new') {
    name = (prompt('Nome do novo board (letras, números, - e _):') || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) { e.target.value = BOARD; return; }
  }
  location.search = `?b=${encodeURIComponent(name)}`;
};

// ---------- sync ----------
async function loadState() {
  const s = await bapi('');
  state = { items: s.items, edges: s.edges };
  for (const el of els.values()) el.remove();
  els.clear();
  render();
}

function connect() {
  const es = new EventSource(`/api/${encodeURIComponent(BOARD)}/events`);
  es.onopen = () => { $('#status').classList.add('on'); loadState().catch((e) => toast(e.message, 'err')); };
  es.onerror = () => $('#status').classList.remove('on');
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'ops' && msg.origin !== 'user' && msg.origin !== 'layout') applyOps(msg.ops, msg.origin);
    else if (msg.type === 'ops' && msg.origin === 'user') applyOps(msg.ops, 'remote-user');
  };
}

async function init() {
  document.title = `${BOARD} · Atelier`;
  config = await api('/config').catch(() => config);
  const { boards } = await api('/boards').catch(() => ({ boards: [] }));
  const names = [...new Set([BOARD, ...boards])].sort();
  $('#board-select').innerHTML = names.map((n) => `<option ${n === BOARD ? 'selected' : ''}>${esc(n)}</option>`).join('') + '<option value="__new">+ novo board…</option>';
  setTool('select');
  applyCam();
  await loadState();
  if (!localStorage.getItem(`cam:${BOARD}`)) fitView();
  connect();
}
// API pública pras features do front.
window.atelier = {
  BOARD,
  get state() { return state; },
  get selected() { return [...selected]; },
  get config() { return config; },
  registerType(name, def) {
    types[name] = def;
    for (const [id, el] of els) if (state.items[id]?.type === name) el._sig = null;
    render();
  },
  // { id, title, icon (svg interno, viewBox 24), key?, create(p) -> spec, edit?: campo a editar ao criar }
  addTool(def) {
    customTools[def.id] = def;
    if (def.key) TOOL_KEYS[def.key] = def.id;
    const btn = document.createElement('button');
    btn.dataset.tool = def.id;
    btn.title = def.title + (def.key ? ` (${def.key.toUpperCase()})` : '');
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${def.icon}</svg>`;
    btn.addEventListener('click', () => setTool(def.id));
    $('#toolbar').insertBefore(btn, $('#toolbar .sep'));
  },
  api, bapi, sendOps, patch, addItems, toast, esc, assetUrl, aiSource, badgeHtml,
  setSelection, startEdit, render, toWorld, viewCenter,
  item: (id) => state.items[id],
  el: (id) => els.get(id),
};

init();
