// Trigger probing (03-motion §2): load, loop, hover/focus, scroll-enter,
// scroll-linked, click-safe. Runs on the one live load, in this order
// (each pass only sees NEW animations, so earlier triggers win).
// Lenis pages scroll through window.lenis so positions stay deterministic.

const HOVER_CAP = 12;
const SCROLL_STEP = 400;
const SCROLL_MAX_STEPS = 30;
const STEP_SETTLE_MS = 600;
const CLICK_CAP = 6;

export async function detectLenis(page) {
  try {
    return await page.evaluate(() => !!(
      window.lenis || document.documentElement.classList.contains('lenis')
      || document.documentElement.classList.contains('lenis-smooth')
    ));
  } catch { return false; }
}

export async function lenisScrollTo(page, y) {
  try {
    const ok = await page.evaluate((yy) => {
      try {
        if (window.lenis && typeof window.lenis.scrollTo === 'function') {
          window.lenis.scrollTo(yy, { immediate: true });
          return 'lenis';
        }
      } catch {}
      try { window.scrollTo(0, yy); } catch {}
      return 'native';
    }, y);
    await new Promise((r) => setTimeout(r, STEP_SETTLE_MS));
    const sy = await page.evaluate(() => window.scrollY).catch(() => -1);
    return { how: ok, at: sy };
  } catch (e) { return { how: 'failed', at: -1, error: String(e?.message || e) }; }
}

async function stopLenis(page) {
  try {
    await page.evaluate(() => { try { window.lenis && window.lenis.stop && window.lenis.stop(); } catch {} });
  } catch {}
}

// Drain animationStarted events that arrived since last call, returning
// the new animation objects keyed by id.
export function drainNew(state, seen) {
  const out = [];
  for (const e of state.animEvents || []) {
    if (e.ev === 'started' && e.anim && !seen.has(e.id)) {
      seen.add(e.id);
      out.push(e.anim);
    }
  }
  return out;
}

function rowSelectorForQuery(row) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const cls = (row.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return row.tag + (cls ? '.' + cls : '');
}

async function nodeIdFor(cdp, row) {
  // DOM.describeNode mints nodeId 0 for snapshot rows in this Chromium;
  // resolve through querySelector instead (first match wins for twins —
  // same styles, same hover behaviour).
  try {
    const doc = await cdp.send('DOM.getDocument', { depth: 0 });
    const q = await cdp.send('DOM.querySelector', { nodeId: doc?.root?.nodeId, selector: rowSelectorForQuery(row) });
    return q?.nodeId || null;
  } catch { return null; }
}

function candidateSelectors(rows, kinds) {
  const out = [];
  for (const r of rows || []) {
    if (/::/.test(r.tag || '')) continue; // never probe pseudo-elements
    const tag = (r.tag || '').toLowerCase();
    const role = r.attrs?.role;
    if (kinds === 'hover') {
      if (!['a', 'button', 'input', 'select', 'textarea'].includes(tag) && role !== 'button' && role !== 'tab') continue;
    } else if (kinds === 'focus') {
      if (!['a', 'button', 'input', 'select', 'textarea'].includes(tag)) continue;
    } else if (kinds === 'click') {
      if (role !== 'tab' && tag !== 'summary' && !(r.attrs?.class || '').includes('carousel')) continue;
      if (tag === 'a') continue; // never links
      if (tag === 'button' && /submit/i.test(JSON.stringify(r.attrs))) continue; // never submits
    }
    if (!r.bounds || r.bounds[2] * r.bounds[3] <= 0) continue;
    out.push(r);
    if (out.length >= (kinds === 'click' ? CLICK_CAP : HOVER_CAP)) break;
  }
  return out;
}

