// Style recorder (03-motion §1, phase-4 pitfall 4): runs in an ISOLATED
// world (Page.addScriptToEvaluateOnNewDocument with worldName), so it can
// neither break nor be seen by the site. A MutationObserver watches style
// and class attributes across worlds; frames are stamped with this world's
// OWN rAF — the page's rAF is never wrapped. Bounded ring buffer + hard
// cap; when the cap trips the recorder stops and says so.
export const MOTION_WORLD = 'de-motion';
export const RECORDER_CAP = 5000;
export const TICK_CAP = 2000;

export const RECORDER_SRC = `(() => {
  if (window.__deMotionRecorder) return;
  window.__deMotionRecorder = true;
  const N = (window.__deMotion = window.__deMotion || { log: [], ticks: [], full: false, seq: 0, lastTick: -1 });
  N.ids = N.ids || new WeakMap();
  const elId = (el) => {
    let i = N.ids.get(el);
    if (i == null) {
      i = N.seq++;
      try { N.ids.set(el, i); } catch {}
    }
    return i;
  };
  const describe = (el) => {
    let id = '', cls = '', sib = 0;
    try {
      id = el.getAttribute && el.getAttribute('id') || '';
      cls = ((el.getAttribute && el.getAttribute('class')) || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.');
      let p = el.previousElementSibling, tag = el.tagName;
      while (p) { if (p.tagName === tag) sib++; p = p.previousElementSibling; }
    } catch {}
    return { tag: (el.tagName || '').toLowerCase(), id: String(id).slice(0, 60), cls: String(cls).slice(0, 120), sib };
  };
  const push = (e) => {
    if (N.full || N.log.length >= ${RECORDER_CAP}) { N.full = true; return; }
    try { e.sy = Math.round(window.scrollY || 0); } catch {}
    N.log.push(e);
  };
  try {
    const obs = new MutationObserver((muts) => {
      // Stamp the last rAF tick, never performance.now(): observer callbacks
      // batch (starved main thread → hundreds of mutations share one stamp),
      // while the rAF tick marks the frame that produced them. Entries
      // observed before the first tick get t=-1 (caller skips them).
      // rAF time and performance.now share the time-origin epoch, so spans
      // and wall mapping keep working in live loads; under virtual time the
      // tick is what advances deterministically. Mixing in performance.now()
      // would mix epochs (verified: shell rAF timestamps use a different
      // base), breaking spans.
      const t = N.lastTick >= 0 ? N.lastTick : -1;
      for (const m of muts) {
        const el = m.target;
        if (el && el.id === 'de-motion-log') continue;
        if (m.attributeName !== 'style' && m.attributeName !== 'class') continue;
        const d = describe(el);
        let v = '', old = '';
        if (m.attributeName === 'style') {
          try { v = (el.getAttribute('style') || '').slice(0, 200); } catch {}
        } else {
          try { v = (el.getAttribute('class') || '').slice(0, 200); } catch {}
          try { old = String(m.oldValue || '').slice(0, 200); } catch {}
        }
        push({ t: Math.round(t), k: m.attributeName === 'style' ? 's' : 'c', el: elId(el), ...d, v, o: old });
      }
    });
    const start = () => {
      try { obs.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['style', 'class'], attributeOldValue: true }); N.obs = obs; }
      catch { try { obs.observe(document, { attributes: true, subtree: true, attributeFilter: ['style', 'class'], attributeOldValue: true }); N.obs = obs; } catch {} }
    };
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start, { once: true });
  } catch {}
  try {
    const tick = (t) => {
      try {
        N.lastTick = t;
        if (N.ticks.length < ${TICK_CAP}) N.ticks.push(Math.round(t));
        requestAnimationFrame(tick);
      } catch {}
    };
    requestAnimationFrame(tick);
  } catch {}
})();`;

// Install at document start (before navigation) in the isolated world;
// after navigation, open a handle to the same world for reads.
export async function installMotionRecorder(cdp) {
  // Document-start attempt. NOTE (verified 2026-11-19): Playwright's raw
  // CDP session silently drops Page.addScriptToEvaluateOnNewDocument, so
  // this alone does not install — installInContext below is the real path.
  // Kept so a Chromium that honours worldName scripts gets true
  // document-start coverage on top.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: RECORDER_SRC, worldName: MOTION_WORLD, includeCommandLineAPI: false,
  }).catch(() => {});
}

// Guaranteed install: evaluate the recorder directly in an isolated world.
export async function installInContext(cdp, contextId) {
  await cdp.send('Runtime.evaluate', {
    expression: RECORDER_SRC, contextId,
  }).catch(() => {});
}

export async function openMotionContext(cdp, frameId) {
  const r = await cdp.send('Page.createIsolatedWorld', {
    frameId, worldName: MOTION_WORLD, grantUniversalAccess: false,
  });
  return r.executionContextId;
}

export async function readMotionLog(cdp, contextId) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `(() => { const N = window.__deMotion; if (!N) return null;
      return { log: N.log.slice(-${RECORDER_CAP}), ticks: N.ticks.slice(-${TICK_CAP}), full: !!N.full }; })()`,
    contextId, returnByValue: true,
  });
  return r?.result?.value || null;
}

export async function clearMotionLog(cdp, contextId) {
  // Drains queued observer records too: records queued before the clear
  // would otherwise be delivered (and stamped) after it, mixing epochs.
  await cdp.send('Runtime.evaluate', {
    expression: `(() => { const N = window.__deMotion; if (N) { try { N.obs && N.obs.takeRecords(); } catch {} N.log.length = 0; N.ticks.length = 0; N.full = false; N.lastTick = -1; } })()`,
    contextId,
  }).catch(() => {});
}
