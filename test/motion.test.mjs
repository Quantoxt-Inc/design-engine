import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { snapshotAndStitch } from '../lib/tokens/align.mjs';
import { inventoryFromEvents, roundSec } from '../lib/motion/anim.mjs';
import { baselineTrigger, LOAD_WINDOW_S, applyLateInfinite } from '../lib/motion/index.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { extractStates } from '../lib/tokens/states.mjs';
import { buildMotion, parseEasing, splitTransform, tracksFromKeyframes, waapiTracks, moversFromLog, scrollEnterCandidates } from '../lib/motion/index.mjs';
import { mergeKeyframes, keyframesInSheet } from '../lib/motion/keyframes.mjs';
import { probeClickSafe, hitTestClick } from '../lib/motion/triggers.mjs';
import { assertSubset } from './helpers/assert.mjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));

// ---- pure unit tests (no browser) ----

test('parseEasing: keywords, cubic-bezier, steps, unknown', () => {
  assert.deepEqual(parseEasing('ease-out'), { type: 'cubic-bezier', p: [0, 0, 0.58, 1], declared: true });
  assert.deepEqual(parseEasing('linear'), { type: 'cubic-bezier', p: [0, 0, 1, 1], declared: true });
  assert.deepEqual(parseEasing('cubic-bezier(0.1,0.2,0.3,0.4)'), { type: 'cubic-bezier', p: [0.1, 0.2, 0.3, 0.4], declared: true });
  assert.deepEqual(parseEasing('steps(4, end)'), { type: 'steps', steps: 4, declared: true });
  const u = parseEasing('wiggle(1)');
  assert.equal(u.type, 'unknown');
  assert.equal(u.declared, true);
});

test('splitTransform: authored functions split, never a matrix', () => {
  assert.deepEqual(splitTransform('translateX(200px)'), { translateX: { n: 200, unit: 'px' } });
  assert.deepEqual(splitTransform('scaleX(0)'), { scaleX: { n: 0, unit: null } });
  assert.deepEqual(splitTransform('scale(2)'), { scaleX: { n: 2, unit: null }, scaleY: { n: 2, unit: null } });
  assert.deepEqual(splitTransform('matrix(1, 0, 0, 1, 0, 0)'), {});
});

test('tracksFromKeyframes: per-keyframe easing preserved', () => {
  const tracks = tracksFromKeyframes(
    [{ at: 0, props: { transform: 'translateX(0)' }, easing: 'ease-in' }, { at: 1, props: { transform: 'translateX(200px)' }, easing: null }],
    parseEasing('ease-out'),
  );
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].prop, 'translateX');
  assert.deepEqual(tracks[0].keys, [[0, 0], [1, 200]]);
  assert.deepEqual(tracks[0].keyEasings, [[0, 'ease-in']]);
});

test('waapiTracks: null offsets spread evenly, meta keys skipped', () => {
  const tracks = waapiTracks(
    [{ offset: null, opacity: '0', composite: 'auto', computedOffset: 0 }, { offset: null, opacity: '1', computedOffset: 1 }],
    'ease-out',
  );
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0].keys, [[0, 0], [1, 1]]);
});

test('mergeKeyframes: cascade, shadowed, @media context, vendor duplicates', () => {
  const css1 = '@keyframes a { from { opacity: 0; } to { opacity: 1; } } @media (min-width: 1px) { @keyframes b { from { opacity: 0; } to { opacity: 1; } } }';
  const css2 = '@keyframes a { from { opacity: 0.5; } to { opacity: 1; } } @-webkit-keyframes v { from { opacity: 0; } to { opacity: 1; } }';
  const { keyframes, shadowedCount } = mergeKeyframes([{ url: 'one.css', text: css1 }, { url: 'two.css', text: css2 }]);
  const names = keyframes.map((k) => k.name).sort();
  assert.deepEqual(names, ['a', 'b', 'v']);
  assert.equal(shadowedCount, 1);
  const a = keyframes.find((k) => k.name === 'a');
  assert.equal(a.from, 'two.css');
  assert.deepEqual(a.shadowed, ['one.css']);
  assert.equal(keyframes.find((k) => k.name === 'b').context, '@media (min-width: 1px)');
  assert.equal(keyframes.find((k) => k.name === 'v').vendor, 'webkit');
  assert.ok(keyframesInSheet('nope { color: red; }').length === 0);
});

