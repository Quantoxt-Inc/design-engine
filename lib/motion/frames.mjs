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
// Method: freeze virtual time right after load, then step it in slices.
// Each slice grants budget, produces one frame, and reads getComputedStyle
// for every sampled target plus the isolated recorder. Seeks are never
// needed; CDP animation ids are never needed (matching is by keyframes
// name/property + selector + bbox, per O1).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';
import { openPage } from '../browser.mjs';
import { collectStyleSheets } from '../tokens/sheets.mjs';
import { readMotionLog, clearMotionLog } from './recorder.mjs';
import { forcePseudoOnSelector } from './triggers.mjs';
import { mergeKeyframes } from './keyframes.mjs';
import { fitTrackEasing, fitSpring, fitBezier, bezierY, evalDeclared, FIT_TOL } from './fit.mjs';
import { spring } from './spring.mjs';
import { parseEasing } from './index.mjs';

const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`CDP timeout: ${what}`)), ms))]);

const send = (cdp, method, params = {}) => withTimeout(cdp.send(method, params), 15000, method);

// One deterministic step: produce a frame (screenshot optional). Virtual
// time advances as frames are produced while a budget grant is active, so
// grants are opened around the whole pass — never awaited per slice (an
// awaited grant expires instantly with zero advancement when no frame is
// being produced). Sample times come from each animation's own
// currentTime (effect-local, exact); rAF uses recorder performance.now.
async function stepFrame(cdp, { shot = false } = {}) {
  const p = { interval: 1 / 60 };
  if (shot) p.screenshot = { format: 'png' };
  return send(cdp, 'HeadlessExperimental.beginFrame', p);
}

async function openGrant(cdp, budgetMs) {
  await send(cdp, 'Emulation.setVirtualTimePolicy', {
    policy: 'pauseIfNetworkFetchesPending', budget: budgetMs, waitForNavigation: false,
  }).catch(() => {});
}

// Traverse the page top→bottom so scroll-started animations (JS reveals,
// scroll-enter keyframes) exist before inventory. Lenis-aware; steps frames
// (not wall sleeps) so observers and rAF run under virtual time.
async function triggerScrollAnims({ cdp, page }) {
  try {
    const maxY = await page.evaluate(() => Math.max(0, document.body.scrollHeight - window.innerHeight)).catch(() => 0);
    if (!(maxY > 0)) return;
    const steps = Math.min(40, Math.ceil(maxY / 400) + 1);
    for (let i = 0; i <= steps; i++) {
      const y = Math.min(maxY, Math.round((i / steps) * maxY));
      await page.evaluate((yy) => {
        try {
          if (window.lenis && typeof window.lenis.scrollTo === 'function') window.lenis.scrollTo(yy, { immediate: true });
          else window.scrollTo(0, yy);
        } catch {}
      }, y).catch(() => {});
      for (let f = 0; f < 3; f++) await stepFrame(cdp, {}).catch(() => {});
    }
    // Return to the top before restart+inventory: the traverse may have
    // scrolled trigger-once content out of virtualized containers, and
    // sampling reads selector[0] wherever it is. Triggered-once JS
    // animations and added classes persist, so nothing is lost.
    await page.evaluate(() => {
      try {
        if (window.lenis && typeof window.lenis.scrollTo === 'function') window.lenis.scrollTo(0, { immediate: true });
        else window.scrollTo(0, 0);
      } catch {}
    }).catch(() => {});
    for (let f = 0; f < 3; f++) await stepFrame(cdp, {}).catch(() => {});
  } catch {}
}

export function numVal(v) {
  const m = String(v ?? '').trim().match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
  if (!m) return null;
  return { n: parseFloat(m[1]), unit: m[2] || null };
}

