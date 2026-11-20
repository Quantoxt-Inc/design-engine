// Fonts (04-graphics-assets.md): @font-face declarations from stylesheet
// text + document.fonts (what the page actually loaded) + response bodies
// saved to assets/fonts/. The engine records family, file, axes, src URL —
// commercial-vs-open is agent judgement (no hardcoded licence list), so
// `license` stays null with a reference-only note.
import { resolveUrl, bodyBuffer, extForBody } from './images.mjs';

function parseFontFaces(texts) {
  const faces = [];
  for (const { url, text } of texts || []) {
    if (typeof text !== 'string') continue;
    const re = /@font-face\s*{([^}]*)}/gi;
    let m;
    while ((m = re.exec(text))) {
      const body = m[1];
      const prop = (n) => {
        const mm = body.match(new RegExp(n + '\\s*:\\s*([^;]+);?', 'i'));
        return mm ? mm[1].trim() : null;
      };
      const src = prop('src') || '';
      const urls = [];
      const ure = /url\(\s*("([^"]+)"|'([^']+)'|([^)"']+))\s*\)(\s*format\(\s*("([^"]+)"|'([^']+)'|([^)"']+))\s*\))?/g;
      let u;
      while ((u = ure.exec(src))) urls.push({ url: u[2] || u[3] || u[4], format: u[7] || u[8] || u[9] || null });
      faces.push({
        family: (prop('font-family') || '').replace(/^["']|["']$/g, ''),
        urls,
        weight: prop('font-weight'),
        style: prop('font-style'),
        stretch: prop('font-stretch'),
        display: prop('font-display'),
        unicodeRange: prop('unicode-range'),
        from: url || null,
      });
    }
  }
  return faces;
}

function axesOf(face) {
  const axes = {};
  const range = (v) => {
    if (!v) return null;
    const parts = v.trim().split(/\s+/).map(Number);
    if (parts.some((n) => !isFinite(n))) return null;
    return parts.length === 1 ? [parts[0], parts[0]] : [Math.min(...parts), Math.max(...parts)];
  };
  const wght = range(face.weight);
  if (wght && (wght[0] !== 400 || wght[1] !== 400)) axes.wght = wght;
  const wdth = face.stretch && !/^(normal|condensed|expanded)$/i.test(face.stretch.trim()) ? face.stretch.trim() : null;
  if (wdth) axes.wdth = wdth;
  return axes;
}

export function extractFonts({ fontFaces, loaded, bodies, styleSheets, pageUrl }) {
  const faces = fontFaces || parseFontFaces(styleSheets);
  const byFamily = new Map();
  for (const b of bodies || []) {
    if (b.kind !== 'font') continue;
    if (!byFamily.has(b.url)) byFamily.set(b.url, b);
  }
  const fonts = [];
  const files = [];
  let n = 0;
  const rank = (s) => (s === 'loaded' ? 3 : s === 'loading' ? 2 : s === 'error' ? 1 : 0);
  const unrank = (r) => (r >= 3 ? 'loaded' : r === 2 ? 'loading' : r === 1 ? 'error' : 'unloaded');
  for (const face of faces) {
    if (!face.family) continue;
    n++;
    const loadedFaces = (loaded || []).filter((l) => l.family === face.family);
    // F44: one family spans many @font-face rules (weights, unicode-ranges)
    // and most faces legitimately stay 'unloaded' (unused subset). Reading
    // loadedFaces[0].status reported "unloaded" for families whose text
    // faces had loaded. Report the best status across the family's faces.
    // (Timing is not the cause: this take already runs after settle.)
    const best = loadedFaces.reduce((a, l) => Math.max(a, rank(l.status)), 0);
    let body = null, srcUrl = null, format = null;
    // F61: relative src resolves against the STYLESHEET it was declared in
    // (face.from), not the page — a second-origin stylesheet's relative font
    // URL otherwise resolves to the wrong host and never matches its body.
    const base = face.from || pageUrl;
    for (const u of face.urls) {
      if (/^data:/.test(u.url)) continue;
      const abs = resolveUrl(base, u.url);
      if (abs && byUrlGet(byFamily, abs)) { body = byUrlGet(byFamily, abs); srcUrl = abs; format = u.format; break; }
      if (abs && !srcUrl) { srcUrl = abs; format = u.format; }
    }
    const safe = face.family.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'font';
    const file = body ? `assets/fonts/${safe}-${n}.${extForBody(body) || 'woff2'}` : null;
    if (body && file) {
      const buf = bodyBuffer(body);
      if (buf) files.push({ rel: file, content: buf });
    }
    fonts.push({
      id: `f${n}`,
      family: face.family,
      file,
      src: srcUrl,
      format,
      display: face.display || null,
      axes: axesOf(face),
      weights_loaded: [...new Set(loadedFaces.map((l) => l.weight))],
      styles_loaded: [...new Set(loadedFaces.map((l) => l.style))],
      status: loadedFaces.length ? unrank(best) : 'not-loaded',
      unicode_range: face.unicodeRange || null,
      license: null,
      license_note: 'reference only — do not ship; commercial-vs-open is agent judgement',
    });
  }
  return { fonts, files };
}

function byUrlGet(map, url) {
  return map.get(url) || null;
}
