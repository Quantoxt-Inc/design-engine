// Inline SVG + external .svg collection (04-graphics-assets.md).
// Dedupe by normalized geometry (use-sprites resolved before deduping),
// classify icon/logo/illustration/decoration, guess the icon set, sanitize
// and save one file per unique SVG.
import { canonicalSvg } from './normalize.mjs';
import { matchIcon, aggregateSetGuess } from './icons.mjs';

// Sanitize a captured SVG with an allowlist (F31: the old regex blocklist
// was bypassable — self-closing/unclosed/nested script, spaced/entities
// hrefs, SMIL href setters). A tiny tolerant tokenizer parses the markup;
// only known elements + attributes survive; script/style/foreignObject/
// SMIL/active content subtrees are dropped; hrefs must be #id or
// data:image/(png|jpeg|webp); loose text outside text elements is dropped.
// The pass runs to fixpoint (max 5). Standalone files also gain the SVG
// namespace when missing (inline HTML doesn't need it, <img> does).
const KEEP_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'path', 'circle', 'rect', 'line',
  'polyline', 'polygon', 'ellipse', 'text', 'tspan', 'textpath',
  'use', 'clippath', 'mask', 'lineargradient', 'radialgradient', 'stop',
  'pattern', 'filter', 'feturbulence', 'fecolormatrix', 'fegaussianblur',
  'feoffset', 'fecomposite', 'femerge', 'femergenode', 'feblend', 'feflood',
  'fecomponenttransfer', 'fefuncr', 'fefuncg', 'fefuncb', 'fefunca',
  'fediffuselighting', 'fespecularlighting', 'fedistantlight', 'fepointlight',
  'fespotlight', 'femorphology', 'feconvolvematrix', 'fedisplacementmap',
  'feimage', 'fetile', 'fedropshadow', 'image', 'marker',
]);
// Dropped WITH their subtree (text content included).
const DROP_SUBTREE = new Set([
  'script', 'style', 'foreignobject', 'iframe', 'embed', 'object',
  'metadata', 'title', 'desc', 'handler', 'listener', 'discard', 'cursor',
  'color-profile', 'font', 'font-face', 'font-face-src', 'font-face-uri',
  'font-face-format', 'glyph', 'missing-glyph', 'hkern', 'vkern',
  'animate', 'animatemotion', 'animatetransform', 'set', 'mpath',
]);
// Unwrapped (tag dropped, children kept): links and unknown elements.
const UNWRAP = new Set(['a']);
const KEEP_ATTRS = new Set([
  'id', 'class', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r',
  'rx', 'ry', 'width', 'height', 'points', 'offset', 'pathlength',
  'transform', 'viewbox', 'preserveaspectratio', 'fill', 'fill-opacity',
  'fill-rule', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
  'stroke-opacity', 'opacity', 'color', 'display', 'visibility',
  'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor',
  'letter-spacing', 'gradientunits', 'gradienttransform', 'spreadmethod',
  'fx', 'fy', 'stddeviation', 'basefrequency', 'numoctaves', 'seed',
  'stitchtiles', 'type', 'values', 'result', 'in', 'in2', 'operator',
  'k1', 'k2', 'k3', 'k4', 'mode', 'flood-color', 'flood-opacity',
  'lighting-color', 'azimuth', 'elevation', 'diffuseconstant',
  'specularconstant', 'specularexponent', 'surfacescale', 'kernelmatrix',
  'kernelunitlength', 'targetx', 'targety', 'edgemode', 'preservealpha',
  'clip-path', 'mask', 'filter', 'clip-rule', 'marker-start', 'marker-mid',
  'marker-end', 'mask-type', 'maskcontentunits', 'maskunits',
  'clippathunits', 'patternunits', 'patterncontentunits',
  'patterntransform', 'rotate', 'dx', 'dy', 'textlength', 'lengthadjust',
  'method', 'spacing', 'side', 'startoffset', 'shape-rendering',
  'text-rendering', 'image-rendering', 'color-interpolation',
  'color-interpolation-filters', 'direction', 'unicode-bidi',
  'writing-mode', 'dominant-baseline', 'alignment-baseline',
  'baseline-shift', 'stop-color', 'stop-opacity', 'refx', 'refy', 'orient',
  'markerwidth', 'markerheight', 'markerunits', 'min', 'max',
  'xmlns', 'xlink:href', 'href',
]);
// F50: SVG names are case-sensitive (viewBox, clipPath, feGaussianBlur),
// but the tokenizer lowercases for matching. Emit the canonical spelling
// for every known camelCase element/attribute — the old code wrote
// `viewbox`, which browsers ignore, so saved SVGs rendered as clipped
// quarter shapes (treg s1/s5).
const CANON = new Map([
  ['viewbox', 'viewBox'], ['preserveaspectratio', 'preserveAspectRatio'],
  ['clippath', 'clipPath'], ['lineargradient', 'linearGradient'],
  ['radialgradient', 'radialGradient'], ['textpath', 'textPath'],
  ['feturbulence', 'feTurbulence'], ['fecolormatrix', 'feColorMatrix'],
  ['fegaussianblur', 'feGaussianBlur'], ['feoffset', 'feOffset'],
  ['fecomposite', 'feComposite'], ['femerge', 'feMerge'],
  ['femergenode', 'feMergeNode'], ['feblend', 'feBlend'],
  ['feflood', 'feFlood'], ['fecomponenttransfer', 'feComponentTransfer'],
  ['fefuncr', 'feFuncR'], ['fefuncg', 'feFuncG'], ['fefuncb', 'feFuncB'],
  ['fefunca', 'feFuncA'], ['fediffuselighting', 'feDiffuseLighting'],
  ['fespecularlighting', 'feSpecularLighting'], ['fedistantlight', 'feDistantLight'],
  ['fepointlight', 'fePointLight'], ['fespotlight', 'feSpotLight'],
  ['femorphology', 'feMorphology'], ['feconvolvematrix', 'feConvolveMatrix'],
  ['fedisplacementmap', 'feDisplacementMap'], ['feimage', 'feImage'],
  ['fetile', 'feTile'], ['fedropshadow', 'feDropShadow'],
  ['gradientunits', 'gradientUnits'], ['gradienttransform', 'gradientTransform'],
  ['patternunits', 'patternUnits'], ['patterncontentunits', 'patternContentUnits'],
  ['patterntransform', 'patternTransform'], ['maskcontentunits', 'maskContentUnits'],
  ['maskunits', 'maskUnits'], ['clippathunits', 'clipPathUnits'],
  ['basefrequency', 'baseFrequency'], ['numoctaves', 'numOctaves'],
  ['stddeviation', 'stdDeviation'], ['kernelmatrix', 'kernelMatrix'],
  ['kernelunitlength', 'kernelUnitLength'], ['targetx', 'targetX'],
  ['targety', 'targetY'], ['edgemode', 'edgeMode'], ['preservealpha', 'preserveAlpha'],
  ['stitchtiles', 'stitchTiles'], ['surfacescale', 'surfaceScale'],
  ['specularconstant', 'specularConstant'], ['specularexponent', 'specularExponent'],
  ['diffuseconstant', 'diffuseConstant'], ['lightingcolor', 'lightingColor'],
  ['floodcolor', 'floodColor'], ['floodopacity', 'floodOpacity'],
  ['stopcolor', 'stopColor'], ['stopopacity', 'stopOpacity'],
  ['refx', 'refX'], ['refy', 'refY'], ['markerwidth', 'markerWidth'],
  ['markerheight', 'markerHeight'], ['markerunits', 'markerUnits'],
  ['textlength', 'textLength'], ['lengthadjust', 'lengthAdjust'],
  ['startoffset', 'startOffset'],
]);
const canonName = (n) => CANON.get(n) || n;
const URL_ATTRS = new Set([
  'filter', 'clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end',
]);
const TEXT_PARENTS = new Set(['text', 'tspan', 'textpath']);

