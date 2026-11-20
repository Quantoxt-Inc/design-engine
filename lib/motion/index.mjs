// Motion inventory assembler (03-motion §1/§2/§5, phase 4 scope):
// Animation-domain entries + recorder + keyframes text + trigger probes
// → motion.json in the §5 shape (minus fitted err and frames/clip — no
// fitting or frame stepping until phase 5). Declared easings only,
// marked declared:true.
import { inventoryFromEvents, roundSec } from './anim.mjs';
import { mergeKeyframes } from './keyframes.mjs';
import { drainNew, probeHoverFocus, probeScroll, probeClickSafe, detectLenis, confirmScrollEnter, lenisScrollTo } from './triggers.mjs';
import { readMotionLog, clearMotionLog } from './recorder.mjs';
import { collectGsap, gsapEntries } from './gsap.mjs';
import { candidatesFromLog, probeJsScrollLinked } from './scrollmap.mjs';
import { perfLog } from '../browser.mjs';

const EASE_KEYWORDS = {
  'linear': [0, 0, 1, 1], 'ease': [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
};

export function parseEasing(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'none') return { type: 'linear', p: [0, 0, 1, 1], declared: true };
  if (EASE_KEYWORDS[s]) return { type: 'cubic-bezier', p: EASE_KEYWORDS[s], declared: true };
  let m = s.match(/^cubic-bezier\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(',').map(Number);
    if (p.length === 4 && p.every(isFinite)) return { type: 'cubic-bezier', p, declared: true };
  }
  m = s.match(/^steps\((\d+)(?:\s*,\s*(start|end|jump-[\w-]+))?\)$/);
  if (m) return { type: 'steps', steps: parseInt(m[1], 10), declared: true };
  return { type: 'unknown', raw: String(raw), declared: true };
}

// F46: "load" means the animation started within the load window with no
// input. CSS load animations fire in the first seconds (even font- and
// image-delayed ones); anything the baseline attributes to minutes later
// (button.candy at 35.5 s) never had a probe claim it, so it reads
// "unknown", not "load".
export const LOAD_WINDOW_S = 8;

export function baselineTrigger({ firstStarted, loadAt, iterations }) {
  if (iterations === 'infinite') return { type: 'loop' };
  // F57: starts predate the load marker on some pages (at -0.2s) — clamp,
  // a load offset is never negative.
  const at = Math.max(0, Math.round(((firstStarted ?? loadAt) - loadAt) / 100) / 10);
  if (at > LOAD_WINDOW_S) return { type: 'unknown', at };
  return { type: 'load', at };
}

// F57: iterations resolve late via getTiming (Infinity never survives CDP
// serialization). An infinite animation is a loop no matter when it
// started — late resolution must convert unknown triggers too, not just
// load (treg's kf:gateway-flow read "unclassified @40.3s").
export function applyLateInfinite(entries) {
  for (const e of entries) {
    if (e.iterations === 'infinite' && (e.trigger?.type === 'load' || e.trigger?.type === 'unknown')) {
      e.trigger = { type: 'loop', period: roundSec(e.duration) };
    }
  }
  return entries;
}

export function numVal(v) {
  const m = String(v ?? '').trim().match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
  if (!m) return null;
  return { n: parseFloat(m[1]), unit: m[2] || null };
}

// Split authored transform functions into §5 props (never a raw matrix).
export function splitTransform(str) {
  const out = {};
  const re = /(\w+)\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(String(str)))) {
    const fn = m[1].toLowerCase();
    const args = m[2].split(',').map((a) => a.trim());
    const num = (a) => numVal(a);
    if (fn === 'translatex' && num(args[0])) out.translateX = num(args[0]);
    else if (fn === 'translatey' && num(args[0])) out.translateY = num(args[0]);
    else if (fn === 'translate' && num(args[0])) {
      const x = num(args[0]);
      out.translateX = x;
      if (args[1] && num(args[1])) out.translateY = num(args[1]);
    } else if (fn === 'scale' && num(args[0])) {
      // scale(v): both axes. scale(x, y): split below.
      out.scaleX = num(args[0]);
      if (args[1] && num(args[1])) out.scaleY = num(args[1]);
      else out.scaleY = num(args[0]);
    } else if (fn === 'scalex' && num(args[0])) out.scaleX = num(args[0]);
    else if (fn === 'scaley' && num(args[0])) out.scaleY = num(args[0]);
    else if (fn === 'rotate' && num(args[0])) out.rotate = num(args[0]);
  }
  if (out.scaleX && !out.scaleY) { /* scaleX() alone: Y stays 1, no track */ }
  return out;
}

function propTracks(prop, values, easing) {
  // values: [{at, raw}]. Numeric → keys; transform → split; else raw.
  if (/^transform$/i.test(prop)) {
    const byProp = new Map();
    for (const { at, raw } of values) {
      for (const [p, v] of Object.entries(splitTransform(raw))) {
        if (!byProp.has(p)) byProp.set(p, []);
        byProp.get(p).push([at, v.n, v.unit]);
      }
    }
    return [...byProp.entries()].map(([p, keys]) => ({
      prop: p,
      unit: keys[0]?.[2] || null,
      keys: keys.map(([at, n]) => [at, Math.round(n * 1000) / 1000]),
      easing,
    }));
  }
  const keys = values.map(({ at, raw }) => {
    const nv = numVal(raw);
    return nv ? [at, nv.n] : [at, String(raw)];
  });
  const firstUnit = numVal(values[0]?.raw)?.unit || null;
  return [{ prop, unit: firstUnit, keys, easing }];
}