export function parseRGB(s) {
  const m = String(s || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
  const h = String(s || '').trim().match(/^#([0-9a-f]{6})$/i);
  if (h) return [parseInt(h[1].slice(0, 2), 16), parseInt(h[1].slice(2, 4), 16), parseInt(h[1].slice(4, 6), 16)];
  return null;
}

// Decompose a CSS 2D matrix into §5 props (never a raw matrix).
// matrix(a, b, c, d, e, f): translate + rotate + scale + skew.
export function decomposeMatrix(str) {
  const m = String(str || '').match(/^matrix\(([^)]+)\)$/);
  if (!m) return null;
  const p = m[1].split(',').map(Number);
  if (p.length !== 6 || p.some((v) => !isFinite(v))) return null;
  const [a, b, c, d, e, f] = p;
  const out = {};
  if (Math.abs(e) > 1e-9 || Math.abs(f) > 1e-9) {
    out.translateX = { n: e, unit: 'px' };
    out.translateY = { n: f, unit: 'px' };
  }
  const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
  if (Math.abs(sx - 1) > 1e-6) out.scaleX = { n: sx, unit: null };
  if (Math.abs(sy - 1) > 1e-6) out.scaleY = { n: sy, unit: null };
  const rot = Math.atan2(b, a) * 180 / Math.PI;
  if (Math.abs(rot) > 1e-6) out.rotate = { n: rot, unit: 'deg' };
  // Skew (shear left after removing rotation+scale).
  const denom = sx * sy;
  if (denom > 1e-9) {
    const skew = Math.atan((a * c + b * d) / denom) * 180 / Math.PI;
    if (Math.abs(skew) > 1e-4) out.skewX = { n: skew, unit: 'deg' };
  }
  return out;
}

// Project a color sample onto the from→to axis: 0 at `from`, 1 at `to`.
export function colorAxis(v, from, to) {
  const c = parseRGB(v), a = parseRGB(from), b = parseRGB(to);
  if (!c || !a || !b) return null;
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const denom = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  if (denom < 1e-9) return null;
  return (ac[0] * ab[0] + ac[1] * ab[1] + ac[2] * ab[2]) / denom;
}

export function lerpColor(from, to, t) {
  const a = parseRGB(from), b = parseRGB(to);
  if (!a || !b) return to;
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function evalKeysAt(keys, x) {
  if (!keys.length) return null;
  if (x <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) {
      const [x0, v0] = keys[i - 1], [x1, v1] = keys[i];
      const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
      if (typeof v0 === 'number' && typeof v1 === 'number') return v0 + (v1 - v0) * t;
      if (parseRGB(v0) && parseRGB(v1)) return lerpColor(v0, v1, t);
      return t < 0.5 ? v0 : v1;
    }
  }
  return keys[keys.length - 1][1];
}

// Match a phase-4 entry to a frames-load WAAPI item: keyframes name (or
// transition property) + target selector + bbox proximity. Never by id.
export function matchEntry(entry, waapiList) {
  const sel = entry.targets?.[0]?.selector;
  const bb = entry.targets?.[0]?.bbox;
  const cands = (waapiList || []).filter((w) => {
    if (!w.target) return false;
    if (entry.source === 'css-animation' && w.keyframesName !== entry.keyframesName) return false;
    if (entry.source === 'transition' && w.transitionProp !== entry.name) return false;
    if (sel && w.target.selector !== sel) return false;
    return true;
  });
  if (!cands.length) return null;
  if (cands.length === 1 || !bb) return cands[0];
  const cx = bb[0] + bb[2] / 2, cy = bb[1] + bb[3] / 2;
  return [...cands].sort((a, b) => {
    const da = a.target.bbox ? Math.hypot(a.target.bbox[0] + a.target.bbox[2] / 2 - cx, a.target.bbox[1] + a.target.bbox[3] / 2 - cy) : 1e18;
    const db = b.target.bbox ? Math.hypot(b.target.bbox[0] + b.target.bbox[2] / 2 - cx, b.target.bbox[1] + b.target.bbox[3] / 2 - cy) : 1e18;
    return da - db;
  })[0];
}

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
    await triggerScrollAnims({ cdp, page });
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
    const waapiList = await readWaapi(page);
    // Sample plan: which entries, their active windows and read props.
    const plan = planSampling(entries || [], waapiList, localNotes);
    const { slices, samples, moverRaw } = await sampleTimeline({ cdp, page, state, plan, notes: localNotes });
    const fitted = fitAll({ plan, samples, moverRaw, keyframes, localNotes, emit });
    for (const nid of forcedNodes) {
      await send(cdp, 'CSS.forcePseudoState', { nodeId: nid, forcedPseudoClasses: [] }).catch(() => {});
    }
    return { fitted: fitted.tracks, movers: fitted.movers, plan, slices, moverRaw, samples, notes: localNotes, ms: Date.now() - t0, handle };
  } catch (e) {
    try { await handle.close(); } catch {}
    throw e;
  }
}

async function readWaapi(page) {
  return page.evaluate(() => {
    try {
      return (document.getAnimations() || []).map((a) => {
        let kf = null, timing = null;
        try { kf = a.effect?.getKeyframes ? a.effect.getKeyframes() : null; } catch {}
        try { timing = a.effect?.getTiming ? a.effect.getTiming() : null; } catch {}
        const t = a.effect?.target;
        if (!t || !t.getBoundingClientRect) return null;
        const r = t.getBoundingClientRect();
        const cls = (t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className) || '';
        const clsPart = String(cls).trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        return {
          ctor: a.constructor ? a.constructor.name : null,
          keyframesName: a.animationName || null,
          transitionProp: a.transitionProperty || null,
          keyframes: kf, timing,
          target: {
            selector: t.id ? '#' + t.id : ((t.tagName || '').toLowerCase() + (clsPart ? '.' + clsPart : '')),
            bbox: [r.x + window.scrollX, r.y + window.scrollY, r.width, r.height].map(Math.round),
          },
        };
      }).filter(Boolean);
    } catch { return []; }
  }).catch(() => []);
}

