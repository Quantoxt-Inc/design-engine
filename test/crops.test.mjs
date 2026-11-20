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
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractComponents } from '../lib/tokens/components.mjs';
import { snapshotAndStitch, cropAligned, isBlankPng, pageBg } from '../lib/tokens/align.mjs';
import { boxState } from '../lib/tokens/components.mjs';
import { PNG } from 'pngjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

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

// ---- F64: visual-container climb must not over-apply (treg cmp-14) ----

test('F64: buttons in a content-rich hero crop as buttons; clean footer columns keep the panel', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/hero-button.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-hero-'));
  try {
    const { rows, png } = await snapshotAndStitch(handle, path.join(tmp, 'hero.png'));
    const { components, components_minor } = extractComponents(rows, {});
    const all = [...components, ...components_minor];
    // Two transparent ghost links in the hero: interactive, so they never
    // climb (old code expanded them to the whole 1440x292 hero).
    const btns = all.find((c) => c.name === 'button' && c.count === 2 && c.bbox[1] < 500);
    assert.ok(btns, 'hero ghost-button pair clusters');
    assert.ok(!btns.crop_box, 'interactive cluster keeps its own box');
    // Two tag spans in the same hero: the hero holds h1/p/links besides
    // them (foreign content) and is ~10x their height, so no climb.
    const tags = all.find((c) => c.count === 2 && c.fingerprint.tag === 'span');
    assert.ok(tags, 'hero tag pair clusters');
    assert.ok(!tags.crop_box, 'text cluster in a content-rich hero keeps its own box');
    // The clean footer (only the two link columns) still climbs to the panel.
    const cols = all.find((c) => c.count === 2
      && JSON.stringify(c.fingerprint.kids) === JSON.stringify(['a', 'a', 'a', 'a']));
    assert.ok(cols, 'footer link columns cluster');
    assert.ok(cols.crop_box, 'clean footer panel still climbs');
    assert.ok(cols.crop_box[2] >= 1400, `container is full-bleed, w=${cols.crop_box[2]}`);
    // Evidence: the button crop is the button (hero wash), the panel crop
    // is the dark footer — with the 2 px bleed the fractions stay dominant.
    const { crops } = cropAligned(png, [
      { id: 'btn', bbox: btns.bbox },
      { id: 'panel', bbox: cols.crop_box },
    ]);
    assert.equal(crops.length, 2);
    assert.ok(fraction(crops[0].png, '#f4f1ea') > 0.5, 'button crop is mostly the hero wash');
    assert.ok(fraction(crops[1].png, '#101014') > 0.5, 'panel crop is mostly the footer colour');
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

test('F64: sticky header does not offset deep link crops', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/sticky-link.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-sticky-'));
  try {
    const { rows, png } = await snapshotAndStitch(handle, path.join(tmp, 'sticky.png'));
    const { components, components_minor } = extractComponents(rows, {});
    const all = [...components, ...components_minor];
    const head = all.find((c) => c.count === 3 && c.fingerprint.tag === 'a');
    assert.ok(head, 'sticky header links cluster');
    const deep = all.find((c) => c.count === 2 && c.fingerprint.tag === 'a');
    assert.ok(deep, 'deep links cluster');
    assert.ok(deep.bbox[1] > 1800, `deep links are below the fold (y=${deep.bbox[1]}), in hidden-sticky tiles`);
    const { crops, skipped } = cropAligned(png, [head, deep]);
    assert.deepEqual(skipped, []);
    assert.equal(crops.length, 2);
    assert.ok(fraction(crops[0].png, '#b4231d') > 0.5, 'header crop is mostly the link colour');
    assert.ok(fraction(crops[1].png, '#1a7a2e') > 0.5, 'deep crop is mostly the link colour');
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

// ---- F64: blank check tuned on the saved treg crops ----

test('F64: blank check keeps the logo row, drops the empty bar (saved treg PNGs)', () => {
  const keep = PNG.sync.read(fs.readFileSync(path.join(HERE, '..', 'fixtures', 'blank-keep.png')));
  const drop = PNG.sync.read(fs.readFileSync(path.join(HERE, '..', 'fixtures', 'blank-drop.png')));
  assert.equal(keep.width, 131, 'keep fixture is the saved cmp-36 crop');
  assert.equal(drop.width, 248, 'drop fixture is the saved cmp-6 crop');
  // Against the page background (white): the logo row varies (glyphs),
  // the grey bar is uniform background showing through.
  assert.ok(!isBlankPng(keep, { bg: [255, 255, 255] }), 'logo row (cmp-36) is kept');
  assert.ok(isBlankPng(drop, { bg: [255, 255, 255] }), 'empty grey bar (cmp-6) is dropped');
  // A uniform solid accent far from the page background is real content.
  const red = new PNG({ width: 120, height: 32 });
  for (let i = 0; i < red.data.length; i += 4) {
    red.data[i] = 180; red.data[i + 1] = 35; red.data[i + 2] = 29; red.data[i + 3] = 255;
  }
  assert.ok(!isBlankPng(red, { bg: [255, 255, 255] }), 'solid accent button is kept');
  // pageBg finds the dominant (background) colour of a stitch.
  const stitch = new PNG({ width: 200, height: 100 });
  for (let i = 0; i < stitch.data.length; i += 4) {
    stitch.data[i] = 255; stitch.data[i + 1] = 255; stitch.data[i + 2] = 255; stitch.data[i + 3] = 255;
  }
  assert.deepEqual(pageBg(stitch), [255, 255, 255]);
});

// ---- F60: marquee crop sliver (treg logo row) ----

test('F60/marquee: logo in a transform-animated track crops without the neighbour sliver (marquee.html)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/marquee.html`, { kind: 'live' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-marquee-'));
  try {
    const { rows, png } = await snapshotAndStitch(handle, path.join(tmp, 'marquee.png'));
    const { components, components_minor } = extractComponents(rows, {});
    const all = [...components, ...components_minor];
    const logos = all.find((c) => c.count === 6);
    assert.ok(logos, 'six marquee logos cluster');
    assert.ok(!logos.cropSkip, 'frozen marquee logos keep their crops');
    const { crops, skipped } = cropAligned(png, [logos]);
    assert.deepEqual(skipped, []);
    assert.equal(crops.length, 1);
    const crop = crops[0].png;
    // The rep's own colour dominates; the neighbour logo (the sliver treg
    // showed) is confined to the 2 px bleed at most.
    const own = logos.tokens.bg;
    assert.ok(own === '#b4231d' || own === '#1a7a2e', `rep bg is a logo colour, got ${own}`);
    const other = own === '#b4231d' ? '#1a7a2e' : '#b4231d';
    const fOwn = fraction(crop, own), fOther = fraction(crop, other);
    assert.ok(fOwn > 0.8, `crop mostly own colour, got ${fOwn}`);
    assert.ok(fOther < 0.05, `no neighbour sliver, got ${fOther}`);
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

test('F60: freezeAnimations pauses clocks, resumeAnimations restarts them (marquee.html)', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/marquee.html`, { kind: 'live' });
  try {
    const { freezeAnimations, resumeAnimations } = await import('../lib/browser.mjs');
    const trackX = () => handle.page.evaluate(() => document.querySelector('.track').getBoundingClientRect().x);
    await trackX();
    const fr = await freezeAnimations(handle.page);
    assert.ok(fr.waapi >= 1, `track WAAPI paused (${fr.waapi})`);
    // The freeze contract (browser.mjs): after pausing, the compositor
    // drains at most one in-flight frame (~17 ms of motion), so the caller
    // must wait ~300 ms before measuring. Read x1 only after the drain.
    await new Promise((r) => setTimeout(r, 300));
    const x1 = await trackX();
    await new Promise((r) => setTimeout(r, 400));
    const x2 = await trackX();
    assert.ok(Math.abs(x2 - x1) < 2, `frozen track does not move (${x1} -> ${x2})`);
    await resumeAnimations(handle.page);
    await new Promise((r) => setTimeout(r, 400));
    const x3 = await trackX();
    assert.ok(Math.abs(x3 - x2) > 50, `resumed track moves again (${x2} -> ${x3})`);
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 180000 });

// ---- F64: climb-guard unit cases (no browser) ----

function synRow(over = {}) {
  return mkRow({ bounds: [0, 0, 100, 20], ...over });
}

test('F64: climb guards — interactive, height growth, foreign content', () => {
  const opaqueBg = (hex) => ({ 'background-color': hex });
  const pad40 = { 'padding-top': '40px', 'padding-right': '40px', 'padding-bottom': '40px', 'padding-left': '40px' };

  // Interactive pair in a small panel: old code climbs (union ratio ~7x),
  // new code refuses (members are links).
  const panelA = synRow({ tag: 'section', text: '', bounds: [0, 0, 600, 120], styles: { ...opaqueBg('rgb(244, 241, 234)'), ...pad40 } });
  const link = (x) => synRow({ tag: 'a', bounds: [x, 40, 180, 30], parentRow: panelA });
  const la1 = link(40), la2 = link(260);
  const ra = extractComponents([panelA, la1, la2], {});
  const ca = [...ra.components, ...ra.components_minor].find((c) => c.count === 2);
  assert.ok(ca, 'link pair clusters');
  assert.ok(!ca.crop_box, 'interactive pair never climbs');

  // Tall container vs short divs: height grows 5x, so no climb even
  // though the pair is non-interactive and the panel is clean.
  const panelB = synRow({ tag: 'section', text: '', bounds: [0, 0, 600, 150], styles: { ...opaqueBg('rgb(244, 241, 234)'), ...pad40 } });
  const col = (x) => {
    const d = synRow({ tag: 'div', text: '', bounds: [x, 40, 112, 30], parentRow: panelB });
    const s1 = synRow({ tag: 'span', text: '', bounds: [x, 40, 50, 30], parentRow: d });
    const s2 = synRow({ tag: 'span', text: '', bounds: [x + 56, 40, 50, 30], parentRow: d });
    return [d, s1, s2];
  };
  const [b1, ...b1kids] = col(40), [b2, ...b2kids] = col(200);
  const rb = extractComponents([panelB, b1, b2, ...b1kids, ...b2kids], {});
  const cb = [...rb.components, ...rb.components_minor].find((c) => c.count === 2 && c.fingerprint.tag === 'div');
  assert.ok(cb, 'div pair clusters');
  assert.ok(!cb.crop_box, '5x height growth refuses the climb');

  // Clean panel with short columns: climbs (control).
  const panelC = synRow({ tag: 'section', text: '', bounds: [0, 1000, 1000, 200], styles: { ...opaqueBg('rgb(16, 16, 20)'), ...pad40 } });
  const cc = (x) => {
    const d = synRow({ tag: 'div', text: '', bounds: [x, 1070, 112, 120], parentRow: panelC });
    const kids = [0, 1, 2, 3].map((i) => synRow({ tag: 'a', text: `l${i}`, bounds: [x, 1070 + i * 30, 112, 28], parentRow: d }));
    return [d, ...kids];
  };
  const [c1, ...c1kids] = cc(40), [c2, ...c2kids] = cc(200);
  const rc = extractComponents([panelC, c1, c2, ...c1kids, ...c2kids], {});
  const ccc = [...rc.components, ...rc.components_minor].find((c) => c.count === 2 && c.fingerprint.tag === 'div');
  assert.ok(ccc && ccc.crop_box, 'clean panel still climbs');

  // Same panel with a big foreign heading: the heading's area exceeds a
  // quarter of the panel, so the climb is refused.
  const h1 = synRow({ tag: 'h1', text: 'Foreign heading fills the panel', bounds: [40, 1004, 920, 60], parentRow: panelC });
  const rd = extractComponents([panelC, c1, c2, ...c1kids, ...c2kids, h1], {});
  const cd = [...rd.components, ...rd.components_minor].find((c) => c.count === 2 && c.fingerprint.tag === 'div');
  assert.ok(cd, 'div pair still clusters with foreign content present');
  assert.ok(!cd.crop_box, 'foreign content refuses the climb');
});