export function tracksFromKeyframes(frames, easing) {
  const byProp = new Map();
  const keyEasings = [];
  for (const f of frames || []) {
    if (f.easing) keyEasings.push([f.at, f.easing]);
    for (const [prop, raw] of Object.entries(f.props || {})) {
      if (!byProp.has(prop)) byProp.set(prop, []);
      byProp.get(prop).push({ at: f.at, raw });
    }
  }
  const tracks = [];
  for (const [prop, values] of byProp) tracks.push(...propTracks(prop, values, easing));
  if (keyEasings.length) for (const t of tracks) t.keyEasings = keyEasings;
  return tracks;
}

export function tracksFromTransition(prop, before, after, easing) {
  return propTracks(prop, [{ at: 0, raw: before }, { at: 1, raw: after }], easing);
}

// Declared easing, resolved from the target's computed style (the CDP/
// WAAPI timing model reports "linear" for authored easings — verified —
// while getComputedStyle carries the authored keyword). Honest `declared`.
function declaredEasingFor(e, rows) {
  // WAAPI carries its own easing on the effect (computed style has no
  // animation-timing-function for element.animate targets).
  if (e.source === 'waapi' && e.waapi?.easing) return { parsed: parseEasing(e.waapi.easing), raw: e.waapi.easing };
  // Sampled rAF motion has no declared easing.
  if (e.source === 'raf') return { parsed: e.easing || { type: 'sampled', declared: false }, raw: null };
  const bid = e.targets[0]?.backendNodeId;
  const row = bid != null ? (rows || []).find((r) => r.backendNodeId === bid) : null;
  const prop = e.source === 'transition' ? 'transition-timing-function' : 'animation-timing-function';
  // First of a comma list — but commas inside cubic-bezier()/steps() parens
  // don't separate (a naive split truncates 'cubic-bezier(0.16' → unknown).
  const raw = firstListItem(row?.styles?.[prop] || '') || null;
  return { parsed: parseEasing(raw || 'linear'), raw };
}

// Split a CSS comma list on top-level commas only (ignore paren-nested).
export function firstListItem(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) return s.slice(0, i).trim();
  }
  return s.trim();
}
function slug(s) {
  return String(s || 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
}

function scaleXOf(matrix) {
  const m = String(matrix || '').match(/^matrix\(([^)]+)\)$/);
  if (!m) return null;
  const p = m[1].split(',').map(Number);
  if (p.length !== 6 || p.some((v) => !isFinite(v))) return null;
  if (Math.abs(p[1]) > 1e-6 || Math.abs(p[2]) > 1e-6) return null; // rotated/sheared: don't fake it
  return Math.round(p[0] * 10000) / 10000;
}

