// Assemble tokens.json (02-tokens.md §Output) from width snapshots,
// stylesheet texts, and dark-mode data.
import { collectColors, clusterColors, contrastPairs } from './color.mjs';
import { parseColor } from './parse.mjs';
import { rgbToOklab, deltaE, DE_VALIDATE } from './oklch.mjs';
import { extractVars } from './vars.mjs';
import { extractType, typeScale } from './type.mjs';
import { extractSpace, extractShape, extractBreakpoints, fluidClamp, extractContainers, bodyGutter, extractEffects } from './shape.mjs';

function matchTypeSizes(primary, others) {
  // others: [{width, groups}]. Match the same group across widths by family
  // + weight + roles, then closest size (fluid type changes size).
  const key = (h) => h.family[0] + '|' + h.weight + '|' + h.roles.join(',');
  return primary.map((g) => {
    const sizes = [g.size];
    for (const o of others) {
      const cands = o.groups.filter((h) => key(h) === key(g));
      const pool = cands.length ? cands : o.groups.filter((h) => h.family[0] === g.family[0] && h.weight === g.weight);
      let m = null;
      for (const h of pool) {
        if (!m || Math.abs(h.size - g.size) < Math.abs(m.size - g.size)) m = h;
      }
      sizes.push(m ? m.size : g.size);
    }
    return { ...g, size: sizes };
  });
}

function fluidFits(snaps) {
  // Same node (tag + leading text + family) measured at 3 widths.
  const byKey = new Map();
  for (const { width, rows } of snaps) {
    for (const r of rows) {
      const t = (r.text || '').trim().slice(0, 24);
      if (!t) continue;
      const fam = String(r.styles['font-family'] || '').split(',')[0];
      const key = `${r.tag}|${t}|${fam}`;
      const size = parseFloat(r.styles['font-size']);
      if (!size) continue;
      const e = byKey.get(key) || { tag: r.tag, text: t, family: fam, at: [] };
      e.at.push({ width, size });
      byKey.set(key, e);
    }
  }
  const fits = [];
  for (const e of byKey.values()) {
    if (e.at.length < 3) continue;
    const uniq = new Set(e.at.map((m) => Math.round(m.size * 10)));
    if (uniq.size < 2) continue; // not fluid
    fits.push({ ...e, fit: fluidClamp(null, e.at) });
  }
  return fits.sort((a, b) => b.at[0].size - a.at[0].size).slice(0, 10);
}

function pairDark(light, dark) {
  const pairs = [];
  const used = new Set();
  const topSurface = [...light].sort((a, b) => (b.uses.surface || 0) - (a.uses.surface || 0))[0];
  const take = (l, i, sameVar) => { used.add(i); pairs.push({ light: l.hex, dark: dark[i].hex, sameVar: !!sameVar }); };
  // Pass 1: same variable both sides (a var flipped value in dark mode).
  for (const l of light) {
    if (!l.var) continue;
    const i = dark.findIndex((d, j) => !used.has(j) && d.var === l.var);
    if (i >= 0) take(l, i, true);
  }
  // Pass 2: same usage signature, else first leftover.
  for (const l of light) {
    if (pairs.some((p) => p.light === l.hex)) continue;
    let best = null, bestScore = -1;
    for (let i = 0; i < dark.length; i++) {
      if (used.has(i)) continue;
      const lUses = Object.keys(l.uses).sort().join(',');
      const dUses = Object.keys(dark[i].uses).sort().join(',');
      const score = lUses === dUses ? 2 : 1;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best != null) take(l, best, false);
  }
  // A forced-dark snapshot of a light-only site pairs everything with
  // itself. Dark mode is real only when something actually flipped: a
  // shared variable resolving differently, or the dominant surface changing.
  const flipped = pairs.some((p) => p.light !== p.dark &&
    (p.sameVar || (topSurface && p.light === topSurface.hex)));
  return { pairs, flipped };
}

export function extractTokens({ site, capturedAt, widths, rows1440, rows768, rows375, rowsDark, styleSheets, inlineVarUse, computedVars, darkVars, renderedFonts }) {
  const colors = clusterColors(collectColors(rows1440));
  const g1440 = extractType(rows1440, { renderedFonts });
  const withSizes = matchTypeSizes(g1440, [
    { width: 768, groups: extractType(rows768 || []) },
    { width: 375, groups: extractType(rows375 || []) },
  ]);
  const vars = extractVars({ texts: styleSheets, inlineUse: inlineVarUse, computed: computedVars });
  // Link clusters to the site's own variable names (02-tokens.md): a var
  // whose resolved value parses to within validator tolerance of the rep.
  const varColors = Object.entries(vars)
    .map(([name, v]) => ({ name, rgb: parseColor(v.value) }))
    .filter((v) => v.rgb && v.rgb[3] > 0);
  const linkVars = (list, table) => {
    for (const c of list) {
      const rep = parseColor(c.hex);
      if (!rep) continue;
      const lab = rgbToOklab(rep.slice(0, 3));
      for (const v of table) {
        if (deltaE(lab, rgbToOklab(v.rgb.slice(0, 3))) <= DE_VALIDATE) { c.var = v.name; break; }
      }
    }
  };
  linkVars(colors, varColors);
  // Dark mode: a forced-dark snapshot of a light-only site differs only by
  // sampling noise. Dark is real only when something flipped: a shared
  // variable resolving differently, or the dominant surface changing.
  let schemes = ['light'], colorsDark = [], darkPairs = [];
  let darkNote = null;
  if (rowsDark) {
    const darkSeen = clusterColors(collectColors(rowsDark));
    const darkValues = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.value]));
    for (const [k, v] of Object.entries(darkVars || {})) { if (v) darkValues[k] = v; }
    const darkVarColors = Object.entries(darkValues)
      .map(([name, value]) => ({ name, rgb: parseColor(value) }))
      .filter((v) => v.rgb && v.rgb[3] > 0);
    linkVars(darkSeen, darkVarColors);
    const { pairs, flipped } = pairDark(colors, darkSeen);
    if (!flipped) {
      darkNote = 'no dark variant detected: forced dark changes nothing material, schemes stay light-only';
    } else {
      schemes = ['light', 'dark'];
      colorsDark = darkSeen;
      darkPairs = pairs;
    }
  }
  const space = extractSpace(rows1440);
  space.containers = extractContainers(rows1440);
  space.gutters = {
    1440: bodyGutter(rows1440),
    768: rows768?.length ? bodyGutter(rows768) : null,
    375: rows375?.length ? bodyGutter(rows375) : null,
  };
  const shape = extractShape(rows1440);
  const tokens = {
    site, captured_at: capturedAt, widths, schemes,
    vars,
    colors,
    colors_dark: colorsDark.length ? colorsDark : undefined,
    dark_pairs: darkPairs,
    // repBid is a pipeline-internal lookup hint, not measured design data.
    type: withSizes.map(({ repBid, ...g }) => g),
    type_scale: typeScale(g1440),
    fluid: fluidFits([
      { width: 1440, rows: rows1440 },
      { width: 768, rows: rows768 || [] },
      { width: 375, rows: rows375 || [] },
    ]),
    space,
    radii: shape.radii, shadows: shape.shadows, borders: shape.borders,
    effects: extractEffects(rows1440),
    breakpoints: extractBreakpoints(styleSheets),
    contrast: contrastPairs(rows1440),
  };
  if (darkNote) tokens.dark_note = darkNote;
  return tokens;
}
