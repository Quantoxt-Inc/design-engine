// Deterministic capture + fitting (03-motion §3, §4). One frames load per
// run in chrome-headless-shell with begin-frame control. Verified behavior
// (probed, not assumed):
// - raw frameTimeTicks do NOT advance rAF timestamps or rendered style;
// - Page.captureScreenshot hangs under begin-frame control → screenshots go
//   through the beginFrame screenshot param;
// - the WAAPI timing model reports "linear" for CSS-authored easings, and
//   getComputedTiming().progress is the UNEASED time fraction — so easing
//   must be measured from rendered VALUES, not progress;
// - Emulation virtual-time grants DO drive every clock deterministically:
//   rAF timestamps, CSS/WAAPI progress and getComputedStyle all follow the
//   virtual clock; wall time passes with the page frozen between grants.
// Method: freeze the virtual clock right after load, then step it in slices.
// Each slice grants budget, produces one frame, and reads getComputedStyle
// for every sampled target plus the isolated recorder. Seeks are never
// needed; CDP animation ids are never needed (matching is by keyframes
// name/property + selector + bbox, per O1).
//
// Split (phase 6/F37) with no behaviour change: planning
// (frames-plan.mjs), virtual-time sampling (frames-sample.mjs), frame
// sheets (frames-sheets.mjs) and shared value utils (frames-value.mjs).
// This module keeps orchestration (runFramesCapture), easing/cycle fitting
// and inventory merging. captureSheets is re-exported so existing callers
// (cli pipeline, tests) keep one import path.
import { openPage } from '../browser.mjs';
import { collectStyleSheets } from '../tokens/sheets.mjs';
import { clearMotionLog } from './recorder.mjs';
import { forcePseudoOnSelector } from './triggers.mjs';
import { mergeKeyframes } from './keyframes.mjs';
import { fitTrackEasing, fitSpring, fitBezier, FIT_TOL } from './fit.mjs';
import { planSampling } from './frames-plan.mjs';
import { send, sampleTimeline, triggerScrollAnims, readWaapi, openGrant } from './frames-sample.mjs';
import { perfLog } from '../browser.mjs';
import { numVal, parseRGB, propNum, indComps, indNum, indUnit, keyAt, segDeclared, colorAxis } from './frames-value.mjs';
import { captureSheets } from './frames-sheets.mjs';

export { captureSheets };

