// Inline SVG + external .svg collection (04-graphics-assets.md).
// Dedupe by normalized geometry (use-sprites resolved before deduping),
// classify icon/logo/illustration/decoration, guess the icon set, sanitize
// and save one file per unique SVG.
import { canonicalSvg } from './normalize.mjs';
import { matchIcon, aggregateSetGuess } from './icons.mjs';

// Strip anything executable before a captured SVG is saved or shown:
// script/style elements, on* handlers, JS URLs, foreignObject. Standalone
// files also need the SVG namespace (inline HTML doesn't), or <img>
// decodes them to 0x0.
export function sanitizeSvg(src) {
  let out = String(src);
  out = out.replace(/<svg\b([^>]*)>/i, (m, attrs) => /xmlns\s*=/.test(attrs)
    ? m
    : `<svg xmlns="http://www.w3.org/2000/svg"${attrs ? ' ' + attrs.trim() : ''}>`);
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '');
  out = out.replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, '');
  out = out.replace(/\s+on[a-zA-Z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/(href|xlink:href|src)\s*=\s*("javascript:[^"]*"|'javascript:[^']*')/gi, '$1="#"');
  return out;
}

// Resolve <use href="#id"> against collected symbol defs so sprites
// dedupe by the geometry they actually render.
export function resolveUses(src, symbols) {
  return String(src).replace(/<use\b([^>]*?)\/?>(?:<\/use>)?/gi, (m, attrs) => {
    const h = attrs.match(/(?:href|xlink:href)\s*=\s*["']#([^"']+)["']/);
    if (!h || !symbols[h[1]]) return m;
    return `<g data-use="${h[1]}">${symbols[h[1]]}</g>`;
  });
}

export function classifySvg({ w, h, count, context }) {
  // context: { inHeader, inFooter, nearBrand, hidden, decorative }
  const area = (w || 0) * (h || 0);
  if (context.hidden || area === 0) return 'decoration';
  const maxSide = Math.max(w || 0, h || 0);
  if (context.inHeader && context.nearBrand && maxSide > 20) return 'logo';
  if (maxSide <= 32 && count >= 2) return 'icon';
  if (maxSide <= 48 && count >= 3) return 'icon';
  if (area >= 20000 || (w || 0) >= 300) return 'illustration';
  if (context.decorative) return 'decoration';
  if (maxSide <= 64) return 'icon';
  return 'illustration';
}

export function extractSvgs(domSvgs, symbols = {}) {
  const seen = new Map();
  for (const s of domSvgs || []) {
    const resolved = resolveUses(s.outer || '', symbols);
    const { key, features } = canonicalSvg(resolved);
    if (!key) continue;
    let e = seen.get(key);
    if (!e) {
      e = {
        key, features, count: 0, bboxes: [],
        kinds: new Set(), contexts: [],
        full: resolved, truncated: false,
      };
      seen.set(key, e);
    }
    e.count++;
    if (s.bbox) e.bboxes.push(s.bbox);
    if (s.truncated) e.truncated = true;
    e.contexts.push({ inHeader: !!s.inHeader, inFooter: !!s.inFooter, nearBrand: !!s.nearBrand, hidden: !!s.hidden, decorative: !!s.decorative });
  }
  const svgs = [];
  let n = 0;
  for (const e of seen.values()) {
    n++;
    const ctx = {
      inHeader: e.contexts.some((c) => c.inHeader),
      inFooter: e.contexts.some((c) => c.inFooter),
      nearBrand: e.contexts.some((c) => c.nearBrand),
      hidden: e.contexts.every((c) => c.hidden),
      decorative: e.contexts.some((c) => c.decorative),
    };
    const areas = e.bboxes.map((b) => b[2] * b[3]).sort((a, b) => a - b);
    const median = areas.length ? areas[Math.floor(areas.length / 2)] : 0;
    const medBox = e.bboxes.length ? e.bboxes[Math.floor(e.bboxes.length / 2)] : [0, 0, 0, 0];
    const kind = classifySvg({ w: medBox[2], h: medBox[3], count: e.count, context: ctx });
    const match = kind === 'icon' || e.count >= 2
      ? matchIcon(e.key, e.features)
      : { set_guess: 'unknown', name: null, score: 0, runnerup: null, how: 'skipped' };
    // Files must render standalone: truncated collection means an incomplete
    // document, so no file is written (disclosed via `truncated`).
    const file = e.truncated ? null : `assets/svg/${kind}/s${n}.svg`;
    svgs.push({
      id: `s${n}`, kind, count: e.count,
      file,
      size: [Math.round(medBox[2] || 0), Math.round(medBox[3] || 0)],
      area: Math.round(median),
      truncated: e.truncated || undefined,
      set_guess: match.set_guess, set_score: match.score, set_runnerup: match.runnerup,
      set_name: match.name, how: match.how,
      where: ctx.inHeader ? 'header' : ctx.inFooter ? 'footer' : e.count > 1 ? `repeated ×${e.count}` : 'body',
    });
    e.file = file;
    e.clean = file ? sanitizeSvg(e.full) : null;
  }
  const iconVotes = svgs.filter((s) => s.kind === 'icon').map((s) => ({
    set_guess: s.set_guess, score: s.set_score,
  }));
  const notes = [];
  if (svgs.some((s) => s.truncated)) notes.push('some svgs truncated at collection, no file saved');
  return { svgs, icon_set: aggregateSetGuess(iconVotes), files: [...seen.values()].filter((e) => e.file).map((e) => ({ rel: e.file, content: e.clean })), notes };
}