test('scrollEnterCandidates + moversFromLog: mining and rAF detection', () => {
  const rows = [{ backendNodeId: 7, tag: 'div', attrs: { id: 'revealer' }, bounds: [0, 2039, 100, 100] }];
  const log = [
    { k: 'c', el: 1, tag: 'div', id: 'revealer', cls: 'reveal', v: 'reveal', o: '', sy: 0 },
    { k: 'c', el: 1, tag: 'div', id: 'revealer', cls: 'reveal.on', v: 'reveal on', o: 'reveal', sy: 1349 },
  ];
  const cands = scrollEnterCandidates(log, rows);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].selector, '#revealer');
  assert.equal(cands[0].added, 'on');
  const t0 = 1000000;
  const mlog = [];
  for (let i = 0; i < 20; i++) mlog.push({ k: 's', el: 2, tag: 'div', id: 'mover', cls: '', v: `transform: translateX(${i * 10}px);`, t: i * 16, sy: 0 });
  const movers = moversFromLog(mlog, t0, t0);
  assert.equal(movers.length, 1);
  assert.equal(movers[0].selector, '#mover');
  assert.ok(movers[0].samples.length >= 10);
});

// ---- fixture test: full inventory on motion.html ----

// F69: the fixed 2500 ms wait flaked on CI (7 vs 8 animations). Poll until
// the load-driven inventory is complete AND stable, bounded at ~8 s, so a
// fast or slow runner never snapshots a half-started page:
// - all 7 load animations live (grow, slide, drift, 3x pop, wabox),
// - no new CDP animationStarted events across 3 consecutive polls,
// - the rAF mover has full coverage in the recorder (span >= 300 ms).
// Hover/scroll-enter probes run later inside buildMotion with their own
// event-based waits; this gate hands them an idle page.
async function waitForMotionInventory(handle, { timeoutMs = 8000, pollMs = 250 } = {}) {
  const t0 = Date.now();
  let lastStarted = -1, stableRounds = 0;
  for (;;) {
    const live = await handle.page.evaluate(() => {
      try { return document.getAnimations().length; } catch { return -1; }
    }).catch(() => -1);
    const started = (handle.state.animEvents || []).filter((e) => e.ev === 'started').length;
    let moverReady = false;
    try {
      if (handle.state.motionContextId) {
        const { readMotionLog } = await import('../lib/motion/recorder.mjs');
        const log = await readMotionLog(handle.cdp, handle.state.motionContextId);
        const byEl = new Map();
        for (const e of log?.log || []) {
          if (e.k !== 's' || !(e.t >= 0)) continue;
          if (!byEl.has(e.el)) byEl.set(e.el, []);
          byEl.get(e.el).push(e.t);
        }
        for (const ts of byEl.values()) {
          if (ts.length >= 4 && ts[ts.length - 1] - ts[0] >= 300) { moverReady = true; break; }
        }
      } else moverReady = true; // no recorder (shouldn't happen with collectMotion)
    } catch { /* unreadable yet: keep polling until the cap */ }
    if (started === lastStarted) stableRounds++;
    else { stableRounds = 0; lastStarted = started; }
    if (live >= 7 && started >= 7 && stableRounds >= 2 && moverReady) {
      return { ms: Date.now() - t0, live, started };
    }
    if (Date.now() - t0 >= timeoutMs) return { ms: Date.now() - t0, live, started, timedOut: true };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

test('motion.html matches hand-written motion.expected.json (subset)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/motion.html`, { kind: 'live', collectMotion: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await waitForMotionInventory(handle);
    const { rows } = await snapshotAndStitch(handle, `${process.env.TMPDIR || '/tmp'}/motion-fixture.png`);
    const sheets = await collectStyleSheets(handle);
    const tokens = extractTokens({
      site: 'motion', capturedAt: 'x', widths: [1440],
      rows1440: rows, rows768: [], rows375: [], rowsDark: null,
      styleSheets: sheets, inlineVarUse: {}, computedVars: {}, darkVars: null,
    });
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets).catch(() => ({ states: {} }));
    tokens.states = states;
    const notes = [];
    const { motion } = await buildMotion({
      site: 'motion', handle, rows, baseTokens: tokens, styleSheets: sheets,
      loadAt: handle.state.loadAt, notes,
    });
    assertSubset(motion, expected('motion'));

    // Exact inventory by construction: 5 keyframe/waapi/raf load+loop + hover + scroll-enter.
    const byId = Object.fromEntries(motion.animations.map((a) => [a.id, a]));
    // Stagger: 3 siblings, declared delays 0/0.1/0.2.
    assert.equal(byId['kf:pop'].count, 3);
    assert.equal(byId['kf:pop'].stagger.each, 0.1);
    assert.deepEqual(byId['kf:pop'].stagger.steps, [0.1, 0.2]);
    // Loop detected via resolved infinite iterations.
    assert.equal(byId['kf:drift'].trigger.type, 'loop');
    assert.equal(byId['kf:drift'].trigger.period, 2);
    // Scroll-enter confirmed by re-test at the 1200 step (±1 step).
    assert.equal(byId['tr:opacity'].trigger.type, 'scroll-enter');
    assert.ok(Math.abs(byId['tr:opacity'].trigger.at - 1200) <= 400, 'scroll-enter step');
    assert.ok(Math.abs(byId['tr:opacity'].trigger.threshold - 0.93) <= 0.25, 'threshold');
    assert.ok((byId['tr:opacity'].tracks || []).length > 0, 'scroll-enter has rest/on tracks');
    // Scroll-linked value map: 5 fixed steps, 0 → 1 monotonic.
    assert.equal(motion.scroll_linked.length, 1);
    const map = motion.scroll_linked[0].map;
    assert.ok(map.length >= 4, 'map has a point per scroll step');
    assert.equal(map[0][1], 0);
    assert.equal(map[map.length - 1][1], 1);
    for (let i = 1; i < map.length; i++) assert.ok(map[i][1] >= map[i - 1][1], 'map monotonic');
    // WAAPI replayable from effect keyframes.
    assert.deepEqual(byId['wa:wabox'].tracks[0].keys, [[0, 0], [1, 1]]);
    // rAF mover caught by the isolated recorder.
    const mover = byId['raf:mover'];
    assert.ok((mover.samples || []).length >= 10, 'mover has samples');
    assert.ok(mover.samples[mover.samples.length - 1][1] > 200, 'mover travels');
    // Reduced motion kills the slide (media query), respected flag set.
    assert.equal(motion.global.reduced_motion_respected, true);
    assert.ok((motion.global.reduced_killed || []).some((k) => /slider/.test(k)), 'slide killed');
    assert.ok(motion.keyframes.used.includes('slide'), 'slide keyframes present');
  } finally {
    await handle.close();
    await new Promise((resolve) => server.close(resolve));
  }
}, { timeout: 240000 });

