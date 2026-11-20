import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeGsapChildren, normalizeEase, normalizeStagger } from '../lib/motion/gsap.mjs';
import { candidatesFromLog, isScrollLinked, thinMap } from '../lib/motion/scrollmap.mjs';
import { openPage } from '../lib/browser.mjs';
import { snapshotAndStitch } from '../lib/tokens/align.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { extractStates } from '../lib/tokens/states.mjs';
import { buildMotion } from '../lib/motion/index.mjs';
import { runFramesCapture, captureSheets, mergeFits } from '../lib/motion/frames.mjs';
import { detectLenis, lenisScrollTo } from '../lib/motion/triggers.mjs';
import { collectGsap, gsapEntries } from '../lib/motion/gsap.mjs';
import { serve } from './helpers/server.mjs';

// ---- pure unit tests (no browser) ----

test('gsap normalizer: ease/duration/stagger/scrolltrigger from stub items', () => {
  const kids = [
    { targets: ['#hero'], ease: 'expo.out', duration: 0.9, delay: 0, stagger: null, scrollTrigger: null, vars: { opacity: 1, y: -40, ease: 'expo.out', duration: 0.9 } },
    { targets: ['.card'], ease: 'power2.out', duration: 0.5, delay: 0, stagger: 0.1, scrollTrigger: null, vars: { opacity: 1, stagger: 0.1 } },
    { targets: ['#parallax'], ease: 'none', duration: 1, delay: 0, stagger: null, scrollTrigger: { start: 1200, end: 3200, scrub: true }, vars: {} },
  ];
  const tw = normalizeGsapChildren(kids);
  assert.equal(tw.length, 3);
  assert.deepEqual(tw[0].ease.p, [0.16, 1, 0.3, 1]); // expo.out
  assert.equal(tw[0].duration, 0.9);
  assert.equal(tw[1].stagger.each, 0.1);
  assert.deepEqual(tw[2].scrollTrigger, { start: 1200, end: 3200, scrub: true });
  assert.deepEqual(normalizeEase('power2.out').p, [0.25, 0.46, 0.45, 1]);
  assert.equal(normalizeEase('nope-ease-xyz').type, 'unknown');
  assert.deepEqual(normalizeStagger({ each: 0.1, from: 'center' }), { each: 0.1, from: 'center' });
});

test('gsapEntries: trigger mapping (load / scroll-enter / scroll-linked)', () => {
  const rows = [
    { backendNodeId: 1, tag: 'div', attrs: { id: 'hero' }, bounds: [100, 100, 200, 80] },
    { backendNodeId: 2, tag: 'div', attrs: { id: 'parallax' }, bounds: [0, 2000, 1440, 120] },
  ];
  const tweens = normalizeGsapChildren([
    { targets: ['#hero'], ease: 'expo.out', duration: 0.9, delay: 0.2, stagger: null, scrollTrigger: null, vars: { opacity: 1 } },
    { targets: ['#parallax'], ease: 'none', duration: 1, delay: 0, stagger: null, scrollTrigger: { start: 1200, end: 3200, scrub: true }, vars: {} },
    { targets: ['#parallax'], ease: 'power2.out', duration: 0.5, delay: 0, stagger: null, scrollTrigger: { start: 1500, end: 2500 }, vars: {} },
  ]);
  const ents = gsapEntries(tweens, rows);
  assert.equal(ents.length, 3);
  assert.equal(ents[0].source, 'gsap');
  assert.deepEqual(ents[0].trigger, { type: 'load', at: 0.2, gsap: true });
  assert.equal(ents[1].trigger.type, 'scroll-linked');
  assert.deepEqual(ents[1].trigger.scrollTrigger, { start: 1200, end: 3200 });
  assert.equal(ents[2].trigger.type, 'scroll-enter');
  assert.equal(ents[1].tracks.length, 0); // y:-120 dropped? no: vars empty here
  assert.equal(ents[0].tracks[0].prop, 'opacity');
});

