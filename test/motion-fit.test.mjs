import test from 'node:test';
import assert from 'node:assert/strict';
import { bezierY, fitBezier, fitSpring, fitTrackEasing, evalDeclared, FIT_TOL, BEZ_PT_TOL } from '../lib/motion/fit.mjs';
import { spring, springVel, SPRING_PRESETS } from '../lib/motion/spring.mjs';

// Deterministic pseudo-noise (seeded, no Math.random in tests).
function noise(i, amp) {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return ((x - Math.floor(x)) - 0.5) * 2 * amp;
}

test('bezier solver: endpoints, ease-out-expo midpoint', () => {
  assert.equal(bezierY(0, [0.16, 1, 0.3, 1]), 0);
  assert.equal(bezierY(1, [0.16, 1, 0.3, 1]), 1);
  const mid = bezierY(0.5, [0.16, 1, 0.3, 1]);
  assert.ok(Math.abs(mid - 0.5) > 0.1, `expo-out is front-loaded, got ${mid}`);
  assert.ok(mid > 0.5 && mid < 1);
});

for (const [name, p] of [['ease', [0.25, 0.1, 0.25, 1]], ['ease-out-expo', [0.16, 1, 0.3, 1]], ['linear', [0, 0, 1, 1]]]) {
  test(`bezier round-trip: ${name} within ±${BEZ_PT_TOL} with 0.5% noise`, () => {
    const samples = [];
    for (let i = 0; i <= 30; i++) {
      const x = i / 30;
      samples.push([x, bezierY(x, p) + noise(i, 0.005)]);
    }
    const { p: q, err } = fitBezier(samples);
    assert.ok(err <= FIT_TOL + 0.005, `err ${err}`);
    for (let i = 0; i < 4; i++) {
      assert.ok(Math.abs(q[i] - p[i]) <= BEZ_PT_TOL + 0.005, `${name}[${i}]: ${q[i]} vs ${p[i]}`);
    }
  });
}

for (const [name, [k, d]] of Object.entries(SPRING_PRESETS)) {
  test(`spring round-trip: ${name} (${k}/${d}) within k±5% d±10% with 0.5% noise`, () => {
    // rAF-density sampling: 60 fps over the 2.5 s run, like the recorder.
    const samples = [];
    for (let i = 0; i < 150; i++) {
      const t = (i / 149) * 2.5;
      samples.push([t, spring(t, k, d) + noise(i + 100, 0.005)]);
    }
    const f = fitSpring(samples);
    assert.ok(f.err <= 0.02, `fit err ${f.err}`);
    assert.ok(Math.abs(f.k - k) / k <= 0.05, `k: ${f.k} vs ${k}`);
    assert.ok(Math.abs(f.d - d) / d <= 0.10, `d: ${f.d} vs ${d}`);
  });
}

test('fitTrackEasing: declared verified, steps kept, unknown fitted', () => {
  const decl = { type: 'cubic-bezier', p: [0.16, 1, 0.3, 1], declared: true };
  const samples = [];
  for (let i = 0; i <= 30; i++) {
    const x = i / 30;
    samples.push([x, bezierY(x, decl.p)]);
  }
  const kept = fitTrackEasing(samples, decl);
  assert.equal(kept.declared, true);
  assert.deepEqual(kept.p, decl.p);
  assert.ok(kept.err <= FIT_TOL);
  const st = fitTrackEasing(
    Array.from({ length: 9 }, (_, i) => [i / 8, [0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1][i]]),
    { type: 'steps', steps: 4, declared: true },
  );
  assert.equal(st.type, 'steps');
  assert.equal(st.steps, 4);
});

// ---- fixture integration: live inventory → one frames load → fits + sheets ----
import { openPage } from '../lib/browser.mjs';
import { snapshotAndStitch } from '../lib/tokens/align.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { extractStates } from '../lib/tokens/states.mjs';
import { buildMotion } from '../lib/motion/index.mjs';
import { runFramesCapture, captureSheets, mergeFits } from '../lib/motion/frames.mjs';
import { serve } from './helpers/server.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FIT_FIX = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'motion-fit.expected.json');