export async function runFramesCapture({ url, entries, notes = [], outDir, onEvent = null }) {
  const emit = (e) => { try { onEvent && onEvent(e); } catch {} };
  const t0 = Date.now();
  const localNotes = [];
  const handle = await openPage(url, { kind: 'frames', collectMotion: true });
  const { page, cdp, state } = handle;
  try {
    await send(cdp, 'HeadlessExperimental.enable');
    await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
    // Freeze the virtual clock now: everything after this advances only
    // through explicit grants (deterministic from here on). Open a generous
    // grant up front: the scroll traverse and the sample pass both consume
    // virtual time as frames are produced (sampleTimeline re-grants).
    await send(cdp, 'Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', waitForNavigation: false }).catch(() => {});
    await openGrant(cdp, 120000);
    const sheets = await collectStyleSheets(handle);
    const { keyframes } = mergeKeyframes(sheets || []);
    // Trigger scroll-driven animations first: JS reveals and scroll-enter
    // keyframes only start once their thresholds scroll by (verified on
    // dusk: a static frames load lists 51 animations but misses all
    // scroll-started ones). Traverse top→bottom under virtual time, then
    // restart everything at zero — one load, same as the live motion stage.
    await (async () => {
      const t0 = Date.now();
      try { await triggerScrollAnims({ cdp, page }); }
      finally { perfLog(`frames triggerScrollAnims in ${Date.now() - t0} ms`); }
    })();
    // Restart every animation at the frozen virtual zero: load animations
    // may be mid-flight (or done) on the wall clock after setup, and the
    // virtual clock starts near zero. Two mechanisms, because finished
    // fill:none CSS animations are already dropped from getAnimations()
    // (verified: dusk-fade-in never appears in the frames-load inventory):
    // (1) declarative restart of every element with a computed
    // animation-name — re-arms even finished ones at virtual zero;
    // (2) cancel()+play() for WAAPI effects (fill:both persist, fill:none
    // finished ones are unrecoverable and stay declared-only).
    // Delays/staggers are preserved by the model. Clear the recorder too:
    // setup-phase entries carry wall-clock stamps, the pass must see
    // virtual stamps only (mixed epochs break spans).
    await page.evaluate(() => {
      try {
        const els = document.querySelectorAll('*');
        const restart = [];
        for (const el of els) {
          try {
            const cs = getComputedStyle(el);
            if (cs && cs.animationName && cs.animationName !== 'none') {
              restart.push([el, el.style.getPropertyValue('animation'), el.style.getPropertyPriority('animation')]);
            }
          } catch {}
        }
        for (const [el] of restart) {
          try { el.style.setProperty('animation', 'none', 'important'); } catch {}
        }
        try { void document.body.offsetHeight; } catch {}
        for (const [el, prev, prio] of restart) {
          try {
            if (prev) el.style.setProperty('animation', prev, prio);
            else el.style.removeProperty('animation');
          } catch {}
        }
      } catch {}
      try { for (const a of document.getAnimations()) { try { a.cancel(); a.play(); } catch {} } } catch {}
    }).catch(() => {});
    if (state.motionContextId) await clearMotionLog(cdp, state.motionContextId).catch(() => {});
    // Arm hover/focus transitions BEFORE inventory: forced pseudo-states
    // start real transitions that the pass then samples (unforced after).
    // Restart first so load animations re-arm at virtual zero.
    const forcedNodes = [];
    for (const e of entries || []) {
      const pseudo = e.trigger?.type === 'hover' ? 'hover' : e.trigger?.type === 'focus' ? 'focus' : null;
      const sel = e.targets?.[0]?.selector;
      if (!pseudo || !sel) continue;
      const nid = await forcePseudoOnSelector(cdp, sel, pseudo).catch(() => null);
      if (nid) forcedNodes.push(nid);
      else localNotes.push(`frames: could not force :${pseudo} on ${sel}`);
    }
    // Inventory immediately: the restart armed everything synchronously
    // (verified: loops listed with ct=0, no frames needed), and every
    // stepped frame consumes virtual time that would shift pinned fits.
    const waapiList = await (async () => {
      const t0 = Date.now();
      try { return await readWaapi(page); }
      finally { perfLog(`frames readWaapi in ${Date.now() - t0} ms`); }
    })();
    // Sample plan: which entries, their active windows and read props.
    const plan = await (async () => {
      const t0 = Date.now();
      try { return planSampling(entries || [], waapiList, localNotes); }
      finally { perfLog(`frames planSampling in ${Date.now() - t0} ms`); }
    })();
    // rAF movers are sampled from the recorder, not from plan reads — but
    // the pass below ends when plan reads drain. A page with ONLY rAF
    // motion (no CSS/WAAPI tracks) would stop after 33 frames, starving the
    // mover series (the 200-frame blip gate). Guarantee mover coverage: a
    // floor of 600 frames (~4 s of virtual time) when live raf entries
    // exist. The wall budget still caps pathological pages.
    const moverFloor = (entries || []).some((e) => e.source === 'raf') ? 600 : 32;
    const { slices, samples, moverRaw } = await (async () => {
      const t0 = Date.now();
      try { return await sampleTimeline({ cdp, page, state, plan, notes: localNotes, minFrames: moverFloor }); }
      finally { perfLog(`frames sampleTimeline: ${plan.length} plan entries in ${Date.now() - t0} ms`); }
    })();
    const fitted = await (async () => {
      const t0 = Date.now();
      try { return fitAll({ plan, samples, moverRaw, keyframes, localNotes, emit }); }
      finally { perfLog(`frames fitAll in ${Date.now() - t0} ms`); }
    })();
    for (const nid of forcedNodes) {
      await send(cdp, 'CSS.forcePseudoState', { nodeId: nid, forcedPseudoClasses: [] }).catch(() => {});
    }
    return { fitted: fitted.tracks, movers: fitted.movers, plan, slices, moverRaw, samples, notes: localNotes, ms: Date.now() - t0, handle };
  } catch (e) {
    try { await handle.close(); } catch {}
    throw e;
  }
}