// Build the sampling plan: per entry its effect window [start, end] in
// virtual ms, the read props per track, and segment boundaries.
// Trackless entries (e.g. transition triggers with no keyframes) carry
// nothing to sample — skipped up front with a summary note, which also
// bounds per-frame read cost on animation-heavy pages (treg: 478 anims).
function planSampling(entries, waapiList, notes) {
  const plan = [];
  let trackless = 0, unsampled = 0;
  for (const e of entries || []) {
    if (e.source === 'raf' || e.trigger?.type === 'scroll-linked') continue;
    if (!(e.tracks || []).length) { trackless++; continue; }
    const match = matchEntry(e, waapiList);
    if (!match) { unsampled++; continue; }
    const timing = match.timing || {};
    const durMs = typeof timing.duration === 'number' ? timing.duration : (e.duration != null ? e.duration * 1000 : 0);
    const delayMs = typeof timing.delay === 'number' ? timing.delay : (e.delay || 0) * 1000;
    if (!(durMs > 0)) { unsampled++; continue; }
    const iters = timing.iterations === Infinity ? 'infinite' : (typeof timing.iterations === 'number' ? timing.iterations : 1);
    // Entries whose window starts beyond the pass horizon cannot complete:
    // the virtual grant bounds total advance, so their clocks would stall
    // the pass to CAP. Skipped up front (declared easing kept).
    if (Math.max(0, delayMs) + Math.min(durMs, 4000) > 15000) { unsampled++; continue; }
    // Sample one period (loops) / first period (repeats); cap at 4 s.
    // Capped loops (true duration > 4 s) are a partial-window traversal,
    // NOT a full cycle: never wrap their x (verified: marquee wraps x at
    // 4 s while values keep decreasing → err 1.5 soup). The window is
    // recorded as sampledMs so posing/replay use the fitted window.
    const periodMs = Math.min(durMs, 4000);
    const capped = durMs > 4000;
    // Stagger slack: reads hit the first sibling, but the window must cover
    // the last sibling's active period too.
    const slackMs = (e.stagger && e.stagger.each ? (e.stagger.count - 1) * e.stagger.each : 0) * 1000;
    const start = delayMs, end = delayMs + periodMs + slackMs;
    const offs = keyOffsets(match);
    plan.push({ entry: e, match, start, end, periodMs, capped, iters, offs });
  }
  if (trackless) notes.push(`frames: ${trackless} trackless animation(s) skipped (nothing to sample; declared easing kept)`);
  if (unsampled) notes.push(`frames: ${unsampled} tracked animation(s) unmatched or zero-duration in the frames load (declared easing kept; see motion.json)`);
  // Sample in priority order: load and loop first, then hover/focus/click,
  // then scroll-enter. With a shared pass and a hard wall budget, order
  // decides nothing by itself — but combined with the budget break below,
  // earlier groups are guaranteed coverage first if sampling ever goes
  // sequential, and the order documents intent.
  const prio = { load: 0, loop: 1, hover: 2, focus: 2, click: 3, 'scroll-enter': 4 };
  plan.sort((a, b) => (prio[a.entry.trigger?.type] ?? 5) - (prio[b.entry.trigger?.type] ?? 5));
  return plan;
}

function keyOffsets(match) {
  const kf = match.keyframes || [];
  const offs = [...new Set(kf.map((k) => typeof k.offset === 'number' ? k.offset : k.computedOffset).filter((v) => typeof v === 'number'))].sort((a, b) => a - b);
  if (offs.length >= 2) return offs;
  return [0, 1];
}

