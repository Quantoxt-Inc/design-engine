// Colour extraction (02-tokens.md): every colour-bearing computed property,
// OKLab clustering at ΔE < 2, area weights, usage split, contrast pairs.
import { parseColor, toHex, toPx, parseShadowLayer, splitLayers } from './parse.mjs';
import { rgbToOklab, oklchOf, deltaE, DE_MERGE } from './oklch.mjs';

const SURFACE_PROPS = new Set(['background-color']);
const TEXT_PROPS = new Set(['color']);
const BORDER_PROPS = new Set([
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'outline-color', 'text-decoration-color',
]);
const ACCENT_PROPS = new Set(['fill', 'stroke', 'caret-color', 'accent-color']);

export function visible(row) {
  const st = row.styles;
  if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
  if (parseFloat(st.opacity) === 0) return false;
  const [, , w, h] = row.bounds;
  return w > 0 && h > 0;
}

function useOf(prop, row) {
  if (SURFACE_PROPS.has(prop)) return 'surface';
  if (BORDER_PROPS.has(prop)) return 'border';
  if (ACCENT_PROPS.has(prop)) return 'accent';
  if (TEXT_PROPS.has(prop)) return row.tag === 'a' ? 'link' : 'text';
  return 'text';
}

// Nearest opaque background walking up (self first). Returns rgba or null.
export function bgOf(row) {
  let r = row;
  while (r) {
    const c = parseColor(r.styles['background-color']);
    if (c && c[3] > 0.99) return c;
    r = r.parentRow;
  }
  return null;
}

function luminance([r, g, b]) {
  const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(fg, bg) {
  const l1 = luminance(fg), l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

const PROP_LIST = [...SURFACE_PROPS, ...TEXT_PROPS, ...BORDER_PROPS, ...ACCENT_PROPS];
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'text', 'g', 'use', 'mask', 'clippath']);
const EDITABLE_TAGS = new Set(['input', 'textarea', 'select']);

// Default computed colours (black borders with style:none, fill on HTML…)
// never render. Only count a colour when its property actually paints.
export function paints(prop, row) {
  const st = row.styles;
  if (prop.startsWith('border-')) {
    const side = prop.split('-')[1];
    return st[`border-${side}-style`] !== 'none' && parseFloat(st[`border-${side}-width`]) > 0;
  }
  if (prop === 'outline-color') return !!st['outline-style'] && st['outline-style'] !== 'none';
  if (prop === 'text-decoration-color') return !!st['text-decoration-line'] && st['text-decoration-line'] !== 'none';
  if (prop === 'fill' || prop === 'stroke') return SVG_TAGS.has(row.tag);
  if (prop === 'caret-color') {
    if (!EDITABLE_TAGS.has(row.tag)) return false;
    if (st.display === 'none') return false;
    return true;
  }
  return true;
}

export function collectColors(rows) {
  // Raw sightings: {rgb, alpha, area, use, row, prop, fg, bg}
  const seen = [];
  for (const row of rows) {
    if (!visible(row)) continue;
    const [x, y, w, h] = row.bounds;
    const area = Math.round(w * h);
    for (const prop of PROP_LIST) {
      const raw = row.styles[prop];
      if (!raw || !paints(prop, row)) continue;
      const c = parseColor(raw);
      if (!c || c[3] <= 0) continue;
      const use = useOf(prop, row);
      // Surface/text weight by painted area (text: chars × size). Borders
      // weight by strip area (perimeter × width), not the whole box.
      let weight = area;
      if (use === 'border' && prop.startsWith('border-')) {
        const side = prop.split('-')[1];
        const bw = toPx(row.styles[`border-${side}-width`], { base: 16 }) || 1;
        weight = Math.round(2 * (w + h) * bw * 100) / 100;
      }
      if (use === 'text' || use === 'link') {
        const chars = (row.text || '').trim().length;
        if (!chars) continue;
        const fs = toPx(row.styles['font-size'], { base: 16 }) || 16;
        weight = Math.round(chars * fs * 100) / 100;
      }
      seen.push({ rgb: [c[0], c[1], c[2]], alpha: Math.round(c[3] * 1000) / 1000, area: weight, use, row, prop });
    }
    for (const shadowProp of ['box-shadow', 'text-shadow']) {
      const raw = row.styles[shadowProp];
      if (!raw || raw === 'none') continue;
      for (const layer of splitLayers(raw)) {
        const p = parseShadowLayer(layer);
        if (!p || !p.colour) continue;
        const c = parseColor(p.colour);
        if (!c || c[3] <= 0) continue;
        seen.push({ rgb: [c[0], c[1], c[2]], alpha: Math.round(c[3] * 1000) / 1000, area, use: 'shadow', row, prop: shadowProp });
      }
    }
  }
  return seen;
}

export function clusterColors(seen) {
  // Greedy: biggest-area sighting seeds each cluster; merge at DE_MERGE.
  const sorted = [...seen].sort((a, b) => b.area - a.area);
  const clusters = [];
  for (const s of sorted) {
    const lab = rgbToOklab(s.rgb);
    let best = null;
    for (const c of clusters) {
      if (deltaE(lab, c.lab) < DE_MERGE) { best = c; break; }
    }
    if (!best) {
      best = { lab, members: [], uses: {}, area: 0, alphas: new Set(), count: 0 };
      clusters.push(best);
    }
    best.members.push(s);
    best.area += s.area;
    best.count++;
    best.uses[s.use] = (best.uses[s.use] || 0) + s.area;
    best.alphas.add(s.alpha);
  }
  const total = clusters.reduce((a, c) => a + c.area, 0) || 1;
  return clusters
    .map((c, i) => {
      // Representative: the biggest member (a real measured value).
      const rep = [...c.members].sort((a, b) => b.area - a.area)[0];
      // Bboxes where the colour is used (1440 snapshot space), capped so
      // tokens.json stays small; count says how many were seen.
      const boxes = [];
      for (const m of c.members) {
        if (boxes.length >= 200) break;
        const [x, y, w, h] = m.row.bounds;
        if (w > 0 && h > 0) boxes.push([Math.round(x), Math.round(y), Math.round(w), Math.round(h)]);
      }
      return {
        id: `c${i + 1}`,
        hex: toHex([...rep.rgb, 1]),
        oklch: oklchOf(rep.rgb),
        area: c.area,
        share: Math.round((c.area / total) * 10000) / 10000,
        uses: c.uses,
        alphas: [...c.alphas].sort(),
        count: c.count,
        boxes, boxCount: c.members.length,
      };
    })
    .sort((a, b) => b.area - a.area)
    .map((c, i) => ({ ...c, id: `c${i + 1}` }));
}

export function contrastPairs(rows) {
  const pairs = new Map();
  for (const row of rows) {
    if (!visible(row)) continue;
    if (!(row.text || '').trim()) continue;
    const raw = row.styles.color;
    if (!raw) continue;
    const fg = parseColor(raw);
    if (!fg || fg[3] <= 0) continue;
    const bg = bgOf(row);
    if (!bg) continue;
    const key = `${toHex([...fg.slice(0, 3), 1])} on ${toHex([...bg.slice(0, 3), 1])}`;
    const cur = pairs.get(key);
    pairs.set(key, { fg: toHex([...fg.slice(0, 3), 1]), bg: toHex([...bg.slice(0, 3), 1]), ratio: contrast(fg, bg), count: (cur?.count || 0) + 1 });
  }
  return [...pairs.values()].sort((a, b) => b.count - a.count);
}
