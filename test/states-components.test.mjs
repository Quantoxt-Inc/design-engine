import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage, detectAndHideOverlays } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractStates } from '../lib/tokens/states.mjs';
import { extractComponents, overlayComponents, cropRegions } from '../lib/tokens/components.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { assertSubset } from './helpers/assert.mjs';
import { PNG } from 'pngjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));

async function openFixture(name) {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/${name}`, { kind: 'live' });
  const sheets = await collectStyleSheets(handle);
  return { handle, sheets, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function fixtureStates(handle, sheets) {
  const rows = await captureSnapshotTable(handle.cdp);
  const { states, coverage } = await extractStates(handle.cdp, handle.page, rows, sheets);
  // Fixtures are small: the timebox must never trigger here.
  assert.equal(coverage.stopped, false);
  assert.equal(coverage.forced, coverage.candidates);
  return { rows, states };
}

test('states.html matches hand-written states.expected.json (subset)', async () => {
  const { handle, sheets, close } = await openFixture('states.html');
  try {
    const { states } = await fixtureStates(handle, sheets);
    assertSubset({ states }, expected('states'));
    // Exact states for every interactive with author rules.
    assert.ok(states['#cta'].hover && states['#cta'].focus && states['#cta'].active, 'cta states missing');
    assert.equal(states['#cta'].transition, 'background-color 0.15s ease');
    assert.ok(states['a.navlink'].hover && !states['a.navlink'].focus, 'link should only have author hover');
    assert.ok(states['#email'].disabled, 'enabled input must show author :disabled');
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 120000 });

test('components.html: banner hidden, hand-written clusters (subset)', async () => {
  const { handle, sheets, close } = await openFixture('components.html');
  try {
    const rows = await captureSnapshotTable(handle.cdp);
    const overlays = await detectAndHideOverlays(handle.page);
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].reason, 'known-tool');
    // Only the banner hides; cards, buttons and nav stay visible.
    const vis = await handle.page.evaluate(() => {
      const get = (sel) => {
        const el = document.querySelector(sel);
        return el && getComputedStyle(el).display !== 'none' ? 'visible' : 'hidden';
      };
      return {
        banner: get('#onetrust-banner-sdk'),
        card: get('.card'),
        primary: get('.btn.primary'),
        nav: get('nav'),
      };
    });
    assert.deepEqual(vis, { banner: 'hidden', card: 'visible', primary: 'visible', nav: 'visible' });
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets);
    const { components, components_minor } = extractComponents(rows, { states, extra: overlayComponents(overlays) });
    assertSubset({ components, components_minor }, expected('components'));
    // Load-bearing structure, hand-verified against the fixture.
    const byId = Object.fromEntries([...components, ...components_minor].map((c) => [c.id, c]));
    assert.equal(byId['cmp-6'].variants.length, 2);
    assert.ok((byId['cmp-6'].states || '').includes('btn.primary'), 'button cluster links its hover state');
    assert.ok(byId['overlay-1'] && byId['overlay-1'].name === 'consent-banner', 'banner recorded as component');
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 120000 });

test('F49: a CTA panel and stacked links are not nav; a header link row is', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/nav-cta.html`, { kind: 'live' });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 600));
    const rows = await captureSnapshotTable(handle.cdp);
    const { components } = extractComponents(rows, {});
    const navs = components.filter((c) => c.name === 'nav');
    // Exactly one nav: the top link row. The CTA header (2 links, y>2000)
    // and the stacked-links header (no row) are rejected.
    assert.equal(navs.length, 1, `one nav, got ${JSON.stringify(navs.map((c) => [c.id, c.bbox, c.items]))}`);
    assert.equal(navs[0].items, 4);
    assert.ok(navs[0].bbox[1] < 200, 'the kept nav lives in the header region');
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });

test('cropRegions clips to the image and skips empty regions', () => {
  const png = new PNG({ width: 100, height: 100 });
  png.data.fill(7);
  const out = cropRegions(png, [
    { id: 'a', bbox: [10, 10, 20, 20] },
    { id: 'b', bbox: [90, 90, 50, 50] },
    { id: 'c', bbox: [200, 200, 10, 10] },
    { id: 'd', bbox: [0, 0, 0, 5] },
  ]);
  assert.deepEqual(out.map((o) => [o.id, o.png.width, o.png.height]), [['a', 20, 20], ['b', 10, 10]]);
  assert.equal(out[0].png.data[0], 7);
});