test('motion-fit.html: one frames load fits within budget + frame sheets', async () => {
  const expected = JSON.parse(fs.readFileSync(FIT_FIX, 'utf8'));
  const { server, port } = await serve(0);
  const url = `http://127.0.0.1:${port}/motion-fit.html`;
  const handle = await openPage(url, { kind: 'live', collectMotion: true });
  let fc = null;
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 2000));
    const { rows } = await snapshotAndStitch(handle, path.join(os.tmpdir(), 'motion-fit-live.png'));
    const sheets = await collectStyleSheets(handle);
    const tokens = extractTokens({ site: 'fit', capturedAt: 'x', widths: [1440], rows1440: rows, rows768: [], rows375: [], rowsDark: null, styleSheets: sheets, inlineVarUse: {}, computedVars: {}, darkVars: null });
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets).catch(() => ({ states: {} }));
    tokens.states = states;
    const { motion } = await buildMotion({ site: 'fit', handle, rows, baseTokens: tokens, styleSheets: sheets, loadAt: handle.state.loadAt, notes: [] });
    await handle.close();
    const ids = (motion.animations || []).map((a) => a.id);
    for (const need of ['kf:rise', 'kf:jump4', 'kf:pop', 'kf:two', 'raf:springbox']) {
      assert.ok(ids.includes(need), `live inventory has ${need} (got ${ids.join(',')})`);
    }

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-fit-'));
    fc = await runFramesCapture({ url, entries: motion.animations, notes: [], outDir });
    try {
      const byId = new Map((fc.fitted || []).map((f) => [f.id, f]));
      const close = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tol ${tol})`);
      // rise: declared expo verified on both props
      for (const prop of ['translateY', 'opacity']) {
        const tf = byId.get('kf:rise').trackFits.find((t) => t.prop === prop);
        const e = tf.segFits[0].easing;
        assert.equal(e.type, 'cubic-bezier');
        e.p.forEach((v, i) => close(v, expected['kf:rise:translateY'].p[i], BEZ_PT_TOL, `rise/${prop}[${i}]`));
        assert.ok(e.err <= FIT_TOL, `rise/${prop} err ${e.err}`);
      }
      // jump4: steps kept exactly
      {
        const tf = byId.get('kf:jump4').trackFits.find((t) => t.prop === 'translateX');
        const e = tf.segFits[0].easing;
        assert.equal(e.type, 'steps');
        assert.equal(e.steps, 4);
        assert.equal(e.err, 0);
      }
      // pop: stagger sibling ease-out verified (stagger slack must not compress x)
      {
        const tf = byId.get('kf:pop').trackFits.find((t) => t.prop === 'opacity');
        const e = tf.segFits[0].easing;
        assert.equal(e.type, 'cubic-bezier');
        e.p.forEach((v, i) => close(v, expected['kf:pop:opacity'].p[i], BEZ_PT_TOL, `pop[${i}]`));
        assert.ok(e.err <= FIT_TOL, `pop err ${e.err}`);
      }
      // two: per-keyframe easings per segment
      {
        const tf = byId.get('kf:two').trackFits.find((t) => t.prop === 'opacity');
        assert.equal(tf.segFits.length, 2);
        const [s0, s1] = tf.segFits.map((s) => s.easing);
        s0.p.forEach((v, i) => close(v, expected['kf:two:opacity:0-0.5'].p[i], BEZ_PT_TOL, `two seg0[${i}]`));
        s1.p.forEach((v, i) => close(v, expected['kf:two:opacity:0.5-1'].p[i], BEZ_PT_TOL, `two seg1[${i}]`));
      }
      // spring mover within k±5% d±10%
      {
        const m = fc.movers.find((x) => x.selector === '#springbox');
        assert.ok(m, 'springbox mover fitted');
        assert.equal(m.easing.type, 'spring');
        close(m.easing.k, expected['raf:springbox'].k, expected['raf:springbox'].k * 0.05, 'spring k');
        close(m.easing.d, expected['raf:springbox'].d, expected['raf:springbox'].d * 0.10, 'spring d');
        assert.ok(m.easing.err <= FIT_TOL, `spring err ${m.easing.err}`);
      }
      // merge: stagger gains from:'first', sampled entries get beginframe timing
      const merged = mergeFits(JSON.parse(JSON.stringify(motion)), fc.fitted, fc.movers, []);
      const pop = merged.animations.find((a) => a.id === 'kf:pop');
      assert.equal(pop.stagger.from, 'first');
      assert.equal(pop.stagger.each, expected['kf:pop:stagger'].each);
      assert.equal(pop.timing, 'beginframe');
      // sheets: 5 entries, 6–24 frames each at ~2fps, 360px wide, refs.md spacing
      const sheetsMeta = await captureSheets({ cdp: fc.handle.cdp, page: fc.handle.page, entries: merged.animations, outDir });
      assert.equal(sheetsMeta.length, 5, `sheets made: ${sheetsMeta.map((s) => s.id).join(',')}`);
      for (const s of sheetsMeta) {
        assert.ok(s.count >= 6 && s.count <= 24, `${s.id} count ${s.count}`);
        assert.ok(fs.existsSync(path.join(outDir, s.frames)), `${s.id} sheet file`);
        const img = (await import('pngjs')).PNG.sync.read(fs.readFileSync(path.join(outDir, s.frames)));
        assert.ok(img.width >= 360, `${s.id} sheet width ${img.width}`);
      }
      const refsMd = fs.readFileSync(path.join(outDir, 'refs.md'), 'utf8');
      for (const s of sheetsMeta) {
        assert.ok(refsMd.includes(s.frames) && refsMd.includes(s.spacing.toFixed(3)), `refs.md covers ${s.id}`);
      }
    } finally {
      await fc.handle.close();
    }
    await new Promise((resolve) => server.close(resolve));
  } catch (e) {
    try { await handle.close(); } catch {}
    try { await fc?.handle?.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    throw e;
  }
}, { timeout: 600000 });
