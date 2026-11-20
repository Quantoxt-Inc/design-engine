// Animation-domain inventory (03-motion §1): dedupe events by animation
// id, keep transitions (name = property, no keyframes) apart from CSS
// animations and WAAPI, resolve targets through the snapshot rows, and
// group identical animations on sibling targets into one entry with count
// + stagger. Never touches playbackRate.

function rowSelector(row) {
  if (row.attrs?.id) return '#' + row.attrs.id;
  const cls = (row.attrs?.class || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
  return row.tag + (cls ? '.' + cls : '');
}

// Pseudo-element rows (::before/::after from the AX tree): not forceable,
// not clickable, not stable selectors — motion never targets them.
export function isPseudoRow(row) {
  return /::/.test(row?.tag || '') || /::(before|after|marker|placeholder)/.test(rowSelector(row));
}

function rowKey(row) {
  // Sibling-structural identity for grouping: same selector shape under
  // the same parent.
  const parent = row.parentRow;
  const pSel = parent ? rowSelector(parent) : 'root';
  return `${pSel} > ${rowSelector(row)}`;
}

export function targetFor(backendNodeId, rows) {
  if (backendNodeId == null) return null;
  const row = (rows || []).find((r) => r.backendNodeId === backendNodeId);
  if (!row || isPseudoRow(row)) return null;
  return {
    backendNodeId,
    selector: rowSelector(row),
    bbox: row.bounds.map((v) => Math.round(v)),
    rowKey: rowKey(row),
  };
}

function iterCount(src) {
  const it = src?.iterations;
  if (it === Infinity || it === -1) return 'infinite';
  if (typeof it === 'number') return it;
  return null; // absent: infinite serializes to nothing (Infinity isn't JSON); resolved via getTiming() below
}

// F57: durations print raw (dur 0.6729618882509409s). Round to
// millisecond precision at the source so engine and studio agree.
export function roundSec(v) {
  return typeof v === 'number' && isFinite(v) ? Math.round(v * 1000) / 1000 : v;
}

export function animEntry(anim, target) {
  const src = anim.source || {};
  const type = String(anim.type || '').toLowerCase(); // CDP sends PascalCase
  const source = type === 'cssanimation' ? 'css-animation'
    : type === 'csstransition' ? 'transition'
    : 'waapi';
  const name = source === 'transition' ? (anim.name || anim.id || src.property || 'transition') : (anim.name || anim.id);
  return {
    cdpId: anim.id,
    name,
    source,
    keyframesName: source === 'css-animation' ? (anim.name || null) : null,
    duration: typeof src.duration === 'number' ? roundSec(src.duration / 1000) : null,
    delay: typeof src.delay === 'number' ? roundSec(src.delay / 1000) : 0,
    iterations: iterCount(src),
    direction: src.direction || null,
    fill: src.fill || null,
    easing: src.easing || anim.easing || null,
    target,
  };
}

// Merge the raw event stream into one entry per animation id, then group
// identical animations on sibling targets.
export function inventoryFromEvents(events, rows) {
  const byId = new Map();
  for (const e of events || []) {
    if (!e?.id) continue;
    if (!byId.has(e.id)) byId.set(e.id, { id: e.id, created: null, started: null, canceled: false, anim: null });
    const r = byId.get(e.id);
    if (e.ev === 'created' && r.created == null) r.created = e.at;
    if (e.ev === 'started' && !r.anim) { r.started = e.at; r.anim = e.anim; }
    if (e.ev === 'canceled') r.canceled = true;
  }
  // Coalesce transition shadow duplicates: the same target+property
  // starting within 60 ms of each other (CDP reports a shadow instance
  // with a bogus short duration next to the real one). Keep max duration.
  const shadowOf = new Set();
  {
    const trans = [...byId.values()].filter((r) => r.anim && String(r.anim.type || '').toLowerCase() === 'csstransition' && r.started != null);
    const byKey = new Map();
    for (const r of trans) {
      const key = `${r.anim.source?.backendNodeId}||${r.anim.name}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(r);
    }
    for (const list of byKey.values()) {
      list.sort((a, b) => a.started - b.started);
      let keep = null;
      for (const r of list) {
        if (keep && r.started - keep.started < 60) {
          const dur = (ms) => (typeof ms === 'number' ? ms : -1);
          if (dur(r.anim.source?.duration) > dur(keep.anim.source?.duration)) {
            shadowOf.add(keep.id); keep = r;
          } else shadowOf.add(r.id);
        } else keep = r;
      }
    }
    for (const id of shadowOf) byId.delete(id);
  }
  const singles = [];
  for (const r of byId.values()) {
    if (!r.anim) continue; // created but never started (paused at 0?)
    const target = targetFor(r.anim.source?.backendNodeId, rows);
    singles.push({ ...animEntry(r.anim, target), started: r.started, created: r.created, canceled: r.canceled });
  }
  // Group: same name + timing + easing on sibling shapes. Delay is
  // excluded: stagger lives in delays by construction.
  // Group: same name + timing + easing on sibling shapes. Delay is
  // excluded: stagger lives in delays by construction.
  const groups = new Map();
  for (const r of singles) {
    const key = JSON.stringify([
      r.source, r.name, r.duration, r.iterations, r.direction, r.fill, r.easing,
      r.target?.rowKey || `#${r.target?.backendNodeId ?? 'none'}`,
    ]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const entries = [];
  for (const list of groups.values()) {
    list.sort((a, b) => (a.started ?? 0) - (b.started ?? 0));
    const first = list[0];
    const entry = {
      name: first.name, source: first.source,
      keyframesName: first.keyframesName,
      duration: first.duration, delay: first.delay,
      iterations: first.iterations, direction: first.direction,
      fill: first.fill, easing: first.easing,
      targets: list.map((s) => s.target).filter(Boolean),
      count: list.length,
      started: list.map((s) => s.started),
      canceled: list.some((s) => s.canceled),
      cdpIds: list.map((s) => s.cdpId),
    };
    if (list.length > 1) {
      // Stagger prefers declared delays (exact); falls back to start-time
      // deltas when delays are equal or absent. Computed in DOM order:
      // the delay ramp authors write follows document order.
      const domOrder = [...list].sort((a, b) => {
        const ai = a.target ? rows.findIndex((r) => r.backendNodeId === a.target.backendNodeId) : 1e9;
        const bi = b.target ? rows.findIndex((r) => r.backendNodeId === b.target.backendNodeId) : 1e9;
        return ai - bi;
      });
      const delays = domOrder.map((s) => s.delay ?? 0);
      const dSteps = [];
      for (let i = 1; i < delays.length; i++) dSteps.push(Math.round((delays[i] - delays[0]) * 1000) / 1000);
      const starts = list.map((s) => s.started ?? 0);
      const tSteps = [];
      for (let i = 1; i < starts.length; i++) tSteps.push(Math.round(starts[i] - starts[0]));
      const each = dSteps.length && dSteps[0] > 0
        ? dSteps[0]
        : (tSteps.length ? Math.round(tSteps.reduce((a, v) => a + v, 0) / tSteps.length) / 1000 : null);
      // F46: a stagger needs DISTINCT elements and tight spacing (≤ ~1 s).
      // The same element re-triggered N times is a repeat with a measured
      // period, not a stagger (role-wheel ticking). Distinct elements with
      // wide spacing are separate firings, not a designed stagger either.
      const bids = list.map((s) => s.target?.backendNodeId ?? s.target?.selector ?? s.cdpId);
      const distinct = new Set(bids).size;
      if (distinct >= 2 && each != null && each <= 1) {
        entry.stagger = {
          each,
          steps: dSteps.length && dSteps[0] > 0 ? dSteps : tSteps,
          order: 'dom',
          count: list.length,
        };
      } else if (distinct < 2) {
        const gaps = [];
        for (let i = 1; i < starts.length; i++) gaps.push((starts[i] - starts[i - 1]) / 1000);
        gaps.sort((a, b) => a - b);
        const period = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
        entry.repeat = {
          count: list.length,
          period: period == null ? null : Math.round(period * 1000) / 1000,
        };
      }
    }
    entries.push(entry);
  }
  // Deterministic order: document order of first target, then name.
  entries.sort((a, b) => {
    const ai = a.targets[0] ? rows.indexOf(rows.find((r) => r.backendNodeId === a.targets[0].backendNodeId)) : 1e9;
    const bi = b.targets[0] ? rows.indexOf(rows.find((r) => r.backendNodeId === b.targets[0].backendNodeId)) : 1e9;
    return ai - bi || String(a.name).localeCompare(String(b.name));
  });
  return entries;
}
