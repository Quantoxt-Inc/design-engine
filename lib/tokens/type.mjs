// Typography groups (02-tokens.md): group text by family stack, size,
// weight, line-height, spacing, transform, features. Weight by characters.
// F29: sub-pixel sizes from em/zoom cluster into one step; steps carrying
// < 1% of characters are noise and land in minor.
import { toPx } from './parse.mjs';
import { visible } from './color.mjs';

function familyKey(stack) {
  return String(stack || '').split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

// Platform-font lookup (F44): the declared stack is not what renders when
// the first faces are missing. For each type group the pipeline resolves
// one sample node through CSS.getPlatformFontsForNode and stores the face
// that actually rendered. Returns Map bid -> family name (webfont flags are
// resolved separately — the platform reports the font's TRUE name, which
// need not equal the @font-face alias: fixtures/de-test.woff2 is really
// "Space Grotesk Light" served as "DE Test").
// F60: the calls run in concurrent batches (10 at a time) instead of one by
// one. The nodes are independent, and on omniroute 140 sequential calls
// cost 170 s of round-trip latency alone (400 ms+ each even on a quiet
// page). Order and results are unchanged; a node that disappears just has
// no entry, as before.
const FONT_BATCH = 10;
export async function collectRenderedFonts(cdp, bids) {
  const out = new Map();
  const uniq = [...new Set((bids || []).filter((b) => b != null))];
  if (!uniq.length) return out;
  let nodeIds = [];
  try {
    // pushNodes needs a prior document request in this session.
    await cdp.send('DOM.getDocument', { depth: 0 });
    const r = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: uniq });
    nodeIds = r.nodeIds || [];
  } catch { return out; }
  for (let b = 0; b < uniq.length; b += FONT_BATCH) {
    const slice = [];
    for (let i = b; i < Math.min(b + FONT_BATCH, uniq.length); i++) {
      const nodeId = nodeIds[i];
      if (nodeId == null || nodeId < 0) continue;
      slice.push(
        cdp.send('CSS.getPlatformFontsForNode', { nodeId })
          .then((r) => ({ i, r }))
          .catch(() => null),
      );
    }
    const done = await Promise.all(slice);
    for (const d of done) {
      if (!d) continue; // node gone: absent, caller stores null
      const fonts = (d.r && d.r.fonts) || [];
      const used = fonts.filter((f) => (f.glyphCount || 0) > 0);
      const first = used[0] || fonts[0];
      if (first && first.familyName) out.set(uniq[d.i], first.familyName);
    }
  }
  return out;
}

// F44: is the rendered face a webfont? The platform reports the font's
// TRUE name, which need not equal the @font-face alias (fixtures'
// de-test.woff2 is really "Space Grotesk Light"), may carry a style suffix
// ("Space Grotesk Light" vs author "Space Grotesk") or a "Variable" tag
// ("Geist" vs author "Geist Variable"). So matching is normalized and
// containment either way: the author name contains the rendered name or
// vice versa. (document.fonts.check is load-state, not existence — it
// returns true even for families that don't exist — so it can't decide
// this. An aliased file whose internal name matches nothing at all reads
// as a local fallback; that case is unresolvable by names alone.)
export function resolveWebfontFlags(renderedByBid, authorFamilies) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const authors = (authorFamilies || []).map(norm).filter(Boolean);
  const out = new Map();
  for (const [bid, fam] of renderedByBid || []) {
    const n = norm(fam);
    const webfont = n !== '' && authors.some((a) => a.includes(n) || n.includes(a));
    out.set(bid, { family: fam, webfont });
  }
  return out;
}

// Greedy clustering along the sorted axis: a size joins the running
// cluster when within 0.5 px or 3% of its mean, chaining (so 8.8, 8.96,
// 9, 9.28 merge while a true 8 stays separate).
export function clusterSizes(sizes) {
  const sorted = [...sizes].sort((a, b) => a - b);
  const clusters = [];
  for (const s of sorted) {
    const c = clusters[clusters.length - 1];
    if (c && (Math.abs(s - c.mean) <= 0.5 || Math.abs(s - c.mean) / c.mean <= 0.03)) {
      c.members.push(s);
      c.mean = c.members.reduce((a, v) => a + v, 0) / c.members.length;
    } else {
      clusters.push({ mean: s, members: [s] });
    }
  }
  return clusters.map((c) => ({ size: Math.round(c.mean * 100) / 100, members: c.members }));
}

