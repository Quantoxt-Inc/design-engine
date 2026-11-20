// JS scroll-linked mapping (03-motion §2): value against scrollY at fixed
// steps, output as a map, not a duration. For elements the page drives from
// scroll (progress bars, parallax, scrubbed tweens): step scroll through
// fixed positions (Lenis-aware, settled), read computed values, emit
// [[scrollY, value]] maps. Pure helpers are unit-tested; the probe is
// exercised on fixtures/smooth-scroll.html (Lenis, deterministic) and
// fixtures/motion-js.html (rAF progress bar).
import { lenisScrollTo } from './triggers.mjs';

// Recorder style entries written at 3+ distinct scroll positions mark an
// element as scroll-driven. Cap the candidate set (live pages write a lot).
export function candidatesFromLog(log, { cap = 6 } = {}) {
  const byEl = new Map();
  for (const e of log || []) {
    if (e.k !== 's' || e.sy == null) continue;
    if (!byEl.has(e.el)) byEl.set(e.el, { sys: new Set(), first: e });
    byEl.get(e.el).sys.add(Math.round(e.sy / 50) * 50);
  }
  const out = [];
  for (const [, { sys, first }] of byEl) {
    if (sys.size >= 3) {
      const selector = first.id ? `#${first.id}` : `${first.tag}${first.cls ? '.' + first.cls.split('.')[0] : ''}`;
      out.push({ selector, positions: sys.size });
    }
    if (out.length >= cap) break;
  }
  return out;
}

// A series is scroll-linked when value tracks scrollY monotonically
// (Spearman-ish: rank correlation via sortedness of a windowed median).
export function isScrollLinked(map, { minSpan = 1e-9 } = {}) {
  if (!map || map.length < 4) return false;
  const vs = map.map(([, v]) => v).filter((v) => typeof v === 'number' && isFinite(v));
  if (vs.length < 4 || Math.max(...vs) - Math.min(...vs) < minSpan) return false;
  let up = 0, down = 0;
  for (let i = 1; i < vs.length; i++) {
    if (vs[i] > vs[i - 1]) up++;
    else if (vs[i] < vs[i - 1]) down++;
  }
  const dom = Math.max(up, down);
  return dom / (up + down || 1) >= 0.8;
}

// Thin a dense map to ≤33 points, always keeping endpoints.
export function thinMap(map) {
  if (map.length <= 33) return map;
  const out = [];
  for (let i = 0; i < 33; i++) out.push(map[Math.round(i * (map.length - 1) / 32)]);
  return out;
}

function numVal(v) {
  const m = String(v ?? '').trim().match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
  if (!m) return null;
  return { n: parseFloat(m[1]), unit: m[2] || null };
}

function scaleXOf(matrix) {
  const m = String(matrix || '').match(/^matrix\(([^)]+)\)$/);
  if (!m) return null;
  const p = m[1].split(',').map(Number);
  if (p.length !== 6 || p.some((v) => !isFinite(v))) return null;
  if (Math.abs(p[1]) > 1e-6 || Math.abs(p[2]) > 1e-6) return null;
  return Math.round(p[0] * 10000) / 10000;
}

// One probe: fixed scroll steps, settled, read transform+opacity per
// candidate. Returns [{ selector, prop, map, scrollRange }].
export async function probeJsScrollLinked(handle, rows, candidates, notes, { steps = 10 } = {}) {
  const { page } = handle;
  const out = [];
  if (!candidates?.length) return out;
  const maxY = await page.evaluate(() => Math.max(0, document.documentElement.scrollHeight - window.innerHeight)).catch(() => 0);
  if (!(maxY > 0)) return out;
  const ys = [];
  for (let i = 0; i <= steps; i++) ys.push(Math.round((i / steps) * maxY));
  const sels = candidates.map((c) => c.selector).filter(Boolean);
  for (const y of ys) {
    const nav = await lenisScrollTo(page, y).catch(() => null);
    const at = nav && nav.at >= 0 ? nav.at : y;
    let vals = null;
    try {
      vals = await page.evaluate((ss) => {
        const o = {};
        for (const s of ss) {
          try {
            const el = document.querySelector(s);
            if (!el) { o[s] = null; continue; }
            const cs = getComputedStyle(el);
            o[s] = { t: cs.transform, o: cs.opacity };
          } catch { o[s] = null; }
        }
        return o;
      }, sels);
    } catch { vals = null; }
    if (!vals) { notes.push(`js scroll map: unreadable at scroll ${y}`); continue; }
    for (const s of sels) {
      const v = vals[s];
      if (!v) continue;
      let slot = out.find((r) => r.selector === s);
      if (!slot) { slot = { selector: s, transform: [], opacity: [], at: [] }; out.push(slot); }
      slot.at.push(at);
      slot.transform.push(v.t);
      slot.opacity.push(v.o);
    }
  }
  await lenisScrollTo(page, 0).catch(() => {});
  const maps = [];
  for (const slot of out) {
    const row = (rows || []).find((r) => rowSelectorLite(r) === slot.selector);
    const cands = [];
    const sx = slot.transform.map(scaleXOf);
    if (sx.every((v) => v != null)) {
      const map = thinMap(slot.at.map((y, i) => [y, sx[i]]));
      if (isScrollLinked(map)) cands.push({ prop: 'scaleX', map });
    }
    const op = slot.opacity.map((v) => numVal(v)?.n);
    if (op.every((v) => v != null)) {
      const map = thinMap(slot.at.map((y, i) => [y, op[i]]));
      if (isScrollLinked(map)) cands.push({ prop: 'opacity', map });
    }
    for (const c of cands) {
      maps.push({
        id: `sl:${slug(slot.selector)}`,
        prop: c.prop, map: c.map,
        scrollRange: [c.map[0][0], c.map[c.map.length - 1][0]],
        source: 'js',
        target: row ? { selector: slot.selector, bbox: row.bounds.map((v) => Math.round(v)) } : null,
      });
    }
  }
  if (maps.length) notes.push(`js scroll-linked: ${maps.map((m) => `${m.id} (${m.prop}, ${m.map.length} pts)`).join(', ')}`);
  return maps;
}

function rowSelectorLite(row) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const cls = (row.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return row.tag + (cls ? '.' + cls : '');
}

function slug(s) {
  return String(s || 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
}