// ---- F46: stagger needs distinct elements + tight spacing ----

function animRows() {
  const parent = { tag: 'ul', attrs: {}, backendNodeId: 9, bounds: [0, 0, 100, 60] };
  const rows = [0, 1, 2].map((i) => ({
    tag: 'li', attrs: {}, bounds: [0, i * 20, 100, 20],
    backendNodeId: 10 + i, parentRow: parent,
  }));
  parent.children = rows;
  return rows;
}

function animEvents(ids, starts, { bids = null, name = 'pop', delay = 100, duration = 500 } = {}) {
  return ids.flatMap((id, i) => [
    { id, ev: 'created', at: starts[i] - 5 },
    {
      id, ev: 'started', at: starts[i],
      anim: {
        id, type: 'CSSAnimation', name,
        source: { backendNodeId: bids ? bids[i] : 10, duration, delay, iterations: 1, direction: 'normal', fill: 'none' },
      },
    },
  ]);
}

test('F46: same element re-triggered is a repeat with a period, not a stagger', () => {
  const rows = animRows().slice(0, 1); // one element (#roleslot case)
  const entries = inventoryFromEvents(animEvents(['a', 'b', 'c', 'd', 'e'], [0, 3000, 6000, 9000, 12000]), rows);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].count, 5);
  assert.ok(!entries[0].stagger, `no stagger, got ${JSON.stringify(entries[0].stagger)}`);
  assert.deepEqual(entries[0].repeat, { count: 5, period: 3 });
});

test('F46: declared-delay stagger on distinct siblings is kept', () => {
  const rows = animRows();
  const evs = [0, 1, 2].flatMap((i) => [
    { id: `k${i}`, ev: 'created', at: -5 },
    {
      id: `k${i}`, ev: 'started', at: i * 100,
      anim: {
        id: `k${i}`, type: 'CSSAnimation', name: 'pop',
        source: { backendNodeId: 10 + i, duration: 500, delay: i * 100, iterations: 1, direction: 'normal', fill: 'none' },
      },
    },
  ]);
  const entries = inventoryFromEvents(evs, rows);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].stagger.each, 0.1);
  assert.deepEqual(entries[0].stagger.steps, [0.1, 0.2]);
  assert.ok(!entries[0].repeat, 'no repeat on a real stagger');
});

test('F46: distinct elements with wide spacing are not a stagger', () => {
  const rows = animRows();
  const entries = inventoryFromEvents(animEvents(['a', 'b', 'c'], [0, 13000, 26000], { bids: [10, 11, 12], delay: 0 }), rows);
  assert.equal(entries.length, 1);
  assert.ok(!entries[0].stagger, `wide gaps are separate firings, got ${JSON.stringify(entries[0].stagger)}`);
  assert.ok(!entries[0].repeat, 'different elements are not a repeat either');
});

