// Briefing no front: cards de escolha visual (✓ / ✕) e páginas da bíblia do projeto.
const A = window.atelier;
const { esc } = A;

{
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/features/briefing.css';
  document.head.append(link);
}

const SECTIONS = ['estilo', 'paleta', 'regras', 'referências', 'glossário'];
const SECTION_TITLE = { estilo: 'Estilo', paleta: 'Paleta', regras: 'Regras', 'referências': 'Referências', 'glossário': 'Glossário' };
const HEX_RE = /#?([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i;

const ICON_YES = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.6 8.4l2.9 2.8 5.9-6.3"/></svg>';
const ICON_NO = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8"/></svg>';
const markHtml = (p) => `<span class="bf-mark">${p === 'no' ? ICON_NO : ICON_YES}</span>`;

// Elementos interativos dentro do card não devem arrastar o item nem abrir a edição padrão.
function isolate(node) {
  node.addEventListener('pointerdown', (e) => e.stopPropagation());
  node.addEventListener('dblclick', (e) => e.stopPropagation());
}

// Troca o conteúdo de `host` por um textarea; salva ao sair (Esc / Ctrl+Enter também).
function editAsText(host, value, onSave, placeholder = '') {
  if (host.querySelector('textarea')) return;
  const ta = document.createElement('textarea');
  ta.className = 'bf-ta';
  ta.value = value;
  ta.placeholder = placeholder;
  ta.spellcheck = false;
  isolate(ta);
  const fit = () => { ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight + 2}px`; };
  ta.addEventListener('input', fit);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    if (ta.value !== value) onSave(ta.value);
    else { const it = A.item(host.closest('.item')?.dataset.id); if (it) { A.el(it.id)._sig = null; A.render(); } }
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); ta.blur(); }
  });
  ta.addEventListener('blur', finish);
  host.replaceChildren(ta);
  fit();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

// ---------- escolha ----------
function choiceCols(it, n) {
  const inner = it.w - 36;
  return Math.max(1, Math.min(n || 1, Math.floor((inner + 10) / (132 + 10))));
}

A.registerType('choice', {
  build(el, it) {
    const d = it.data || {};
    const opts = d.options || [];
    const picks = d.picks || {};
    const hasImg = opts.some((o) => o.src);
    const n = { yes: 0, no: 0 };
    for (const o of opts) if (picks[o.id] === 'yes' || picks[o.id] === 'no') n[picks[o.id]]++;
    const tiles = opts.map((o) => {
      const p = picks[o.id] || '';
      const tip = [o.label, o.license && `(${o.license})`, o.source].filter(Boolean).join(' ');
      if (!hasImg) return `<button type="button" class="bf-chip ${p}" data-opt="${esc(o.id)}" title="${esc(tip)}">${markHtml(p)}<span>${esc(o.label)}</span></button>`;
      return `<div class="bf-tile ${p}" data-opt="${esc(o.id)}" title="${esc(tip)}" role="button" tabindex="-1">
        <div class="bf-img">${o.src ? `<img src="${esc(A.assetUrl(o.src))}" alt="" draggable="false">` : `<span class="bf-noimg">${esc(o.label)}</span>`}</div>
        ${markHtml(p)}
        <div class="bf-label">${esc(o.label)}${o.license ? ` <span class="bf-lic">${esc(o.license)}</span>` : ''}</div>
      </div>`;
    }).join('');
    const count = n.yes + n.no ? `${n.yes} sim · ${n.no} não` : 'toque nas opções: ✓ quero · ✕ não quero';
    el.innerHTML = `${A.badgeHtml(it)}
      <div class="bf-kicker">Pergunta${d.multi === false ? ' · escolha uma' : ''}</div>
      <div class="bf-q" data-field="data.question">${esc(d.question || '')}</div>
      <div class="bf-opts ${hasImg ? 'grid' : 'chips'}" ${hasImg ? `style="grid-template-columns: repeat(${choiceCols(it, opts.length)}, 1fr)"` : ''}>${tiles || '<div class="bf-empty">Sem opções ainda.</div>'}</div>
      <div class="bf-foot"><span class="bf-count">${esc(count)}</span><button type="button" class="bf-link" data-bf="opts">editar opções</button></div>
      <div class="rz"></div>`;

    for (const t of el.querySelectorAll('[data-opt]')) {
      isolate(t);
      t.addEventListener('click', () => {
        const cur = A.item(it.id);
        if (!cur) return;
        const id = t.dataset.opt;
        const next = { '': 'yes', yes: 'no', no: '' }[cur.data?.picks?.[id] || ''];
        const np = { ...(cur.data?.picks || {}) };
        if (next) np[id] = next; else delete np[id];
        if (next === 'yes' && cur.data?.multi === false) for (const k of Object.keys(np)) if (k !== id && np[k] === 'yes') delete np[k];
        A.sendOps([A.patch(it.id, { data: { picks: np } })]);
      });
    }
    const editBtn = el.querySelector('[data-bf="opts"]');
    isolate(editBtn);
    editBtn.addEventListener('click', () => {
      const cur = A.item(it.id);
      const host = el.querySelector('.bf-opts');
      host.className = 'bf-opts editing';
      host.removeAttribute('style');
      editAsText(host, (cur.data?.options || []).map((o) => o.label).join('\n'), (txt) => {
        const old = cur.data?.options || [];
        const labels = txt.split('\n').map((s) => s.trim()).filter(Boolean);
        const used = new Set(old.map((o) => o.id));
        let k = old.length;
        const options = labels.map((label, i) => {
          if (old[i]) return { ...old[i], label };
          while (used.has(`o${++k}`));
          used.add(`o${k}`);
          return { id: `o${k}`, label };
        });
        const keep = new Set(options.map((o) => o.id));
        const picks = Object.fromEntries(Object.entries(cur.data?.picks || {}).filter(([id]) => keep.has(id)));
        A.sendOps([A.patch(it.id, { data: { options, picks } })]);
      }, 'Uma opção por linha');
    });
  },
});

// ---------- bíblia ----------
const lines = (v) => (Array.isArray(v) ? v : String(v || '').split('\n')).map((x) => String(x).trim()).filter(Boolean);

function glossaryHtml(text) {
  const ls = lines(text);
  if (!ls.length) return '';
  return ls.map((l) => {
    const m = l.match(/^(.{1,48}?)\s*(?::|—|–| - )\s*(.+)$/);
    return m ? `<div class="bf-gl"><span class="bf-term">${esc(m[1])}</span><span class="bf-def">${esc(m[2])}</span></div>` : `<div class="bf-gl"><span class="bf-def">${esc(l)}</span></div>`;
  }).join('');
}

A.registerType('bible', {
  build(el, it) {
    const d = it.data || {};
    const s = SECTIONS.includes(d.section) ? d.section : 'estilo';
    let body = '';
    if (s === 'paleta') {
      const cs = (d.colors || []).filter((c) => HEX_RE.test(c.hex || ''));
      body = `<div class="bf-swatches" data-bf="colors">${cs.map((c) => {
        const hex = `#${c.hex.match(HEX_RE)[1]}`;
        return `<div class="bf-sw"><span class="bf-chip-color" style="background:${hex}"></span><span class="bf-sw-name">${esc(c.name || '')}</span><code>${esc(hex)}</code></div>`;
      }).join('') || '<div class="bf-empty">Duplo clique pra anotar cores: <code>#c2603a terracota</code>, uma por linha.</div>'}</div>`;
    } else if (s === 'regras') {
      const col = (key, title, kind) => `<div class="bf-rules-col ${kind}" data-bf="${key}"><div class="bf-rules-h">${title}</div>${lines(d[key]).map((x) => `<div class="bf-rule">${markHtml(kind)}<span>${esc(x)}</span></div>`).join('') || '<div class="bf-empty">duplo clique pra escrever</div>'}</div>`;
      body = `<div class="bf-rules">${col('do', 'Fazer', 'yes')}${col('dont', 'Evitar', 'no')}</div>`;
    } else if (s === 'referências') {
      body = `<div class="bf-refs">${(d.refs || []).map((r) => `<figure title="${esc([r.label, r.license && `(${r.license})`, r.source].filter(Boolean).join(' '))}"><img src="${esc(A.assetUrl(r.src))}" alt="" draggable="false"><figcaption>${esc(r.label || '')}</figcaption></figure>`).join('') || '<div class="bf-empty">O Claude junta aqui as referências aprovadas.</div>'}</div>`;
    } else if (s === 'glossário') {
      body = `<div class="bf-text bf-gloss" data-field="data.text" data-placeholder="termo: definição, um por linha">${glossaryHtml(d.text)}</div>`;
    } else {
      body = `<div class="bf-text" data-field="data.text" data-placeholder="Como é o estilo deste projeto? Traço, luz, textura, clima…">${esc(d.text || '')}</div>`;
    }
    el.innerHTML = `${A.badgeHtml(it)}<div class="bf-page">
      <div class="bf-kicker"><span>Bíblia do projeto</span><select class="bf-sec" title="Seção">${SECTIONS.map((x) => `<option value="${esc(x)}" ${x === s ? 'selected' : ''}>${SECTION_TITLE[x]}</option>`).join('')}</select></div>
      <div class="bf-title">${SECTION_TITLE[s]}</div>
      <div class="bf-body">${body}</div></div><div class="rz"></div>`;

    const sel = el.querySelector('.bf-sec');
    isolate(sel);
    sel.addEventListener('change', () => A.sendOps([A.patch(it.id, { data: { section: sel.value } })]));

    const sw = el.querySelector('[data-bf="colors"]');
    if (sw) {
      sw.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const cur = A.item(it.id);
        editAsText(sw, (cur.data?.colors || []).map((c) => `${c.hex} ${c.name || ''}`.trim()).join('\n'), (txt) => {
          const colors = lines(txt).map((l) => {
            const m = l.match(HEX_RE);
            return m ? { hex: `#${m[1].toLowerCase()}`, name: l.replace(m[0], '').replace(/^[\s,;:—–-]+|[\s,;:—–-]+$/g, '') } : null;
          }).filter(Boolean);
          A.sendOps([A.patch(it.id, { data: { colors } })]);
        }, '#c2603a terracota');
      });
    }
    for (const colEl of el.querySelectorAll('.bf-rules-col')) {
      colEl.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const key = colEl.dataset.bf;
        const cur = A.item(it.id);
        const host = document.createElement('div');
        colEl.querySelectorAll('.bf-rule, .bf-empty').forEach((n) => n.remove());
        colEl.append(host);
        editAsText(host, lines(cur.data?.[key]).join('\n'), (txt) => A.sendOps([A.patch(it.id, { data: { [key]: lines(txt) } })]), 'uma regra por linha');
      });
    }
  },
});

// ---------- ferramentas ----------
A.addTool({
  id: 'choice',
  title: 'Pergunta visual: marque ✓ / ✕',
  key: 'q',
  icon: '<rect x="3.5" y="4" width="7" height="7" rx="1"/><rect x="13.5" y="4" width="7" height="7" rx="1"/><rect x="3.5" y="14" width="7" height="7" rx="1"/><path d="M15 17.3l1.7 1.7 3.3-3.6"/>',
  create: () => ({
    type: 'choice', w: 440,
    data: { question: 'Qual caminho?', options: [{ id: 'o1', label: 'Opção A' }, { id: 'o2', label: 'Opção B' }, { id: 'o3', label: 'Opção C' }], picks: {}, multi: true },
  }),
  edit: 'data.question',
});

A.addTool({
  id: 'bible',
  title: 'Bíblia do projeto (paleta, regras, estilo…)',
  key: 'b',
  icon: '<path d="M6 3.5h11.5v17H6a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 6 3.5z"/><path d="M8 3.5v17"/><path d="M11 8h4M11 11h4"/>',
  create: () => {
    const have = new Set(Object.values(A.state.items).filter((i) => i.type === 'bible').map((i) => i.data?.section));
    const section = SECTIONS.find((s) => !have.has(s)) || 'estilo';
    return { type: 'bible', w: 400, data: { section } };
  },
});