function decodeEntities(s) {
  return String(s)
    .replace(/&(amp|lt|gt|quot|apos);/gi, (m, n) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[n.toLowerCase()]));
}

// Tokenizer: tolerant; a `<` before `>` ends the tag (kills nesting tricks
// like <scr<script></script>ipt>); unclosed input auto-closes at EOF.
function tokenizeSvg(src) {
  const tokens = [];
  const s = String(src);
  let i = 0;
  const n = s.length;
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt < 0) { tokens.push({ kind: 'text', v: s.slice(i) }); break; }
    if (lt > i) tokens.push({ kind: 'text', v: s.slice(i, lt) });
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (s.startsWith('<!', lt) || s.startsWith('<?', lt)) {
      const end = s.indexOf('>', lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    // Tag: scan to `>` but bail on a nested `<` (tolerant HTML behaviour).
    let j = lt + 1;
    let closing = false;
    if (s[j] === '/') { closing = true; j++; }
    const nameM = /^[a-zA-Z][\w:.-]*/.exec(s.slice(j));
    if (!nameM) { tokens.push({ kind: 'text', v: '<' }); i = lt + 1; continue; }
    const name = nameM[0].toLowerCase();
    j += nameM[0].length;
    if (closing) {
      const end = s.indexOf('>', j);
      i = end < 0 ? n : end + 1;
      tokens.push({ kind: 'close', name });
      continue;
    }
    const attrs = [];
    let selfClose = false;
    let done = false;
    while (j < n && !done) {
      while (j < n && /[\s]/.test(s[j])) j++;
      if (j >= n) break;
      if (s[j] === '>') { j++; done = true; break; }
      if (s[j] === '/' && s[j + 1] === '>') { selfClose = true; j += 2; done = true; break; }
      if (s[j] === '<') break; // nested `<`: end tag here, reprocess
      const aM = /^[\w:.-]+/.exec(s.slice(j));
      if (!aM) { j++; continue; }
      const aName = aM[0].toLowerCase();
      j += aM[0].length;
      while (j < n && /[\s]/.test(s[j])) j++;
      let aVal = '';
      if (s[j] === '=') {
        j++;
        while (j < n && /[\s]/.test(s[j])) j++;
        const q = s[j];
        if (q === '"' || q === "'") {
          j++;
          const end = s.indexOf(q, j);
          // A `<` inside a quoted value ends the tag (tolerant bailout).
          const nest = s.indexOf('<', j);
          if (end < 0 || (nest >= 0 && nest < end)) break;
          aVal = s.slice(j, end);
          j = end + 1;
        } else {
          const vM = /^[^\s>]+/.exec(s.slice(j));
          aVal = vM ? vM[0] : '';
          j += aVal.length;
        }
      }
      attrs.push({ n: aName, v: aVal });
    }
    i = j;
    tokens.push({ kind: 'open', name, attrs, selfClose });
  }
  return tokens;
}

