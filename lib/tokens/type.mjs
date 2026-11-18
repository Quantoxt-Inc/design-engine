// Typography groups (02-tokens.md): group text by family stack, size,
// weight, line-height, spacing, transform, features. Weight by characters.
import { toPx } from './parse.mjs';
import { visible } from './color.mjs';

function familyKey(stack) {
  return String(stack || '').split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

export function extractType(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!visible(row)) continue;
    const chars = (row.text || '').trim().length;
    if (!chars) continue;
    const st = row.styles;
    const size = toPx(st['font-size'], { base: 16 });
    if (!size) continue;
    const weight = parseInt(st['font-weight'], 10) || 400;
    const lhRaw = (st['line-height'] || '').trim();
    const lh = lhRaw === 'normal' ? null : toPx(lhRaw, { base: size });
    const key = JSON.stringify([
      familyKey(st['font-family']), size, weight,
      lh == null ? null : Math.round(lh * 100) / 100,
      st['letter-spacing'] || '', st['text-transform'] || 'none',
      st['font-feature-settings'] || '', st['font-variation-settings'] || '',
      st['font-style'] || 'normal', st['text-align'] || 'start',
    ]);
    let g = groups.get(key);
    if (!g) {
      g = {
        family: familyKey(st['font-family']),
        size: [size], weight, lh: lh == null ? null : [lh],
        ls: st['letter-spacing'] || 'normal', transform: st['text-transform'] || 'none',
        features: st['font-feature-settings'] || 'normal', variation: st['font-variation-settings'] || 'normal',
        style: st['font-style'] || 'normal', align: st['text-align'] || 'start',
        chars: 0, roles: new Set(),
      };
      groups.set(key, g);
    }
    g.chars += chars;
    const tag = row.tag;
    if (/^h[1-6]$/.test(tag)) g.roles.add(tag);
    if (tag === 'button') g.roles.add('button');
    if (tag === 'a') g.roles.add('link');
    if (tag === 'code' || tag === 'pre') g.roles.add('code');
    if (tag === 'small') g.roles.add('small');
  }
  const sizes = [...groups.values()].map((g) => g.size[0]).sort((a, b) => b - a);
  return [...groups.values()]
    .map((g, i) => ({
      id: `t${i + 1}`,
      family: g.family,
      size: g.size[0],
      weight: g.weight,
      lh: g.lh ? g.lh[0] : null,
      ls: g.ls, transform: g.transform,
      chars: g.chars,
      roles: [...g.roles],
    }))
    .sort((a, b) => b.chars - a.chars)
    .map((g, i) => ({ ...g, id: `t${i + 1}` }));
}

export function typeScale(groups) {
  const uniq = [...new Set(groups.map((g) => g.size))].sort((a, b) => a - b);
  if (uniq.length < 2) return { steps: uniq, ratio: null };
  const ratios = [];
  for (let i = 1; i < uniq.length; i++) ratios.push(uniq[i] / uniq[i - 1]);
  const avg = ratios.reduce((a, r) => a + r, 0) / ratios.length;
  const even = ratios.every((r) => Math.abs(r - avg) / avg < 0.03);
  return { steps: uniq, ratio: even ? Math.round(avg * 100) / 100 : null };
}