export async function probeHoverFocus(handle, rows, seen, notes) {
  const { page, cdp } = handle;
  const found = []; // { anim, via }
  const forcedOk = new Set();
  const rowKeyOf = (r) => `${r.tag}|${r.attrs?.id || ''}|${r.bounds.join(',')}`;
  for (const kinds of ['hover', 'focus']) {
    const cands = candidateSelectors(rows, kinds);
    if (!cands.length) continue;
    notes.push(`${kinds}: probing ${cands.length} candidate(s)`);
    for (const r of cands) {
      try {
        const nodeId = await nodeIdFor(cdp, r);
        if (nodeId == null) continue;
        await cdp.send('CSS.forcePseudoState', {
          nodeId, forcedPseudoClasses: [kinds === 'hover' ? 'hover' : 'focus'],
        });
        forcedOk.add(rowKeyOf(r));
        await new Promise((res) => setTimeout(res, 700));
        for (const a of drainNew(handle.state, seen)) found.push({ anim: a, via: kinds });
        await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {});
        // The un-force starts the reverse transition: drain it into `seen`
        // only, so reverses never become entries.
        await new Promise((res) => setTimeout(res, 200));
        drainNew(handle.state, seen);
      } catch (e) { notes.push(`${kinds} probe failed: ${String(e?.message || e).slice(0, 120)}`); }
    }
    // One real mouse pass for hover (pitfall 5): proves CSS :hover also
    // fires from genuine input. Skipped for elements the force pass already
    // covered (same instances, no new information — just duplicates).
    if (kinds === 'hover') {
      const fresh = cands.filter((r) => !forcedOk.has(rowKeyOf(r)));
      for (const r of fresh.slice(0, 4)) {
        try {
          const [x, y, w, h] = r.bounds;
          await cdp.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved', x: Math.round(x + w / 2), y: Math.round(y + h / 2),
          });
          await new Promise((res) => setTimeout(res, 400));
          for (const a of drainNew(handle.state, seen)) found.push({ anim: a, via: 'hover-real' });
        } catch {}
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 }).catch(() => {});
      // Parking the mouse un-hovers: drain the reverse into `seen` only —
      // never an entry.
      await new Promise((res) => setTimeout(res, 400));
      drainNew(handle.state, seen);
      await new Promise((res) => setTimeout(res, 200));
      drainNew(handle.state, seen);
    }
  }
  return found;
}

export async function probeScroll(handle, rows, seen, notes, { step = SCROLL_STEP } = {}) {
  const { page, cdp, state } = handle;
  const lenis = await detectLenis(page);
  if (lenis) notes.push('smooth scroll: lenis detected, scrolling through window.lenis (immediate)');
  const vh = await page.evaluate(() => window.innerHeight).catch(() => 900);
  const fullH = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => vh);
  const maxY = Math.max(0, Math.min(fullH - vh, 60000));
  const steps = [];
  for (let y = 0; y <= maxY && steps.length < SCROLL_MAX_STEPS; y += step) steps.push(y);
  if (!steps.includes(maxY)) steps.push(maxY);
  const found = []; // { anim, atScrollY, threshold }
  const maps = new Map(); // backendNodeId -> [[scrollY, value]]
  // Scroll-linked candidates: rows declaring a scroll()/view() timeline.
  const linked = (rows || []).filter((r) => {
    const t = (r.styles?.['animation-timeline'] || '').trim();
    return t && t !== 'auto' && t !== 'none' && /scroll|view/i.test(t);
  });
  const linkedProp = (r) => {
    const n = (r.styles?.['animation-name'] || '').split(',')[0].trim();
    return { name: n || null };
  };
  let prevIds = new Set(seen);
  // Resolve linked rows once (objectIds survive scrolling on a stable DOM).
  const linkedNodes = [];
  for (const r of linked) {
    try {
      const rn = await cdp.send('DOM.resolveNode', { backendNodeId: r.backendNodeId });
      if (rn?.object?.objectId) linkedNodes.push({ row: r, objectId: rn.object.objectId });
    } catch {}
  }
  const linkedMaps = new Map(); // backendNodeId -> { transform: [[y, v]], opacity: [[y, v]] }
  for (const y of steps) {
    const nav = await lenisScrollTo(page, y);
    if (nav.at < 0) { notes.push(`scroll probe stopped at step ${y}`); break; }
    const fresh = [];
    for (const a of drainNew(state, seen)) fresh.push(a);
    for (const a of fresh) {
      const t = (a.source?.backendNodeId != null)
        ? (rows || []).find((r) => r.backendNodeId === a.source.backendNodeId) : null;
      let threshold = null;
      if (t) {
        const elTop = t.bounds[1];
        threshold = Math.round(Math.min(1.2, Math.max(-0.2, (elTop - nav.at) / vh)) * 100) / 100;
      }
      found.push({ anim: a, atScrollY: nav.at, threshold, step: y });
    }
    // Scroll-linked value map at this step.
    for (const ln of linkedNodes) {
      try {
        const r = await cdp.send('Runtime.callFunctionOn', {
          objectId: ln.objectId,
          functionDeclaration: 'function() { const cs = getComputedStyle(this); return { t: cs.transform, o: cs.opacity }; }',
          returnByValue: true,
        });
        const v = r?.result?.value;
        if (!v) continue;
        if (!linkedMaps.has(ln.row.backendNodeId)) linkedMaps.set(ln.row.backendNodeId, { transform: [], opacity: [] });
        const m = linkedMaps.get(ln.row.backendNodeId);
        m.transform.push([nav.at, v.t]);
        m.opacity.push([nav.at, v.o]);
      } catch {}
    }
    void prevIds;
  }
  return {
    found, steps, vh, lenis,
    linked: linked.map((r) => ({ ...linkedProp(r), backendNodeId: r.backendNodeId })),
    linkedMaps: [...linkedMaps.entries()].map(([backendNodeId, m]) => ({ backendNodeId, ...m })),
  };
}