function cleanHref(v) {
  // Decode entities, strip whitespace/control chars, then judge.
  const d = decodeEntities(v).replace(/&#?\w+;/g, '').replace(/[\s\x00-\x1f\x7f]/g, '');
  if (/^#/.test(d)) return d.startsWith('#') ? d : null;
  const m = /^data:(image\/(png|jpeg|webp));base64,([a-zA-Z0-9+/=]+)$/i.exec(d);
  if (m) return `data:${m[1].toLowerCase()};base64,${m[3]}`;
  return null;
}

function cleanUrlRef(v) {
  const d = String(v).trim();
  if (d === '' || d === 'none') return d === '' ? null : 'none';
  return /^url\(#[^)]+\)$/.test(d) ? d : null;
}

function filterSvgOnce(src) {
  const tokens = tokenizeSvg(src);
  const root = { kind: 'root', kids: [] };
  const stack = [root];
  const pushText = (v) => {
    if (!v) return;
    stack[stack.length - 1].kids.push({ kind: 'text', v });
  };
  for (const t of tokens) {
    if (t.kind === 'text') { pushText(t.v); continue; }
    if (t.kind === 'close') {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === t.name) { stack.length = k; break; }
      }
      continue;
    }
    // open
    const node = { kind: 'el', name: t.name, attrs: t.attrs, kids: [] };
    stack[stack.length - 1].kids.push(node);
    if (!t.selfClose) stack.push(node);
  }
  const escT = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escA = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const renderKids = (node, inText) => {
    let out = '';
    for (const k of node.kids || []) {
      if (k.kind === 'text') {
        if (inText && /\S/.test(k.v)) out += escT(k.v);
        continue;
      }
      const name = k.name;
      if (DROP_SUBTREE.has(name)) continue;
      if (!KEEP_ELEMENTS.has(name) && !UNWRAP.has(name)) {
        out += renderKids(k, false); // unknown: unwrap
        continue;
      }
      if (UNWRAP.has(name)) { out += renderKids(k, inText); continue; }
      if (name === 'use') {
        const h = (k.attrs || []).find((a) => a.n === 'href' || a.n === 'xlink:href');
        if (!h || !cleanHref(h.v)?.startsWith('#')) continue;
      }
      const kept = [];
      for (const a of k.attrs || []) {
        if (a.n === 'style') continue;
        if (a.n.startsWith('on')) continue; // belt-and-braces: allowlist has no on*
        if (a.n === 'href' || a.n === 'xlink:href' || a.n === 'src') {
          const c = cleanHref(a.v);
          if (c == null) continue;
          kept.push({ n: a.n, v: c });
          continue;
        }
        if (URL_ATTRS.has(a.n)) {
          const c = cleanUrlRef(a.v);
          if (c == null) continue;
          kept.push({ n: a.n, v: c });
          continue;
        }
        if (a.n.startsWith('data-') || a.n.startsWith('aria-') || a.n === 'xml:space') {
          kept.push({ n: a.n, v: a.v });
          continue;
        }
        if (!KEEP_ATTRS.has(a.n)) continue;
        kept.push({ n: a.n, v: a.v });
      }
      const attrStr = kept.map((a) => ` ${canonName(a.n)}="${escA(a.v)}"`).join('');
      const inner = renderKids(k, inText || TEXT_PARENTS.has(name));
      const tagOut = canonName(name);
      out += inner ? `<${tagOut}${attrStr}>${inner}</${tagOut}>` : `<${tagOut}${attrStr}/>`;
    }
    return out;
  };
  return renderKids(root, false);
}

export function sanitizeSvg(src) {
  let out = String(src);
  for (let i = 0; i < 5; i++) {
    const next = filterSvgOnce(out);
    if (next === out) { out = next; break; }
    out = next;
  }
  out = out.replace(/<svg\b([^>]*)>/i, (m, attrs) => /xmlns\s*=/.test(attrs)
    ? m
    : `<svg xmlns="http://www.w3.org/2000/svg"${attrs ? ' ' + attrs.trim() : ''}>`);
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
  const iconSet = aggregateSetGuess(iconVotes);
  if (iconSet.note) notes.push(`icon set: ${iconSet.note}`);
  return { svgs, icon_set: iconSet, files: [...seen.values()].filter((e) => e.file).map((e) => ({ rel: e.file, content: e.clean })), notes };
}
