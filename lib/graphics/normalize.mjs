// Shared SVG canonicalization: build script and extractor use the same
// geometry keys, so vendored reference data matches measured icons.
const SHAPE = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse']);
const PRESENTATION = new Set(['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity', 'color', 'class', 'style']);

export function roundNums(s) {
  return String(s).replace(/-?\d*\.?\d+(?:e-?\d+)?/gi, (m) => {
    const n = parseFloat(m);
    if (!isFinite(n)) return m;
    return String(Math.round(n * 1000) / 1000);
  });
}

export function parseAttrs(tag) {
  const attrs = {};
  const re = /([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1]] = m[2].slice(1, -1);
  return attrs;
}

// Returns { key, features, shapes } where key is the geometry identity,
// features = [fillNone, strokeWidth, linecap, linejoin, grid], shapes =
// per-element { tag, attrs } for classification.
export function canonicalSvg(src) {
  const rootM = src.match(/<svg\b([^>]*)>/i);
  const root = rootM ? parseAttrs(rootM[1]) : {};
  const vb = (root.viewBox || root.viewbox || '0 0 24 24').trim().split(/[\s,]+/).map(Number);
  const grid = vb[2] || 24;
  const shapes = [];
  const parts = [];
  const re = /<(path|circle|rect|line|polyline|polygon|ellipse)\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(src))) {
    const tag = m[1].toLowerCase();
    const attrs = parseAttrs(m[2]);
    const d = (attrs.d || '').replace(/[\s,]+/g, '');
    if (tag === 'path' && (!d || /^M00h\d+v\d+H0z$/i.test(roundNums(d)))) continue;
    const keys = Object.keys(attrs).filter((k) => !PRESENTATION.has(k)).sort();
    const geom = keys.map((k) => `${k}=${roundNums(attrs[k])}`).join('|');
    parts.push(`${tag}(${geom})`);
    shapes.push({ tag, attrs });
  }
  // Children presentation (heroicons put linecap on path, not root).
  const mode = (vals) => {
    const c = new Map();
    for (const v of vals) { if (v != null && v !== '') c.set(v, (c.get(v) || 0) + 1); }
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  };
  const child = (k, parse) => {
    const vals = shapes.map((s) => s.attrs[k]).filter((v) => v != null && v !== '');
    if (!vals.length) return parse ? 0 : '';
    const v = mode(vals);
    return parse ? parseFloat(v) || 0 : v;
  };
  const strokeWidth = parseFloat(root['stroke-width']) || child('stroke-width', true);
  const linecap = (root['stroke-linecap'] || '').trim() || child('stroke-linecap');
  const linejoin = (root['stroke-linejoin'] || '').trim() || child('stroke-linejoin');
  const fillNone = (root.fill || child('fill') || 'currentColor').trim() === 'none' ? 1 : 0;
  return { key: parts.join(';'), features: [fillNone, strokeWidth, linecap, linejoin, grid], shapes };
}
