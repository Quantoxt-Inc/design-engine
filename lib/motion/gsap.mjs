// GSAP timeline reader (03-motion §1). Normalizes
// gsap.globalTimeline.getChildren() into engine entries: real ease,
// duration, stagger, ScrollTrigger start/end. Pure normalizer (unit-tested
// against a hand-written stub) + a page reader + entry builder.
// Bundled GSAP with no window.gsap global falls back to the style
// recorder (reported in report.md by the caller).
import { parseEasing } from './index.mjs';

const GSAP_PROPS = {
  x: 'translateX', y: 'translateY', scaleX: 'scaleX', scaleY: 'scaleY',
  scale: 'scale', rotation: 'rotate', opacity: 'opacity',
};

// Pure: normalize raw getChildren() items into plain tween records.
// Input items look like the stub in fixtures/gsap-stub.html:
// { targets, ease, duration, delay, stagger, scrollTrigger:{start,end} }.
export function normalizeGsapChildren(children) {
  const out = [];
  for (const tw of children || []) {
    if (!tw) continue;
    const targets = Array.isArray(tw.targets) ? tw.targets.filter(Boolean) : (tw.targets ? [tw.targets] : []);
    if (!targets.length) continue;
    const vars = tw.vars || {};
    const ease = normalizeEase(tw.ease != null ? tw.ease : vars.ease);
    const duration = numOr(tw.duration, numOr(vars.duration, 0));
    const delay = numOr(tw.delay, numOr(vars.delay, 0));
    let stagger = tw.stagger != null ? tw.stagger : vars.stagger;
    stagger = normalizeStagger(stagger);
    let st = tw.scrollTrigger || vars.scrollTrigger || null;
    if (st === true) st = {};
    const scrollTrigger = st && typeof st === 'object'
      ? { start: numOr(st.start, null, true), end: numOr(st.end, null, true), scrub: st.scrub === true || st.scrub === 1 || st.scrub === 'true' }
      : null;
    const props = {};
    for (const [k, prop] of Object.entries(GSAP_PROPS)) {
      if (vars[k] !== undefined && typeof vars[k] !== 'object') props[prop] = vars[k];
    }
    out.push({ targets, ease, duration, delay, stagger, scrollTrigger, props });
  }
  return out;
}

function numOr(v, dflt, keepRaw = false) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (keepRaw && (typeof v === 'string' || v == null)) return v == null ? null : v;
  const n = parseFloat(v);
  return isFinite(n) ? n : dflt;
}

// GSAP eases: 'power2.out' / 'expo.out' / 'none' / custom names. Map the
// documented standard eases to cubic-bezier; keep anything else as a named
// declared easing (the replayer treats unknown as linear — disclosed).
const GSAP_EASE_MAP = {
  'none': [0, 0, 1, 1], 'linear': [0, 0, 1, 1],
  'power1.out': [0.25, 0.1, 0.25, 1], 'power2.out': [0.25, 0.46, 0.45, 1],
  'power3.out': [0.215, 0.61, 0.355, 1], 'power4.out': [0.25, 0.46, 0.45, 1],
  'expo.out': [0.16, 1, 0.3, 1], 'circ.out': [0.075, 0.82, 0.165, 1],
  'back.out': [0.34, 1.3, 0.64, 1],
  'power1.in': [0.55, 0.085, 0.68, 0.53], 'power2.in': [0.55, 0.085, 0.68, 0.53],
  'power3.in': [0.55, 0.055, 0.675, 0.19], 'expo.in': [0.95, 0.05, 0.795, 0.035],
  'power2.inout': [0.455, 0.03, 0.515, 0.955], 'power1.inout': [0.455, 0.03, 0.515, 0.955],
  'sine.out': [0.39, 0.575, 0.565, 1], 'sine.inout': [0.445, 0.05, 0.55, 0.95],
};

export function normalizeEase(ease) {
  if (!ease) return { type: 'linear', p: [0, 0, 1, 1], declared: true, gsap: null };
  const m = /^cubic-bezier\(([^)]+)\)$/.exec(String(ease).trim());
  if (m) {
    const p = m[1].split(',').map(Number);
    if (p.length === 4 && p.every(isFinite)) return { type: 'cubic-bezier', p, declared: true, gsap: String(ease) };
  }
  const key = String(ease).trim().toLowerCase().replace(/\s+/g, '');
  if (GSAP_EASE_MAP[key]) return { type: 'cubic-bezier', p: GSAP_EASE_MAP[key], declared: true, gsap: String(ease) };
  const kw = parseEasing(String(ease));
  if (kw.type !== 'unknown') return { ...kw, gsap: String(ease) };
  return { type: 'unknown', raw: String(ease), declared: true, gsap: String(ease) };
}

export function normalizeStagger(st) {
  if (st == null) return null;
  if (typeof st === 'number' && isFinite(st)) return { each: st, from: 'first' };
  if (typeof st === 'object') {
    const each = numOr(st.each ?? st.amount, null);
    if (each == null) return { each: 0, from: st.from || 'first', raw: st };
    return { each, from: st.from || 'first' };
  }
  return null;
}

