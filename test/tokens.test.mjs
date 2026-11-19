import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { typeScale } from '../lib/tokens/type.mjs';
import { extractContainers, bodyGutter, extractEffects } from '../lib/tokens/shape.mjs';
import { VAR_USE_SCRIPT } from '../lib/tokens/vars.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { captureDarkSnapshot } from '../lib/tokens/themes.mjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));

import { assertSubset } from './helpers/assert.mjs';

async function fixtureData(path, widths = [1440]) {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/${path}`, { kind: 'live' });
  try {
    const snaps = {};
    for (const w of widths) {
      await handle.page.setViewportSize({ width: w, height: 900 });
      await new Promise((r) => setTimeout(r, 500));
      snaps[w] = await captureSnapshotTable(handle.cdp);
    }
    const sheets = await collectStyleSheets(handle);
    const vu = await handle.page.evaluate(VAR_USE_SCRIPT);
    const close = () => new Promise((resolve) => server.close(resolve));
    return { handle, close, snaps, sheets, vu };
  } catch (e) {
    await handle.close();
    await new Promise((r) => server.close(r));
    throw e;
  }
}

test('tokens.html matches hand-written tokens.expected.json (subset)', async () => {
  const { handle, close, snaps, sheets, vu } = await fixtureData('tokens.html', [1440, 768, 375]);
  try {
    const t = extractTokens({
      site: 'tokens', capturedAt: 'x', widths: [1440, 768, 375],
      rows1440: snaps[1440], rows768: snaps[768], rows375: snaps[375], rowsDark: null,
      styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed,
    });
    assertSubset(t, expected('tokens'));
    // Exact colour set by construction: the fixture declares #0b0b0f, #ffffff,
    // #ff5c00, #e5e5e5 (+ default black text) and hides #123456/#654321.
    const hexes = new Set(t.colors.map((c) => c.hex));
    for (const h of ['#0b0b0f', '#ffffff', '#ff5c00', '#e5e5e5', '#000000']) assert.ok(hexes.has(h), `missing colour ${h}`);
    assert.ok(!hexes.has('#123456') && !hexes.has('#654321'), 'hidden colour leaked');
    // Known areas by construction: 1440×100 header, 200×200 accent box.
    const byHex = Object.fromEntries(t.colors.map((c) => [c.hex, c]));
    assert.equal(byHex['#0b0b0f'].uses.surface, 144000);
    assert.equal(byHex['#ff5c00'].area, 40000);
    // A forced-dark snapshot identical to light means light-only.
    const lightOnly = extractTokens({
      site: 'tokens', capturedAt: 'x', widths: [1440, 768, 375],
      rows1440: snaps[1440], rows768: [], rows375: [], rowsDark: snaps[1440],
      styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed,
    });
    assert.deepEqual(lightOnly.schemes, ['light']);
    assert.ok(lightOnly.dark_note, 'dark_note missing');
    assert.deepEqual(lightOnly.dark_pairs, []);
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 120000 });

async function darkFixture(name, site) {
  // Same dark flow as the pipeline (F24): emulate + theme-class toggles.
  const { handle, close, snaps, sheets, vu } = await fixtureData(name, [1440]);
  try {
    const d = await captureDarkSnapshot(handle, sheets);
    const t = extractTokens({
      site, capturedAt: 'x', widths: [1440],
      rows1440: snaps[1440], rows768: [], rows375: [], rowsDark: d.rows,
      styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed, darkVars: d.computed,
    });
    assertSubset(t, expected(site));
    return t;
  } finally {
    await handle.close();
    await close();
  }
}

test('dark.html matches hand-written dark.expected.json (subset)', async () => {
  const t = await darkFixture('dark.html', 'dark');
  // Exact light cluster areas by construction: 1440×100 header, 200×200 box.
  const byHex = Object.fromEntries(t.colors.map((c) => [c.hex, c]));
  assert.equal(byHex['#0b0b0f'].uses.surface, 144000);
  assert.equal(byHex['#ff5c00'].area, 40000);
}, { timeout: 120000 });

test('dark-class.html: class-only path yields dark schemes (F24)', async () => {
  // No @media block in this fixture: only the .dark class path can darken.
  const t = await darkFixture('dark-class.html', 'dark-class');
  assert.deepEqual(t.schemes, ['light', 'dark']);
  assert.ok(t.dark_pairs.some((p) => p.light === '#0b0b0f' && p.dark === '#1a1a1e'), 'class-driven bg flip missing');
}, { timeout: 120000 });

test('typeScale detects an even ratio, null otherwise', () => {
  assert.deepEqual(typeScale([{ size: 16 }, { size: 20 }, { size: 25 }]), { steps: [16, 20, 25], ratio: 1.25, minor: [] });
  assert.equal(typeScale([{ size: 16 }, { size: 24 }, { size: 32 }]).ratio, null);
});

test('typeScale clusters sub-pixel sizes, demotes < 1% chars to minor (F29)', () => {
  const groups = [
    { size: 8, chars: 500 }, { size: 8.8, chars: 400 }, { size: 8.96, chars: 300 },
    { size: 9, chars: 200 }, { size: 9.28, chars: 100 }, { size: 32, chars: 500 },
    { size: 12.4, chars: 1 },
  ];
  const s = typeScale(groups);
  assert.equal(s.steps.length, 3); // 8, ~9.0 cluster, 32
  assert.ok(s.steps[0] === 8 && s.steps[2] === 32);
  assert.ok(Math.abs(s.steps[1] - 9.01) < 0.1);
  assert.equal(s.minor.length, 1);
  assert.equal(s.minor[0].size, 12.4);
});

const row = (tag, styles, bounds = [0, 0, 100, 100], text = '') => ({ tag, styles, bounds, text });

test('containers, gutters and effects from synthetic rows', () => {
  const rows = [
    row('div', { display: 'block', visibility: 'visible', opacity: '1', 'max-width': '1200px' }, [0, 0, 1200, 800]),
    row('div', { display: 'block', visibility: 'visible', opacity: '1', 'max-width': '720px' }, [0, 0, 720, 400]),
    row('div', { display: 'block', visibility: 'visible', opacity: '0.5', 'backdrop-filter': 'blur(8px)', 'mix-blend-mode': 'multiply', 'z-index': '10' }, [0, 0, 50, 50]),
    row('div', { display: 'none', 'max-width': '9999px' }, [0, 0, 9999, 10]),
    row('body', { display: 'block', visibility: 'visible', opacity: '1', 'padding-left': '24px', 'padding-right': '24px' }, [0, 0, 1440, 900]),
  ];
  assert.deepEqual(extractContainers(rows), [{ px: 1200, n: 1 }, { px: 720, n: 1 }]);
  assert.equal(bodyGutter(rows), 24);
  const fx = extractEffects(rows);
  assert.deepEqual(fx.opacity, [{ v: '0.5', n: 1 }]);
  assert.deepEqual(fx.backdropFilter, [{ v: 'blur(8px)', n: 1 }]);
  assert.deepEqual(fx.blendModes, [{ v: 'multiply', n: 1 }]);
  assert.deepEqual(fx.zIndex, [{ v: '10', n: 1 }]);
});