test('scrollmap helpers: candidates, linkage, thinning', () => {
  const log = [];
  for (let i = 0; i < 30; i++) {
    log.push({ k: 's', el: 9, tag: 'div', id: 'jsprogress', cls: '', v: 'transform: scaleX(0.5)', t: i * 16, sy: i * 100 });
  }
  log.push({ k: 's', el: 3, tag: 'div', id: 'static', cls: '', v: 'transform: none', t: 0, sy: 0 });
  const cands = candidatesFromLog(log);
  assert.equal(cands.length, 1);
  assert.equal(cands[0].selector, '#jsprogress');
  const map = Array.from({ length: 11 }, (_, i) => [i * 300, i / 10]);
  assert.ok(isScrollLinked(map));
  assert.ok(!isScrollLinked([[0, 1], [1, 1], [2, 1], [3, 1]])); // flat: no span
  assert.ok(!isScrollLinked([[0, 1], [1, 0], [2, 1], [3, 0]])); // oscillation
  assert.equal(thinMap(map).length, 11);
  assert.equal(thinMap(Array.from({ length: 100 }, (_, i) => [i, i])).length, 33);
});

// ---- fixture: lenis determinism on smooth-scroll.html ----

test('smooth-scroll.html: lenis drives scroll, reveals deterministic', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/smooth-scroll.html`, { kind: 'live', collectMotion: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 2000));
    assert.ok(await detectLenis(handle.page), 'lenis detected via window.lenis');
    // Scroll lands exactly where asked (immediate through lenis).
    for (const y of [0, 800, 1600, 0]) {
      const nav = await lenisScrollTo(handle.page, y);
      assert.ok(Math.abs(nav.at - y) <= 2, `lenis scroll to ${y} landed at ${nav.at}`);
    }
    // Reveal fires deterministically: same scroll → same class state.
    const at = async (y) => {
      await lenisScrollTo(handle.page, y);
      return handle.page.evaluate(() => ({
        r1: document.getElementById('rev1').classList.contains('on'),
        r2: document.getElementById('rev2').classList.contains('on'),
      }));
    };
    const a = await at(1200);
    assert.ok(a.r1, 'rev1 revealed at scroll 1200');
    const b = await at(0);
    assert.ok(!b.r2 || b.r1, 'consistent state back at top');
    const c = await at(1200);
    assert.deepEqual(c, a, 'same scroll position → same reveal state');
    await handle.close();
    await new Promise((resolve) => server.close(resolve));
  } catch (e) {
    try { await handle.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    throw e;
  }
}, { timeout: 180000 });

// ---- fixture: gsap stub read live ----

test('gsap-stub.html: hook reads timeline children with ease/stagger/scrolltrigger', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/gsap-stub.html`, { kind: 'live', collectMotion: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 1500));
    const gs = await collectGsap(handle.page);
    assert.ok(gs.present, 'window.gsap global read');
    assert.equal(gs.tweens.length, 3);
    const { rows } = await snapshotAndStitch(handle, path.join(os.tmpdir(), 'gsap-stub-live.png'));
    const ents = gsapEntries(gs.tweens, rows);
    const byName = Object.fromEntries(ents.map((e) => [e.name, e]));
    assert.deepEqual(byName['#hero'].trigger, { type: 'load', at: 0, gsap: true });
    assert.deepEqual(byName['#hero'].easing.p, [0.16, 1, 0.3, 1]);
    assert.equal(byName['div.card'].stagger.each, 0.1);
    assert.equal(byName['#parallax'].trigger.type, 'scroll-linked');
    // Document-start instrument also buffered the timeline.
    const snaps = await handle.page.evaluate(() => (window.__deGsap ? window.__deGsap.snaps.length : -1));
    assert.ok(snaps >= 3, `instrument buffered ${snaps} tween(s)`);
    await handle.close();
    await new Promise((resolve) => server.close(resolve));
  } catch (e) {
    try { await handle.close(); } catch {}
    await new Promise((resolve) => server.close(resolve));
    throw e;
  }
}, { timeout: 180000 });

// ---- fixture integration: motion-js.html fitted within budget ----

const JS_FIX = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures', 'motion-js.expected.json');

