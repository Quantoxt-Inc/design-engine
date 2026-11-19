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
import { PNG } from 'pngjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));
const noAt = (t) => { const c = JSON.parse(JSON.stringify(t)); delete c.captured_at; return c; };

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

test('states.html matches states.expected.json', async () => {
  const { handle, sheets, close } = await openFixture('states.html');
  try {
    const { states } = await fixtureStates(handle, sheets);
    const got = noAt({ states }).states;
    assert.deepEqual(got, expected('states').states);
    // Exact states for every interactive with author rules.
    assert.ok(got['#cta'].hover && got['#cta'].focus && got['#cta'].active, 'cta states missing');
    assert.equal(got['#cta'].transition, 'background-color 0.15s ease');
    assert.ok(got['a.navlink'].hover && !got['a.navlink'].focus, 'link should only have author hover');
    assert.ok(got['#email'].disabled, 'enabled input must show author :disabled');
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 120000 });

test('components.html: banner hidden, clusters found', async () => {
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
    const { components } = extractComponents(rows, { states, extra: overlayComponents(overlays) });
    assert.deepEqual(noAt({ components }).components, expected('components').components);
  } finally {
    await handle.close();
    await close();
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
