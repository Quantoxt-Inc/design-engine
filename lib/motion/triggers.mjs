// Trigger probing (03-motion §2): load, loop, hover/focus, scroll-enter,
// scroll-linked, click-safe. Runs on the one live load, in this order
// (each pass only sees NEW animations, so earlier triggers win).
// Lenis pages scroll through window.lenis so positions stay deterministic.
//
// F34: wait on events, not fixed sleeps — every wait below polls for the
// expected event (animationStarted, scroll settle) with a hard cap.
import { perfLog } from '../browser.mjs';

const HOVER_CAP = 12;
const SCROLL_STEP = 400;
const SCROLL_MAX_STEPS = 30;
const CLICK_CAP = 6;

// F34: poll for new animationStarted events matching pred instead of
// sleeping a fixed time. Resolves with matching anims (also added to
// `seen`), or [] on timeout.
export async function waitForAnims(state, seen, { pred = null, timeoutMs = 1500 } = {}) {
  const t0 = Date.now();
  const found = [];
  for (;;) {
    for (const a of drainNew(state, seen)) {
      if (!pred || pred(a)) found.push(a);
      // non-matching anims stay drained into `seen` (reverses etc.)
    }
    if (found.length || Date.now() - t0 >= timeoutMs) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
}

// F34: poll scrollY until stable twice in a row (Lenis smooth-scrolls take
// longer than any fixed sleep) with a hard cap.
async function waitScrollSettle(page, { timeoutMs = 2000 } = {}) {
  let last = -1, stable = 0;
  const t0 = Date.now();
  for (;;) {
    const y = await page.evaluate(() => window.scrollY).catch(() => -1);
    if (y === last) { stable++; if (stable >= 2 && y >= 0) return y; }
    else { stable = 0; last = y; }
    if (Date.now() - t0 >= timeoutMs) return y;
    await new Promise((r) => setTimeout(r, 100));
  }
}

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
    await new Promise((r) => setTimeout(r, 100));
    const sy = await waitScrollSettle(page);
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

// F33: real input events need viewport coordinates. Scroll the element's
// centre into the middle of the viewport first (through Lenis where the
// page uses it), then convert document-space bounds to viewport space.
export async function scrollIntoViewCenter(page, bounds, vh = 900) {
  const [, y, , h] = bounds;
  const target = Math.max(0, Math.round(y + h / 2 - vh / 2));
  return lenisScrollTo(page, target);
}

export async function toViewport(page, x, y) {
  const off = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY })).catch(() => ({ x: 0, y: 0 }));
  return { vx: Math.round(x - off.x), vy: Math.round(y - off.y) };
}

// F33: hit-test the viewport point. Returns { safe, reason } where safe
// means the candidate (or a neutral descendant) receives the event:
// - nothing at the point, or the candidate isn't in the hit stack →
//   something overlaps (skip)
// - a link or form control sits between point and candidate (skip)
// - a `<button>` with no `type` inside a `<form>` is submit (skip)
//
// Fully in-page (elementsFromPoint): DOM.getNodeForLocation wrongly
// reports "no node" once the page is scrolled (verified), so it can't be
// used for below-fold candidates. Point-anchored: the candidate is found
// in the hit stack itself, so identical twins can't mismatch.
export async function hitTestClick(page, row, vx, vy) {
  const sel = rowSelectorForQuery(row);
  try {
    return await page.evaluate(({ sel, x, y }) => {
      let hit;
      try { hit = document.elementFromPoint(x, y); } catch { return { safe: false, reason: 'hit-test error' }; }
      if (!hit) return { safe: false, reason: 'no hit node' };
      let stack = [];
      try { stack = document.elementsFromPoint(x, y); } catch { return { safe: false, reason: 'hit-test error' }; }
      let cand = null;
      for (const e of stack) {
        try { if (e.matches && e.matches(sel)) { cand = e; break; } } catch {}
      }
      if (!cand) return { safe: false, reason: 'covered by another element' };
      // Walk from the hit up to (not past) the candidate: a link or form
      // control in between would take the click instead.
      let n = hit;
      while (n && n !== cand) {
        const tag = (n.tagName || '').toLowerCase();
        if (tag === 'a' && n.hasAttribute && n.hasAttribute('href')) return { safe: false, reason: 'link at point' };
        if (/^(input|select|textarea)$/.test(tag)) return { safe: false, reason: 'form control at point' };
        n = n.parentElement;
      }
      // Typeless <button> inside a <form> submits (HTML default) — never click.
      try {
        const tag = (cand.tagName || '').toLowerCase();
        if (tag === 'button' && !cand.hasAttribute('type') && cand.closest && cand.closest('form')) {
          return { safe: false, reason: 'typeless button in form (submit)' };
        }
      } catch {}
      return { safe: true };
    }, { sel, x: vx, y: vy });
  } catch (e) {
    return { safe: false, reason: `hit-test failed: ${String(e?.message || e).slice(0, 80)}` };
  }
}

