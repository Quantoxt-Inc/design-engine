// F28: component crops must come from a screenshot taken in the same layout
// state as the snapshot. The fixture puts a button below two viewports;
// the test shifts the layout (simulating lazy content) between a stale
// snapshot and the screenshot, then proves the naive crop misses while
// snapshotAndStitch (fresh rows + fresh stitch) hits the button's pixels.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractComponents } from '../lib/tokens/components.mjs';
import { snapshotAndStitch, cropAligned } from '../lib/tokens/align.mjs';
import { PNG } from 'pngjs';
import { serve } from './helpers/server.mjs';

const BTN = '#b4231d';

function hexAt(png, x, y) {
  const i = (Math.round(y) * png.width + Math.round(x)) * 4;
  const px = [png.data[i], png.data[i + 1], png.data[i + 2]];
  return '#' + px.map((v) => v.toString(16).padStart(2, '0')).join('');
}

// Fraction of pixels exactly equal to hex (solid-colour elements dominate).
function fraction(png, hex) {
  let n = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const h = '#' + [png.data[i], png.data[i + 1], png.data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    if (h === hex) n++;
  }
  return n / (png.width * png.height);
}

function centerOf(bbox) {
  return [bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2];
}

test('F49: crops below the fold align with element boxes (crop-align.html)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/crop-align.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-cropalign-'));
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 600));
    const shotPath = path.join(tmp, 'aligned.png');
    const { rows, png } = await snapshotAndStitch(handle, shotPath);
    const byId = new Map(rows.map((r) => [r.attrs?.id, r]));
    const pairs = [
      ['pair1a', '#b4231d'],
      ['pair2a', '#1a7a2e'],
      ['pair3a', '#1a3a7a'],
    ];
    for (const [id] of pairs) {
      const row = byId.get(id);
      assert.ok(row, `row ${id} present`);
      assert.ok(row.bounds[1] >= 0, `${id} has a page-space box`);
    }
    // pair2 sits below the first fold, pair3 near the bottom of the page.
    assert.ok(byId.get('pair2a').bounds[1] > 900, 'pair2 below the fold');
    assert.ok(byId.get('pair3a').bounds[1] > 2000, 'pair3 deep on the page');
    const { crops, skipped } = cropAligned(png, pairs.map(([id]) => ({ id, bbox: byId.get(id).bounds })));
    assert.deepEqual(skipped, []);
    assert.equal(crops.length, 3);
    for (const [id, hex] of pairs) {
      const crop = crops.find((c) => c.id === id);
      assert.ok(crop, `crop ${id} produced`);
      assert.ok(fraction(crop.png, hex) > 0.5, `${id} crop is mostly its own colour`);
    }
    // The six buttons also cluster as one component (3 colour variants).
    const { components, components_minor } = extractComponents(rows, {});
    const btns = [...components, ...components_minor].find((c) => c.count === 6);
    assert.ok(btns, 'below-fold buttons cluster with the top pair');
    assert.equal(btns.variants.length, 3);
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

test('crops below two viewports match the element after a layout shift (F28)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/crops.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-crops-'));
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 600));
    const staleRows = await captureSnapshotTable(handle.cdp);
    const stale = extractComponents(staleRows, {});
    const target = [...stale.components, ...stale.components_minor]
      .find((c) => c.name === 'button' && c.bbox[1] > 1800);
    assert.ok(target, 'expected a button component below two viewports');
    assert.ok(target.bbox[1] > 1800 && target.bbox[1] < 2400, `sanity: bbox y=${target.bbox[1]}`);

    // Simulate lazy content shifting the page: 400 px banner at the top.
    await handle.page.evaluate(() => {
      const d = document.createElement('div');
      d.style.cssText = 'height:400px;background:#ffffff';
      document.body.prepend(d);
    });
    await new Promise((r) => setTimeout(r, 400));

    // Naive path (stale snapshot coordinates + fresh screenshot) misses.
    const naivePath = path.join(tmp, 'naive.png');
    const { captureFullPage } = await import('../lib/browser.mjs');
    await captureFullPage(handle, naivePath, {});
    const naivePng = PNG.sync.read(fs.readFileSync(naivePath));
    const naiveCrop = cropAligned(naivePng, [target]);
    assert.equal(naiveCrop.crops.length, 1);
    // The button is mostly solid red; the stale crop shows background.
    assert.ok(fraction(naiveCrop.crops[0].png, BTN) < 0.1,
      'stale bbox should miss after the shift');

    // Aligned path: fresh rows + fresh stitch in one layout state.
    const alignedPath = path.join(tmp, 'aligned.png');
    const { rows } = await snapshotAndStitch(handle, alignedPath);
    const fresh = extractComponents(rows, {});
    const freshTarget = [...fresh.components, ...fresh.components_minor]
      .find((c) => c.name === 'button' && c.bbox[1] > 1800);
    assert.ok(freshTarget, 'button component survives the shift in fresh rows');
    assert.ok(Math.abs(freshTarget.bbox[1] - (target.bbox[1] + 400)) < 4,
      `fresh bbox tracks the shift: ${freshTarget.bbox[1]} vs ${target.bbox[1] + 400}`);
    const alignedPng = PNG.sync.read(fs.readFileSync(alignedPath));
    const { crops, skipped } = cropAligned(alignedPng, [freshTarget]);
    assert.deepEqual(skipped, []);
    assert.equal(crops.length, 1);
    const cc = crops[0].png;
    assert.ok(fraction(cc, BTN) > 0.5, 'aligned crop is mostly the button colour');
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });
