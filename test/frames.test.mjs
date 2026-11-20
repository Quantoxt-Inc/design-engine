import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { openPage } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';
import { sampleTimeline } from '../lib/motion/frames-sample.mjs';

// F22: frames smoke test. Opens a fixture in the headless shell and drives
// one deterministic frame. Skips with a message when the shell is missing.
test('frames: openPage kind frames + one beginFrame', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    try {
      handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'frames' });
    } catch (e) {
      console.log(`SKIP frames test: ${e.message}`);
      return;
    }
    // First frames can be empty while the page still loads; poll briefly.
    let shot = null;
    const deadline = Date.now() + 15000;
    while (!shot && Date.now() < deadline) {
      const res = await handle.cdp.send('HeadlessExperimental.beginFrame', {
        frameTimeTicks: 1000000,
        interval: 1 / 60,
        noDisplayUpdates: false,
        screenshot: { format: 'png' },
      });
      shot = res.screenshotData || null;
      if (!shot) await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(shot, 'beginFrame returned no screenshotData');
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });

// F36 regression (found live on dusk.bot, phase 6): sampleTimeline
// referenced an out-of-scope `localNotes` when an entry's effect clock
// never appeared (stalled null clocks). A plan with an unmatchable target
// must drain to the declared-easing note, not throw ReferenceError.
test('sampleTimeline: unreadable clocks note and drain, no throw', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    try {
      handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'frames' });
    } catch (e) {
      console.log(`SKIP frames test: ${e.message}`);
      return;
    }
    const { cdp } = handle;
    try { await cdp.send('HeadlessExperimental.enable'); } catch {}
    try {
      await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', waitForNavigation: false });
    } catch {}
    try {
      await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 30000, waitForNavigation: false });
    } catch {}
    const notes = [];
    const plan = [{
      entry: { id: 'ghost', tracks: [{ prop: 'opacity', unit: null, keys: [[0, 0], [1, 1]], easing: { type: 'linear' } }], targets: [{ selector: '#no-such-element' }], delay: 0 },
      match: { target: { selector: '#no-such-element' } },
      start: 0, end: 1000, periodMs: 1000, capped: false, iters: 1, offs: [0, 1],
    }];
    const { samples, slices } = await sampleTimeline({ cdp, page: handle.page, state: handle.state, plan, notes });
    assert.ok(slices >= 0);
    assert.ok(notes.some((n) => /no readable clock for ghost/.test(n)), `stall noted, got: ${notes.join(' | ')}`);
    assert.ok(!samples.get('ghost|0')?.length, 'no samples for the ghost read');
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });

// F67: frame-sheet framing on a smooth-scroll page with an infinite scaleY
// loop below the fold (omniroute kf:viz-squeeze shape). (a) Every sheet cell
// must crop the same orange element: the scroll to the target has to be
// instant (behavior:instant + scroll-behavior:auto) with scrollY verified
// settled, and the region must cover the full cycle (a mid-squeeze-only box
// is ~1/3 tall, so tall phases get clipped to half-height cells). (b) The
// sheet cap fills from present entries: missing selectors listed first must
// not eat the cap.
test('frame sheets: smooth-scroll scaleY loop crops the same element in every cell, cap fills from present', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    try {
      handle = await openPage(`http://127.0.0.1:${port}/frame-sheets.html`, { kind: 'frames' });
    } catch (e) {
      console.log(`SKIP frames test: ${e.message}`);
      return;
    }
    const { cdp } = handle;
    try { await cdp.send('HeadlessExperimental.enable'); } catch {}
    const { captureSheets } = await import('../lib/motion/frames-sheets.mjs');
    const mkEntry = (id, sel) => ({
      id, trigger: { type: 'loop', period: 2.4 }, duration: 2.4,
      tracks: [{
        prop: 'scaleY', unit: null, keys: [[0, 1], [0.5, 0.3], [1, 1]],
        easing: { type: 'linear' }, segments: [{ from: 0, to: 1, easing: { type: 'linear' } }],
      }],
      targets: [{ selector: sel }],
    });
    // Missing selectors first: with the cap applied before filtering, a cap
    // of 1 would slice only the missing entry and produce 0 sheets.
    const entries = [mkEntry('kf:missing-1', '#no-such-1'), mkEntry('kf:missing-2', '#no-such-2'), mkEntry('kf:squeeze', '#squeeze')];
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-sheets-'));
    const meta = await captureSheets({ cdp, page: handle.page, entries, outDir, sheetCap: 1 });
    const ids = meta.map((m) => m.id);
    assert.ok(ids.includes('kf:squeeze'), `cap must fill from present entries, got sheets for: ${ids.join(', ') || '(none)'}`);
    assert.equal(meta.length, 1, `cap 1 fills with the one present entry, got ${meta.length}`);
    const m = meta.find((x) => x.id === 'kf:squeeze');
    const sheetFile = path.join(outDir, m.frames);
    const img = PNG.sync.read(fs.readFileSync(sheetFile));
    const K = m.count;
    const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
    // Cell geometry mirrors tileCrops: 360-wide cells, H from the sheet dims,
    // 4 px tile padding.
    const Hc = Math.round(m.dims[1] / rows) - 4;
    assert.ok(Hc >= 150, `cell height covers the full (unsqueezed) phase, got Hc=${Hc} (mid-squeeze-only box is ~87)`);
    const px = (x, y) => {
      const xi = Math.max(0, Math.min(img.width - 1, x)), yi = Math.max(0, Math.min(img.height - 1, y));
      const i = (yi * img.width + xi) * 4;
      return [img.data[i], img.data[i + 1], img.data[i + 2]];
    };
    const isOrange = ([r, g, b]) => r > 200 && g > 40 && g < 150 && b < 90;
    const cellCenter = (c, r) => [Math.round(c * (360 + 4) + 4 + 180), Math.round(r * (Hc + 4) + 4 + Hc / 2)];
    for (let k = 0; k < K; k++) {
      const c = k % cols, r = Math.floor(k / cols);
      const [cx, cy] = cellCenter(c, r);
      // Average a 5x5 patch so scaling/anti-aliasing can't flake the assert.
      let n = 0; const acc = [0, 0, 0];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const [R, G, B] = px(cx + dx, cy + dy);
        acc[0] += R; acc[1] += G; acc[2] += B; n++;
      }
      const avg = acc.map((v) => v / n);
      assert.ok(isOrange(avg), `cell ${k} crops the orange target, got rgb(${avg.map((v) => Math.round(v)).join(',')}) at (${cx},${cy})`);
    }
    fs.rmSync(outDir, { recursive: true, force: true });
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });
