// Sampling plan for deterministic capture (split from frames.mjs,
// phase 6/F37): match phase-4 entries to frames-load WAAPI items and plan
// each effect window. No behaviour change.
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

export function planSampling(entries, waapiList, notes) {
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