// Read the live timeline from the page (called at motion time, when every
// tween built so far is listed). Returns normalized records.
export async function collectGsap(page) {
  try {
    const raw = await page.evaluate(() => {
      try {
        const g = window.gsap;
        if (!g || !g.globalTimeline || typeof g.globalTimeline.getChildren !== 'function') return { present: false, kids: [] };
        const kids = g.globalTimeline.getChildren() || [];
        return {
          present: true,
          kids: kids.slice(0, 200).map((tw) => {
            let targets = [];
            try {
              const ts = tw.targets ? tw.targets() : tw.target;
              const arr = ts && typeof ts.length === 'number' && typeof ts !== 'string' ? Array.from(ts) : [ts];
              targets = arr.map((el) => {
                try {
                  if (!el || !el.tagName) return null;
                  const cls = (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) || '';
                  const clsPart = String(cls).trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
                  return el.id ? '#' + el.id : ((el.tagName || '').toLowerCase() + (clsPart ? '.' + clsPart : ''));
                } catch { return null; }
              }).filter(Boolean);
            } catch {}
            let st = null;
            try {
              const s = tw.scrollTrigger || (tw.vars && tw.vars.scrollTrigger);
              if (s && typeof s === 'object') st = { start: s.start, end: s.end, scrub: s.scrub };
              else if (s === true) st = {};
            } catch {}
            let dur = 0, delay = 0;
            try { dur = typeof tw.duration === 'function' ? tw.duration() : tw.duration; } catch {}
            try { delay = (tw.vars && tw.vars.delay) || 0; } catch {}
            return {
              targets, ease: (tw.vars && tw.vars.ease) || null,
              duration: dur, delay, stagger: (tw.vars && tw.vars.stagger) || null,
              scrollTrigger: st, vars: (() => {
                try {
                  const v = {};
                  for (const k of ['x', 'y', 'scaleX', 'scaleY', 'scale', 'rotation', 'opacity']) {
                    if (tw.vars && tw.vars[k] !== undefined && typeof tw.vars[k] !== 'object') v[k] = tw.vars[k];
                  }
                  return v;
                } catch { return {}; }
              })(),
            };
          }),
        };
      } catch { return { present: false, kids: [] }; }
    });
    if (!raw || !raw.present) return { present: false, tweens: [] };
    return { present: true, tweens: normalizeGsapChildren(raw.kids) };
  } catch {
    return { present: false, kids: [], tweens: [] };
  }
}

// Build engine entries from normalized tweens. Triggers follow 03-motion
// §2: scrubbed ScrollTrigger → scroll-linked (range from numeric start/end
// when available); plain ScrollTrigger → scroll-enter at start; anything
// else plays at load (delay kept).
export function gsapEntries(tweens, rows) {
  const rowBySel = new Map();
  for (const r of rows || []) {
    if (/::/.test(r.tag || '')) continue;
    const s = rowSelectorLite(r);
    if (!rowBySel.has(s)) rowBySel.set(s, r);
  }
  return (tweens || []).map((tw, i) => {
    const targets = [];
    for (const sel of tw.targets || []) {
      const row = rowBySel.get(sel);
      if (row) targets.push({ backendNodeId: row.backendNodeId, selector: sel, bbox: row.bounds.map((v) => Math.round(v)) });
    }
    let trigger;
    const st = tw.scrollTrigger;
    if (st && st.scrub && isFinite(st.start) && isFinite(st.end)) {
      trigger = { type: 'scroll-linked', scrollTrigger: { start: st.start, end: st.end } };
    } else if (st && isFinite(st.start)) {
      trigger = { type: 'scroll-enter', at: st.start, scrollTrigger: { start: st.start, end: st.end ?? null } };
    } else {
      trigger = { type: 'load', at: Math.round((tw.delay || 0) * 10) / 10, gsap: true };
    }
    const tracks = Object.entries(tw.props || {}).map(([prop, to]) => ({
      prop, unit: prop === 'opacity' || prop === 'scale' ? null : (prop === 'rotate' ? 'deg' : 'px'),
      keys: [[0, 0], [1, typeof to === 'number' ? to : String(to)]],
      easing: tw.ease,
    }));
    return {
      id: `gsap:${slug(targets[0]?.selector || 'tween')}${i > 0 ? `#${i + 1}` : ''}`,
      name: targets[0]?.selector || `tween-${i + 1}`,
      source: 'gsap',
      keyframesName: null,
      duration: typeof tw.duration === 'number' ? Math.round(tw.duration * 1000) / 1000 : (tw.duration || null),
      delay: typeof tw.delay === 'number' ? Math.round(tw.delay * 1000) / 1000 : (tw.delay || 0),
      iterations: 1, direction: null, fill: null,
      easing: tw.ease,
      tracks,
      timing: 'declared-only',
      targets, count: targets.length || (tw.targets || []).length,
      ...(tw.stagger ? { stagger: { each: tw.stagger.each, order: 'dom', from: tw.stagger.from || 'first', gsap: true } } : {}),
      trigger,
    };
  });
}

function rowSelectorLite(row) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const cls = (row.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return row.tag + (cls ? '.' + cls : '');
}

function slug(s) {
  return String(s || 'x').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
}