// Frames-load helper: force a pseudo-class on the first match of a plain
// selector (used to arm hover/focus transitions before the virtual pass).
// Returns the node id (for unforcing) or null.
export async function forcePseudoOnSelector(cdp, selector, pseudo) {
  try {
    const doc = await cdp.send('DOM.getDocument', { depth: 0 });
    const q = await cdp.send('DOM.querySelector', { nodeId: doc?.root?.nodeId, selector });
    if (!q?.nodeId) return null;
    await cdp.send('CSS.forcePseudoState', { nodeId: q.nodeId, forcedPseudoClasses: [pseudo] });
    return q.nodeId;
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
    // F60: bulk — resolve node ids, force the pseudo on every candidate at
    // once, then ONE wait collects all animations that start (each is still
    // attributed to its own element via backendNodeId, as before). The old
    // sequential loop paid a 1500 ms wait + 2 CDP resolves per candidate
    // (24 waits on omniroute). Forced pseudo-states fire no JS focus/hover
    // handlers, so bulk forcing changes no page behaviour.
    const tBulk = Date.now();
    let rootId = null;
    try {
      const doc = await cdp.send('DOM.getDocument', { depth: 0 });
      rootId = doc?.root?.nodeId || null;
    } catch {}
    const forced = [];
    if (rootId != null) {
      for (const r of cands) {
        try {
          const q = await cdp.send('DOM.querySelector', { nodeId: rootId, selector: rowSelectorForQuery(r) });
          if (!q?.nodeId) continue;
          await cdp.send('CSS.forcePseudoState', {
            nodeId: q.nodeId, forcedPseudoClasses: [kinds === 'hover' ? 'hover' : 'focus'],
          });
          forced.push({ row: r, nodeId: q.nodeId });
          forcedOk.add(rowKeyOf(r));
        } catch {}
      }
    }
    if (forced.length < cands.length) {
      notes.push(`${kinds}: ${cands.length - forced.length} candidate(s) unresolvable, probed the rest`);
    }
    const bids = new Set(forced.map((f) => f.row.backendNodeId).filter((b) => b != null));
    // F34: return as soon as forced states start animations for these
    // elements instead of sleeping a fixed 700 ms.
    for (const a of await waitForAnims(handle.state, seen, {
      pred: (a) => bids.has(a.source?.backendNodeId), timeoutMs: 1500,
    })) found.push({ anim: a, via: kinds });
    for (const f of forced) {
      await cdp.send('CSS.forcePseudoState', { nodeId: f.nodeId, forcedPseudoClasses: [] }).catch(() => {});
    }
    // The un-force starts the reverse transitions: drain them into `seen`
    // only, so reverses never become entries.
    await waitForAnims(handle.state, seen, { timeoutMs: 400 });
    perfLog(`motion ${kinds} bulk probe: ${forced.length}/${cands.length} forced in ${Date.now() - tBulk} ms`);
    // One real mouse pass for hover (pitfall 5): proves CSS :hover also
    // fires from genuine input. Skipped for elements the force pass already
    // covered (same instances, no new information — just duplicates).
    // F33: document-space bounds are converted to viewport coordinates
    // after scrolling the element into view (through Lenis where present).
    if (kinds === 'hover') {
      const fresh = cands.filter((r) => !forcedOk.has(rowKeyOf(r)));
      const vh = await page.evaluate(() => window.innerHeight).catch(() => 900);
      for (const r of fresh.slice(0, 4)) {
        try {
          await scrollIntoViewCenter(page, r.bounds, vh);
          const [x, y, w, h] = r.bounds;
          const { vx, vy } = await toViewport(page, x + w / 2, y + h / 2);
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vx, y: vy });
          // F34: return on the first new animation instead of a fixed sleep.
          for (const a of await waitForAnims(handle.state, seen, { timeoutMs: 1200 })) {
            found.push({ anim: a, via: 'hover-real' });
          }
        } catch {}
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 }).catch(() => {});
      // Parking the mouse un-hovers: drain the reverse into `seen` only —
      // never an entry.
      await waitForAnims(handle.state, seen, { timeoutMs: 500 });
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
  // F34: bound the retest to what the candidates need — no further than
  // the lowest candidate plus one viewport.
  const listed = (cands || []).slice(0, 6);
  const maxElTop = Math.max(0, ...listed.map((c) => c.elTop || 0));
  const maxY = Math.min(4800, maxElTop + vh);
  for (const c of listed) {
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
      // F34: wait for the removal reverse to arrive (then swallow it) —
      // no fixed 700 ms sleep. Then poll the values until they settle, so
      // the rest snapshot is the true end state, not mid-reverse.
      await waitForAnims(state, seen, { timeoutMs: 800 });
      const readVals = () => page.evaluate(({ sel }) => {
        try {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return { opacity: cs.opacity, transform: cs.transform, backgroundColor: cs.backgroundColor };
        } catch { return null; }
      }, { sel: c.selector });
      let restVals = await readVals();
      const settle0 = Date.now();
      for (;;) {
        await new Promise((r) => setTimeout(r, 100));
        const cur = await readVals();
        if (JSON.stringify(cur) === JSON.stringify(restVals) || Date.now() - settle0 > 2500) {
          restVals = cur;
          break;
        }
        restVals = cur;
      }
      // Swallow the removal reverse (it starts when the class is removed,
      // before the step loop) so it is never misattributed as scroll-enter.
      drainNew(state, seen);
      const prop = onVals && restVals
        ? (['opacity', 'transform', 'backgroundColor'].find((p) => onVals[p] !== restVals[p]) || null)
        : null;
      const vals = prop ? { prop, rest: restVals[prop], on: onVals[prop] } : null;
      for (let y = 0, step = 0; y <= maxY; y += 400, step++) {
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
  const vh = await handle.page.evaluate(() => window.innerHeight).catch(() => 900);
  // F33: abort the pass if the page starts navigating (a click escaped).
  let navigated = false;
  const onNav = () => { navigated = true; };
  handle.cdp.on('Page.frameRequestedNavigation', onNav);
  handle.cdp.on('Page.frameNavigated', onNav);
  try {
    for (const r of cands) {
      if (navigated) { notes.push('click: aborting, page started navigating'); break; }
      try {
        // F33: element into view first, then viewport coordinates.
        await scrollIntoViewCenter(handle.page, r.bounds, vh);
        const [x, y, w, h] = r.bounds;
        const { vx, vy } = await toViewport(handle.page, x + w / 2, y + h / 2);
        const hit = await hitTestClick(handle.page, r, vx, vy);
        if (!hit.safe) { notes.push(`click skipped: ${hit.reason}`); continue; }
        // Move over the point first: :active only engages after hover.
        await handle.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: vx, y: vy });
        await waitForAnims(handle.state, seen, { timeoutMs: 300 });
        await handle.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: vx, y: vy, button: 'left', clickCount: 1 });
        // Hold briefly: an instant press+release can land in the same frame,
        // so :active (and its transition) is never observed.
        for (const a of await waitForAnims(handle.state, seen, { timeoutMs: 800 })) {
          found.push({ anim: a, via: 'click' });
        }
        await handle.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: vx, y: vy, button: 'left', clickCount: 1 });
        // The release starts the reverse: drain into `seen` only.
        await waitForAnims(handle.state, seen, { timeoutMs: 400 });
      } catch (e) { notes.push(`click probe failed: ${String(e?.message || e).slice(0, 120)}`); }
    }
  } finally {
    handle.cdp.off('Page.frameRequestedNavigation', onNav);
    handle.cdp.off('Page.frameNavigated', onNav);
  }
  if (navigated) notes.push('click: page navigated during probing (see failures)');
  return found;
}