function fitAll({ plan, samples, moverRaw, keyframes, localNotes, emit }) {
  const out = [];
  for (const p of plan) {
    emit && emit({ type: 'motion-fit', id: p.entry.id });
    const trackFits = [];
    for (let ti = 0; ti < (p.entry.tracks || []).length; ti++) {
      const tr = p.entry.tracks[ti];
      const raw = samples.get(`${p.entry.id}|${ti}`) || [];
      trackFits.push(fitTrack({ plan: p, track: tr, raw, keyframes }));
    }
    out.push({ id: p.entry.id, trackFits, periodMs: p.periodMs, capped: !!p.capped });
  }
  const movers = fitMovers(moverRaw || []);
  return { tracks: out, movers };
}

// rAF movers: fit the recorder series. Bezier first (normalized), then
// spring when the bezier errs (spring motion isn't bezier-shaped), else
// sampled linear points.
export function fitMovers(moverRaw) {
  // Group fresh style writes by recorder element id across slices.
  // Skip t<0 entries (observed before the recorder's first rAF tick).
  const byEl = new Map();
  for (const { t, fresh } of moverRaw) {
    for (const e of fresh || []) {
      if (e.k !== 's' || !(e.t >= 0)) continue;
      if (!byEl.has(e.el)) byEl.set(e.el, []);
      byEl.get(e.el).push({ t, ...e });
    }
  }
  const out = [];
  for (const [el, evs] of byEl) {
    if (evs.length < 8) continue;
    const first = evs[0];
    const selector = first.id ? `#${first.id}` : `${first.tag}${first.cls ? '.' + first.cls.split('.')[0] : ''}`;
    // Parse translateX px, scale factor or opacity series (prop kept for
    // the replay track). Prefer embedded self-timestamps (--de-t) when the
    // target writes them: same clock as the values, exact under batching.
    const series = [];
    let embedded = 0;
    for (const e of evs) {
      const pv = parseMoverProp(e.v);
      if (pv != null) {
        if (pv.mt != null && isFinite(pv.mt)) embedded++;
        series.push([e.t, pv.v, pv.prop, pv.mt]);
      }
    }
    if (series.length < 8) continue;
    const useEmbedded = embedded >= 8 && embedded >= series.length / 2;
    const tOf = (s) => (useEmbedded ? (s[3] != null && isFinite(s[3]) ? s[3] : null) : s[0]);
    const timed = [];
    for (const s of series) {
      const t = tOf(s);
      if (t != null) timed.push([t, s[1]]);
    }
    if (timed.length < 8) continue;
    // Blip gate on the monotonic recorder axis (embedded sim time wraps at
    // each loop restart, so spans must come from entry stamps).
    const blipSpan = evs[evs.length - 1].t - evs[0].t;
    if (!(blipSpan >= 200)) continue; // needs duration, not a blip
    const tspan = timed[timed.length - 1][0] - timed[0][0];
    const prop = series[0][2];
    // Split looping motion into cycles (restart = value falls back near
    // the low after having risen), then excise the single restart snap
    // from each cycle: a one-step jump >20% of the range is the loop
    // discontinuity, not motion (verified: off-by-one snap residue at a
    // cycle edge breaks both the bezier and the spring fit, flakily).
    const rawCycles = splitCycles(timed)
      .filter((c) => c.length >= 8)
      .map(exciseSnap)
      .filter((c) => c.length >= 8)
      .sort((a, b) => b.length - a.length);
    let best = null, fallback = null;
    for (const cyc of rawCycles) {
      const t0 = cyc[0][0];
      const secs = cyc.map(([t, v]) => [(t - t0) / 1000, v]);
      const r = fitCycle(secs);
      if (!r) continue;
      const cand = { ...r, periodMs: Math.round((cyc[cyc.length - 1][0] - cyc[0][0]) * 10) / 10, n: cyc.length };
      // All cycles are fitted; the lowest err wins (first-good-wins made
      // the pick depend on cycle order, which varies run to run).
      if (!fallback || r.easing.err < fallback.easing.err) fallback = cand;
      if (r.easing.err <= FIT_TOL && (!best || r.easing.err < best.easing.err)) best = cand;
    }
    best = best || fallback;
    if (!best) continue;
    out.push({ el, selector, prop, easing: best.easing, keys: best.keys, n: best.n, spanMs: Math.round(tspan), periodMs: best.periodMs });
  }
  return out;
}

