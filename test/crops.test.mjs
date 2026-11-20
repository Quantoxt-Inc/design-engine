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
import { snapshotAndStitch, cropAligned, isBlankPng } from '../lib/tokens/align.mjs';
import { boxState } from '../lib/tokens/components.mjs';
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

// ---- F58: transient/hidden boxes skip crops; blank regions drop ----

const baseStyles = () => ({
  display: 'block', visibility: 'visible', opacity: '1',
  'background-color': 'rgba(0, 0, 0, 0)', color: 'rgb(20, 20, 20)',
  'font-family': 'Arial', 'font-size': '16px', 'font-weight': '400',
  'border-top-width': '0px', 'border-top-style': 'none',
  'border-top-left-radius': '0px',
  'padding-top': '0px', 'padding-right': '0px',
  'padding-bottom': '0px', 'padding-left': '0px',
  transform: 'none', 'animation-name': 'none', 'animation-iteration-count': '1',
});

let nodeSeq = 1000;
function mkRow(over = {}) {
  const n = nodeSeq++;
  return {
    tag: 'a', attrs: {}, styles: baseStyles(),
    bounds: [10, 10, 120, 24], text: 'item', nodeIndex: n,
    parentRow: null, backendNodeId: n,
    ...over,
    styles: { ...baseStyles(), ...(over.styles || {}) },
  };
}

test('F58: boxState flags hidden ancestors and infinite transform animations', () => {
  assert.equal(boxState(mkRow()), null, 'plain row is stable');
  const hiddenParent = mkRow({ styles: { opacity: '0' } });
  const child = mkRow({ parentRow: hiddenParent });
  assert.equal(boxState(child), 'hidden-at-capture', 'opacity:0 ancestor hides the box');
  const mover = mkRow({
    styles: {
      transform: 'matrix(1, 0, 0, 1, 60, 0)',
      'animation-name': 'ticker', 'animation-iteration-count': 'infinite',
    },
  });
  assert.equal(boxState(mover), 'transform-animated', 'running marquee transform is transient');
  const settled = mkRow({ styles: { transform: 'matrix(1, 0, 0, 1, 60, 0)' } });
  assert.equal(boxState(settled), null, 'static translate without animation is stable');
});

test('F58: extractComponents prefers a stable rep and skips crops for fully transient clusters', () => {
  const hiddenParent = mkRow({ tag: 'div', text: '', styles: { opacity: '0' } });
  const hid1 = mkRow({ parentRow: hiddenParent });
  const hid2 = mkRow({ parentRow: hiddenParent, bounds: [10, 40, 120, 24] });
  const { components } = extractComponents([hiddenParent, hid1, hid2], {});
  assert.equal(components.length, 1);
  assert.equal(components[0].cropSkip, 'hidden-at-capture');
  assert.ok(components[0].bbox, 'transient cluster keeps its inventory entry');

  // One stable member rescues the cluster: rep comes from it, no skip.
  const ok = mkRow({ bounds: [10, 70, 120, 24] });
  const mixed = extractComponents([hiddenParent, hid1, hid2, ok], {});
  assert.equal(mixed.components.length, 1);
  assert.ok(!mixed.components[0].cropSkip, 'stable member becomes the rep');
});

test('F58 follow-up: a link-column cluster crops its visual container', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/component-panel.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-panel-'));
  try {
    const { rows, png } = await snapshotAndStitch(handle, path.join(tmp, 'panel.png'));
    const { components, components_minor } = extractComponents(rows, {});
    const all = [...components, ...components_minor];
    // The two .col divs cluster (same padding, same [a,a,a,a] children).
    const cols = all.find((c) => c.count === 2
      && JSON.stringify(c.fingerprint.kids) === JSON.stringify(['a', 'a', 'a', 'a']));
    assert.ok(cols, 'link columns cluster');
    assert.ok(Math.abs(cols.bbox[2] - 112) < 8, `rep is the narrow column, w=${cols.bbox[2]}`);
    assert.ok(cols.crop_box, 'cluster carries the visual container box');
    assert.ok(cols.crop_box[2] >= 1400, `container is the full-bleed footer, w=${cols.crop_box[2]}`);
    assert.ok(Math.abs(cols.crop_box[0]) < 4, `container starts at the page edge, x=${cols.crop_box[0]}`);
    assert.ok(cols.crop_box[2] * cols.crop_box[3] <= 25 * 2 * cols.bbox[2] * cols.bbox[3],
      'container is panel-scale, not page-scale');
    // The crop of the container is the dark panel, not a thin slice.
    const { crops } = cropAligned(png, [{ id: cols.id, bbox: cols.crop_box }]);
    assert.equal(crops.length, 1);
    assert.ok(fraction(crops[0].png, '#101014') > 0.5, 'container crop is mostly the panel colour');
    // Negative control: buttons with their own opaque bg never expand, even
    // though both live under body.
    const btns = all.find((c) => c.name === 'button' && c.count === 2);
    assert.ok(btns, 'matching buttons cluster');
    assert.ok(!btns.crop_box, 'self-painted reps keep their own box');
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

test('F58: isBlankPng + dropBlank drop uniform regions, keep real content', () => {
  const solid = new PNG({ width: 248, height: 18 });
  solid.data.fill(248);
  assert.ok(isBlankPng(solid), 'uniform grey bar (treg cmp-6) is blank');
  const varied = new PNG({ width: 112, height: 326 });
  for (let i = 0; i < varied.data.length; i++) varied.data[i] = (i * 7919) % 251;
  assert.ok(!isBlankPng(varied), 'varied region (treg cmp-48) is kept');
  const stitch = new PNG({ width: 300, height: 400 });
  for (let i = 0; i < stitch.data.length; i += 4) {
    stitch.data[i] = 248; stitch.data[i + 1] = 248; stitch.data[i + 2] = 248; stitch.data[i + 3] = 255;
  }
  // Paint text-like variation into one region only: dark cores with a
  // multi-shade antialiased fringe, like real screenshot glyphs.
  const shades = [20, 60, 100, 140, 180, 210];
  for (let y = 200; y < 220; y++) for (let x = 10; x < 130; x++) {
    const i = (y * 300 + x) * 4;
    const edge = Math.min(x - 10, 129 - x, y - 200, 219 - y);
    const v = shades[Math.max(0, Math.min(shades.length - 1, edge))];
    stitch.data[i] = v; stitch.data[i + 1] = v; stitch.data[i + 2] = v; stitch.data[i + 3] = 255;
  }
  const { crops, blank } = cropAligned(stitch, [
    { id: 'empty', bbox: [10, 10, 248, 18] },
    { id: 'content', bbox: [10, 190, 120, 40] },
  ], { dropBlank: true });
  assert.deepEqual(blank, ['empty']);
  assert.deepEqual(crops.map((c) => c.id), ['content']);
});