export function extractType(rows, { renderedFonts } = {}) {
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
      familyKey(st['font-family']), Math.round(size * 100) / 100, weight,
      lh == null ? null : Math.round(lh * 100) / 100,
      st['letter-spacing'] || '', st['text-transform'] || 'none',
      st['font-feature-settings'] || '', st['font-variation-settings'] || '',
      st['font-style'] || 'normal', st['text-align'] || 'start',
    ]);
    let g = groups.get(key);
    if (!g) {
      g = {
        family: familyKey(st['font-family']),
        // F44: representative node for the rendered-face lookup (first
        // contributing row; the merge below keeps the chars-dominant one).
        repBid: row.backendNodeId ?? null,
        size, weight, lh: lh == null ? null : [lh],
        ls: st['letter-spacing'] || 'normal', transform: st['text-transform'] || 'none',
        features: st['font-feature-settings'] || 'normal', variation: st['font-variation-settings'] || 'normal',
        style: st['font-style'] || 'normal', align: st['text-align'] || 'start',
        chars: 0, roles: new Set(),
      };
      groups.set(key, g);
    }
    g.chars += chars;
    if (g.repBid == null && row.backendNodeId != null) g.repBid = row.backendNodeId;
    const tag = row.tag;
    if (/^h[1-6]$/.test(tag)) g.roles.add(tag);
    if (tag === 'button') g.roles.add('button');
    if (tag === 'a') g.roles.add('link');
    if (tag === 'code' || tag === 'pre') g.roles.add('code');
    if (tag === 'small') g.roles.add('small');
  }
  // Merge groups that differ only by sub-pixel size (same family, weight
  // and the rest, sizes in one cluster). Chars-weighted mean size.
  const merged = [];
  {
    const byRest = new Map();
    for (const g of groups.values()) {
      const rest = JSON.stringify([g.family, g.weight, g.lh, g.ls, g.transform, g.features, g.variation, g.style, g.align, [...g.roles].sort()]);
      if (!byRest.has(rest)) byRest.set(rest, []);
      byRest.get(rest).push(g);
    }
    for (const list of byRest.values()) {
      if (list.length === 1) { merged.push(list[0]); continue; }
      const clusters = clusterSizes(list.map((g) => g.size));
      for (const c of clusters) {
        const members = list.filter((g) => c.members.includes(g.size));
        if (members.length === 1) { merged.push(members[0]); continue; }
        const chars = members.reduce((a, g) => a + g.chars, 0);
        const size = Math.round(members.reduce((a, g) => a + g.size * g.chars, 0) / chars * 100) / 100;
        const roles = new Set();
        for (const m of members) for (const r of m.roles) roles.add(r);
        const rep = members.reduce((a, b) => (b.chars > a.chars ? b : a));
        merged.push({ ...members[0], size, chars, roles, repBid: rep.repBid ?? members[0].repBid ?? null });
      }
    }
  }
  return merged
    .map((g, i) => ({
      id: `t${i + 1}`,
      family: g.family,
      // F44: declared = the authored stack; rendered = the face the
      // browser actually used on the sample node (null when no lookup ran,
      // e.g. fixture/unit paths without a live page).
      declared: [...g.family],
      rendered: (renderedFonts && g.repBid != null && renderedFonts.get(g.repBid)) || null,
      // repBid is a pipeline-internal hint (stripped by extractTokens).
      repBid: g.repBid ?? null,
      size: g.size,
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
  // Steps are size clusters carrying ≥ 1% of all characters; anything
  // smaller is noise and lands in `minor` with its share. Groups without
  // character counts (synthetic input) weigh equally.
  let total = groups.reduce((a, g) => a + (g.chars || 0), 0);
  const weights = groups.map((g) => (total > 0 ? (g.chars || 0) : 1));
  if (total <= 0) total = weights.reduce((a, w) => a + w, 0);
  const withShare = groups.map((g, i) => ({ size: g.size, weight: weights[i] }));
  const clusters = clusterSizes(withShare.map((g) => g.size));
  const steps = [];
  const minor = [];
  for (const c of clusters) {
    const members = withShare.filter((g) => c.members.includes(g.size));
    const weight = members.reduce((a, g) => a + g.weight, 0);
    const size = Math.round(members.reduce((a, g) => a + g.size * Math.max(g.weight, 1), 0) / Math.max(members.reduce((a, g) => a + Math.max(g.weight, 1), 0), 1) * 100) / 100;
    if (weight / total >= 0.01) steps.push(size);
    else minor.push({ size, chars: weight, share: Math.round(weight / total * 10000) / 10000 });
  }
  steps.sort((a, b) => a - b);
  if (steps.length < 2) return { steps, ratio: null, minor };
  const ratios = [];
  for (let i = 1; i < steps.length; i++) ratios.push(steps[i] / steps[i - 1]);
  const avg = ratios.reduce((a, r) => a + r, 0) / ratios.length;
  const even = ratios.every((r) => Math.abs(r - avg) / avg < 0.03);
  return { steps, ratio: even ? Math.round(avg * 100) / 100 : null, minor };
}
