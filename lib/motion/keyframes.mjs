// @keyframes text extraction (03-motion §1): from stylesheet text (already
// collected via CSS.getStyleSheetText, same fallback as tokens — unreadable
// cross-origin sheets are simply absent and reported in report.md).
// Handles @media/@supports/@layer nesting, vendor-prefixed duplicates and
// per-keyframe animation-timing-function. Same name in several sheets:
// last in cascade order wins, the rest are listed as shadowed.

function stripComments(s) {
  return String(s).replace(/\/\*[\s\S]*?\*\//g, '');
}

// Split top-level blocks: [{ pre, body }] where pre is the text before the
// matching brace and body its contents. Tolerant of unbalanced input.
function topBlocks(s) {
  const out = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    const open = s.indexOf('{', i);
    if (open < 0) break;
    const pre = s.slice(i, open).trim();
    let depth = 1, j = open + 1;
    let instr = null;
    while (j < n && depth > 0) {
      const c = s[j];
      if (instr) { if (c === instr) instr = null; }
      else if (c === '"' || c === "'") instr = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      j++;
    }
    out.push({ pre, body: s.slice(open + 1, depth > 0 ? n : j - 1) });
    i = j;
  }
  return out;
}

function parseDecls(body) {
  const out = {};
  for (const part of body.split(';')) {
    const c = part.indexOf(':');
    if (c < 0) continue;
    const k = part.slice(0, c).trim().toLowerCase();
    const v = part.slice(c + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function parseOffsets(sel) {
  // 'from' | 'to' | '0%, 50%' (comma list applies the block to each)
  const out = [];
  for (const t of sel.split(',')) {
    const s = t.trim().toLowerCase();
    if (s === 'from') out.push(0);
    else if (s === 'to') out.push(1);
    else {
      const m = s.match(/^(-?\d*\.?\d+)%$/);
      if (m) out.push(Math.min(1, Math.max(0, parseFloat(m[1]) / 100)));
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

function parseKeyframeBlocks(body) {
  const frames = [];
  for (const b of topBlocks(body)) {
    const offsets = parseOffsets(b.pre);
    if (!offsets.length) continue;
    const decls = parseDecls(b.body);
    for (const at of offsets) {
      const easing = decls['animation-timing-function'] || null;
      const props = {};
      for (const [k, v] of Object.entries(decls)) {
        if (k === 'animation-timing-function') continue;
        props[k] = v;
      }
      frames.push({ at, props, easing });
    }
  }
  frames.sort((a, b) => a.at - b.at);
  return frames;
}

// Collect @keyframes rules from one stylesheet, descending into
// @media/@supports/@layer wrappers (context recorded).
export function keyframesInSheet(text) {
  const found = [];
  const walk = (body, context) => {
    for (const b of topBlocks(stripComments(body))) {
      const m = b.pre.match(/^@(-webkit-|-moz-|-o-)?keyframes\s+([^\s{]+)\s*$/i);
      if (m) {
        found.push({
          name: m[2],
          vendor: m[1] ? m[1].replace(/-/g, '') : null,
          context: context || null,
          frames: parseKeyframeBlocks(b.body),
        });
        continue;
      }
      const wrap = b.pre.match(/^@(media|supports|layer)\b/i);
      if (wrap) walk(b.body, (context ? context + ' ' : '') + `@${wrap[1].toLowerCase()} ${b.pre.slice(wrap[0].length).trim()}`.trim());
    }
  };
  walk(text, null);
  return found;
}

// Merge across stylesheets in cascade order: last definition wins per
// (name, vendor-class); the losers are kept as shadowed.
export function mergeKeyframes(sheets) {
  const order = [];
  const byName = new Map();
  const shadowed = [];
  (sheets || []).forEach((sh, si) => {
    for (const kf of keyframesInSheet(sh.text || '')) {
      const slot = `${kf.name}||${kf.vendor || 'std'}`;
      if (byName.has(slot)) {
        const prev = byName.get(slot);
        shadowed.push({ ...prev, shadowedBy: sh.url || `sheet#${si}` });
      } else {
        order.push(slot);
      }
      byName.set(slot, { ...kf, from: sh.url || `sheet#${si}` });
    }
  });
  const keyframes = order.map((slot) => {
    const k = byName.get(slot);
    return {
      name: k.name, vendor: k.vendor, context: k.context, from: k.from,
      frames: k.frames,
      shadowed: shadowed.filter((s) => s.name === k.name && (s.vendor || null) === (k.vendor || null)).map((s) => s.from),
    };
  });
  return { keyframes, shadowedCount: shadowed.length };
}
