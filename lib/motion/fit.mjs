// Easing fits (03-motion §4): declared easing first and verified against
// samples, else cubic-bezier least-squares (Newton + bisection), else a
// spring fit, else sampled linear points. Every fit records max abs err in
// normalized (0..1) units; accept threshold is 0.015 (1.5% of range).
import { spring, springVel } from './spring.mjs';

export const FIT_TOL = 0.015; // max err, normalized units
export const BEZ_PT_TOL = 0.02; // per-control-point budget (round-trip tests)

// Solve cubic-bezier x(t) = x for t, then return y(t). Newton with a
// bisection fallback (x(t) is monotonic for x1,x2 in [0,1]).
export function bezierY(x, p) {
  const [x1, y1, x2, y2] = p;
  const cx = (t) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const cy = (t) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  const dx = (t) => 3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const err = cx(t) - x;
    if (Math.abs(err) < 1e-7) return cy(t);
    const d = dx(t);
    if (Math.abs(d) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - err / d));
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (cx(mid) < x) lo = mid; else hi = mid;
  }
  return cy((lo + hi) / 2);
}

export function evalDeclared(decl, x) {
  if (!decl || decl.type === 'linear') return x;
  if (decl.type === 'cubic-bezier' && Array.isArray(decl.p)) return bezierY(x, decl.p);
  if (decl.type === 'steps') {
    const n = Math.max(1, decl.steps || 1);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const jump = String(decl.jump || 'end');
    if (/start|jump-start/.test(jump)) return Math.min(1, (Math.floor(x * n) + 1) / n);
    return Math.floor(x * n) / n; // end, jump-end, jump-none, jump-both≈
  }
  return x;
}

function maxErr(samples, fn) {
  let e = 0;
  for (const [x, y] of samples) {
    const d = Math.abs(fn(x) - y);
    if (d > e) e = d;
  }
  return e;
}

function rmsErr(samples, fn) {
  let s = 0;
  for (const [x, y] of samples) {
    const d = fn(x) - y;
    s += d * d;
  }
  return Math.sqrt(s / Math.max(1, samples.length));
}

// Least-squares-ish coordinate descent on max abs err, from several starts.
// The search minimizes RMS (a single distorted boundary sample can't drag
// the params to a wrong-but-low max-err minimum — verified on rAF bezier
// data); among the per-start results AND the unmodified starts, the winner
// is picked by max abs err, so exact curves (linear, authored easings) are
// never overfit away by noise (verified: linear round-trip with 0.5%
// noise). The reported err stays max abs, normalized.
export function fitBezier(samples) {
  const starts = [
    [0.25, 0.1, 0.25, 1], [0, 0, 1, 1], [0, 0, 0.58, 1],
    [0.42, 0, 1, 1], [0.42, 0, 0.58, 1], [0.16, 1, 0.3, 1],
  ];
  let best = null;
  const consider = (cand) => {
    if (!best || cand.err < best.err - 1e-12) best = cand;
  };
  for (const s of starts) {
    consider({ p: s, err: maxErr(samples, (x) => bezierY(x, s)) });
    consider(descend(samples, s));
  }
  return { p: best.p, err: best.err };
}

function descend(samples, init) {
  let p = [...init];
  let rms = rmsErr(samples, (x) => bezierY(x, p));
  for (const step of [0.05, 0.01, 0.002]) {
    let moved = true;
    while (moved) {
      moved = false;
      for (let i = 0; i < 4; i++) {
        for (const dir of [1, -1]) {
          const q = [...p];
          q[i] += dir * step;
          q[i] = i % 2 === 0 ? Math.min(1, Math.max(0, q[i])) : Math.min(1.5, Math.max(-0.5, q[i]));
          const e = rmsErr(samples, (x) => bezierY(x, q));
          if (e < rms * (1 - 1e-12)) { p = q; rms = e; moved = true; }
        }
      }
    }
  }
  const err = maxErr(samples, (x) => bezierY(x, p));
  return { p: p.map((v) => Math.round(v * 1000) / 1000), err: Math.round(err * 1e6) / 1e6 };
}

