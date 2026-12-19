// Mockups: interfaces em HTML vivo no board, numa moldura de dispositivo.
// O HTML roda num iframe sandbox (allow-scripts, SEM allow-same-origin): ele não
// enxerga o app. Por padrão uma película captura o ponteiro, então o card arrasta
// e seleciona como qualquer item; duplo clique (ou "interagir") libera o iframe.
const A = window.atelier;

const link = document.createElement('link');
link.rel = 'stylesheet';
link.href = new URL('./mockup.css', import.meta.url).href;
document.head.append(link);

// Precisa bater com DEVICES em src/features/mockup.js. inset: [topo, dir, base, esq].
const DEVICES = {
  desktop: { vw: 1280, vh: 800, w: 520, inset: [30, 1, 1, 1] },
  mobile: { vw: 390, vh: 844, w: 260, inset: [10, 10, 10, 10] },
  none: { vw: 1280, vh: 800, w: 480, inset: [0, 0, 0, 0] },
};
const devOf = (d) => (DEVICES[d] ? d : 'desktop');

let live = null; // elemento do card em modo interativo

function enterLive(el) {
  if (live && live !== el) exitLive();
  live = el;
  // A classe vai num filho: o app reescreve el.className a cada render.
  el.querySelector('.mk-dev').classList.add('mk-live');
  el.querySelector('.mk-play').textContent = 'concluir';
  el.querySelector('iframe')?.focus();
}

function exitLive() {
  if (!live) return;
  const el = live;
  live = null;
  el.querySelector('.mk-dev')?.classList.remove('mk-live');
  const b = el.querySelector('.mk-play');
  if (b) b.textContent = 'interagir';
  if (document.activeElement?.tagName === 'IFRAME') document.activeElement.blur();
}

// Clique fora sai do modo interativo (cliques dentro do iframe nem chegam aqui).
addEventListener('pointerdown', (e) => {
  if (live && !live.contains(e.target)) exitLive();
}, true);
addEventListener('keydown', (e) => {
  if (live && e.key === 'Escape') { e.stopPropagation(); exitLive(); }
}, true);
// Duplo clique: o viewport captura o ponteiro no pointerdown, então o dblclick chega
// com target = #viewport. Resolve pelo ponto: tela -> modo interativo; título -> editar.
addEventListener('dblclick', (e) => {
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  const el = hit?.closest('.item.mockup');
  if (!el) return;
  const title = hit.closest('[data-field="data.title"]');
  if (title) { e.stopPropagation(); A.startEdit(el.dataset.id, title); return; }
  if (hit.closest('.mk-screen')) { e.stopPropagation(); enterLive(el); }
}, true);
// Esc dentro do iframe: o servidor injeta um script que avisa via postMessage.
addEventListener('message', (e) => {
  if (!live || e.data?.atelier !== 'mockup-esc') return;
  if (e.source === live.querySelector('iframe')?.contentWindow) exitLive();
});

// Escala o viewport lógico (vw) pra largura da tela do card; a altura lógica acompanha o card.
function fit(el) {
  const it = A.item(el.dataset.id);
  const screen = el.querySelector('.mk-screen');
  const frame = el.querySelector('iframe');
  if (!it || !screen || !frame) return;
  const device = devOf(it.data?.device);
  const vw = it.data?.vw || DEVICES[device].vw;
  const sw = screen.clientWidth, sh = screen.clientHeight;
  if (!sw || !sh) return;
  const k = sw / vw;
  frame.style.width = `${vw}px`;
  frame.style.height = `${Math.round(sh / k)}px`;
  frame.style.transform = `scale(${k})`;
  if (device === 'mobile') {
    const r = Math.min(30, it.w * 0.11);
    el.style.setProperty('--mk-r', `${r}px`);
  }
}

const ro = new ResizeObserver((entries) => {
  for (const en of entries) fit(en.target.closest('.item'));
});

function build(el, it) {
  if (live === el) exitLive();
  const d = it.data || {};
  const device = devOf(d.device);
  const [t, r, b, l] = DEVICES[device].inset;
  const title = A.esc(d.title || 'Mockup');
  const src = d.html ? A.assetUrl(d.html).replace('/assets/', '/mockups/') : 'about:blank';
  const thumb = d.thumb ? `<img class="mk-thumb" src="${A.esc(A.assetUrl(d.thumb))}" alt="" draggable="false">` : '';
  el.innerHTML = `${A.badgeHtml(it)}
    <div class="mk-dev mk-${device}">
      ${device === 'desktop' ? `<div class="mk-bar"><span class="mk-dots"><i></i><i></i><i></i></span><span class="mk-title" data-field="data.title">${title}</span></div>` : ''}
      <div class="mk-screen" style="top:${t}px;right:${r}px;bottom:${b}px;left:${l}px">
        ${thumb}
        <iframe sandbox="allow-scripts" referrerpolicy="no-referrer" loading="lazy" tabindex="-1" title="${title}" src="${A.esc(src)}"></iframe>
        <div class="mk-shield" title="Duplo clique pra interagir"></div>
      </div>
    </div>
    ${device !== 'desktop' ? `<div class="mk-label" data-field="data.title">${title}</div>` : ''}
    <button class="mk-play" title="Interagir com o mockup (duplo clique) · Esc sai">interagir</button>
    <div class="rz"></div>`;
  const frame = el.querySelector('iframe');
  frame.addEventListener('load', () => el.querySelector('.mk-thumb')?.classList.add('gone'), { once: true });
  ro.observe(el.querySelector('.mk-screen'));
  requestAnimationFrame(() => fit(el));

  if (!el._mkBound) {
    el._mkBound = true;
    el.addEventListener('click', (e) => {
      if (!e.target.closest('.mk-play')) return;
      e.stopPropagation();
      if (live === el) exitLive();
      else enterLive(el);
    });
  }
}

A.registerType('mockup', {
  build,
  autoHeight: false,
  sig: (it) => JSON.stringify([it.data?.html, it.data?.device, it.data?.title, it.data?.vw, it.data?.vh, it.author]),
});

A.addTool({
  id: 'mockup',
  title: 'Mockup HTML: peça ao Claude pra preencher',
  key: 'm',
  icon: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 8.5h18"/><path d="M6 6.6h.01M8.2 6.6h.01"/><path d="M10 13l-2 1.8 2 1.7M14 13l2 1.8-2 1.7"/>',
  async create(p) {
    const w = DEVICES.desktop.w;
    try {
      const r = await A.bapi('/mockups', { method: 'POST', body: { x: Math.round(p.x - w / 2), y: Math.round(p.y - 30), origin: 'user' } });
      A.state.items[r.item.id] = r.item;
      A.render();
      A.setSelection([r.item.id]);
      A.toast('Mockup criado. Peça ao Claude: "preenche esse mockup com…"');
    } catch (e) { A.toast(e.message, 'err'); }
    return null;
  },
});