// One virtual timeline pass: open a generous grant, then step frames.
// Each frame reads every plan target's computed values plus each plan
// animation's effect-local currentTime (the exact sample x), plus the
// isolated recorder for rAF movers. Finished entries drop out of the
// read set (their window is covered); the pass ends when none remain.
async function sampleTimeline({ cdp, page, state, plan, notes }) {
  let maxEnd = 0;
  for (const p of plan) {
    if (p.end > maxEnd) maxEnd = p.end;
  }
  if (maxEnd <= 0) maxEnd = 1000;
  maxEnd = Math.min(maxEnd, 12000);
  const reads = [];
  for (const p of plan) {
    for (let ti = 0; ti < (p.entry.tracks || []).length; ti++) {
      const tr = p.entry.tracks[ti];
      reads.push({ id: p.entry.id, ti, prop: tr.prop, sel: p.entry.targets?.[0]?.selector });
    }
  }
  await openGrant(cdp, Math.max(15000, maxEnd + 5000));
  const tWall0 = Date.now();
  const samples = new Map(); // `${id}|${ti}` -> [[ct, delay, raw]]
  const cts = new Map(); // id -> [effect currentTimes]
  const minDelay = new Map(); // `${id}|${ti}` -> min observed element delay
  const moverRaw = []; // [{t, fresh}] fresh recorder entries per slice (cursor-based; the log is cumulative)
  let frames = 0, cursor = 0, maxCt = 0;
  // Virtual advance per frame is work-driven (tiny on light pages), so the
  // cap must allow maxEnd to be reached. Break on the ANIMATION clocks
  // (currentTime advances per frame); performance.now is frozen here.
  const CAP = 12000;
  const wantFor = reads.map((r) => {
    const p = plan.find((x) => x.entry.id === r.id);
    // Match candidates: keyframes name (CSS), transition property, WAAPI
    // id (entry.name doubles as the element.animate id, e.g. "64"), or the
    // WAAPI id itself. Verified: waapi entries carry keyframesName null and
    // never matched by name alone, stalling the break on null clocks.
    const w = [];
    if (p.entry.source === 'transition') w.push(p.entry.name);
    else {
      if (p.entry.keyframesName) w.push(p.entry.keyframesName);
      if (p.entry.name) w.push(p.entry.name);
    }
    return { ...r, want: w.filter(Boolean) };
  });
  // One read: computed values + each target's own effect clock. Runs as a
  // closure so the pass can read frame 0 BEFORE stepping: the restart just
  // armed everything synchronously, and the first stepped frame already
  // consumes virtual time (verified: 340 ms head gap on dusk from 3 setup
  // frames, shifting pinned fits).
  //
  // The first read ALSO restarts: inventory needed a restart to list
  // finished fill:none animations, but CDP round-trips between that
  // restart and sampling consume virtual time, shifting sample t=0.
  // Re-running the (idempotent, synchronous) restart inside the first read
  // pins sample zero exactly at effect time zero.
  const doRead = (withRestart, rsActive) => page.evaluate(({ rs, re }) => {
    if (re) {
      try {
        const els = document.querySelectorAll('*');
        const restart = [];
        for (const el of els) {
          try { const cs = getComputedStyle(el); if (cs && cs.animationName && cs.animationName !== 'none') restart.push(el); } catch {}
        }
        for (const el of restart) { try { el.style.setProperty('animation', 'none', 'important'); } catch {} }
        try { void document.body.offsetHeight; } catch {}
        for (const el of restart) { try { el.style.removeProperty('animation'); } catch {} }
      } catch {}
      try { for (const a of document.getAnimations()) { try { a.cancel(); a.play(); } catch {} } } catch {}
    }
    const out = { now: performance.now(), vals: [], cts: [], delays: [] };
    let anims = [];
    try { anims = document.getAnimations(); } catch {}
    for (const r of rs) {
      try {
        const el = document.querySelector(r.sel);
        if (!el) { out.vals.push(null); out.cts.push(null); out.delays.push(0); continue; }
        const cs = getComputedStyle(el);
        if (r.prop === 'opacity') out.vals.push(cs.opacity);
        else if (/^(transform|skewX|skewY|translateX|translateY|scaleX|scaleY)$/i.test(r.prop)) out.vals.push(cs.transform);
        else out.vals.push(cs.getPropertyValue(r.prop));
      } catch { out.vals.push(null); out.cts.push(null); out.delays.push(0); continue; }
      // The read element's OWN animation (siblings share name/selector
      // but carry different delays under stagger): effect-local clock
      // and delay from that element, never a global guess. Matches any
      // of the entry's names (keyframes name, transition property,
      // WAAPI id).
      try {
        const el = document.querySelector(r.sel);
        const own = el ? el.getAnimations({ subtree: false }) : [];
        const hit = (x) => {
          const nm = x.animationName || x.transitionProperty || x.id || '';
          return r.want.includes(nm);
        };
        const a = own.find(hit) || anims.find(hit);
        out.cts.push(a ? a.currentTime : null);
        out.delays.push(a && a.effect && a.effect.getTiming ? (a.effect.getTiming().delay || 0) : 0);
      } catch { out.cts.push(null); out.delays.push(0); }
    }
    return out;
  }, { rs: rsActive, re: !!withRestart }).catch(() => null);
  const nullStall = new Map(); // `${id}|${ti}` -> consecutive null-clock frames
  const record = (got, active) => {
    active.forEach((r, ri) => {
      const key = `${r.id}|${r.ti}`;
      if (!samples.has(key)) samples.set(key, []);
      // Dedupe by virtual millisecond: frames outnumber clock ticks and
      // repeats at the clamped end (fill) would bias the fit.
      // Track the sampled element's own delay for the break threshold.
      const arr = samples.get(key);
      const ct = got.cts[ri];
      const dl = got.delays[ri] || 0;
      if (minDelay.get(key) == null || dl < minDelay.get(key)) minDelay.set(key, dl);
      if (got.vals[ri] != null && (arr.length === 0 || Math.round(ct) !== Math.round(arr[arr.length - 1][0]))) {
        arr.push([ct, got.delays[ri] || 0, got.vals[ri]]);
      }
      if (ct == null) nullStall.set(key, (nullStall.get(key) || 0) + 1);
      else nullStall.set(key, 0);
    });
    for (const r of active) {
      if (!cts.has(r.id)) cts.set(r.id, []);
    }
  };
  // A read is done when its clock covers delay + one period, or when its
  // animation never appears (null clock past the grace window — e.g. a
  // WAAPI id that matches nothing). Done reads drop out: per-frame cost
  // shrinks as the pass converges instead of running to CAP.
  const stillActive = (got, active) => {
    const out = [];
    for (let i = 0; i < active.length; i++) {
      const r = active[i];
      const p = plan.find((x) => x.entry.id === r.id);
      const c = got.cts[i];
      const key = `${r.id}|${r.ti}`;
      const md = minDelay.get(key);
      const threshold = (md == null || md < 0 ? 0 : md) + p.periodMs;
      const stalled = (nullStall.get(key) || 0) > 64;
      if (c != null && c >= threshold) continue; // covered
      if (c == null && stalled) {
        localNotes.push(`frames: no readable clock for ${r.id} (${r.prop}); declared easing kept`);
        continue;
      }
      out.push(r);
    }
    return out;
  };
  // Frame 0 first: restart (again, idempotently) and read at the same
  // virtual instant, so sample zero is exactly effect time zero.
  let active = [...wantFor];
  let got = await doRead(true, active);
  if (!got) return { slices: 0, samples, moverRaw };
  record(got, active);
  active = stillActive(got, active);
  for (;;) {
    await stepFrame(cdp, {});
    frames++;
    got = await doRead(false, active);
    if (!got) break;
    record(got, active);
    active = stillActive(got, active);
    if (state.motionContextId && frames % 10 === 0) {
      const log = await readMotionLog(cdp, state.motionContextId).catch(() => null);
      if (log?.log) {
        moverRaw.push({ t: frames, fresh: log.log.slice(cursor) });
        cursor = log.log.length;
      }
    }
    if (active.length === 0 && frames > 32) break;
    if (frames >= CAP) break;
    // Hard wall-clock budget (90 s): stop opening new ground, mark whatever
    // is still uncovered as skipped:budget. Finished entries already
    // dropped out, so this only fires when the page is too heavy or virtual
    // time advances too slowly to cover the plan.
    if (Date.now() - tWall0 > 90000) {
      const ids = [...new Set(active.map((r) => r.id))];
      for (const id of ids) notes.push(`frames: skipped (budget): ${id}`);
      break;
    }
  }
  return { slices: frames, samples, moverRaw };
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
      if (!fallback || r.easing.err < fallback.easing.err) fallback = cand;
      if (r.easing.err <= FIT_TOL) { best = cand; break; }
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
  const last = Math.max(secs[secs.length - 1][0], 1e-9);
  const norm = secs.map(([t, v]) => [t / last, (v - lo) / (hi - lo)]);
  const b = fitBezier(norm);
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
export function propNum(prop, v) {
  if (/^(translate|scale|rotate)$/i.test(prop)) return indNum(prop, v);
  if (typeof v === 'number' && isFinite(v)) return v;
  if (/^(transform|translateX|translateY|scaleX|scaleY|skewX|skewY)$/i.test(prop) && typeof v === 'string' && /^matrix\(/.test(v)) {
    const dec = decomposeMatrix(v);
    return dec && dec[prop] ? dec[prop].n : null;
  }
  const nv = numVal(v);
  return nv ? nv.n : null;
}

// Components of an individual translate/scale/rotate value:
// { v: [...], u: [...] } or null. 'none'/empty = identity.
export function indComps(prop, v) {
  const ident = /^scale$/i.test(prop) ? 1 : 0;
  const du = indUnit(prop);
  if (typeof v === 'number' && isFinite(v)) return { v: [v], u: [du] };
  const s = String(v ?? '').trim();
  if (!s || /^none$/i.test(s)) return { v: [ident], u: [du] };
  const out = [], us = [];
  for (const p of s.split(/[\s,]+/).filter(Boolean).slice(0, 3)) {
    const m = p.match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
    if (!m) return null;
    out.push(parseFloat(m[1])); us.push(m[2] || du);
  }
  if (!out.length) return null;
  return { v: out, u: us };
}

// Rendered value → segment value axis. Kept for unit tests; the pass
// uses propNum + observed ranges via samplesInSeg.
export function valueToAxis(rawV, track, seg) {
  const keys = track.keys || [];
  const k0 = keyAt(keys, seg.from), k1 = keyAt(keys, seg.to);
  if (/^(transform|translateX|translateY|scaleX|scaleY|skewX|skewY)$/i.test(track.prop)) {
    const dec = decomposeMatrix(rawV);
    if (!dec || !dec[track.prop]) return null;
    const cur = dec[track.prop].n;
    const a = numVal(k0)?.n, b = numVal(k1)?.n;
    if (a == null || b == null || Math.abs(b - a) < 1e-9) return null;
    return (cur - a) / (b - a);
  }
  if (/^(translate|scale|rotate)$/i.test(track.prop)) {
    const cur = indNum(track.prop, rawV);
    const a = indNum(track.prop, k0), b = indNum(track.prop, k1);
    if (cur == null || a == null || b == null || Math.abs(b - a) < 1e-9) return null;
    return (cur - a) / (b - a);
  }
  if (typeof k0 === 'number' && typeof k1 === 'number') {
    const nv = numVal(rawV);
    if (!nv || Math.abs(k1 - k0) < 1e-9) return null;
    return (nv.n - k0) / (k1 - k0);
  }
  return colorAxis(rawV, k0, k1);
}

// Numeric value of an individual translate/scale/rotate property or
// keyframe endpoint: first component; 'none'/empty = identity
// (translate/rotate 0, scale 1). Units assumed px/deg (keyframes text
// rarely uses anything else; disclosed).
export function indNum(prop, v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  const s = String(v ?? '').trim();
  if (!s || /^none$/i.test(s)) return /^scale$/i.test(prop) ? 1 : 0;
  const m = s.match(/^(-?\d*\.?\d+)/);
  return m ? parseFloat(m[1]) : null;
}

export function indUnit(prop) {
  if (/^rotate$/i.test(prop)) return 'deg';
  if (/^scale$/i.test(prop)) return '';
  return 'px'; // translate, stroke-dashoffset
}

function keyAt(keys, at) {
  if (!keys.length) return null;
  let best = keys[0][1];
  for (const [a, v] of keys) if (a <= at + 1e-9) best = v;
  return best;
}

function segDeclared(track, plan, seg) {
  const ke = {};
  for (const [at, e] of track.keyEasings || []) ke[at] = e;
  if (ke[seg.from] != null) {
    try { return { ...parseEasing(ke[seg.from]), declared: true }; } catch {}
  }
  // Authored declaration first: track.easing may hold a previous run's
  // fallback (re-runs must stay idempotent).
  return track.declared || track.easing;
}

// ---- frame sheets + refs ----

// Evaluate a fitted/declared easing at normalized x.
export function evalFitted(easing, x) {
  if (!easing) return x;
  if (easing.type === 'cubic-bezier' && Array.isArray(easing.p)) return bezierY(x, easing.p);
  if (easing.type === 'steps') return evalDeclared(easing, x);
  return x;
}

// Pose one entry's tracks at effect time tSec (seconds, 0..dur).
function poseValues(tracks, tSec, durSec) {
  const styles = {};
  const tr = {};
  for (const t of tracks || []) {
    const x = durSec > 0 ? Math.min(1, Math.max(0, tSec / durSec)) : 0;
    const segs = t.segments || [{ from: 0, to: 1, easing: t.easing }];
    const seg = segs.find((s) => x >= s.from - 1e-9 && x <= s.to + 1e-9) || segs[0];
    if (!seg) continue;
    const span = seg.to - seg.from;
    const xl = span > 0 ? (x - seg.from) / span : 0;
    const y = evalFitted(seg.easing, xl);
    const pos = seg.from + y * span;
    if (/^(translate|scale|rotate)$/i.test(t.prop)) {
      // Individual property: interpolate per-component ranges with the
      // eased progress. Prefers the fitted observed range (handles var()
      // and single to-only keyframes); falls back to parsed authored keys.
      let rec = seg.easing?.rangeRec || null;
      if (!rec) {
        const kc = (t.keys || []).map(([at, kv]) => [at, indComps(t.prop, kv)]);
        if (kc.some(([, c]) => !c)) continue;
        const dim = Math.max(...kc.map(([, c]) => c.v.length));
        const ident = /^scale$/i.test(t.prop) ? 1 : 0;
        const du = indUnit(t.prop);
        const pad = (c) => {
          const v = [...c.v], u = [...c.u];
          while (v.length < dim) { v.push(ident); u.push(du); }
          return { v, u };
        };
        const P = kc.map(([at, c]) => [at, pad(c)]);
        const compKeys = (i) => P.map(([at, c]) => [at, c.v[i]]);
        const a = [], b = [], u = [];
        for (let i = 0; i < dim; i++) {
          const va = evalKeysAt(compKeys(i), seg.from);
          const vb = evalKeysAt(compKeys(i), seg.to);
          if (va == null || vb == null) break;
          a.push(va); b.push(vb); u.push(P[0][1].u[i] || du);
        }
        if (a.length !== dim) continue;
        rec = { a, b, u, dom: 0 };
      }
      const vals = rec.a.map((av, i) => av + (rec.b[i] - av) * y);
      const rnd = (v) => Math.round(v * 10000) / 10000;
      styles[t.prop] = vals.map((vv, i) => `${rnd(vv)}${rec.u[i] || ''}`).join(' ');
      continue;
    }
    const v = evalKeysAt(t.keys, pos);
    if (v == null) continue;
    if (/^translateX|translateY|scaleX|scaleY|rotate|skew/.test(t.prop)) tr[t.prop] = [v, t.unit];
    else if (t.prop === 'opacity') styles.opacity = String(v);
    else if (t.prop === 'stroke-dashoffset') styles[t.prop] = typeof v === 'number' ? `${v}px` : v;
    else styles[t.prop] = typeof v === 'number' ? String(v) : v;
  }
  const parts = [];
  const px = (p, u) => (p ? `${p[0]}${p[1] || u || ''}` : null);
  if (tr.translateX || tr.translateY) parts.push(`translate(${px(tr.translateX, 'px') || '0px'}, ${px(tr.translateY, 'px') || '0px'})`);
  if (tr.scaleX || tr.scaleY) parts.push(`scale(${px(tr.scaleX) || '1'}, ${px(tr.scaleY) || px(tr.scaleX) || '1'})`);
  if (tr.rotate) parts.push(`rotate(${px(tr.rotate, 'deg')})`);
  if (tr.skewX) parts.push(`skewX(${px(tr.skewX, 'deg')})`);
  if (tr.skewY) parts.push(`skewY(${px(tr.skewY, 'deg')})`);
  if (parts.length) styles.transform = parts.join(' ');
  return styles;
}

// Frame sheets: pose each entry from its tracks (fitted or declared),
// screenshot through the beginFrame param, crop the element region, tile
// with ffmpeg. Skips scroll-linked (maps carry timing, no duration).
// Returns [{id, frames, spacing, dims}] and writes refs/<id>.frames.png +
// refs.md under outDir.
export async function captureSheets({ cdp, page, entries, outDir }) {
  const refsDir = path.join(outDir, 'refs');
  fs.mkdirSync(refsDir, { recursive: true });
  const meta = [];
  const vh = await page.evaluate(() => window.innerHeight).catch(() => 900);
  const vw = await page.evaluate(() => window.innerWidth).catch(() => 1440);
  // Neuter rAF for the sheet run: a live rAF loop (fixture spring, site
  // tickers) rewrites inline styles between pose and screenshot, making
  // sheets nondeterministic (verified: springbox sheet flakes when the
  // loop's write lands between pose and shot). Restored afterwards; the
  // handle closes right after sheets anyway.
  await page.evaluate(() => {
    try {
      if (!window.__deRafOrig) window.__deRafOrig = window.requestAnimationFrame;
      window.requestAnimationFrame = () => 0;
    } catch {}
  }).catch(() => {});
  try {
  for (const e of entries || []) {
    if (e.trigger?.type === 'scroll-linked' || !(e.tracks || []).length) continue;
    // Capped loops were fitted over a window: pose the fitted window.
    const durSec = e.sampledMs ? e.sampledMs / 1000 : (e.duration || e.period || periodOf(e));
    if (!(durSec > 0)) continue;
    const sel = e.targets?.[0]?.selector;
    if (!sel) continue;
    const K = Math.min(24, Math.max(6, Math.round(durSec * 2)));
    try {
      // Save author inline styles; posing overwrites, restore after.
      const saved = await page.evaluate((s) => {
        try { const el = document.querySelector(s); return el ? el.style.cssText : ''; }
        catch { return ''; }
      }, sel);
      const poseOne = (styles) => page.evaluate(({ s, st }) => {
        try {
          const el = document.querySelector(s);
          if (!el) return false;
          // Clear transform-family inline leftovers first: a stale inline
          // `transform` multiplies the posed `scale`/etc (verified on the
          // fixture springbox). Author colors etc. are preserved.
          for (const p of ['transform', 'scale', 'translate', 'rotate']) {
            try { el.style.removeProperty(p); } catch {}
          }
          for (const [prop, v] of Object.entries(st)) el.style.setProperty(prop, v);
          return true;
        } catch { return false; }
      }, { s: sel, st: styles }).catch(() => false);
      await page.evaluate((s) => {
        try {
          const el = document.querySelector(s);
          if (!el) return false;
          const r = el.getBoundingClientRect();
          window.scrollTo(0, Math.max(0, window.scrollY + r.y - window.innerHeight / 2 + r.height / 2));
          return true;
        } catch { return false; }
      }, sel);
      // Pose mid-animation BEFORE measuring the box: entries that start
      // from scale(0) (verified: springbox flakes when the pass ends at
      // scale≈0) would otherwise measure a 0×0 box and be skipped.
      await poseOne(poseValues(e.tracks, durSec / 2, durSec));
      await stepFrame(cdp, {});
      const box = await page.evaluate((s) => {
        try {
          const el = document.querySelector(s);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        } catch { return null; }
      }, sel);
      if (!box || box[2] < 2 || box[3] < 2) {
        await page.evaluate(({ s, css }) => {
          try { const el = document.querySelector(s); if (el) el.style.cssText = css; } catch {}
        }, { s: sel, css: saved });
        continue;
      }
      const region = [
        Math.max(0, Math.floor(box[0] - 8)), Math.max(0, Math.floor(box[1] - 8)),
        Math.min(vw, Math.ceil(box[2] + 16)), Math.min(vh, Math.ceil(box[3] + 16)),
      ];
      const crops = [];
      for (let k = 0; k < K; k++) {
        const t = (K === 1 ? 0 : k / (K - 1)) * durSec;
        await poseOne(poseValues(e.tracks, t, durSec));
        const shot = await stepFrame(cdp, { shot: true });
        const buf = Buffer.from(shot.screenshotData || '', 'base64');
        if (!buf.length) break;
        crops.push(cropPng(buf, region));
      }
      await page.evaluate(({ s, css }) => {
        try {
          const el = document.querySelector(s);
          if (el) el.style.cssText = css;
        } catch {}
      }, { s: sel, css: saved });
      if (crops.length < 2) continue;
      const { file, dims } = tileCrops(crops, refsDir, e.id);
      meta.push({ id: e.id, frames: path.relative(outDir, file), spacing: durSec / Math.max(1, crops.length - 1), dims, count: crops.length });
    } catch (err) {
      if (process.env.DE_DEBUG_FIT) console.log('SHEET SKIP', e.id, String(err?.message || err).slice(0, 120));
      continue;
    }
  }
  } finally {
    await page.evaluate(() => {
      try { if (window.__deRafOrig) window.requestAnimationFrame = window.__deRafOrig; } catch {}
    }).catch(() => {});
  }
  writeRefsMd(outDir, meta);
  return meta;
}

function periodOf(e) {
  if (e.trigger?.type === 'loop' && e.trigger.period) return e.trigger.period;
  return e.duration || 1;
}

function cropPng(buf, [x, y, w, h]) {
  const img = PNG.sync.read(buf);
  const cw = Math.min(w, img.width - x), ch = Math.min(h, img.height - y);
  const out = new PNG({ width: cw, height: ch });
  for (let yy = 0; yy < ch; yy++) {
    for (let xx = 0; xx < cw; xx++) {
      const si = ((y + yy) * img.width + (x + xx)) * 4;
      const di = (yy * cw + xx) * 4;
      out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1];
      out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = img.data[si + 3];
    }
  }
  return PNG.sync.write(out);
}

function tileCrops(crops, refsDir, id) {
  const dir = fs.mkdtempSync(path.join(refsDir, '.tile-'));
  const files = crops.map((buf, i) => {
    const f = path.join(dir, `c${i}.png`);
    fs.writeFileSync(f, buf);
    return f;
  });
  const dims = files.map((f) => {
    const img = PNG.sync.read(fs.readFileSync(f));
    return [img.width, img.height];
  });
  const H = Math.max(...dims.map(([w, h]) => Math.round(h * 360 / Math.max(1, w))));
  const K = files.length;
  const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
  const filter = files.map((_, i) => `[${i}:v]scale=360:-2,pad=360:${H}:0:(oh-ih)/2:white[c${i}]`).join(';')
    + ';' + files.map((_, i) => `[c${i}]`).join('') + `concat=n=${K}:v=1:a=0[vcat];[vcat]tile=${cols}x${rows}:padding=4:color=white`;
  const outFile = path.join(refsDir, `${id}.frames.png`);
  execFileSync('/usr/bin/ffmpeg', [
    '-y', ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', filter, '-frames:v', '1', outFile,
  ], { timeout: 120000, stdio: 'pipe' });
  for (const f of files) fs.unlinkSync(f);
  fs.rmdirSync(dir);
  return { file: outFile, dims: [cols * (360 + 4), rows * (H + 4)] };
}

function writeRefsMd(outDir, meta) {
  const lines = ['# Frame sheets', '', 'Posed from fitted tracks; spacing is seconds between frames.', ''];
  for (const m of meta) {
    lines.push(`- ${m.id}: ${m.frames} · ${m.count} frames · spacing ${m.spacing.toFixed(3)} s · sheet ${m.dims[0]}x${m.dims[1]}`);
  }
  fs.writeFileSync(path.join(outDir, 'refs.md'), lines.join('\n') + '\n');
}

// Merge fitted easings + sheets into the phase-4 motion inventory.
// Per track: declared keeps the authored easing; easing becomes the fitted
// one (single segment) with err; multi-segment tracks also get segments[].
// Entries without fresh samples keep declared easing, timing
// 'declared-only'; sampled ones get 'beginframe'. Stagger gains
// from:'first' (offsets were measured from the first sibling).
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