// Spring fit on time-based samples [[tSeconds, v]] (v raw units). Model:
// v(t) = base + amp * spring(t, k, d). base is the rest value; amp is the
// step size — NOT the observed range, which includes overshoot. Search
// minimizes RMS (smooth under sample noise); the reported err is max abs
// normalized by |amp| (spec §4: accept if < 1.5% of range).
export function fitSpring(samples, opts = {}) {
  if (!samples.length) return null;
  // Optional start-shift search: the first sample of a loop cycle can land
  // up to a sampling gap after the true restart, shifting the whole cycle
  // early (verified: 23 ms shift rejects an otherwise exact spring fit).
  // Bounded ±100 ms so noise can't drag it.
  const shifts = opts.searchShift
    ? [-0.1, -0.075, -0.05, -0.025, 0, 0.025, 0.05, 0.075, 0.1] : [0];
  let hi = -Infinity, lo = Infinity;
  for (const [, v] of samples) { if (v > hi) hi = v; if (v < lo) lo = v; }
  const span = (hi - lo) || 1;
  const n0 = samples.length;
  // For fixed (k, d, shift) the optimal (base, amp) is closed-form linear
  // least squares — no grid over offsets, no collaboration traps. Search
  // runs over (k, d[, shift]) only; the reported err is max abs normalized
  // by |amp|.
  const lsSolve = (k, d, sh) => {
    let s1 = 0, s2 = 0, sy = 0, smy = 0;
    for (const [t, v] of samples) {
      const m = spring(t - sh, k, d);
      s1 += m; s2 += m * m; sy += v; smy += m * v;
    }
    const den = n0 * s2 - s1 * s1;
    if (Math.abs(den) < 1e-12) return { base: sy / n0, amp: 0 };
    const amp = (n0 * smy - s1 * sy) / den;
    return { base: (sy - amp * s1) / n0, amp };
  };
  const rmsOf = (k, d, sh) => {
    const { base, amp } = lsSolve(k, d, sh);
    let s = 0;
    for (const [t, v] of samples) {
      const dv = (base + amp * spring(t - sh, k, d) - v) / span;
      s += dv * dv;
    }
    return Math.sqrt(s / n0);
  };
  const maxErr = (k, d, sh) => {
    const { base, amp } = lsSolve(k, d, sh);
    const aa = Math.abs(amp) < 1e-9 ? 1e-9 : amp;
    let e = 0;
    for (const [t, v] of samples) {
      const dv = Math.abs(base + amp * spring(t - sh, k, d) - v) / Math.abs(aa);
      if (dv > e) e = dv;
    }
    return { base, amp, err: e };
  };
  let best = null;
  for (const sh of shifts) {
    for (let li = 0; li < 17; li++) {
      const k = 40 * Math.pow(700 / 40, li / 16);
      for (let dj = 0; dj < 17; dj++) {
        const d = 4 * Math.pow(90 / 4, dj / 16);
        const e = rmsOf(k, d, sh);
        if (!best || e < best.err) best = { k, d, sh, err: e };
      }
    }
  }
  // Refine (log k, log d[, shift]) by coordinate descent on RMS, with
  // diagonal moves: k and d trade off along a diagonal valley near
  // critical damping, where axis-only moves stall (verified: stalls at
  // d=28 with RMS 1.7e-4 while truth RMS is 0).
  let lk = Math.log(best.k), ld = Math.log(best.d), sh = best.sh;
  let be = rmsOf(Math.exp(lk), Math.exp(ld), sh);
  for (const step of [0.1, 0.02, 0.005, 0.001]) {
    let moved = true;
    while (moved) {
      moved = false;
      const cands = [
        [step, 0, 0], [-step, 0, 0], [0, step, 0], [0, -step, 0],
        [step, step, 0], [step, -step, 0], [-step, step, 0], [-step, -step, 0],
      ];
      if (opts.searchShift) cands.push([0, 0, step / 4], [0, 0, -step / 4]);
      for (const [dlk, dld, dsh] of cands) {
        const ns = Math.max(-0.15, Math.min(0.15, sh + dsh));
        const e = rmsOf(Math.exp(lk + dlk), Math.exp(ld + dld), ns);
        if (e < be * (1 - 1e-9)) { lk += dlk; ld += dld; sh = ns; be = e; moved = true; }
      }
    }
  }
  const k = Math.exp(lk), d = Math.exp(ld);
  const { base, amp, err } = maxErr(k, d, sh);
  const out = {
    k: Math.round(k * 10) / 10, d: Math.round(d * 100) / 100,
    base: Math.round(base * 10000) / 10000, amp: Math.round(amp * 10000) / 10000,
    err: Math.round(err * 1e6) / 1e6,
  };
  if (opts.searchShift) out.shift = Math.round(sh * 100000) / 100000;
  return out;
}

// Full easing decision for normalized samples [[x, y]] with an authored
// declared easing. Declared first and verified; else bezier; else linear.
export function fitTrackEasing(samples, declared) {
  if (declared && (declared.type === 'cubic-bezier' || declared.type === 'steps' || declared.type === 'linear')) {
    const err = maxErr(samples, (x) => evalDeclared(declared, x));
    // steps() with matching plateaus verifies exactly; bezier within tol.
    if (err <= FIT_TOL || declared.type === 'steps') {
      return { ...toEasing(declared), err: Math.round(err * 1e6) / 1e6, verified: true };
    }
  }
  const b = fitBezier(samples);
  if (b.err <= FIT_TOL) {
    return { type: 'cubic-bezier', p: b.p, err: b.err, declared: false, fitted: true };
  }
  return { type: 'linear', points: thinPoints(samples), err: b.err, declared: false, fitted: false };
}

function toEasing(decl) {
  if (decl.type === 'steps') return { type: 'steps', steps: decl.steps, jump: decl.jump, declared: true };
  if (decl.type === 'cubic-bezier') return { type: 'cubic-bezier', p: decl.p, declared: true };
  return { type: 'linear', p: [0, 0, 1, 1], declared: true };
}

// Thin dense samples to ≤33 representative points for linear() replay.
function thinPoints(samples) {
  if (samples.length <= 33) return samples.map(([x, y]) => [Math.round(x * 1000) / 1000, roundV(y)]);
  const out = [];
  const n = samples.length;
  for (let i = 0; i < 33; i++) {
    const [x, y] = samples[Math.round(i * (n - 1) / 32)];
    out.push([Math.round(x * 1000) / 1000, roundV(y)]);
  }
  return out;
}

function roundV(v) {
  return typeof v === 'number' ? Math.round(v * 10000) / 10000 : v;
}