test('F46: baselineTrigger marks late starters unknown, keeps load and loop', () => {
  const t0 = 1000000;
  assert.deepEqual(
    baselineTrigger({ firstStarted: t0 + 500, loadAt: t0, iterations: 1 }),
    { type: 'load', at: 0.5 },
  );
  // button.candy at 35.5 s: no probe claimed it, so unknown — never load.
  assert.deepEqual(
    baselineTrigger({ firstStarted: t0 + 35500, loadAt: t0, iterations: 1 }),
    { type: 'unknown', at: 35.5 },
  );
  assert.deepEqual(
    baselineTrigger({ firstStarted: t0 + 60000, loadAt: t0, iterations: 'infinite' }),
    { type: 'loop' },
  );
  assert.ok(LOAD_WINDOW_S <= 10, `window stays tight, got ${LOAD_WINDOW_S}`);
});

test('F57: infinite iterations are a loop even when the trigger resolved unknown (gateway-flow)', () => {
  // treg's kf:gateway-flow: infinite CSS animation, first start past the
  // load window (Infinity never survives CDP serialization, so iterations
  // resolve late via getTiming) — it read "unclassified @40.3s".
  const entries = [
    { name: 'gateway-flow', iterations: 'infinite', duration: 3.5, trigger: { type: 'unknown', at: 40.3 } },
    { name: 'blink', iterations: 'infinite', duration: 1.15, trigger: { type: 'load', at: 0 } },
    { name: 'once', iterations: 1, duration: 0.5, trigger: { type: 'unknown', at: 40.3 } },
  ];
  applyLateInfinite(entries);
  assert.deepEqual(entries[0].trigger, { type: 'loop', period: 3.5 });
  assert.deepEqual(entries[1].trigger, { type: 'loop', period: 1.15 });
  assert.deepEqual(entries[2].trigger, { type: 'unknown', at: 40.3 }, 'finite stays unknown');
});

test('F57: durations round to millisecond precision (no 0.6729618882509409s)', () => {
  assert.equal(roundSec(0.6729618882509409), 0.673);
  assert.equal(roundSec(3.5), 3.5);
  assert.equal(roundSec(null), null);
  const t0 = 1000000;
  assert.deepEqual(
    baselineTrigger({ firstStarted: t0 + 672, loadAt: t0, iterations: 1 }),
    { type: 'load', at: 0.7 },
  );
});

test('F57: load offsets never go negative (load @-0.2s clamps to 0)', () => {
  const t0 = 1000000;
  assert.deepEqual(
    baselineTrigger({ firstStarted: t0 - 200, loadAt: t0, iterations: 1 }),
    { type: 'load', at: 0 },
  );
});

// ---- F33: mouse events use viewport coordinates, hit-tested ----

test('motion-click.html: below-fold tab hit; link-centre carousel + typeless form button skipped (F33)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/motion-click.html`, { kind: 'live' });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 500));
    const rows = await captureSnapshotTable(handle.cdp);
    const byBid = new Map(rows.map((r) => [r.backendNodeId, r]));
    const seen = new Set(handle.state.animEvents.filter((e) => e.ev === 'started').map((e) => e.id));
    const notes = [];
    const found = await probeClickSafe(handle, rows, seen, notes);
    const hit = new Set(found.map((f) => byBid.get(f.anim?.source?.backendNodeId)?.attrs?.id));
    // Both tabs clicked: the below-fold one proves scroll-into-view plus
    // viewport-coordinate conversion (document coords would miss).
    assert.ok(hit.has('tab-top'), 'top tab clicked');
    assert.ok(hit.has('tab-below'), 'below-fold tab clicked after scroll into view');
    assert.ok(!hit.has('car') && !hit.has('formbtn'), 'carousel + form button never clicked');
    assert.ok(notes.some((n) => /link at point/.test(n)), 'carousel skipped: link at centre');
    assert.ok(notes.some((n) => /typeless button in form/.test(n)), 'form button skipped: submit');
    // No navigation escaped the fixture.
    assert.ok(handle.page.url().includes('motion-click.html'), 'page never navigated');
    // Direct hit-test on a covered point.
    const carRow = rows.find((r) => r.attrs?.id === 'car');
    const v = await hitTestClick(handle.page, carRow, 300, 100);
    assert.equal(v.safe, false);
  } finally {
    await handle.close();
    await new Promise((resolve) => server.close(resolve));
  }
}, { timeout: 120000 });
