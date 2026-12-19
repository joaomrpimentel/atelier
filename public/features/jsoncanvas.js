// JSON Canvas (.canvas, Obsidian Canvas): exportar e importar pelo HUD do topo.
const A = window.atelier;

const css = document.createElement('link');
css.rel = 'stylesheet';
css.href = '/features/jsoncanvas.css';
document.head.append(css);

const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5h7l3.5 3.5v11.5H7z"/><path d="M14 4.5V8h3.5"/><path d="M9.8 14.2l2.2 2.2 2.2-2.2M12 10.5v5.9"/></svg>';

const hud = document.querySelector('.hud.top-left');
const wrap = document.createElement('div');
wrap.className = 'jc';
wrap.innerHTML = `
  <button class="jc-btn" title="Arquivo .canvas (Obsidian)" aria-haspopup="menu" aria-expanded="false">${ICON}</button>
  <div class="jc-menu" role="menu" hidden>
    <div class="jc-head">JSON Canvas <span>· Obsidian</span></div>
    <button role="menuitem" data-act="export"><b>Exportar</b><small>baixa ${A.esc(A.BOARD)}.canvas</small></button>
    <button role="menuitem" data-act="merge"><b>Importar…</b><small>ao lado do que já está aqui</small></button>
    <button role="menuitem" data-act="replace" class="jc-quiet"><b>Substituir pelo arquivo…</b><small>troca todo o conteúdo do board</small></button>
    <p class="jc-tip">Selecione o .canvas junto com as imagens dele pra trazê-las também.</p>
  </div>
  <input type="file" accept=".canvas,application/json,image/*" multiple hidden>`;
hud.insertBefore(wrap, document.querySelector('#status'));

const btn = wrap.querySelector('.jc-btn');
const menu = wrap.querySelector('.jc-menu');
const input = wrap.querySelector('input');
let mode = 'merge';

function open(v) {
  menu.hidden = !v;
  btn.classList.toggle('on', v);
  btn.setAttribute('aria-expanded', String(v));
}
btn.addEventListener('click', (e) => { e.stopPropagation(); open(menu.hidden); });
addEventListener('pointerdown', (e) => { if (!wrap.contains(e.target)) open(false); }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) open(false); });

menu.addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  open(false);
  if (act === 'export') {
    const a = document.createElement('a');
    a.href = `/api/${encodeURIComponent(A.BOARD)}/export.canvas`;
    a.download = `${A.BOARD}.canvas`;
    document.body.append(a);
    a.click();
    a.remove();
    return;
  }
  mode = act;
  input.click();
});

const toBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

input.addEventListener('change', async () => {
  const list = [...input.files];
  input.value = '';
  const canvasFile = list.find((f) => /\.(canvas|json)$/i.test(f.name));
  if (!canvasFile) return A.toast('Escolha um arquivo .canvas', 'err');
  if (mode === 'replace' && Object.keys(A.state.items).length && !confirm(`Substituir todo o conteúdo de "${A.BOARD}" por ${canvasFile.name}?`)) return;
  try {
    const canvas = JSON.parse(await canvasFile.text());
    const files = {};
    for (const f of list) if (f !== canvasFile && f.type.startsWith('image/')) files[f.name] = await toBase64(f);
    const r = await A.bapi(`/import?mode=${mode}`, { method: 'POST', body: { canvas, files } });
    const n = r.items;
    A.toast(`${n} ${n === 1 ? 'item importado' : 'itens importados'}${r.edges ? `, ${r.edges} ${r.edges === 1 ? 'conexão' : 'conexões'}` : ''}`);
    for (const w of (r.warnings || []).slice(0, 3)) A.toast(w, 'err');
    // Os itens chegam pelo sync; depois disso, seleciona e enquadra.
    const t0 = Date.now();
    const frame = () => {
      if (r.ids.some((id) => !A.item(id)) && Date.now() - t0 < 3000) return setTimeout(frame, 80);
      A.setSelection(r.ids.filter((id) => A.item(id)));
      dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
    };
    frame();
  } catch (e) {
    A.toast(e instanceof SyntaxError ? 'Arquivo .canvas inválido (JSON)' : e.message, 'err');
  }
});
