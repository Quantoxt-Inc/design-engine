// Gradient parsing (04-graphics-assets.md): every linear/radial/conic
// layer (incl. repeating) from computed background-image, stops with
// positions, stop colours linked to colour clusters by delta E. The studio
// re-renders the canonical reconstruction next to the original crop, which
// proves the parse is faithful.
import { parseColor, toHex } from '../tokens/parse.mjs';
import { rgbToOklab, deltaE, DE_VALIDATE } from '../tokens/oklch.mjs';

// Split on top-level commas (commas inside color functions don't split).
export function splitLayers(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(s)) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Split a stop list on top-level whitespace, keeping color functions whole.
function splitStopTokens(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of String(s)) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const POS = /^(-?\d*\.?\d+)(%|px|em|rem|vw|vh)?$/;

export function parseGradient(layer) {
  const m = String(layer).trim().match(/^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/is);
  if (!m) return null;
  const [, repeating, type, inner] = m;
  const args = splitLayers(inner);
  if (!args.length) return null;
  // First arg is a direction/shape prelude when it parses as neither a
  // colour nor a colour+position stop.
  let prelude = null;
  let stopArgs = args;
  const looksLikeStop = (a) => {
    const toks = splitStopTokens(a);
    return toks.some((t) => parseColor(t));
  };
  if (!looksLikeStop(args[0])) {
    prelude = args[0];
    stopArgs = args.slice(1);
  }
  const stops = [];
  for (const a of stopArgs) {
    const toks = splitStopTokens(a);
    if (!toks.length) continue;
    let color = null, positions = [];
    for (const t of toks) {
      if (!color && parseColor(t)) color = t;
      else if (POS.test(t)) positions.push(t);
      else if (!color) { color = null; break; } // unknown token, not a stop
    }
    if (!color) continue;
    stops.push({ color, positions });
  }
  if (!stops.length) return null;
  return { type, repeating: !!repeating, prelude, stops };
}

export function linkStops(stops, clusters) {
  const table = (clusters || []).map((c) => ({ hex: c.hex, lab: rgbToOklab(parseColor(c.hex).slice(0, 3)) }));
  return stops.map((s) => {
    const rgb = parseColor(s.color);
    const hex = toHex(rgb);
    let best = null, bestD = Infinity;
    for (const c of table) {
      const d = deltaE(rgbToOklab(rgb.slice(0, 3)), c.lab);
      if (d < bestD) { bestD = d; best = c.hex; }
    }
    return {
      ...s, hex,
      alpha: rgb[3],
      cluster: bestD <= DE_VALIDATE ? best : null,
      nearest: best,
      deltaE: Math.round(bestD * 10000) / 10000,
    };
  });
}

// All-normal layer lists mean no blending: collapse to null.
export function normalBlend(blend) {
  if (!blend) return null;
  const parts = String(blend).split(',').map((s) => s.trim());
  if (parts.every((p) => p === 'normal')) return null;
  return blend;
}
export function reconstruct(parsed, linked) {
  const stops = linked.map((s) => `${s.hex}${s.positions.length ? ' ' + s.positions.join(' ') : ''}`).join(', ');
  const head = `${parsed.repeating ? 'repeating-' : ''}${parsed.type}-gradient`;
  return parsed.prelude ? `${head}(${parsed.prelude}, ${stops})` : `${head}(${stops})`;
}

export function extractGradients(cssImages, clusters) {
  const gradients = [];
  let n = 0;
  for (const el of cssImages || []) {
    if (!el.image || el.hidden) continue;
    for (const layer of splitLayers(el.image)) {
      const parsed = parseGradient(layer);
      if (!parsed) continue;
      n++;
      const linked = linkStops(parsed.stops, clusters);
      const where = `${el.tag}${el.id ? '#' + el.id : ''}${el.cls ? '.' + el.cls : ''}`;
      gradients.push({
        id: `g${n}`,
        type: parsed.type,
        repeating: parsed.repeating,
        layers: 1,
        stops: linked,
        css: reconstruct(parsed, linked),
        where,
        bbox: el.bbox,
        blend: normalBlend(el.blend),
      });
    }
  }
  // Layered backgrounds on one element share an id group.
  const byEl = new Map();
  for (const g of gradients) {
    if (!byEl.has(g.where)) byEl.set(g.where, []);
    byEl.get(g.where).push(g);
  }
  for (const group of byEl.values()) {
    if (group.length > 1) for (const g of group) g.layers = group.length;
  }
  return gradients;
}