test('motion-js.html: rAF spring fitted, bezier tween fitted, scroll map exact', async () => {
  const expected = JSON.parse(fs.readFileSync(JS_FIX, 'utf8'));
  const { server, port } = await serve(0);
  const url = `http://127.0.0.1:${port}/motion-js.html`;
  const handle = await openPage(url, { kind: 'live', collectMotion: true });
  let fc = null;
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 2000));
    const { rows } = await snapshotAndStitch(handle, path.join(os.tmpdir(), 'motion-js-live.png'));
    const sheets = await collectStyleSheets(handle);
    const tokens = extractTokens({
      site: 'jsfit', capturedAt: 'x', widths: [1440],
      rows1440: rows, rows768: [], rows375: [], rowsDark: null,
      styleSheets: sheets, inlineVarUse: {}, computedVars: {}, darkVars: null,
    });
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets).catch(() => ({ states: {} }));
    tokens.states = states;
    const { motion } = await buildMotion({ site: 'jsfit', handle, rows, baseTokens: tokens, styleSheets: sheets, loadAt: handle.state.loadAt, notes: [] });
    await handle.close();
    // Live inventory: the two rAF movers + a js scroll-linked map.
    const jsSpring = motion.animations.find((a) => a.targets[0]?.selector === '#jsspring');
    const jsBez = motion.animations.find((a) => a.targets[0]?.selector === '#jsbez');
    assert.ok(jsSpring, `jsspring mover present (${motion.animations.map((a) => a.id).join(',')})`);
    assert.ok(jsBez, 'jsbez mover present');
    const sl = (motion.scroll_linked || []).find((s) => s.id === 'sl:jsprogress');
    assert.ok(sl, 'jsprogress scroll map present');
    assert.equal(sl.source, 'js');
    assert.equal(sl.prop, expected['sl:jsprogress'].prop);
    const ys = sl.map.map(([y]) => y), vs = sl.map.map(([, v]) => v);
    assert.ok(sl.map.length >= 6, `map has ${sl.map.length} pts`);
    assert.ok(Math.abs(vs[0] - expected['sl:jsprogress'].from) < 0.05, `map starts at ${vs[0]}`);
    assert.ok(Math.abs(vs[vs.length - 1] - expected['sl:jsprogress'].to) < 0.05, `map ends at ${vs[vs.length - 1]}`);
    for (let i = 1; i < vs.length; i++) assert.ok(vs[i] >= vs[i - 1] - 1e-9, 'map monotonic');
    assert.ok(ys[0] === 0 && ys[ys.length - 1] > 2000, `scroll range covers the page (${ys[0]}..${ys[ys.length - 1]})`);

    // Frames load: both rAF series fitted within the error budget.
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-js-'));
    fc = await runFramesCapture({ url, entries: motion.animations, notes: [], outDir });
    try {
      const bySel = new Map((fc.movers || []).map((m) => [m.selector, m]));
      const close = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (tol ${tol})`);
      const sp = bySel.get('#jsspring');
      assert.ok(sp, 'jsspring mover fitted');
      assert.equal(sp.easing.type, 'spring');
      close(sp.easing.k, expected['raf:jsspring'].k, expected['raf:jsspring'].k * 0.05, 'spring k');
      close(sp.easing.d, expected['raf:jsspring'].d, expected['raf:jsspring'].d * 0.10, 'spring d');
      assert.ok(sp.easing.err <= 0.015, `spring err ${sp.easing.err}`);
      const bz = bySel.get('#jsbez');
      assert.ok(bz, 'jsbez mover fitted');
      assert.equal(bz.easing.type, 'cubic-bezier');
      bz.easing.p.forEach((v, i) => close(v, expected['raf:jsbez'].p[i], 0.02, `bez[${i}]`));
      assert.ok(bz.easing.err <= 0.015, `bez err ${bz.easing.err}`);
      // Merged: fitted spring keeps k/d, scroll-linked mover keeps its map.
      const merged = mergeFits(JSON.parse(JSON.stringify(motion)), fc.fitted, fc.movers, []);
      const mSpring = merged.animations.find((a) => a.targets[0]?.selector === '#jsspring');
      assert.equal(mSpring.tracks[0].easing.type, 'spring');
      assert.equal(mSpring.timing, 'beginframe');
      const mBar = merged.animations.find((a) => a.targets[0]?.selector === '#jsprogress');
      if (mBar) assert.equal(mBar.trigger.type, 'scroll-linked');
      // Sheets for the fitted movers.
      const sheetsMeta = await captureSheets({ cdp: fc.handle.cdp, page: fc.handle.page, entries: merged.animations, outDir });
      assert.ok(sheetsMeta.length >= 2, `sheets made: ${sheetsMeta.map((s) => s.id).join(',')}`);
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
