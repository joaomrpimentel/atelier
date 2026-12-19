// Serviços externos: geração de imagem (Gemini) e busca de referências (Openverse).
import { HttpError } from './board.js';
import { imageSize } from './images.js';

const UA = 'atelier/0.1 (local creative board)';

export function geminiConfig() {
  return {
    enabled: Boolean(process.env.GEMINI_API_KEY),
    model: process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image',
  };
}

// refs: [{ buf, mime }] — imagens de referência enviadas junto com o prompt.
export async function geminiGenerate({ prompt, refs = [], aspect }) {
  const key = process.env.GEMINI_API_KEY;
  const { model } = geminiConfig();
  if (!key) throw new HttpError(400, 'GEMINI_API_KEY não configurada (.env). Use o fluxo manual: copie o prompt, gere no app do Gemini e arraste a imagem pro card.');
  const parts = [
    ...refs.map((r) => ({ inline_data: { mime_type: r.mime, data: r.buf.toString('base64') } })),
    { text: prompt },
  ];
  const body = { contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } };
  if (aspect) body.generationConfig.imageConfig = { aspectRatio: aspect };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180e3),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status === 429 ? 429 : 502, `Gemini ${res.status}: ${j.error?.message || res.statusText}`);
  const cand = j.candidates?.[0];
  const out = cand?.content?.parts || [];
  const img = out.find((p) => p.inlineData || p.inline_data);
  const text = out.filter((p) => p.text).map((p) => p.text).join('\n').trim();
  if (!img) {
    const why = [cand?.finishReason, j.promptFeedback?.blockReason, text].filter(Boolean).join(' · ');
    throw new HttpError(502, `Gemini não devolveu imagem${why ? `: ${why}` : ''}`);
  }
  const d = img.inlineData || img.inline_data;
  return { buf: Buffer.from(d.data, 'base64'), mime: d.mimeType || d.mime_type || 'image/png', text, model };
}

function fmtLicense(lic, ver) {
  const l = String(lic || '').toLowerCase();
  if (l === 'cc0') return 'CC0';
  if (l === 'pdm') return 'PD';
  return `CC ${l.toUpperCase()}${ver ? ` ${ver}` : ''}`;
}

export async function searchRefs({ q, n = 12, commercial = false, page = 1 }) {
  if (!q) throw new HttpError(400, 'busca vazia');
  const u = new URL('https://api.openverse.org/v1/images/');
  u.searchParams.set('q', q);
  u.searchParams.set('page_size', String(Math.min(Math.max(1, n), 20)));
  u.searchParams.set('page', String(page));
  if (commercial) u.searchParams.set('license_type', 'commercial');
  const r = await fetch(u, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20e3) });
  if (!r.ok) throw new HttpError(502, `Openverse ${r.status}`);
  const j = await r.json();
  return (j.results || []).map((x) => ({
    title: x.title || '',
    url: x.url,
    thumbnail: x.thumbnail,
    width: x.width,
    height: x.height,
    creator: x.creator || '',
    license: fmtLicense(x.license, x.license_version),
    provider: x.source || x.provider || '',
    source: x.foreign_landing_url || x.url,
  }));
}

export async function fetchImage(url, maxBytes = 25 * 1024 * 1024) {
  let u;
  try { u = new URL(url); } catch { throw new HttpError(400, `url inválida: ${url}`); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, 'só http(s)');
  const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'image/*,*/*;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(30e3) });
  if (!r.ok) throw new HttpError(502, `download falhou (${r.status}): ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > maxBytes) throw new HttpError(413, 'imagem grande demais');
  const info = imageSize(buf);
  if (!info) throw new HttpError(415, `não é imagem suportada: ${url}`);
  return { buf, ...info };
}
