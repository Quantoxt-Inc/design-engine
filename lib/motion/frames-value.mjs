// Shared value-mapping utils for deterministic capture (split from
// frames.mjs, phase 6/F37): numeric decomposition of rendered values,
// individual transform components, keyframe lookup, per-segment declared
// easing. Pure functions, used by fitting (frames.mjs) and posing
// (frames-sheets.mjs). No behaviour change.
import { parseEasing } from './index.mjs';

export function numVal(v) {
  const m = String(v ?? '').trim().match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
  if (!m) return null;
  return { n: parseFloat(m[1]), unit: m[2] || null };
}

export function parseRGB(s) {
  const m = String(s || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
  const h = String(s || '').trim().match(/^#([0-9a-f]{6})$/i);
  if (h) return [parseInt(h[1].slice(0, 2), 16), parseInt(h[1].slice(2, 4), 16), parseInt(h[1].slice(4, 6), 16)];
  return null;
}

// Decompose a CSS 2D matrix into §5 props (never a raw matrix).
// matrix(a, b, c, d, e, f): translate + rotate + scale + skew.
export function decomposeMatrix(str) {
  const m = String(str || '').match(/^matrix\(([^)]+)\)$/);
  if (!m) return null;
  const p = m[1].split(',').map(Number);
  if (p.length !== 6 || p.some((v) => !isFinite(v))) return null;
  const [a, b, c, d, e, f] = p;
  const out = {};
  if (Math.abs(e) > 1e-9 || Math.abs(f) > 1e-9) {
    out.translateX = { n: e, unit: 'px' };
    out.translateY = { n: f, unit: 'px' };
  }
  const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
  if (Math.abs(sx - 1) > 1e-6) out.scaleX = { n: sx, unit: null };
  if (Math.abs(sy - 1) > 1e-6) out.scaleY = { n: sy, unit: null };
  const rot = Math.atan2(b, a) * 180 / Math.PI;
  if (Math.abs(rot) > 1e-6) out.rotate = { n: rot, unit: 'deg' };
  // Skew (shear left after removing rotation+scale).
  const denom = sx * sy;
  if (denom > 1e-9) {
    const skew = Math.atan((a * c + b * d) / denom) * 180 / Math.PI;
    if (Math.abs(skew) > 1e-4) out.skewX = { n: skew, unit: 'deg' };
  }
  return out;
}

// Project a color sample onto the from→to axis: 0 at `from`, 1 at `to`.
export function colorAxis(v, from, to) {
  const c = parseRGB(v), a = parseRGB(from), b = parseRGB(to);
  if (!c || !a || !b) return null;
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const denom = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  if (denom < 1e-9) return null;
  return (ac[0] * ab[0] + ac[1] * ab[1] + ac[2] * ab[2]) / denom;
}

export function lerpColor(from, to, t) {
  const a = parseRGB(from), b = parseRGB(to);
  if (!a || !b) return to;
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function evalKeysAt(keys, x) {
  if (!keys.length) return null;
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) {
      const [x0, v0] = keys[i - 1], [x1, v1] = keys[i];
      const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
      if (typeof v0 === 'number' && typeof v1 === 'number') return v0 + (v1 - v0) * t;
      if (parseRGB(v0) && parseRGB(v1)) return lerpColor(v0, v1, t);
      return t < 0.5 ? v0 : v1;
    }
  }
  return keys[keys.length - 1][1];
}

// Match a phase-4 entry to a frames-load WAAPI item: keyframes name (or
// transition property) + target selector + bbox proximity. Never by id.
export function propNum(prop, v) {
  if (/^(translate|scale|rotate)$/i.test(prop)) return indNum(prop, v);
  if (typeof v === 'number' && isFinite(v)) return v;
  if (/^(transform|translateX|translateY|scaleX|scaleY|skewX|skewY)$/i.test(prop) && typeof v === 'string' && /^matrix\(/.test(v)) {
    const dec = decomposeMatrix(v);
    return dec && dec[prop] ? dec[prop].n : null;
  }
  const nv = numVal(v);
  return nv ? nv.n : null;
}

// Components of an individual translate/scale/rotate value:
// { v: [...], u: [...] } or null. 'none'/empty = identity.
export function indComps(prop, v) {
  const ident = /^scale$/i.test(prop) ? 1 : 0;
  const du = indUnit(prop);
  if (typeof v === 'number' && isFinite(v)) return { v: [v], u: [du] };
  const s = String(v ?? '').trim();
  if (!s || /^none$/i.test(s)) return { v: [ident], u: [du] };
  const out = [], us = [];
  for (const p of s.split(/[\s,]+/).filter(Boolean).slice(0, 3)) {
    const m = p.match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
    if (!m) return null;
    out.push(parseFloat(m[1])); us.push(m[2] || du);
  }
  if (!out.length) return null;
  return { v: out, u: us };
}

// Rendered value → segment value axis. Kept for unit tests; the pass
// uses propNum + observed ranges via samplesInSeg.
export function valueToAxis(rawV, track, seg) {
  const keys = track.keys || [];
  const k0 = keyAt(keys, seg.from), k1 = keyAt(keys, seg.to);
  if (/^(transform|translateX|translateY|scaleX|scaleY|skewX|skewY)$/i.test(track.prop)) {
    const dec = decomposeMatrix(rawV);
    if (!dec || !dec[track.prop]) return null;
    const cur = dec[track.prop].n;
    const a = numVal(k0)?.n, b = numVal(k1)?.n;
    if (a == null || b == null || Math.abs(b - a) < 1e-9) return null;
    return (cur - a) / (b - a);
  }
  if (/^(translate|scale|rotate)$/i.test(track.prop)) {
    const cur = indNum(track.prop, rawV);
    const a = indNum(track.prop, k0), b = indNum(track.prop, k1);
    if (cur == null || a == null || b == null || Math.abs(b - a) < 1e-9) return null;
    return (cur - a) / (b - a);
  }
  if (typeof k0 === 'number' && typeof k1 === 'number') {
    const nv = numVal(rawV);
    if (!nv || Math.abs(k1 - k0) < 1e-9) return null;
    return (nv.n - k0) / (k1 - k0);
  }
  return colorAxis(rawV, k0, k1);
}

// Numeric value of an individual translate/scale/rotate property or
// keyframe endpoint: first component; 'none'/empty = identity
// (translate/rotate 0, scale 1). Units assumed px/deg (keyframes text
// rarely uses anything else; disclosed).
export function indNum(prop, v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  const s = String(v ?? '').trim();
  if (!s || /^none$/i.test(s)) return /^scale$/i.test(prop) ? 1 : 0;
  const m = s.match(/^(-?\d*\.?\d+)/);
  return m ? parseFloat(m[1]) : null;
}

export function indUnit(prop) {
  if (/^rotate$/i.test(prop)) return 'deg';
  if (/^scale$/i.test(prop)) return '';
  return 'px'; // translate, stroke-dashoffset
}

export function keyAt(keys, at) {
  if (!keys.length) return null;
  let best = keys[0][1];
  for (const [a, v] of keys) if (a <= at + 1e-9) best = v;
  return best;
}

export function segDeclared(track, plan, seg) {
  const ke = {};
  for (const [at, e] of track.keyEasings || []) ke[at] = e;
  if (ke[seg.from] != null) {
    try { return { ...parseEasing(ke[seg.from]), declared: true }; } catch {}
  }
  // Authored declaration first: track.easing may hold a previous run's
  // fallback (re-runs must stay idempotent).
  return track.declared || track.easing;
}

// ---- frame sheets + refs ----