export async function buildMotion({ site, handle, rows, baseTokens, styleSheets, loadAt: loadAtIn, notes }) {
  const { page, cdp, state } = handle;
  const seen = new Set((state.animEvents || []).filter((e) => e.ev === 'started').map((e) => e.id));
  const t0 = Date.now();
  const budget = 600000; // heavy pages (treg) spend minutes in hover/focus round-trips; scroll must still get its share
  const left = () => budget - (Date.now() - t0);

  // Keyframes text first (pure parse, no page time).
  const { keyframes, shadowedCount } = mergeKeyframes(styleSheets || []);
  const kfByName = new Map();
  for (const k of keyframes) if (!kfByName.has(k.name)) kfByName.set(k.name, k);
  if (shadowedCount) notes.push(`keyframes: ${shadowedCount} shadowed duplicate(s), last in cascade wins`);

  // Baseline: everything already started = load or loop.
  let entries = inventoryFromEvents(state.animEvents, rows);
  const byCdp = new Map();
  for (const e of entries) for (const id of e.cdpIds) byCdp.set(id, e);
  const loadAt = loadAtIn || Date.now();
  let unknownLoads = 0;
  for (const e of entries) {
    if (e.iterations === 'infinite') {
      e.trigger = { type: 'loop', period: e.duration };
    } else {
      const zero = loadAt - (state.t0open || loadAt);
      const first = Math.min(...e.started.filter((s) => s != null));
      e.trigger = baselineTrigger({ firstStarted: first ?? zero, loadAt: zero, iterations: e.iterations });
      if (e.trigger.type === 'unknown') unknownLoads++;
    }
  }
  if (unknownLoads) notes.push(`${unknownLoads} baseline animation(s) started past the ${LOAD_WINDOW_S} s load window with no probe trigger: marked unknown, not load`);
  // States-stage artifacts: the states extractor forces :hover/:focus to
  // measure diffs, starting real transitions before motion runs. Unclaimed
  // baseline entries (load AND unknown — F46 retitles late ones) that match
  // a measured state diff are those artifacts — drop them here; the motion
  // hover/focus probes re-capture fresh instances with tracks below.
  {
    const sm = baseTokens?.states || {};
    const dropped = [];
    entries = entries.filter((e) => {
      if (e.source !== 'transition' || (e.trigger?.type !== 'load' && e.trigger?.type !== 'unknown')) return true;
      const sel = e.targets[0]?.selector;
      const diffs = (sel && sm[sel]) || null;
      if (diffs && Object.values(diffs).some((d) => d && typeof d === 'object' && Object.hasOwn(d, e.name))) {
        dropped.push(`${e.name} on ${sel}`);
        for (const id of e.cdpIds) byCdp.delete(id);
        return false;
      }
      return true;
    });
    if (dropped.length) notes.push(`states-stage artifacts dropped from load inventory: ${dropped.join(', ')}`);
  }

  // WAAPI keyframes + timing from the page (read-only getAnimations).
  // Also resolves infinite iterations (Infinity doesn't survive the CDP
  // serialization, so the field is simply absent) and confirms easing.
  try {
    const wa = await page.evaluate(() => {
      try {
        return (document.getAnimations() || []).map((a) => {
          let kf = null, timing = null, inf = false, csEase = null;
          try { kf = a.effect && a.effect.getKeyframes ? a.effect.getKeyframes() : null; } catch {}
          try {
            timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
            inf = timing && timing.iterations === Infinity;
          } catch {}
          const t = a.effect && a.effect.target;
          try { if (t) csEase = getComputedStyle(t).animationTimingFunction || null; } catch {}
          return {
            ctor: a.constructor ? a.constructor.name : null,
            keyframes: kf, timing, inf, csEase,
            target: t ? { tag: (t.tagName || '').toLowerCase(), id: t.id || '', cls: (t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className) || '' } : null,
          };
        });
      } catch { return []; }
    });
    const sameTarget = (w, tgt) => {
      if (!w?.target || !tgt?.selector) return false;
      if (tgt.selector.startsWith('#')) return w.target.id === tgt.selector.slice(1);
      const fam = tgt.selector.split(/[.#]/)[0];
      return w.target.tag === fam &&
        (!w.target.id || `#${w.target.id}` === tgt.selector || tgt.selector.includes(w.target.id));
    };
    for (const e of entries) {
      if (e.iterations == null) {
        const tgt = e.targets[0];
        const hit = (wa || []).find((w) => sameTarget(w, tgt) && (w.ctor || '') !== 'CSSTransition');
        if (hit?.inf) e.iterations = 'infinite';
        else if (hit) e.iterations = 1;
      }
      if (e.source !== 'waapi') continue;
      const tgt = e.targets[0];
      const hit = (wa || []).find((w) => sameTarget(w, tgt));
      if (hit?.timing) {
        e.waapi = {
          easing: hit.timing.easing || null,
          delay: (hit.timing.delay || 0) / 1000,
          endDelay: (hit.timing.endDelay || 0) / 1000,
        };
        if (hit.keyframes?.length) e.waapiKeys = hit.keyframes;
      }
    }
  } catch (e) { notes.push(`waapi read failed: ${String(e?.message || e).slice(0, 100)}`); }
  // Infinite resolved late (getTiming comparison): load-attributed entries
  // that are actually infinite become loops.
  applyLateInfinite(entries);

  // Hover / focus (+ one real mouse pass), then scroll, then click-safe.
  const statesMap = baseTokens?.states || {};
  const attachTrans = (ne, pseudo) => {
    const tgt = ne.targets[0]?.selector;
    const diffs = (tgt && statesMap[tgt]?.[pseudo]) || null;
    if (diffs && diffs[ne.name] && Array.isArray(diffs[ne.name])) {
      ne.name = pseudo === ne.trigger?.type || true ? ne.name : ne.name;
    }
    if (diffs) {
      // Name the transition by its property (CDP only gives an id): this
      // also lets repeated instances of the same hover group together.
      const props = Object.keys(diffs);
      if (props.length === 1) {
        ne.name = props[0];
        ne.transProp = props[0];
        ne.transKeys = diffs[props[0]];
      }
    }
    return ne;
  };
  if (left() > 30000) {
    // Coalesce probe shadow duplicates first: CDP reports a shadow instance
    // with a bogus short duration next to the real one (same target +
    // property). Keep max duration per target/property/via-kind.
    const tProbe = Date.now();
    const probed = await probeHoverFocus(handle, rows, seen, notes);
    perfLog(`motion hover/focus probes: ${probed.length} in ${Date.now() - tProbe} ms`);
    const best = new Map();
    for (const p of probed) {
      const key = `${p.anim?.source?.backendNodeId}||${p.anim?.name}||${p.via}`;
      const dur = typeof p.anim?.source?.duration === 'number' ? p.anim.source.duration : -1;
      const cur = best.get(key);
      if (!cur || dur > (typeof cur.anim?.source?.duration === 'number' ? cur.anim.source.duration : -1)) {
        best.set(key, p);
      }
    }
    if (best.size < probed.length) notes.push(`hover/focus: coalesced ${probed.length - best.size} shadow duplicate(s)`);
    for (const { anim, via } of best.values()) {
      const pseudo = via.startsWith('hover') ? 'hover' : 'focus';
      const existing = byCdp.get(anim.id);
      if (existing) {
        existing.trigger = { type: pseudo, via };
        attachTrans(existing, pseudo);
      } else {
        const t = targetForAnim(anim, rows);
        const ne = attachTrans({ ...animEntryLite(anim, t), trigger: { type: pseudo, via } }, pseudo);
        byCdp.set(anim.id, ne); entries.push(ne);
      }
    }
  } else notes.push('hover/focus probes skipped: budget exhausted');
  let scrollRan = true;
  let scrollRes = { found: [], steps: [], vh: 900, lenis: false, linked: [], linkedMaps: [] };
  if (left() > 60000) {
    const tScroll = Date.now();
    scrollRes = await probeScroll(handle, rows, seen, notes, {});
    perfLog(`motion scroll probe: ${scrollRes.found.length} in ${Date.now() - tScroll} ms`);
    for (const f of scrollRes.found) {
      // No trigger yet: the retrospective confirms class-driven ones;
      // leftovers resolve below (below-fold → unconfirmed scroll-enter).
      const t = targetForAnim(f.anim, rows);
      const ne = { ...animEntryLite(f.anim, t), trigger: null, scrollStep: { at: f.atScrollY, threshold: f.threshold, step: f.step } };
      byCdp.set(f.anim.id, ne); entries.push(ne);
    }
  } else { notes.push('scroll probe skipped: budget exhausted'); scrollRan = false; }
  if (left() > 20000) {
    const tClick = Date.now();
    for (const { anim } of await probeClickSafe(handle, rows, seen, notes)) {
      if (byCdp.has(anim.id)) continue;
      const ne = { ...animEntryLite(anim, rows ? targetForAnim(anim, rows) : null), trigger: { type: 'click' } };
      byCdp.set(anim.id, ne); entries.push(ne);
    }
    perfLog(`motion click-safe probes in ${Date.now() - tClick} ms`);
  }

  // Scroll-enter retrospective: class toggles that fired during unprobed
  // scrolling (screenshot stitch, wake scrolls) re-tested for real.
  try {
    const { readMotionLog: readLog2 } = await import('./recorder.mjs');
    const log2 = state.motionContextId ? await readLog2(cdp, state.motionContextId) : null;
    const cands = scrollEnterCandidates(log2?.log, rows);
    if (cands.length) notes.push(`scroll-enter candidates from auto-scroll class toggles: ${cands.map((c) => c.selector).join(', ')}`);
    const confirmed = await (async () => {
      const t0 = Date.now();
      try { return await confirmScrollEnter(handle, rows, cands, seen, notes); }
      finally { perfLog(`motion scroll-enter retest: ${cands.length} candidate(s) in ${Date.now() - t0} ms`); }
    })();
    // Ghost match is lenient: CDP transition names are numeric ids, so
    // match on target + source + duration instead of name.
    const ghostKey = (e) => `${e.targets[0]?.selector || ''}||${e.source}||${e.duration}`;
    for (const cf of confirmed) {
      // Confirmed at the top without any scrolling (at <= 0): the toggle
      // re-fires with no scroll, so it is load-equivalent, not scroll-enter.
      // Keep the ghost as load and drop pending duplicates.
      if ((cf.at || 0) <= 0) {
        const before = entries.length;
        for (let i = entries.length - 1; i >= 0; i--) {
          const t = entries[i].trigger;
          if (entries[i].targets[0]?.selector === cf.selector && (t == null || t.confirmed === false)) entries.splice(i, 1);
        }
        if (entries.length < before) notes.push(`scroll-enter retest: ${cf.selector} re-fires at scroll 0, kept as load (${before - entries.length} duplicate(s) dropped)`);
        continue;
      }
      let ne;
      if (cf.anim) {
        const t = targetForAnim(cf.anim, rows);
        ne = attachTrans({ ...animEntryLite(cf.anim, t), trigger: { type: 'scroll-enter', at: cf.at, threshold: cf.threshold, step: cf.step } }, guessPseudo(cf.anim, baseTokens, t));
        if (cf.vals && !ne.transProp) { ne.transProp = cf.vals.prop; ne.transKeys = [cf.vals.rest, cf.vals.on]; }
        if (/^\d+$/.test(ne.name) && ne.transProp) ne.name = ne.transProp;
      } else {
        // Class re-added but no new animation instance (e.g. transition
        // already ran): synthesize the entry from the ghost's data.
        // Any source (transition or css-animation): match on target.
        const ghost = entries.find((e) => e.trigger?.type === 'load' && e.targets[0]?.selector === cf.selector);
        if (!ghost) {
          notes.push(`scroll-enter confirmed for ${cf.selector} but no load entry to link tracks; skipped`);
          continue;
        }
        ne = { ...ghost, cdpIds: [], started: [], trigger: { type: 'scroll-enter', at: cf.at, threshold: cf.threshold, step: cf.step } };
        delete ne.easing;
        if (cf.vals && ghost.source === 'transition') { ne.transProp = cf.vals.prop; ne.transKeys = [cf.vals.rest, cf.vals.on]; }
        if (/^\d+$/.test(ne.name) && ne.transProp) ne.name = ne.transProp;
      }
      const gk = ghostKey(ne);
      for (let i = entries.length - 1; i >= 0; i--) {
        const t = entries[i].trigger;
        const same = ghostKey(entries[i]) === gk;
        // Unclaimed baselines (load or F46-unknown), pending or unconfirmed:
        // the confirmed scroll-enter replaces the ghost.
        if (same && (t?.type === 'load' || t?.type === 'unknown' || t == null || t.confirmed === false)) entries.splice(i, 1);
      }
      byCdp.set(`se:${ne.id || gk}`, ne);
      entries.push(ne);
    }
    // Leftover pending entries (started during the stepped scroll, never
    // class-confirmed): below-fold targets read as unconfirmed scroll-enter,
    // the rest as load.
    for (const e of entries) {
      if (e.trigger != null || e.source === 'raf') continue;
      const elTop = e.targets[0]?.bbox?.[1];
      if (elTop != null && elTop >= 900) {
        const st = e.scrollStep || { at: 0, threshold: null, step: 0 };
        e.trigger = { type: 'scroll-enter', at: st.at, threshold: st.threshold, step: st.step, confirmed: false };
        const label = e.targets[0]?.selector || e.cdpIds[0] || '?';
        notes.push(`unconfirmed scroll-enter: ${label} started during stepped scroll`);
      } else {
        e.trigger = { type: 'load', at: 0 };
      }
      delete e.scrollStep;
    }
  } catch (e) { notes.push(`scroll-enter retrospective failed: ${String(e?.message || e).slice(0, 120)}`); }
  // Scroll-linked: rows declaring a scroll()/view() timeline merge with
  // their css-animation entries (or stand alone when the Animation domain
  // never announced them).
  const linkedByBid = new Map((scrollRes.linkedMaps || []).map((m) => [m.backendNodeId, m]));
  const scrollLinked = [];
  for (const l of scrollRes.linked || []) {
    const row = (rows || []).find((r) => r.backendNodeId === l.backendNodeId);
    const maps = linkedByBid.get(l.backendNodeId);
    const owner = entries.find((e) => e.keyframesName === l.name && e.targets.some((t) => t?.backendNodeId === l.backendNodeId));
    // Prop from the authored keyframes (tracks aren't built yet): split the
    // first frame's transform into §5 props, else the first property.
    let prop = 'transform';
    const kfDef = kfByName.get(l.name);
    if (kfDef?.frames?.length) {
      const firstProps = kfDef.frames[0].props || {};
      const firstKey = Object.keys(firstProps)[0];
      if (firstKey && /^transform$/i.test(firstKey)) {
        prop = Object.keys(splitTransform(firstProps[firstKey]))[0] || 'transform';
      } else if (firstKey) prop = firstKey;
    } else if (owner) prop = (owner.tracks?.[0]?.prop || 'transform');
    let map = [];
    if (maps) {
      const series = prop === 'opacity' ? maps.opacity : maps.transform;
      map = (series || []).map(([y, v]) => {
        if (prop === 'opacity') { const nv = numVal(v); return [y, nv ? nv.n : v]; }
        const sx = scaleXOf(v);
        return [y, sx == null ? v : sx];
      });
    }
    const sl = {
      id: `sl:${slug(l.name || 'scroll')}`,
      prop, keyframes: l.name,
      map, scrollRange: map.length ? [map[0][0], map[map.length - 1][0]] : null,
      target: row ? { selector: rowSelectorLite(row), bbox: row.bounds.map((v) => Math.round(v)) } : null,
    };
    scrollLinked.push(sl);
    if (owner) {
      owner.trigger = { type: 'scroll-linked', keyframes: l.name };
      owner.duration = null; // scroll-driven: the map carries timing, not a duration
    }
  }

  // rAF-driven movers from the isolated recorder.
  if (state.motionContextId) {
    try {
      const { readMotionLog } = await import('./recorder.mjs');
      const log = await readMotionLog(cdp, state.motionContextId);
      if (log?.full) notes.push('motion recorder hit its 5000-entry cap; JS-driven list may be partial');
      // Recorder stamps performance.now(); map to wall clock via time origin.
      let timeOrigin = loadAt;
      try {
        const to = await page.evaluate(() => performance.timeOrigin);
        if (typeof to === 'number') timeOrigin = to;
      } catch {}
      const movers = moversFromLog(log?.log || [], loadAt, timeOrigin);
      // Nth-match rows: many elements share one selector (li, div.pcard).
      // The nth mover of a selector maps to the nth row, in order; overflow
      // (elements added after the snapshot) keeps the selector, no bbox.
      const rowsBySel = new Map();
      for (const r of rows || []) {
        if (/::/.test(r.tag || '')) continue;
        const s = rowSelectorLite(r);
        if (!rowsBySel.has(s)) rowsBySel.set(s, []);
        rowsBySel.get(s).push(r);
      }
      const usedBySel = new Map();
      for (const m of movers) {
        const q = rowsBySel.get(m.selector) || [];
        const n = usedBySel.get(m.selector) || 0;
        usedBySel.set(m.selector, n + 1);
        const row = n < q.length ? q[n] : null;
        if (row) m.backendNodeId = row.backendNodeId;
        entries.push({
          id: `raf:${slug(m.selector)}${n > 0 ? `#${n + 1}` : ''}`, name: `raf:${slug(m.selector)}`,
          source: 'raf', keyframesName: null,
          duration: null, delay: 0, iterations: 1, direction: null, fill: null,
          easing: { type: 'sampled', declared: false },
          targets: row ? [{ backendNodeId: m.backendNodeId, selector: m.selector, bbox: row.bounds.map((v) => Math.round(v)) }] : [],
          count: 1, started: [m.firstAt], cdpIds: [],
          trigger: m.period ? { type: 'loop', period: m.period } : baselineTrigger({ firstStarted: m.firstAt, loadAt, iterations: 1 }),
          samples: m.samples,
        });
      }
    } catch (e) { notes.push(`recorder read failed: ${String(e?.message || e).slice(0, 100)}`); }
  }

  // GSAP (03-motion §1): live globalTimeline children, merged as entries.
  // Bundled GSAP with no window.gsap global falls back to the style
  // recorder (disclosed here, not silently dropped).
  try {
    const gs = await collectGsap(page);
    if (gs.present) {
      const gents = gsapEntries(gs.tweens, rows);
      const have = new Set(entries.map((e) => e.id));
      for (const g of gents) {
        if (have.has(g.id)) continue;
        have.add(g.id);
        g.started = [loadAt];
        g.cdpIds = [];
        entries.push(g);
      }
      if (gents.length) notes.push(`gsap: ${gents.length} tween(s) from globalTimeline (${gents.map((g) => g.id).join(', ')})`);
      else notes.push('gsap: global present but no timeline children');
    } else {
      const bundled = await page.evaluate(() => {
        try {
          return [...document.querySelectorAll('script[src]')].some((s) => /gsap/i.test(s.src || ''));
        } catch { return false; }
      }).catch(() => false);
      if (bundled) notes.push('gsap bundle detected but no window.gsap global: style-recorder fallback (tweens appear as sampled raf movers)');
    }
  } catch (e) { notes.push(`gsap read failed: ${String(e?.message || e).slice(0, 100)}`); }

  // JS scroll-linked maps (03-motion §2): elements the page drives from
  // scroll get value-against-scrollY maps at fixed steps — a map, not a
  // duration. Candidates come from the recorder (style writes at 3+
  // distinct scroll positions); the probe drives scroll through fixed
  // steps (Lenis-aware) exactly like the CSS scroll probe, so thresholds
  // and maps are deterministic.
  if (left() > 20000 && state.motionContextId) {
    try {
      const { readMotionLog: readLog3 } = await import('./recorder.mjs');
      const log3 = await readLog3(cdp, state.motionContextId);
      const cands = candidatesFromLog(log3?.log);
      // Skip selectors already covered by the CSS scroll-linked pass.
      const cssSels = new Set((scrollLinked || []).map((s) => s.target?.selector).filter(Boolean));
      const fresh = cands.filter((c) => !cssSels.has(c.selector));
      if (fresh.length) {
        const t0map = Date.now();
        const maps = await probeJsScrollLinked(handle, rows, fresh, notes);
        for (const m of maps) {
          scrollLinked.push(m);
          // Link raf movers on the same element: their trigger becomes
          // scroll-linked and the map carries timing (not a duration).
          const mover = entries.find((e) => e.source === 'raf' && e.targets[0]?.selector === m.target?.selector);
          if (mover) {
            mover.trigger = { type: 'scroll-linked', js: true };
            mover.scrollMap = m.map;
            mover.scrollRange = m.scrollRange;
            mover.duration = null;
          }
        }
        notes.push(`js scroll map probe took ${Date.now() - t0map} ms`);
      }
    } catch (e) { notes.push(`js scroll map probe failed: ${String(e?.message || e).slice(0, 120)}`); }
  } else if (left() <= 20000) {
    notes.push('js scroll map probe skipped: budget exhausted');
  }

  // Reduced motion on the already-open page (no reload): diff
  // document.getAnimations() before/after.
  let global = {
    smooth_scroll: scrollRan ? (scrollRes.lenis ? 'lenis' : null) : 'unknown (scroll probe skipped)',
    reduced_motion_respected: false,
  };
  try {
    const tRM = Date.now();
    const before = await page.evaluate(() => {
      try {
        return (document.getAnimations() || []).map((a) => {
          const t = a.effect && a.effect.target;
          return `${a.constructor ? a.constructor.name : '?'}:${(t && (t.id || t.tagName)) || '?'}`;
        }).sort();
      } catch { return []; }
    });
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await new Promise((r) => setTimeout(r, 1500));
    const after = await page.evaluate(() => {
      try {
        return (document.getAnimations() || []).map((a) => {
          const t = a.effect && a.effect.target;
          return `${a.constructor ? a.constructor.name : '?'}:${(t && (t.id || t.tagName)) || '?'}`;
        }).sort();
      } catch { return []; }
    });
    const gone = before.filter((b) => !after.includes(b));
    global.reduced_motion_respected = gone.length > 0;
    global.reduced_killed = gone;
    perfLog(`motion reduced-motion probe in ${Date.now() - tRM} ms`);
    if (gone.length) notes.push(`reduced motion kills ${gone.length} animation(s): ${gone.slice(0, 6).join(', ')}`);
    else notes.push('reduced motion changes nothing observable (see matchMedia-at-load limit)');
  } catch (e) { notes.push(`reduced-motion probe failed: ${String(e?.message || e).slice(0, 100)}`); }

  // Finalize: ids, tracks, keyframes linkage.
  const usedNames = new Set();
  const idCounts = new Map();
  const finalized = entries.map((e) => {
    let base;
    if (e.source === 'css-animation') base = `kf:${slug(e.keyframesName || e.name)}`;
    else if (e.source === 'transition') base = `tr:${slug(e.name)}`;
    else if (e.source === 'waapi') base = `wa:${slug(e.targets[0]?.selector)}`;
    else base = e.id || `x:${slug(e.name)}`;
    const k = (idCounts.get(base) || 0) + 1;
    idCounts.set(base, k);
    const id = k > 1 ? `${base}#${k}` : base;
    return { ...e, id };
  });

  for (const e of finalized) {
    const declared = declaredEasingFor(e, rows);
    e.easingRaw = declared.raw;
    if (e.source === 'css-animation' && e.keyframesName && kfByName.has(e.keyframesName)) {
      usedNames.add(e.keyframesName);
      const kf = kfByName.get(e.keyframesName);
      e.tracks = tracksFromKeyframes(kf.frames, declared.parsed);
      e.keyframesFrom = kf.from;
      if (kf.context) e.keyframesContext = kf.context;
      if (kf.vendor) e.keyframesVendor = kf.vendor;
    } else if (e.source === 'transition') {
      const st = (baseTokens?.states || {})[e.statesKey || ''] || null;
      void st;
      e.tracks = e.transKeys ? tracksFromTransition(e.transProp, e.transKeys[0], e.transKeys[1], declared.parsed) : [];
    } else if (e.source === 'waapi' && e.waapiKeys) {
      e.tracks = waapiTracks(e.waapiKeys, e.waapi?.easing);
      e.delay = e.waapi?.delay ?? e.delay;
    }
    if (e.trigger?.type === 'scroll-linked') {
      const sl = scrollLinked.find((s) => s.keyframes === e.keyframesName);
      if (sl) { e.scrollMap = sl.map; e.scrollRange = sl.scrollRange; }
    }
    delete e.started; delete e.cdpIds; delete e.created; delete e.canceled;
    delete e.waapiKeys; delete e.transKeys; delete e.transProp; delete e.statesKey;
  }

  // Deterministic order: document order of first target, then id.
  const rowIndex = new Map((rows || []).map((r, i) => [r.backendNodeId, i]));
  finalized.sort((a, b) => {
    const ai = a.targets[0] ? (rowIndex.get(a.targets[0].backendNodeId) ?? 1e9) : 1e9;
    const bi = b.targets[0] ? (rowIndex.get(b.targets[0].backendNodeId) ?? 1e9) : 1e9;
    return ai - bi || String(a.id).localeCompare(String(b.id));
  });

  const kfAll = keyframes.map((k) => k.name);
  const motion = {
    site,
    animations: finalized,
    scroll_linked: scrollLinked,
    keyframes: {
      used: [...usedNames],
      unused: kfAll.filter((n) => !usedNames.has(n)),
      shadowed: shadowedCount,
    },
    canvas: ((await page.evaluate(() => {
      try { return [...document.querySelectorAll('canvas')].map((c) => [c.width, c.height]); } catch { return []; }
    }).catch(() => [])) || []).map(([w, h], i) => ({ id: `k${i + 1}`, kind: '2d', size: [w, h] })),
    global,
    notes,
  };
  return { motion };
}

// ---- small helpers (also unit-tested) ----

export function targetForAnim(anim, rows) {
  const bid = anim?.source?.backendNodeId;
  if (bid == null) return null;
  const row = (rows || []).find((r) => r.backendNodeId === bid);
  if (!row || /::/.test(row.tag || '')) return null;
  return { backendNodeId: bid, selector: rowSelectorLite(row), bbox: row.bounds.map((v) => Math.round(v)) };
}

export function rowSelectorLite(row) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const cls = (row.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return row.tag + (cls ? '.' + cls : '');
}

// Which pseudo-class's state diffs explain this animation name?
function guessPseudo(anim, baseTokens, target) {
  const sel = target?.selector;
  if (!sel || !baseTokens?.states?.[sel]) return null;
  const st = baseTokens.states[sel];
  for (const p of ['hover', 'focus', 'active']) {
    if (st[p] && Object.hasOwn(st[p], anim.name || anim.id)) return p;
  }
  return null;
}

// Mine scroll-enter candidates from the recorder: class tokens ADDED while
// the page scrolled on its own (stitch/wake scrolls), on elements below
// the initial fold. Matches recorder entries back to snapshot rows.
export function scrollEnterCandidates(log, rows, vh = 900) {
  const seen = new Set();
  const out = [];
  let prevSy = 0;
  for (const e of log || []) {
    if (e.k === 'c' && e.sy != null) {
      const moved = Math.abs(e.sy - prevSy) > 40;
      if (moved) {
        const added = String(e.v || '').split(/\s+/).filter((t) => t && !String(e.o || '').split(/\s+/).includes(t));
        const row = matchRecRow(rows, e);
        if (added.length && row && row.bounds[1] >= vh && !seen.has(row.backendNodeId + '|' + added[0])) {
          seen.add(row.backendNodeId + '|' + added[0]);
          out.push({
            selector: rowSelectorLite(row), backendNodeId: row.backendNodeId,
            added: added[0], elTop: Math.round(row.bounds[1]),
          });
        }
      }
    }
    if (e.sy != null) prevSy = e.sy;
  }
  return out;
}

function matchRecRow(rows, rec) {
  if (/::/.test(rec.tag || '')) return null;
  if (rec.id) {
    const hit = (rows || []).find((r) => r.attrs?.id === rec.id);
    if (hit) return hit;
  }
  const firstCls = String(rec.cls || '').split('.')[0];
  return (rows || []).find((r) =>
    (r.tag || '').toLowerCase() === rec.tag &&
    (!firstCls || String(r.attrs?.class || '').split(/\s+/)[0] === firstCls)) || null;
}

export function animEntryLite(anim, target) {
  const src = anim.source || {};
  const type = String(anim.type || '').toLowerCase();
  const source = type === 'cssanimation' ? 'css-animation' : type === 'csstransition' ? 'transition' : 'waapi';
  const it = src.iterations;
  return {
    cdpId: anim.id,
    name: source === 'transition' ? (anim.name || anim.id || 'transition') : (anim.name || anim.id),
    source,
    keyframesName: source === 'css-animation' ? (anim.name || null) : null,
    duration: typeof src.duration === 'number' ? roundSec(src.duration / 1000) : null,
    delay: typeof src.delay === 'number' ? roundSec(src.delay / 1000) : 0,
    iterations: it === Infinity || it === -1 ? 'infinite' : (typeof it === 'number' ? it : null),
    direction: src.direction || null,
    fill: src.fill || null,
    easing: src.easing || null,
    targets: target ? [target] : [],
    count: 1,
    started: [],
    cdpIds: [anim.id],
  };
}

export function waapiTracks(keyframes, easingRaw) {
  const easing = parseEasing(easingRaw || 'linear');
  const byProp = new Map();
  for (const k of keyframes || []) {
    const at = typeof k.offset === 'number' ? k.offset
      : (typeof k.computedOffset === 'number' ? k.computedOffset : null);
    for (const [prop, raw] of Object.entries(k)) {
      if (['offset', 'computedOffset', 'easing', 'composite'].includes(prop)) continue;
      if (!byProp.has(prop)) byProp.set(prop, []);
      byProp.get(prop).push({ at, raw: typeof raw === 'object' ? JSON.stringify(raw) : raw });
    }
  }
  const tracks = [];
  for (const [prop, values] of byProp) {
    const timed = values.map((v, i) => ({
      at: v.at ?? (values.length > 1 ? Math.round(i / (values.length - 1) * 1000) / 1000 : 0),
      raw: v.raw,
    }));
    tracks.push(...propTracks(prop, timed, easing));
  }
  return tracks;
}

// rAF movers: elements with repeated style writes spanning time.
// e.t is performance.now(); loadAt/timeOrigin are wall clock.
// Returns [{selector, backendNodeId?, samples:[[s, x]...], period, at}]
export function moversFromLog(log, loadAt, timeOrigin) {
  const toWall = (t) => (timeOrigin || loadAt) + t;
  const byEl = new Map();
  for (const e of log || []) {
    if (e.k !== 's' || !(e.t >= 0)) continue; // pre-first-tick stamps carry no time
    if (!byEl.has(e.el)) byEl.set(e.el, []);
    byEl.get(e.el).push(e);
  }
  const out = [];
  for (const [el, evs] of byEl) {
    if (evs.length < 4) continue;
    const span = evs[evs.length - 1].t - evs[0].t;
    if (span < 300) continue;
    const first = evs[0];
    const selector = first.id ? `#${first.id}` : `${first.tag}${first.cls ? '.' + first.cls.split('.')[0] : ''}`;
    const samples = [];
    for (const e of evs) {
      const m = /translateX\(\s*(-?\d*\.?\d+)(px)?\s*\)/.exec(e.v || '');
      if (m) samples.push([Math.round((toWall(e.t) - loadAt) / 10) / 100, Math.round(parseFloat(m[1]) * 10) / 10]);
    }
    // Periodicity: even intervals → loop with period.
    let period = null;
    if (evs.length >= 6) {
      const gaps = [];
      for (let i = 1; i < evs.length; i++) gaps.push(evs[i].t - evs[i - 1].t);
      gaps.sort((a, b) => a - b);
      const med = gaps[Math.floor(gaps.length / 2)];
      if (med > 0 && gaps.every((g) => Math.abs(g - med) / med < 0.5)) {
        // repeating writes ≠ repeating VALUES; only a loop when values repeat too
        const vals = samples.map((s) => s[1]);
        if (vals.length >= 6 && Math.abs(vals[vals.length - 1] - vals[0]) < Math.abs(Math.max(...vals) - Math.min(...vals)) * 0.2) {
          period = Math.round((evs[evs.length - 1].t - evs[0].t) / 1000 * 10) / 10;
        }
      }
    }
    out.push({
      selector, backendNodeId: null, // resolved by caller against rows
      samples: samples.filter((s) => s[0] >= 0),
      period,
      at: Math.round((toWall(evs[0].t) - loadAt) / 100) / 10,
      firstAt: toWall(evs[0].t),
    });
  }
  return out;
}