// Scroll-enter confirmation: class toggles that fired during *unprobed*
// scrolling (screenshot stitch, wake scrolls) are re-tested for real —
// remove the added class, scroll back up, step down, record the step where
// it re-appears. Returns confirmed [{anim?, selector, at, threshold, step}].
export async function confirmScrollEnter(handle, rows, cands, seen, notes, vh = 900) {
  const { page, cdp, state } = handle;
  const confirmed = [];
  for (const c of (cands || []).slice(0, 8)) {
    try {
      // on-state values first (before removing the toggle class).
      const onVals = await page.evaluate(({ sel }) => {
        try {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { opacity: cs.opacity, transform: cs.transform, backgroundColor: cs.backgroundColor };
        } catch { return null; }
      }, { sel: c.selector });
      await page.evaluate(({ sel, cls }) => {
        try {
          const el = document.querySelector(sel);
          if (el) el.classList.remove(cls);
          window.scrollTo(0, 0);
        } catch {}
      }, { sel: c.selector, cls: c.added });
      await new Promise((r) => setTimeout(r, 700)); // let the reverse settle
      const restVals = await page.evaluate(({ sel }) => {
        try {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { opacity: cs.opacity, transform: cs.transform, backgroundColor: cs.backgroundColor };
        } catch { return null; }
      }, { sel: c.selector });
      // Swallow the removal reverse (it starts when the class is removed,
      // before the step loop) so it is never misattributed as scroll-enter.
      drainNew(state, seen);
      const prop = onVals && restVals
        ? (['opacity', 'transform', 'backgroundColor'].find((p) => onVals[p] !== restVals[p]) || null)
        : null;
      const vals = prop ? { prop, rest: restVals[prop], on: onVals[prop] } : null;
      for (let y = 0, step = 0; y <= 4800; y += 400, step++) {
        const nav = await lenisScrollTo(page, y);
        if (nav.at < 0) break;
        const present = await page.evaluate(({ sel, cls }) => {
          try { const el = document.querySelector(sel); return !!(el && el.classList.contains(cls)); }
          catch { return false; }
        }, { sel: c.selector, cls: c.added });
        for (const a of drainNew(state, seen)) {
          if (a.source?.backendNodeId === c.backendNodeId) {
            const threshold = Math.round(Math.min(1.2, Math.max(-0.2, (c.elTop - nav.at) / vh)) * 100) / 100;
            if (!confirmed.some((x) => x.selector === c.selector)) {
              confirmed.push({ anim: a, selector: c.selector, at: nav.at, threshold, step: y, vals });
              notes.push(`scroll-enter confirmed: ${c.selector} re-triggers at scroll ${nav.at} (threshold ${threshold})`);
            }
          }
        }
        if (present) {
          if (!confirmed.some((x) => x.selector === c.selector)) {
            const threshold = Math.round(Math.min(1.2, Math.max(-0.2, (c.elTop - nav.at) / vh)) * 100) / 100;
            confirmed.push({
              anim: null, selector: c.selector, at: nav.at, threshold, step: y, vals,
            });
            notes.push(`scroll-enter confirmed: ${c.selector} re-adds .${c.added} at scroll ${nav.at} (threshold ${threshold})`);
          }
          break;
        }
      }
      // Restore the toggled state the page had after load.
      await page.evaluate(({ sel, cls }) => {
        try { const el = document.querySelector(sel); if (el) el.classList.add(cls); } catch {}
      }, { sel: c.selector, cls: c.added });
    } catch (e) { notes.push(`scroll-enter retest failed for ${c.selector}: ${String(e?.message || e).slice(0, 100)}`); }
  }
  await lenisScrollTo(page, 0).catch(() => {});
  return confirmed;
}

export async function probeClickSafe(handle, rows, seen, notes) {
  const cands = candidateSelectors(rows, 'click');
  if (!cands.length) { notes.push('click: no safe tab/accordion/carousel candidates'); return []; }
  notes.push(`click: probing ${cands.length} safe candidate(s), never links/submits`);
  const found = [];
  for (const r of cands) {
    try {
      const [x, y, w, h] = r.bounds;
      const cx = Math.round(x + w / 2), cy = Math.round(y + h / 2);
      await handle.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
      await handle.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
      await new Promise((res) => setTimeout(res, 700));
      for (const a of drainNew(handle.state, seen)) found.push({ anim: a, via: 'click' });
    } catch (e) { notes.push(`click probe failed: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return found;
}
