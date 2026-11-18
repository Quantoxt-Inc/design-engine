// Parsing primitives for token extraction. All values come from computed
// styles (already resolved to px/rgb by the browser) or stylesheet text.
const NAMED = {
  black: [0, 0, 0, 1], white: [255, 255, 255, 1], red: [255, 0, 0, 1],
  transparent: [0, 0, 0, 0],
};

// Parse any CSS colour to [r,g,b,a]. Returns null when not a colour.
export function parseColor(str) {
  if (typeof str !== 'string') return null;
  const v = str.trim().toLowerCase();
  if (!v || v === 'none' || v === 'currentcolor') return null;
  if (Object.hasOwn(NAMED, v)) return [...NAMED[v]];
  let m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    if (h.length === 4) h = [...h].map((c) => c + c).join('');
    const n = parseInt(h, 16);
    if (h.length === 6) return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
    return [(n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, ((n & 255) / 255)];
  }
  m = v.match(/^rgba?\(\s*([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(',').map((p) => p.trim());
    if (parts.length < 3) return null;
    const num = (p) => {
      if (p.endsWith('%')) return Math.round((parseFloat(p) / 100) * 255);
      return parseFloat(p);
    };
    const a = parts[3] === undefined ? 1 : parseFloat(parts[3]);
    if ([num(parts[0]), num(parts[1]), num(parts[2]), a].some((n) => Number.isNaN(n))) return null;
    return [num(parts[0]), num(parts[1]), num(parts[2]), a];
  }
  m = v.match(/^hsla?\(\s*([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(',').map((p) => p.trim());
    if (parts.length < 3) return null;
    const h = ((parseFloat(parts[0]) % 360) + 360) % 360 / 360;
    const s = parseFloat(parts[1]) / 100, l = parseFloat(parts[2]) / 100;
    const a = parts[3] === undefined ? 1 : parseFloat(parts[3]);
    if ([h, s, l, a].some((n) => Number.isNaN(n))) return null;
    const f = (p, q, t) => {
      if (t < 0) t += 1; if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [Math.round(f(p, q, h + 1 / 3) * 255), Math.round(f(p, q, h) * 255), Math.round(f(p, q, h - 1 / 3) * 255), a];
  }
  return null;
}

export function toHex([r, g, b, a]) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  const base = `#${h(r)}${h(g)}${h(b)}`;
  if (a === undefined || a >= 1) return base;
  return base + h(a * 255);
}

// Parse a computed length to px. Computed styles are px already, except
// line-height (number/normal), font-weight (number), letter-spacing (normal).
export function toPx(str, { base = 16, lh = null } = {}) {
  if (typeof str !== 'string') return null;
  const v = str.trim().toLowerCase();
  if (!v || v === 'none' || v === 'normal' || v === 'auto') {
    if (v === 'normal' && lh != null) return lh * base;
    return null;
  }
  let m = v.match(/^(-?[\d.]+)px$/);
  if (m) return parseFloat(m[1]);
  m = v.match(/^(-?[\d.]+)$/);
  if (m) return parseFloat(m[1]) * base; // bare number: em factor (line-height)
  m = v.match(/^(-?[\d.]+)em$/);
  if (m) return parseFloat(m[1]) * base;
  return null;
}

// Split a multi-layer value on top-level commas (ignores commas in parens).
export function splitLayers(str) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(str)) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Parse one box-shadow layer to {x,y,blur,spread,colour,inset}. Null if none.
export function parseShadowLayer(layer) {
  const v = layer.trim().toLowerCase();
  if (!v || v === 'none') return null;
  const inset = /\binset\b/.test(v);
  const noInset = v.replace(/\binset\b/g, '').trim();
  // Colour is the (possibly functional) token that parses as a colour.
  const tokens = [];
  let depth = 0, cur = '';
  for (const ch of noInset) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ' ' && depth === 0) { if (cur) { tokens.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) tokens.push(cur);
  let colour = null;
  const nums = [];
  for (const t of tokens) {
    const c = parseColor(t);
    if (c && !colour) { colour = t; continue; }
    const px = t.match(/^(-?[\d.]+)px$/);
    if (px) { nums.push(parseFloat(px[1])); continue; }
    if (/^[a-z-]+$/.test(t)) continue; // unknown keyword: ignore
    return null;
  }
  if (nums.length < 2) return null;
  return {
    x: nums[0], y: nums[1],
    blur: nums[2] ?? 0, spread: nums[3] ?? 0,
    colour, inset,
  };
}

// Resolve var() chains against a name->value map. Returns {value, var} where
// var is the outermost variable name, or null when no var() is involved.
export function resolveVars(value, vars, depth = 0) {
  if (typeof value !== 'string' || !value.includes('var(') || depth > 10) return { value, var: null };
  const m = value.match(/var\(\s*(--[\w-]+)(?:\s*,\s*(.*?))?\s*\)$/);
  if (!m) {
    // var() embedded in a larger value: resolve each occurrence textually.
    let out = value, first = null;
    out = out.replace(/var\(\s*(--[\w-]+)(?:\s*,\s*(.*?))?\s*\)/g, (_, name, fallback) => {
      if (!first) first = name;
      if (vars[name] !== undefined) return vars[name];
      return fallback !== undefined ? fallback : _;
    });
    return { value: out, var: first };
  }
  const [, name, fallback] = m;
  if (vars[name] !== undefined) {
    const inner = resolveVars(vars[name], vars, depth + 1);
    return { value: inner.value, var: name };
  }
  if (fallback !== undefined) return resolveVars(fallback, vars, depth + 1);
  return { value, var: name };
}
