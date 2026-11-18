// Spacing, layout, shape, breakpoints (02-tokens.md).
import { toPx, parseShadowLayer, splitLayers, parseColor } from './parse.mjs';
import { visible } from './color.mjs';

const PAD = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'];
const MAR = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'];

function hist(rows, props) {
  const h = {};
  for (const row of rows) {
    if (!visible(row)) continue;
    const vals = {};
    for (const p of props) {
      const v = toPx(row.styles[p], { base: 16 });
      if (v == null || v === 0) continue;
      vals[p] = Math.round(v * 100) / 100;
    }
    // gap/row-gap/column-gap compute identically: count once, not 3×.
    const uniq = [...new Set(Object.values(vals))];
    if (props.includes('gap') && uniq.length === 1) {
      const k = String(uniq[0]);
      h[k] = (h[k] || 0) + 1;
      continue;
    }
    for (const v of Object.values(vals)) {
      const k = String(v);
      h[k] = (h[k] || 0) + 1;
    }
  }
  return Object.entries(h).map(([v, n]) => ({ v: Number(v), n })).sort((a, b) => a.v - b.v);
}

function baseUnit(all) {
  const vals = all.map((e) => Math.abs(e.v)).filter((v) => v > 0);
  if (!vals.length) return null;
  // Real sites mix fractional px (transforms, fluid type); accept the unit
  // when ≥80% of values are divisible by it.
  for (const cand of [8, 4]) {
    const hit = vals.filter((v) => Math.abs(v / cand - Math.round(v / cand)) < 1e-9).length;
    if (hit / vals.length >= 0.8) return cand;
  }
  return null;
}

export function extractSpace(rows) {
  const pad = hist(rows, PAD);
  const mar = hist(rows, MAR);
  const gap = hist(rows, ['gap', 'row-gap', 'column-gap']);
  return {
    padding: pad, margin: mar, gap,
    base: baseUnit([...pad, ...mar, ...gap]),
    steps: [...new Set([...pad, ...mar, ...gap].map((e) => e.v))].sort((a, b) => a - b),
  };
}

export function extractShape(rows) {
  const radii = {}, borders = {}, shadows = [];
  for (const row of rows) {
    if (!visible(row)) continue;
    const st = row.styles;
    for (const p of ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius']) {
      const v = toPx(st[p], { base: 16 });
      if (v == null || v === 0) continue;
      const k = String(v);
      radii[k] = (radii[k] || 0) + 1;
    }
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const w = toPx(st[`border-${side}-width`], { base: 16 });
      const s = st[`border-${side}-style`];
      if (w == null || w === 0 || !s || s === 'none') continue;
      const k = `${w}px ${s}`;
      borders[k] = (borders[k] || 0) + 1;
    }
    const raw = st['box-shadow'];
    if (raw && raw !== 'none') {
      const layers = splitLayers(raw).map(parseShadowLayer).filter(Boolean);
      if (layers.length) shadows.push({ layers, count: 1, where: row.tag });
    }
  }
  // Cluster identical stacks (a tinted two-layer stack is one token).
  const stacks = new Map();
  for (const s of shadows) {
    const key = JSON.stringify(s.layers);
    const cur = stacks.get(key);
    if (cur) cur.count++;
    else stacks.set(key, { layers: s.layers, count: 1, where: s.where });
  }
  return {
    radii: Object.entries(radii).map(([v, n]) => ({ v: Number(v), n })).sort((a, b) => a.v - b.v),
    borders: Object.entries(borders).map(([v, n]) => ({ v, n })),
    shadows: [...stacks.values()].sort((a, b) => b.count - a.count),
  };
}

export function extractBreakpoints(texts) {
  // Rank @media width conditions by how many rules each one holds.
  const counts = {};
  for (const { text } of texts) {
    if (typeof text !== 'string') continue;
    for (const m of text.matchAll(/@media[^{]*\(\s*(?:max|min)-width\s*:\s*([\d.]+)px\s*\)\s*\{/g)) {
      const px = m[1];
      // Brace-match the block, count inner rule blocks.
      let depth = 1, i = m.index + m[0].length, rules = 0, inner = 0;
      for (; i < text.length && depth > 0; i++) {
        if (text[i] === '{') { depth++; if (depth === 2) inner = i; }
        if (text[i] === '}') { depth--; if (depth === 1) rules++; }
      }
      void inner;
      counts[px] = (counts[px] || 0) + rules;
    }
  }
  return Object.entries(counts)
    .map(([px, n]) => ({ px: Number(px), rules: n }))
    .sort((a, b) => b.rules - a.rules || a.px - b.px);
}

export function extractContainers(rows) {
  // Wide wrappers with a max-width: the layout's containers.
  const counts = {};
  for (const row of rows) {
    if (!visible(row)) continue;
    const mw = (row.styles['max-width'] || '').trim();
    if (!mw || mw === 'none') continue;
    const px = toPx(mw, { base: 16 });
    if (px == null || px < 640) continue;
    counts[px] = (counts[px] || 0) + 1;
  }
  return Object.entries(counts)
    .map(([px, n]) => ({ px: Number(px), n }))
    .sort((a, b) => b.n - a.n || b.px - a.px);
}

export function bodyGutter(rows) {
  const body = rows.find((r) => r.tag === 'body');
  if (!body) return null;
  const l = toPx(body.styles['padding-left'], { base: 16 });
  const r = toPx(body.styles['padding-right'], { base: 16 });
  if (l == null && r == null) return 0;
  return Math.max(l || 0, r || 0);
}

export function extractEffects(rows) {
  const opacity = {}, backdrop = {}, blend = {}, z = {};
  const bump = (map, k) => { map[k] = (map[k] || 0) + 1; };
  for (const row of rows) {
    if (!visible(row)) continue;
    const st = row.styles;
    const op = parseFloat(st.opacity);
    if (!Number.isNaN(op) && op < 1) bump(opacity, String(Math.round(op * 100) / 100));
    const bf = (st['backdrop-filter'] || '').trim();
    if (bf && bf !== 'none') bump(backdrop, bf);
    const mb = (st['mix-blend-mode'] || '').trim();
    if (mb && mb !== 'normal') bump(blend, mb);
    const zi = (st['z-index'] || '').trim();
    if (zi && zi !== 'auto') bump(z, zi);
  }
  const hist = (m) => Object.entries(m).map(([v, n]) => ({ v, n })).sort((a, b) => b.n - a.n);
  return { opacity: hist(opacity), backdropFilter: hist(backdrop), blendModes: hist(blend), zIndex: hist(z) };
}

export function fluidClamp(declared, measured) {
  // measured: [{width, size}] at 1440/768/375. Fit size = a*vw + b, compare
  // against the declared clamp() when present.
  if (!measured || measured.length < 2) return null;
  const n = measured.length;
  const sx = measured.reduce((a, m) => a + m.width, 0);
  const sy = measured.reduce((a, m) => a + m.size, 0);
  const sxx = measured.reduce((a, m) => a + m.width * m.width, 0);
  const sxy = measured.reduce((a, m) => a + m.width * m.size, 0);
  const denom = n * sxx - sx * sx;
  if (!denom) return null;
  const a = (n * sxy - sx * sy) / denom;
  const b = (sy - a * sx) / n;
  const err = Math.max(...measured.map((m) => Math.abs(m.size - (a * m.width + b))));
  return { a: Math.round(a * 10000) / 10000, b: Math.round(b * 100) / 100, err: Math.round(err * 100) / 100, declared: declared || null };
}
