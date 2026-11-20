// Virtual-time sampling pass for deterministic capture (split from
// frames.mjs, phase 6/F37): beginFrame stepping, scroll traverse,
// per-frame computed-style reads plus the isolated recorder. No behaviour
// change.
import { readMotionLog } from './recorder.mjs';
import { perfLog } from '../browser.mjs';

export const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`CDP timeout: ${what}`)), ms))]);

export const send = (cdp, method, params = {}) => withTimeout(cdp.send(method, params), 15000, method);

// One deterministic step: produce a frame (screenshot optional). Virtual
// time advances as frames are produced while a budget grant is active, so
// grants are opened around the whole pass — never awaited per slice (an
// awaited grant expires instantly with zero advancement when no frame is
// being produced). Sample times come from each animation's own
// currentTime (effect-local, exact); rAF uses recorder performance.now.
export async function stepFrame(cdp, { shot = false } = {}) {
  const p = { interval: 1 / 60 };
  if (shot) p.screenshot = { format: 'png' };
  return send(cdp, 'HeadlessExperimental.beginFrame', p);
}

export async function openGrant(cdp, budgetMs) {
  await send(cdp, 'Emulation.setVirtualTimePolicy', {
    policy: 'pauseIfNetworkFetchesPending', budget: budgetMs, waitForNavigation: false,
  }).catch(() => {});
}

// Traverse the page top→bottom so scroll-started animations (JS reveals,
// scroll-enter keyframes) exist before inventory. Lenis-aware; steps frames
// (not wall sleeps) so observers and rAF run under virtual time.
export async function triggerScrollAnims({ cdp, page }) {
  try {
    const maxY = await page.evaluate(() => Math.max(0, document.body.scrollHeight - window.innerHeight)).catch(() => 0);
    if (!(maxY > 0)) return;
    // F60b: coarse steps with one frame each. Every element is still visible
    // in at least one viewport (step 800 < viewport 900), so IO thresholds
    // all fire; a shell frame is ~0.5 s wall, plenty of dwell for latching
    // reveals. Was 400 px steps x 3 frames.
    const steps = Math.min(40, Math.ceil(maxY / 800) + 1);
    for (let i = 0; i <= steps; i++) {
      const y = Math.min(maxY, Math.round((i / steps) * maxY));
      await page.evaluate((yy) => {
        try {
          if (window.lenis && typeof window.lenis.scrollTo === 'function') window.lenis.scrollTo(yy, { immediate: true });
          else window.scrollTo(0, yy);
        } catch {}
      }, y).catch(() => {});
      await stepFrame(cdp, {}).catch(() => {});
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

export async function readWaapi(page) {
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
export async function sampleTimeline({ cdp, page, state, plan, notes, minFrames = 32 }) {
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
  // F60b: adaptive sampling on animation-heavy pages. Every frame reads
  // every active target's computed style plus one beginFrame step, so a
  // 300-read plan costs ~300 style reads per 16 ms of virtual time. Past a
  // plan size of 20 the pass strides (several virtual frames per read: the
  // fitters least-square over dozens of points, so 30 fps samples fit the
  // same easings) and completes reads at 85% window coverage with >= 12
  // samples (the tail of a long window adds points, not shape). Small plans
  // (every fixture) keep stride 1 and full coverage — behavior unchanged.
  const bigPlan = plan.length > 20;
  const stride = plan.length > 100 ? 3 : plan.length > 40 ? 2 : 1;
  const coverFrac = bigPlan ? 0.85 : 1.0;
  const coverMin = bigPlan ? 12 : 0;
  if (bigPlan) notes.push(`frames: adaptive sampling for ${plan.length} plan entries (stride ${stride}, ${(coverFrac * 100).toFixed(0)}% window, >= ${coverMin} samples)`);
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
  //
  // F60b: reads sharing a selector resolve it and its computed style once
  // (unique-selector grouping). Same values, fewer DOM calls: on
  // animation-heavy pages most reads share a handful of selectors.
  const doRead = (withRestart, rsActive) => page.evaluate(({ rs, re, uq }) => {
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
    // F60b: one querySelector + one getComputedStyle per unique selector.
    const E = uq.map((s) => { try { return document.querySelector(s); } catch { return null; } });
    const CS = E.map((el) => {
      try { return el ? getComputedStyle(el) : null; } catch { return null; }
    });
    for (let ri = 0; ri < rs.length; ri++) {
      const r = rs[ri];
      const el = E[r.ui];
      const cs = CS[r.ui];
      if (!el || !cs) { out.vals.push(null); out.cts.push(null); out.delays.push(0); continue; }
      try {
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
        const own = el.getAnimations({ subtree: false });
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
  }, (() => {
    const uq = [...new Set(rsActive.map((r) => r.sel))];
    return { rs: rsActive.map((r) => ({ ...r, ui: uq.indexOf(r.sel) })), re: !!withRestart, uq };
  })()).catch(() => null);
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
  // F60b (big plans only): coverage completes at coverFrac of the period
  // once coverMin samples span the window — the fitted shape is set by
  // then, and the pass ends when the longest read finishes.
  const stillActive = (got, active) => {
    const out = [];
    for (let i = 0; i < active.length; i++) {
      const r = active[i];
      const p = plan.find((x) => x.entry.id === r.id);
      const c = got.cts[i];
      const key = `${r.id}|${r.ti}`;
      const md = minDelay.get(key);
      const threshold = (md == null || md < 0 ? 0 : md) + p.periodMs * coverFrac;
      const stalled = (nullStall.get(key) || 0) > 64;
      const arr = samples.get(key) || [];
      if (c != null && c >= threshold && arr.length >= coverMin) continue; // covered
      if (c == null && stalled) {
        notes.push(`frames: no readable clock for ${r.id} (${r.prop}); declared easing kept`);
        continue;
      }
      out.push(r);
    }
    return out;
  };
  // Frame 0 first: restart (again, idempotently) and read at the same
  // virtual instant, so sample zero is exactly effect time zero.
  let active = [...wantFor];
  perfLog(`frames sampleTimeline: ${reads.length} read(s) across ${plan.length} plan entries, moverFloor ${minFrames}`);
  let got = await doRead(true, active);
  if (!got) return { slices: 0, samples, moverRaw };
  record(got, active);
  active = stillActive(got, active);
  for (;;) {
    for (let s = 0; s < stride; s++) await stepFrame(cdp, {});
    frames += stride;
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
    if (active.length === 0 && frames > minFrames) break;
    if (frames >= CAP) break;
    // Hard wall-clock budget (85 s): stop opening new ground, mark whatever
    // is still uncovered as skipped:budget. Finished entries already
    // dropped out, so this only fires when the page is too heavy or virtual
    // time advances too slowly to cover the plan. (Was 90 s; the last
    // seconds complete few reads on animation-heavy pages — the long-window
    // tail is already declared-fallback either way.)
    if (Date.now() - tWall0 > 85000) {
      const ids = [...new Set(active.map((r) => r.id))];
      for (const id of ids) notes.push(`frames: skipped (budget): ${id}`);
      perfLog(`frames sampleTimeline: wall budget hit at ${frames} slices, ${active.length} read(s) left`);
      break;
    }
  }
  perfLog(`frames sampleTimeline done: ${frames} slices, ${samples.size} series`);
  return { slices: frames, samples, moverRaw };
}
