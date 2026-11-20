// Component clustering (02-tokens.md): fingerprint each element subtree by
// style signature (tag + key styles + child structure), cluster repeats.
// Same signature ≥ 2 = a component; same structure with different bg/text
// colour = variants of one component.
import { PNG } from 'pngjs';
import { parseColor, toHex, toPx } from './parse.mjs';
import { visible } from './color.mjs';

const INTERACTIVE_TAGS = new Set(['a', 'button', 'input', 'select', 'textarea']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

export function sizeClass(area) {
  if (area < 2000) return 'xs';
  if (area < 20000) return 's';
  if (area < 200000) return 'm';
  return 'l';
}

function bgHex(row) {
  const c = parseColor(row.styles['background-color']);
  if (!c || c[3] <= 0) return null;
  return toHex([c[0], c[1], c[2], 1]);
}

function textHex(row) {
  const c = parseColor(row.styles.color);
  if (!c || c[3] <= 0) return null;
  return toHex([c[0], c[1], c[2], 1]);
}

function childTags(row, kidsByParent, depth, max = 8) {
  const kids = kidsByParent.get(row.nodeIndex) || [];
  const tags = kids.slice(0, max).map((k) => k.tag);
  if (depth <= 1) return tags;
  return tags.concat(kids.slice(0, max).flatMap((k) => childTags(k, kidsByParent, depth - 1, 3)));
}

// Selector for a snapshot row, mirroring the page-side selOf used for states
// (id shortcut, tag + first two classes + nth-of-type, max 4 levels). Lets
// components link their representative's states with zero extra CDP calls.
export function selectorForRow(row, kidsByParent) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const parts = [];
  let n = row;
  let guard = 0;
  while (n && n.tag !== 'body' && parts.length < 4 && guard++ < 10) {
    let s = n.tag;
    const cls = (n.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    if (cls) s += '.' + cls;
    const sibs = n.parentRow
      ? (kidsByParent.get(n.parentRow.nodeIndex) || []).filter((k) => k.tag === n.tag)
      : [n];
    if (sibs.length > 1) s += `:nth-of-type(${sibs.indexOf(n) + 1})`;
    parts.unshift(s);
    n = n.parentRow;
  }
  return parts.join(' > ');
}

export function fingerprint(row, kidsByParent, base = 8) {
  const [x, y, w, h] = row.bounds;
  const roundBase = (v) => {
    const px = toPx(v, { base: 16 });
    if (px == null) return 0;
    return Math.round(px / base) * base;
  };
  return {
    tag: row.tag,
    role: row.attrs?.role || null,
    size: sizeClass(w * h),
    radius: toPx(row.styles['border-top-left-radius'], { base: 16 }) || 0,
    border: `${toPx(row.styles['border-top-width'], { base: 16 }) || 0}px ${row.styles['border-top-style'] || 'none'}`,
    padding: [
      roundBase(row.styles['padding-top']), roundBase(row.styles['padding-right']),
      roundBase(row.styles['padding-bottom']), roundBase(row.styles['padding-left']),
    ],
    font: [
      String(row.styles['font-family'] || '').split(',')[0].trim(),
      toPx(row.styles['font-size'], { base: 16 }) || 0,
      parseInt(row.styles['font-weight'], 10) || 400,
    ],
    kids: childTags(row, kidsByParent, 2),
  };
}

function candidate(row, kidsByParent) {
  if (!visible(row)) return false;
  if (!row.tag || row.tag[0] === ':' || row.tag[0] === '#') return false;
  const [, , w, h] = row.bounds;
  if (w * h < 200) return false;
  if (INTERACTIVE_TAGS.has(row.tag) || (row.attrs?.role === 'button')) return true;
  if ((row.text || '').trim().length > 0) return true;
  // Containers with element children (cards): they cluster by structure.
  // Singletons never survive the count ≥ 2 cut, so this is safe.
  return (kidsByParent.get(row.nodeIndex) || []).length > 0;
}

function nameFor(members, kidsByParent) {
  const tags = new Set(members.map((m) => m.tag));
  const roles = new Set(members.map((m) => m.attrs?.role).filter(Boolean));
  if (tags.has('button') || roles.has('button')) return 'button';
  if (tags.has('input') || tags.has('select') || tags.has('textarea')) return 'input';
  const hasBgPad = members.every((m) => {
    const bg = parseColor(m.styles['background-color']);
    const pad = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']
      .map((p) => toPx(m.styles[p], { base: 16 }) || 0).reduce((a, b) => a + b, 0);
    return (bg && bg[3] > 0) || pad > 0;
  });
  if (tags.has('a') && hasBgPad) return 'button';
  if (tags.has('a')) return 'nav-item';
  const trees = members.map((m) => childTags(m, kidsByParent, 2).join(','));
  const hasImg = trees.some((t) => /img|svg|picture|video/.test(t));
  const hasHead = trees.some((t) => /h1|h2|h3|h4/.test(t));
  if (hasImg && hasHead) return 'card';
  return 'cluster';
}

// F58: the stitch is pixels; the rows are layout boxes. A rep whose box is
// transient or invisible crops the wrong region — an empty bar or a
// clipped slice of whatever renders behind it (treg's cmp-6/cmp-48).
// Transient = a running infinite transform animation on the element or an
// ancestor (marquee tracks move between snapshot and stitch; static
// translates are stable and stay). Invisible = the opacity product up the
// ancestor chain under 0.05 (an element inside an opacity:0 reveal ancestor
// renders nothing at its box). The cluster stays in the inventory; only the
// crop is skipped, with a disclosed reason.
export function boxState(row) {
  let opacity = 1, n = row, guard = 0, animated = null;
  while (n && guard++ < 24) {
    const st = n.styles || {};
    const op = parseFloat(st.opacity);
    if (!isNaN(op)) opacity *= op;
    if (!animated && st.transform && st.transform !== 'none'
      && (st['animation-name'] || 'none') !== 'none'
      && String(st['animation-iteration-count'] || '').includes('infinite')) {
      animated = n === row ? 'transform-animated' : 'inside transform-animated ancestor';
    }
    n = n.parentRow;
  }
  if (opacity < 0.05) return 'hidden-at-capture';
  return animated;
}

// F58 follow-up: a cluster of narrow inner columns (treg cmp-48: two link
// columns inside a wide dark CTA panel) crops as a thin slice when the rep
// is one column. The crop should show the cluster's visual container: the
// members' nearest common ancestor that paints behind them (opaque bg,
// panel-like via padding or radius, much wider than the rep). bbox stays the
// measured cluster box; the evidence region goes in crop_box.
function commonAncestor(members) {
  const chainOf = (m) => {
    const c = [];
    let n = m.parentRow, g = 0;
    while (n && g++ < 24) { c.push(n); n = n.parentRow; }
    return c;
  };
  const chains = members.map(chainOf);
  for (const cand of chains[0] || []) {
    if (cand.tag === 'body' || cand.tag === 'html') continue;
    if (chains.every((c) => c.includes(cand))) return cand;
  }
  return null;
}

function containerBox(rep, members, ctx = {}) {
  if (!rep || !members || members.length < 2) return null;
  // F64: never climb for interactive or button clusters (treg cmp-14: six
  // buttons cropped as the entire hero). A button/link IS its own visual;
  // climbing it to a section hides the element the cluster is about.
  if (ctx.interactiveSelf || ctx.name === 'button' || ctx.name === 'input' || ctx.name === 'nav-item') return null;
  const rc = parseColor(rep.styles['background-color']);
  if (rc && rc[3] >= 1) return null; // the rep paints its own box: it IS the visual
  // Nearest common ancestor may be a transparent wrapper (a flex row of
  // columns); climb to the first ancestor that actually paints behind them.
  // The panel padding may live on a transparent constraint wrapper between
  // the members and the painted box (treg footer: nav.foot-cols → .foot-in
  // with 44 px padding → footer paints), so panel-likeness accumulates
  // padding/radius seen along the climb, not just on the painted box.
  let node = commonAncestor(members), guard = 0, box = null;
  let padSeen = 0, radSeen = 0;
  while (node && guard++ < 5 && node.tag !== 'body' && node.tag !== 'html') {
    const pads = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left']
      .map((p) => toPx(node.styles[p], { base: 16 }) || 0);
    padSeen = Math.max(padSeen, ...pads);
    radSeen = Math.max(radSeen, toPx(node.styles['border-top-left-radius'], { base: 16 }) || 0);
    const c = parseColor(node.styles['background-color']);
    if (c && c[3] >= 1) { box = node; break; }
    node = node.parentRow;
  }
  if (!box) return null;
  if (padSeen < 8 && radSeen <= 0) return null; // bare wrapper, not a panel
  const [cx, cy, cw, ch] = box.bounds;
  if (cw <= 0 || ch <= 0) return null;
  // Narrow-inner-column signature: the rep is much narrower than its
  // container (a full-width element IS its own visual; don't expand it).
  if (!(rep.bounds[2] < cw / 3)) return null;
  // F64: the climb must not leave the visual scale. Width HAS to grow for
  // the narrow-column signature (thin slice -> full panel), so the binding
  // dimension is height: columns are about as tall as their panel (panel
  // fixture 1.8x, live treg cmp-48 3.4x) while a hero is ~10x a button
  // (live cmp-14 910/92). A literal 4x area bound would forbid the intended
  // panel climb itself (fixture measures 11.7x union / 23.5x rep, live
  // cmp-48 21.7x / 43x), so the guard is on height growth with the same
  // intent: the container must not be much taller than the member.
  const rh = rep.bounds[3] || 0;
  if (rh > 0 && ch > 4 * rh) return null;
  const inside = (b) => b[0] >= cx - 1 && b[1] >= cy - 1
    && b[0] + b[2] <= cx + cw + 1 && b[1] + b[3] <= cy + ch + 1;
  if (!members.every((m) => inside(m.bounds))) return null;
  // Bounded: the container must be panel-scale, not page-scale.
  const union = members.reduce((a, m) => a + m.bounds[2] * m.bounds[3], 0);
  if (union <= 0 || cw * ch > 25 * union) return null;
  // F64: the container must not hold other content. The hero holds
  // headings, text and images besides the buttons (climb refused); the
  // footer panel holds only the columns (climb kept). Measured on rows so
  // it works before components exist; lineage (members, their ancestors up
  // to the container, their descendants) is excluded. Live treg cmp-48's
  // container holds 4 other minor clusters totalling ~1% of its area, so a
  // 1/4 area fraction keeps it while blocking content-rich containers.
  if (ctx.rows && holdsForeignContent([cx, cy, cw, ch], members, ctx.rows, ctx.kidsByParent)) return null;
  return box.bounds.map((v) => Math.round(v));
}

// F64: foreign visible content strictly inside the candidate container.
// Candidate rows mirror candidate(): visible with text, interactivity or
// element children. Specks under 2000 px (icons, dots) don't count.
function holdsForeignContent(box, members, rows, kidsByParent) {
  const [cx, cy, cw, ch] = box;
  if (cw * ch <= 0) return false;
  const lineage = new Set(members);
  for (const m of members) {
    let n = m.parentRow, g = 0;
    while (n && g++ < 24) { lineage.add(n); n = n.parentRow; }
  }
  const stack = [...members];
  while (stack.length) {
    const m = stack.pop();
    for (const k of (kidsByParent && kidsByParent.get(m.nodeIndex)) || []) {
      if (!lineage.has(k)) { lineage.add(k); stack.push(k); }
    }
  }
  let foreign = 0;
  for (const r of rows) {
    if (lineage.has(r)) continue;
    if (!candidate(r, kidsByParent)) continue;
    const [x, y, w, h] = r.bounds;
    if (w * h < 2000) continue;
    if (x >= cx - 1 && y >= cy - 1 && x + w <= cx + cw + 1 && y + h <= cy + ch + 1) foreign += w * h;
  }
  return foreign > (cw * ch) / 4;
}

export function extractComponents(rows, { base = 8, states = {}, extra = [], primaryMax = 25 } = {}) {
  const kidsByParent = new Map();
  for (const r of rows) {
    if (r.parentRow) {
      const k = r.parentRow.nodeIndex;
      if (!kidsByParent.has(k)) kidsByParent.set(k, []);
      kidsByParent.get(k).push(r);
    }
  }
  const groups = new Map();
  for (const row of rows) {
    if (!candidate(row, kidsByParent)) continue;
    const fp = fingerprint(row, kidsByParent, base);
    // Cluster key (F27: merge harder): tag + role + shape that isn't colour,
    // font or size — same structure + padding + radius = one component.
    // Font, border, size and colours subdivide variants, not clusters.
    const key = JSON.stringify([fp.tag, fp.role, fp.radius, fp.padding, fp.kids]);
    const variant = JSON.stringify({
      bg: bgHex(row), text: textHex(row), font: fp.font, border: fp.border, size: fp.size,
    });
    let g = groups.get(key);
    if (!g) { g = { fp, members: [], variants: new Map() }; groups.set(key, g); }
    g.members.push(row);
    g.variants.set(variant, (g.variants.get(variant) || 0) + 1);
  }
  const scored = [];
  const hasInteractiveDescendant = (row, depth = 0) => {
    if (depth > 6) return false;
    for (const k of kidsByParent.get(row.nodeIndex) || []) {
      if (INTERACTIVE_TAGS.has(k.tag) || k.attrs?.role === 'button') return true;
      if (hasInteractiveDescendant(k, depth + 1)) return true;
    }
    return false;
  };
  let n = 0;
  for (const g of groups.values()) {
    if (g.members.length < 2) continue;
    n++;
    // F58: prefer a stable member for the crop box; only a fully transient
    // cluster keeps an unstable rep (and skips its crop, see cropSkip).
    // F64: 'inside transform-animated ancestor' (marquee logos: treg
    // cmp-36) is stable enough to crop — the members move rigidly with the
    // track and the crop still shows real content; the blank check drops it
    // if the box actually caught empty background. Only the animated
    // element itself and hidden boxes skip.
    const isHidden = (m) => {
      const s = boxState(m);
      return s === 'hidden-at-capture' || s === 'transform-animated';
    };
    const stable = g.members.filter((m) => !isHidden(m));
    const rep = [...(stable.length ? stable : g.members)].sort((a, b) => (b.bounds[2] * b.bounds[3]) - (a.bounds[2] * a.bounds[3]))[0];
    const cropSkip = stable.length ? null : boxState(rep);
    const stateKey = [...g.members.map((m) => {
      const sel = selectorForRow(m, kidsByParent);
      return states[sel] ? sel : null;
    })].find(Boolean) || null;
    const name = nameFor(g.members, kidsByParent);
    const area = g.members.reduce((a, m) => a + m.bounds[2] * m.bounds[3], 0);
    const interactiveSelf = g.members.some((m) => INTERACTIVE_TAGS.has(m.tag) || m.attrs?.role === 'button');
    const interactive = interactiveSelf || g.members.some((m) => hasInteractiveDescendant(m));
    // F64: the climb guards need the cluster kind; a button/link cluster
    // never climbs (see containerBox).
    const crop_box = cropSkip ? null : containerBox(rep, g.members, {
      name, interactiveSelf, rows, kidsByParent,
    });
    scored.push({
      comp: {
        id: `cmp-${n}`,
        name,
        count: g.members.length,
        fingerprint: { ...g.fp, padding: g.fp.padding, font: g.fp.font },
        tokens: {
          bg: bgHex(rep), text: textHex(rep),
          radius: g.fp.radius, padding: g.fp.padding,
          font: g.fp.font, border: g.fp.border,
        },
        variants: [...g.variants.entries()].map(([k, count]) => ({ ...JSON.parse(k), count })),
        bbox: rep.bounds.map((v) => Math.round(v)),
        states: stateKey || null,
        crop: null,
        ...(crop_box ? { crop_box } : {}),
        ...(cropSkip ? { cropSkip } : {}),
      },
      // Score: count × visible area, doubled for interactive clusters.
      score: g.members.length * area * (interactive || stateKey ? 2 : 1),
      signal: name !== 'cluster' || interactive || !!stateKey,
    });
  }
  // Nav containers: the nav/header element itself, even as a single instance.
  // F49: a dark CTA panel (heading + paragraph + buttons) inside a <header>
  // is not a nav. Require a real link list: ≥3 links in a row (siblings in
  // a horizontal run) in the header region (top viewport, where site nav
  // lives — a <header> at y=6000 is a section header, not navigation).
  const rowRun = (links) => {
    // Longest run of same-parent links laid out in a horizontal row:
    // vertical centres aligned, x increasing without overlap.
    const byParent = new Map();
    for (const l of links) {
      const p = l.parentRow ? l.parentRow.nodeIndex : -1;
      if (!byParent.has(p)) byParent.set(p, []);
      byParent.get(p).push(l);
    }
    let best = [];
    for (const group of byParent.values()) {
      const sorted = [...group].sort((a, b) => a.bounds[0] - b.bounds[0]);
      let run = [];
      for (const l of sorted) {
        const [, y, , h] = l.bounds;
        const cy = y + h / 2;
        const prev = run[run.length - 1];
        if (prev) {
          const [, py, , ph] = prev.bounds;
          const pcy = py + ph / 2;
          const aligned = Math.abs(cy - pcy) <= Math.min(h, ph) / 2 + 1;
          const ordered = l.bounds[0] >= prev.bounds[0] + prev.bounds[2] - 2;
          if (!aligned || !ordered) {
            if (run.length > best.length) best = run;
            run = [];
          }
        }
        run.push(l);
      }
      if (run.length > best.length) best = run;
    }
    return best;
  };
  for (const row of rows) {
    if (!visible(row)) continue;
    if (row.tag !== 'nav' && row.tag !== 'header') continue;
    if (row.bounds[1] > 900) continue; // not the header region
    const links = [];
    const walk = (r) => {
      for (const k of kidsByParent.get(r.nodeIndex) || []) {
        if (k.tag === 'a') links.push(k);
        walk(k);
      }
    };
    walk(row);
    if (links.length < 3) continue;
    if (rowRun(links).length < 3) continue;
    n++;
    scored.push({
      comp: {
        id: `cmp-${n}`, name: 'nav', count: 1,
        fingerprint: { tag: row.tag, size: sizeClass(row.bounds[2] * row.bounds[3]) },
        tokens: { bg: bgHex(row), text: textHex(row) },
        variants: [], items: links.length,
        bbox: row.bounds.map((v) => Math.round(v)),
        states: null, crop: null,
      },
      score: row.bounds[2] * row.bounds[3] * 2,
      signal: true,
    });
  }
    // Primary set (F27): signal-bearing clusters by score, capped at ~25;
    // overlays are always primary (consent UI is design, not decoration).
    const ranked = [...scored].sort((a, b) => b.score - a.score);
    const primary = [];
    const minor = [];
    for (const s of ranked) {
      if (s.comp.id.startsWith('overlay-')) { primary.push(s.comp); continue; }
      if (s.signal && primary.length < primaryMax) primary.push(s.comp);
      else minor.push(s.comp);
  }
  const navFirst = [...primary.filter((c) => c.name === 'nav'), ...primary.filter((c) => c.name !== 'nav')];
  return { components: navFirst.concat(extra), components_minor: minor };
}

export function cropRegions(png, regions) {
  // Crop {id, bbox:[x,y,w,h]} regions out of a PNG (the stitched page shot).
  // Clips to the image; skips empty or out-of-bounds regions.
  const out = [];
  for (const r of regions) {
    let [x, y, w, h] = r.bbox.map((v) => Math.round(v));
    x = Math.max(0, x); y = Math.max(0, y);
    w = Math.min(w, png.width - x); h = Math.min(h, png.height - y);
    if (w <= 0 || h <= 0) continue;
    const crop = new PNG({ width: w, height: h });
    PNG.bitblt(png, crop, x, y, w, h, 0, 0);
    out.push({ id: r.id, png: crop });
  }
  return out;
}

export function overlayComponents(overlays) {
  // A detected overlay is recorded as a component (it is part of the design).
  return (overlays || []).map((o, i) => {
    const name = o.role === 'dialog' ? 'consent-banner'
      : /chat|intercom|crisp|drift/i.test(o.tag || '') ? 'chat-widget' : 'overlay';
    return {
      id: `overlay-${i + 1}`, name, count: 1,
      fingerprint: { tag: o.tag, reason: o.reason },
      tokens: {},
      variants: [], bbox: o.bbox || null,
      states: null, crop: null,
    };
  });
}
