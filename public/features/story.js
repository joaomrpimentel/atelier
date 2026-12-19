// História: fichas de personagem e cenas numeradas.
const A = window.atelier;
const { esc } = A;

const css = document.createElement('link');
css.rel = 'stylesheet';
css.href = '/features/story.css';
document.head.append(css);

// Traços: lista, ou texto separado por vírgula (vem assim da edição inline).
const traitsOf = (d) => (Array.isArray(d?.traits) ? d.traits : String(d?.traits || '').split(/[,;\n]/))
  .map((t) => String(t).trim()).filter(Boolean);
const paletteOf = (d) => (Array.isArray(d?.palette) ? d.palette : []).filter((c) => /^#[0-9a-f]{3,8}$/i.test(String(c)));
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const scenes = () => Object.values(A.state.items).filter((i) => i.type === 'scene');

const SILHOUETTE = '<svg viewBox="0 0 92 116" aria-hidden="true"><circle cx="46" cy="46" r="16"/><path d="M18 116c2-26 13-38 28-38s26 12 28 38"/></svg>';

// ---------- personagem ----------
A.registerType('character', {
  build(el, it) {
    const d = it.data || {};
    const portrait = d.portrait
      ? `<img src="${esc(A.assetUrl(d.portrait))}" alt="" draggable="false">`
      : SILHOUETTE;
    const palette = paletteOf(d).map((c) => `<i style="background:${esc(c)}" title="${esc(c)}"></i>`).join('');
    const traits = traitsOf(d).map((t) => `<span>${esc(t)}</span>`).join('');
    el.innerHTML = `${A.badgeHtml(it)}
      <div class="st-head">
        <div class="st-portrait${d.portrait ? '' : ' empty'}" title="Solte uma imagem aqui pra usar como retrato">${portrait}</div>
        <div class="st-id">
          <div class="st-name" data-field="data.name">${esc(d.name || '')}</div>
          <div class="st-role" data-field="data.role">${esc(d.role || '')}</div>
          ${palette ? `<div class="st-palette">${palette}</div>` : ''}
        </div>
      </div>
      <div class="st-summary" data-field="data.summary">${esc(d.summary || '')}</div>
      <div class="st-traits" data-field="data.traits">${traits}</div>
      <div class="rz"></div>`;

    // Soltar uma imagem na ficha troca o retrato.
    el.ondragover = (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); el.classList.add('st-drop'); } };
    el.ondragleave = (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('st-drop'); };
    el.ondrop = async (e) => {
      const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
      el.classList.remove('st-drop');
      if (!file) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const asset = await A.bapi('/assets', { method: 'POST', raw: file, type: file.type });
        A.sendOps([A.patch(it.id, { data: { portrait: asset.src } })]);
      } catch (err) { A.toast(err.message, 'err'); }
    };
  },
});

// ---------- cena ----------
function castOf(it) {
  return (it.data?.characters || []).map((id) => A.item(id)).filter((c) => c?.type === 'character');
}

A.registerType('scene', {
  // Reconstrói quando muda a cena ou o nome/retrato de quem está nela.
  sig: (it) => JSON.stringify([it.data, it.author, castOf(it).map((c) => [c.id, c.data?.name, c.data?.portrait])]),
  build(el, it) {
    const d = it.data || {};
    const cast = castOf(it).map((c) => {
      const inner = c.data?.portrait ? `<img src="${esc(A.assetUrl(c.data.portrait))}" alt="" draggable="false">` : esc(initials(c.data?.name));
      return `<button class="st-av" data-char="${esc(c.id)}" title="${esc(c.data?.name || '')}">${inner}</button>`;
    }).join('');
    const names = castOf(it).map((c) => c.data?.name).filter(Boolean).join(', ');
    el.innerHTML = `${A.badgeHtml(it)}
      <div class="st-top">
        <span class="st-num">Cena <span data-field="data.order">${esc(d.order ?? '')}</span></span>
        <span class="st-beat" data-field="data.beat">${esc(d.beat || '')}</span>
      </div>
      <div class="st-title" data-field="data.title">${esc(d.title || '')}</div>
      <div class="st-text" data-field="data.text">${esc(d.text || '')}</div>
      ${cast ? `<div class="st-cast"><span class="st-avs">${cast}</span><span class="st-names">${esc(names)}</span></div>` : ''}
      <div class="rz"></div>`;
    // Clique num avatar seleciona a ficha do personagem.
    el.onclick = (e) => {
      const av = e.target.closest('.st-av');
      if (!av) return;
      e.stopPropagation();
      A.setSelection([av.dataset.char]);
    };
  },
});

// ---------- ferramentas ----------
A.addTool({
  id: 'character',
  title: 'Personagem',
  key: 'c',
  icon: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5 20.5c.6-4.4 3.3-6.8 7-6.8s6.4 2.4 7 6.8"/>',
  create: (p) => ({ type: 'character', w: 340, x: Math.round(p.x - 170), y: Math.round(p.y - 30), data: { name: 'Nome', role: '', summary: '', traits: [] } }),
  edit: 'data.name',
});

A.addTool({
  id: 'scene',
  title: 'Cena',
  key: 's',
  icon: '<rect x="3.5" y="9.5" width="17" height="10" rx="1"/><path d="M3.8 9.3L19.6 5"/><path d="M8.2 8.1l2.6 1.4M12.6 6.9l2.6 1.4"/>',
  create: (p) => {
    const order = scenes().reduce((m, s) => Math.max(m, Number(s.data?.order) || 0), 0) + 1;
    return { type: 'scene', w: 300, x: Math.round(p.x - 150), y: Math.round(p.y - 30), data: { order, title: `Cena ${order}`, text: '', characters: [] } };
  },
  edit: 'data.title',
});