// Cut a cycle at its single largest one-step jump when that jump is a
// loop-restart snap (>20% of the cycle range in one sample step — genuine
// rAF motion is smooth at this sampling density). Keeps the longer piece.
function exciseSnap(cyc) {
  if (cyc.length < 3) return cyc;
  const vs = cyc.map((s) => s[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  if (!(hi - lo > 1e-9)) return cyc;
  let bi = -1, bj = 0;
  for (let i = 1; i < cyc.length; i++) {
    const j = Math.abs(vs[i] - vs[i - 1]);
    if (j > bj) { bj = j; bi = i; }
  }
  if (bi > 0 && bj > (hi - lo) * 0.2) {
    const left = cyc.slice(0, bi), right = cyc.slice(bi);
    return left.length >= right.length ? left : right;
  }
  return cyc;
}
function splitCycles(series) {
  const vs = series.map((s) => s[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  if (!(hi - lo > 1e-9)) return [series];
  const low = lo + (hi - lo) * 0.15, high = lo + (hi - lo) * 0.5;
  const cuts = [0];
  let rose = false;
  for (let i = 0; i < series.length; i++) {
    if (series[i][1] > high) rose = true;
    if (rose && series[i][1] < low) {
      // Restart when it starts rising again (cycle trough). Snap loops
      // drop instantly: cut AT the fall point so the snap belongs to the
      // new cycle; gradual falls cut after the trough.
      let j = i;
      while (j + 1 < series.length && series[j + 1][1] <= series[j][1]) j++;
      cuts.push(series[i + 1] != null && series[i + 1][1] > series[i][1] ? i : j + 1);
      rose = false;
      i = j;
    }
  }
  const out = [];
  for (let i = 0; i < cuts.length; i++) {
    const c = series.slice(cuts[i], cuts[i + 1] || series.length);
    if (c.length >= 8) out.push(c);
  }
  return out.length ? out : [series];
}

function fitCycle(secs) {
  const vs = secs.map((s) => s[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  if (!(hi - lo > 1e-9)) return null;
  const t0 = secs[0][0];
  const span = Math.max(secs[secs.length - 1][0] - t0, 1e-9);
  // Discrete sampling of a loop almost always misses one endpoint sample:
  // a snap-to-snap cut holds [snap..pre-snap] or (post-snap..snap], i.e.
  // N-1 of N steps. Normalizing by the observed span stretches the cycle
  // by one step (verified: 119-sample cycles of a 120-step loop fit with a
  // systematic +0.01 pull). Divide by span + one median step instead, so
  // sample j lands exactly on its true phase.
  const steps = [];
  for (let i = 1; i < secs.length; i++) steps.push(secs[i][0] - secs[i - 1][0]);
  steps.sort((a, b) => a - b);
  const dt = steps.length ? steps[Math.floor(steps.length / 2)] : span / Math.max(1, secs.length - 1);
  const normT = span + (dt > 0 ? dt : 0);
  const norm = (arr) => arr.map(([t, v]) => [(t - t0) / normT, (v - lo) / (hi - lo)]);
  let b = fitBezier(norm(secs));
  if (b.err > FIT_TOL) {
    // Restart-pairing error: the first sample of a loop cycle can lag the
    // true restart by up to a frame (verified: a 23 ms offset rejects an
    // otherwise exact spring fit, hence searchShift there). The bezier
    // branch had no equivalent and converged to a wrong-but-low-err local
    // minimum across runs. Search small time shifts, keep the best.
    for (const sh of [-0.03, -0.02, -0.01, 0.01, 0.02, 0.03]) {
      const shifted = secs.map(([t, v]) => [Math.max(0, t + sh), v]);
      const c = fitBezier(norm(shifted));
      if (c.err < b.err - 1e-9) b = c;
    }
  }
  const keys = thinSecs(secs);
  if (b.err <= FIT_TOL) {
    return { easing: { type: 'cubic-bezier', p: b.p, err: b.err, declared: false, fitted: true }, keys };
  }
  // Spring identification uses the transient only: the settled tail is
  // flat at any damping, so it dilutes d (verified: full-cycle d=28 vs
  // truth 26 on clean data; trimmed d lands within 2%). Bezier keeps the
  // full cycle (shape fit, no identification problem). The shift search
  // absorbs a missed restart sample (verified 23 ms offset rejects an
  // otherwise exact fit); round-trip tests pin shift at ~0.
  const s = fitSpring(trimFlatTail(secs), { searchShift: true });
  if (s && s.err <= FIT_TOL) return { easing: { type: 'spring', ...s, declared: false, fitted: true }, keys };
  return { easing: { type: 'linear', points: thinSecs(secs), err: b.err, declared: false, fitted: false }, keys };
}

// Drop the trailing settled flat (within 0.5% of final value), keeping at
// least 16 samples and 250 ms so slow transients survive intact.
function trimFlatTail(secs) {
  if (secs.length < 20) return secs;
  const vs = secs.map((s) => s[1]);
  const lo = Math.min(...vs), hi = Math.max(...vs);
  const band = (hi - lo) * 0.005;
  const last = vs[vs.length - 1];
  let n = secs.length;
  while (n > 16 && Math.abs(vs[n - 1] - last) <= band && (secs[n - 1][0] - secs[0][0]) > 0.25) n--;
  return n < secs.length ? secs.slice(0, n) : secs;
}

export function parseMoverProp(styleStr) {
  const s = String(styleStr || '');
  // Self-timestamp (--de-t) travels with the value in the style string
  // (fixture self-timestamping; immune to cross-world pairing error).
  let mt = null;
  const tm = /--de-t:\s*(-?[\d.]+)/.exec(s);
  if (tm) mt = parseFloat(tm[1]);
  let m = /translateX\(\s*(-?\d*\.?\d+)(px)?\s*\)/.exec(s);
  if (m) return { prop: 'translateX', v: parseFloat(m[1]), mt };
  m = /(?:^|[^-])scale\(\s*(-?\d*\.?\d+)\s*\)/.exec(s);
  if (m) return { prop: 'scale', v: parseFloat(m[1]), mt };
  m = /opacity:\s*(-?\d*\.?\d+)/.exec(s);
  if (m) return { prop: 'opacity', v: parseFloat(m[1]), mt };
  return null;
}

export function parseMoverValue(styleStr) {
  const p = parseMoverProp(styleStr);
  return p ? p.v : null;
}

function thinSecs(secs) {
  if (secs.length <= 64) return secs.map(([t, v]) => [Math.round(t * 1000) / 1000, Math.round(v * 10000) / 10000]);
  const out = [];
  for (let i = 0; i < 64; i++) {
    const [t, v] = secs[Math.round(i * (secs.length - 1) / 63)];
    out.push([Math.round(t * 1000) / 1000, Math.round(v * 10000) / 10000]);
  }
  return out;
}

// Fit one track: map rendered values into segment-local (x, y) and fit.
function fitTrack({ plan, track, raw, keyframes }) {
  const offs = plan.offs;
  const segs = [];
  for (let i = 0; i < offs.length - 1; i++) segs.push({ from: offs[i], to: offs[i + 1] });
  // Full-track observed range, for constant-segment detection below.
  // Per-component max for individual props (a Y-only wobble reads X=0
  // forever through propNum's first-component lens).
  let trackSpan = 0;
  if (/^(translate|scale|rotate)$/i.test(track.prop)) {
    const comps = (raw || []).map(([, , v]) => indComps(track.prop, v)).filter(Boolean);
    const dim = Math.max(0, ...comps.map((c) => c.v.length));
    for (let i = 0; i < dim; i++) {
      const vals = comps.map((c) => (i < c.v.length ? c.v[i] : c.v[0])).filter((v) => typeof v === 'number' && isFinite(v));
      if (vals.length) trackSpan = Math.max(trackSpan, Math.max(...vals) - Math.min(...vals));
    }
  } else {
    const allV = (raw || []).map(([, , v]) => propNum(track.prop, v)).filter((v) => v != null && isFinite(v));
    trackSpan = allV.length ? Math.max(...allV) - Math.min(...allV) : 0;
  }
  const segFits = segs.map((seg) => {
    const { pts, dyn } = samplesInSeg(raw, track, plan, seg);
    const declared = segDeclared(track, plan, seg);
    if (pts.length < 4) return { seg, easing: { type: 'linear', points: [], declared: false }, n: pts.length };
    if (dyn && trackSpan > 0 && (dyn.hi - dyn.lo) < Math.max(0.02 * trackSpan, 1e-9)) {
      // Constant segment (pre-keyframe hold, settled tail): the output does
      // not move, so any easing — including declared — reproduces it
      // exactly. Verified on dusk kf:zz segs whose noise-amplified dynamic
      // range otherwise rejects.
      return { seg, easing: { ...declared, err: 0, verified: true }, n: pts.length };
    }
    const easing = fitTrackEasing(pts, declared);
    if (dyn?.rec) easing.rangeRec = dyn.rec;
    const xs = pts.map(([x]) => x);
    const coverage = [Math.round(Math.min(...xs) * 1000) / 1000, Math.round(Math.max(...xs) * 1000) / 1000];
    return { seg, easing, n: pts.length, coverage };
  });
  return { prop: track.prop, unit: track.unit, keys: track.keys, declared: track.declared || track.easing, segFits };
}

// Rendered samples whose effect time falls in the segment, mapped to
// normalized (x, y): x in-segment time, y in-segment value fraction.
// Each sample carries its own delay (stagger siblings differ). Infinite
// iterations wrap x (negative delays start mid-cycle). Value range comes
// from authored keys when they parse and span; else from the observed
// samples (single-keyframe tracks like to-only loops, or var() values
// that only resolve in computed style — verified on dusk).
// Returns { pts, dyn }: dyn is the observed value range when authored keys
// are unusable, else null.
function samplesInSeg(raw, track, plan, seg) {
  const period = plan.periodMs || (plan.end - plan.start);
  // Skip the first two samples: they can predate the restart taking effect
  // in the style engine (verified: one stale sample bends an otherwise
  // perfect linear marquee fit to err 0.057).
  const inSeg = [];
  let skipped = 0;
  for (const [ct, delay, rawV] of raw) {
    if (ct == null) continue;
    if (skipped < 2 && raw.length > 8) { skipped++; continue; }
    let xg = period > 0 ? (ct - delay) / period : 0;
    if (plan.capped && period > 0) {
      // Capped loops sample a partial window from restart: clamp the delay
      // at zero so negative delays (mid-effect starts like perch -4000)
      // map the window to [0,1] instead of starting out of range
      // (verified: zero samples otherwise). Positive delays still skip
      // their pre-effect region via the range filter below.
      xg = (ct - Math.max(0, delay)) / period;
    }
    // Wrap only true full-cycle loops. Capped loops (periodMs < duration)
    // traverse a partial window: wrapping folds later windows over the
    // first and destroys the fit (verified on mk-marquee).
    if (plan.iters === 'infinite' && !plan.capped && isFinite(xg)) xg = ((xg % 1) + 1) % 1;
    if (xg < seg.from - 1e-9 || xg > seg.to + 1e-9) continue;
    inSeg.push([xg, rawV]);
  }
  if (inSeg.length < 4) return { pts: [], dyn: null };
  const keys = track.keys || [];
  const k0 = keyAt(keys, seg.from), k1 = keyAt(keys, seg.to);
  // Colors: authored projection only (no numeric dynamic range).
  if (typeof k0 === 'string' && typeof k1 === 'string' && (parseRGB(k0) || parseRGB(k1))) {
    const pts = [];
    for (const [x, v] of inSeg) {
      const y = colorAxis(v, k0, k1);
      if (y != null && isFinite(y)) pts.push([x, Math.min(1.5, Math.max(-0.5, y))]);
    }
    return { pts, dyn: null };
  }
  let a = propNum(track.prop, k0), b = propNum(track.prop, k1);
  let dyn = null;
  if (a == null || b == null || Math.abs(b - a) < 1e-9) {
    // Authored keys unparseable (single to-only keyframe, var() values
    // that only resolve in computed style): fall back to the observed
    // samples. Component-aware for individual translate/scale/rotate:
    // multi-axis values fit on the dominant (widest-range) component
    // (verified: a Y-only "0 3px" wobble reads X=0 forever with indNum).
    // Range is the robust min/max (5th/95th percentiles —
    // outlier-resistant); direction comes from traversal order (median of
    // the first 3 vs last 3 samples in x). Endpoint-anchored ranges tilt
    // partial-window slices (verified: marquee slice fits with slope 1.067
    // instead of 1), and pure min/max inverts decreasing tracks (verified:
    // marquee 0→-50% fitted as 1-x with err 0.92).
    const isInd = /^(translate|scale|rotate)$/i.test(track.prop);
    const compOf = (v) => {
      if (!isInd) return null;
      const c = indComps(track.prop, v);
      if (!c) return null;
      return c;
    };
    const vals = inSeg.map(([, v]) => (isInd ? compOf(v) : propNum(track.prop, v)));
    const good = vals.map((v, i) => [v, inSeg[i][0]]).filter(([v]) => v != null && (isInd || isFinite(v)));
    if (good.length < 4) return { pts: [], dyn: null };
    if (!isInd) {
      const byX = [...good].sort((p, q) => p[1] - q[1]);
      const sorted = byX.map(([v]) => v).sort((p, q) => p - q);
      const pct = (q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
      let lo = pct(0.05), hi = pct(0.95);
      if (!(hi - lo > 1e-9)) {
        lo = sorted[0]; hi = sorted[sorted.length - 1];
        if (!(hi - lo > 1e-9)) return { pts: [], dyn: null };
      }
      const med = (arr) => {
        const s = [...arr].sort((p, q) => p - q);
        return s[Math.floor(s.length / 2)];
      };
      const dFirst = med(byX.slice(0, 3).map(([v]) => v));
      const dLast = med(byX.slice(-3).map(([v]) => v));
      if (dLast < dFirst && (dFirst - dLast) > 0.1 * (hi - lo)) { a = hi; b = lo; }
      else { a = lo; b = hi; }
      dyn = { lo: a, hi: b };
    } else {
      // Component path: pad to a common dim, fit on the dominant one.
      const dim = Math.max(...good.map(([c]) => c.v.length));
      const ident = /^scale$/i.test(track.prop) ? 1 : 0;
      const du = indUnit(track.prop);
      const pad = (c) => {
        const v = [...c.v], u = [...c.u];
        while (v.length < dim) { v.push(ident); u.push(du); }
        return { v, u };
      };
      const rows = good.map(([c, x]) => [pad(c), x]);
      const col = (i) => rows.map(([{ v }]) => v[i]);
      const ranges = [];
      for (let i = 0; i < dim; i++) {
        const srt = [...col(i)].sort((p, q) => p - q);
        const q = (f) => srt[Math.min(srt.length - 1, Math.max(0, Math.floor(f * (srt.length - 1))))];
        const lo = q(0.05), hi = q(0.95);
        ranges.push({ lo, hi, span: hi - lo });
      }
      let dom = 0;
      for (let i = 1; i < dim; i++) if (ranges[i].span > ranges[dom].span) dom = i;
      if (!(ranges[dom].span > 1e-9)) return { pts: [], dyn: null };
      const byX = [...rows].sort((p, q) => p[1] - q[1]);
      const med = (arr) => {
        const s = [...arr].sort((p, q) => p - q);
        return s[Math.floor(s.length / 2)];
      };
      const dFirst = med(byX.slice(0, 3).map(([{ v }]) => v[dom]));
      const dLast = med(byX.slice(-3).map(([{ v }]) => v[dom]));
      const flip = dLast < dFirst && (dFirst - dLast) > 0.1 * ranges[dom].span;
      // Per-component direction-aware ranges for posing; fit on dom.
      const ra = [], rb = [], ru = [];
      for (let i = 0; i < dim; i++) {
        const srt = [...col(i)].sort((p, q) => p - q);
        const lo = srt[Math.floor(0.05 * (srt.length - 1))], hi = srt[Math.floor(0.95 * (srt.length - 1))];
        const u = rows[0][0].u[i] || du;
        if (flip) { ra.push(hi); rb.push(lo); } else { ra.push(lo); rb.push(hi); }
        ru.push(u);
      }
      if (flip) { a = ranges[dom].hi; b = ranges[dom].lo; }
      else { a = ranges[dom].lo; b = ranges[dom].hi; }
      dyn = { lo: a, hi: b, rec: { a: ra, b: rb, u: ru, dom } };
    }
  }
  const span = seg.to - seg.from;
  const pts = [];
  const isInd = /^(translate|scale|rotate)$/i.test(track.prop);
  const domIdx = dyn?.rec?.dom ?? 0;
  for (const [x, v] of inSeg) {
    let cur;
    if (dyn?.rec) {
      const c = indComps(track.prop, v);
      if (!c) continue;
      const vv = [...c.v];
      while (vv.length < dyn.rec.a.length) vv.push(/^scale$/i.test(track.prop) ? 1 : 0);
      cur = vv[domIdx];
    } else {
      cur = propNum(track.prop, v);
    }
    if (cur == null || !isFinite(cur)) continue;
    pts.push([
      span > 0 ? Math.min(1, Math.max(0, (x - seg.from) / span)) : 0,
      Math.min(1.5, Math.max(-0.5, (cur - a) / (b - a))),
    ]);
  }
  return { pts, dyn };
}

// Numeric value of a rendered or keyframe value for range mapping:
// individual translate/scale/rotate via indNum, numbers directly,
// numeric prefixes via numVal. Colors and unparseables → null.
export function mergeFits(motion, fitted, movers, sheetsMeta) {
  const byId = new Map((fitted || []).map((f) => [f.id, f]));
  const sheetById = new Map((sheetsMeta || []).map((s) => [s.id, s]));
  for (const e of motion.animations || []) {
    const f = byId.get(e.id);
    const sh = sheetById.get(e.id);
    if (sh) e.frames = sh.frames;
    if (e.source === 'raf') {
      const m = (movers || []).find((x) => x.selector === e.targets?.[0]?.selector);
      if (m) {
        // Mover keys are time-based [seconds, value]; normalize to 0..1
        // offsets so posing (sheets) and WAAPI replay (studio) interpolate
        // the dense samples directly. The easing record keeps the spring
        // k/d identification and err.
        const periodSec = m.periodMs ? m.periodMs / 1000 : null;
        const keys = periodSec
          ? m.keys.map(([t, v]) => [Math.round((t / periodSec) * 1000) / 1000, v])
          : m.keys;
        e.tracks = [{ prop: m.prop || 'transform', unit: null, keys, easing: m.easing, declared: { type: 'sampled', declared: false } }];
        if (m.periodMs) e.trigger = { type: 'loop', period: Math.round(m.periodMs / 100) / 10 };
        e.timing = (m.easing && (m.easing.verified || m.easing.fitted)) ? 'beginframe' : 'declared-only';
      } else {
        e.timing = e.timing || 'declared-only';
      }
      continue;
    }
    if (!f) { e.timing = 'declared-only'; continue; }
    let anyFitted = false;
    for (const tf of f.trackFits || []) {
      const tr = (e.tracks || []).find((t) => t.prop === tf.prop);
      if (!tr) continue;
      // Never overwrite tr.declared: it is the phase-4 authored easing.
      // tf.declared may carry a previous run's fallback (re-runs must stay
      // idempotent — verified: second refresh poisoned declared with
      // linear fallbacks, breaking segDeclared).
      if (tf.segFits.length === 1) {
        tr.easing = tf.segFits[0].easing;
        delete tr.segments;
      } else {
        tr.segments = tf.segFits.map((s) => ({ from: s.seg.from, to: s.seg.to, easing: s.easing, n: s.n }));
        const errs = tf.segFits.map((s) => s.easing.err || 0);
        tr.easing = { ...tf.declared, err: Math.round(Math.max(...errs) * 1e6) / 1e6 };
        // Lift segment fit flags to the track: without this, multi-segment
        // tracks never count as fitted (verified: kf:zz fitted but
        // declared-only).
        if (tf.segFits.some((s) => s.easing.verified)) tr.easing.verified = true;
        if (tf.segFits.some((s) => s.easing.fitted)) tr.easing.fitted = true;
      }
      if (tr.easing && (tr.easing.verified || tr.easing.fitted)) anyFitted = true;
    }
    e.timing = anyFitted ? 'beginframe' : 'declared-only';
    if (f.capped) {
      // Fitted over a capped window of a longer loop: record the window so
      // posing (sheets) and replay (studio) use it, not the full duration.
      e.sampledMs = f.periodMs;
      if (!anyFitted) (e.notesCompat = e.notesCompat || []).push(`sampled ${(f.periodMs / 1000).toFixed(1)} s window of ${(e.duration || 0).toFixed(1)} s loop`);
    }
    if (e.stagger && !e.stagger.from) {
      e.stagger.from = 'first';
      e.stagger.verified = anyFitted ? 'first-sibling' : false;
    }
  }
  return motion;
}
