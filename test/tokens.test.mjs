import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { typeScale } from '../lib/tokens/type.mjs';
import { extractContainers, bodyGutter, extractEffects } from '../lib/tokens/shape.mjs';
import { VAR_USE_SCRIPT } from '../lib/tokens/vars.mjs';
import { serve } from './helpers/server.mjs';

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
    const sheets = [];
    for (const sh of handle.state.styleSheetAdded) {
      try {
        const { text } = await handle.cdp.send('CSS.getStyleSheetText', { styleSheetId: sh.styleSheetId });
        sheets.push({ url: sh.sourceURL, text });
      } catch {}
    }
    const vu = await handle.page.evaluate(VAR_USE_SCRIPT);
    const close = () => new Promise((resolve) => server.close(resolve));
    return { handle, close, snaps, sheets, vu };
  } catch (e) {
    await handle.close();
    await new Promise((r) => server.close(r));
    throw e;
  }
}

const noAt = (t) => {
  const c = JSON.parse(JSON.stringify(t));
  delete c.captured_at;
  return c;
};

test('tokens.html matches the known answer exactly', async () => {
  const { handle, close, snaps, sheets, vu } = await fixtureData('tokens.html', [1440, 768, 375]);
  try {
    const t = extractTokens({
      site: 'tokens', capturedAt: 'x', widths: [1440, 768, 375],
      rows1440: snaps[1440], rows768: snaps[768], rows375: snaps[375], rowsDark: null,
      styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed,
    });
    const got = noAt(t);
    // Colours: exact hex, areas hand-computed from the fixture CSS.
    assert.deepEqual(got.colors.map((c) => [c.hex, c.area, c.count]), [
      ['#ffffff', 949060, 3],
      ['#0b0b0f', 414140, 9],
      ['#ff5c00', 40000, 1],
      ['#e5e5e5', 11552, 4],
      ['#000000', 32, 2],
    ]);
    assert.deepEqual(got.colors[1], {
      id: 'c2', hex: '#0b0b0f', oklch: [0.152, 0.009, 285.339],
      area: 414140, share: 0.2927, var: '--bg',
      uses: { surface: 144000, shadow: 268800, text: 1340 },
      alphas: [0.12, 0.18, 1], count: 9,
      boxes: [
        [0, 0, 1440, 100],
        [48, 603, 1344, 100], [48, 603, 1344, 100],
        [32, 132, 1376, 67], [32, 199, 1376, 55], [32, 337, 1376, 50],
        [32, 254, 1376, 37], [32, 291, 1376, 28], [32, 319, 1376, 18],
      ],
      boxCount: 9,
    });
    // Vars resolve through the chain; the unused one is listed, not dropped.
    assert.deepEqual(got.vars, {
      '--bg': { value: '#0b0b0f', used_by: 1, props: [] },
      '--surface': { value: '#0b0b0f', used_by: 1, props: [], via: '--bg' },
      '--accent': { value: '#ff5c00', used_by: 2, props: [] },
      '--gap': { value: '8px', used_by: 0, props: [] },
      '--chain-a': { value: '#ff5c00', used_by: 0, props: [], via: '--chain-b' },
      '--chain-b': { value: '#ff5c00', used_by: 1, props: [], via: '--accent' },
      '--unused': { value: '#00ff00', used_by: 0, props: [] },
    });
    // Type: exact sizes, the 5-step scale, fluid clamp fit a=0.025 b=8.
    assert.deepEqual(got.type.map((g) => [g.size, g.weight, g.chars]), [
      [[64, 64, 64], 700, 7],
      [[16, 16, 16], 400, 7],
      [[48, 48, 48], 600, 6],
      [[24, 24, 24], 400, 6],
      [[32, 32, 32], 600, 5],
      [[44, 27.2, 17.375], 700, 5],
    ]);
    assert.deepEqual(got.type_scale, { steps: [16, 24, 32, 44, 48, 64], ratio: null });
    assert.equal(got.fluid.length, 1);
    assert.equal(got.fluid[0].text, 'Fluid');
    assert.deepEqual(got.fluid[0].fit, { a: 0.025, b: 8, err: 0, declared: null });
    // Spacing / shape / breakpoints.
    assert.deepEqual(got.space.base, 8);
    assert.deepEqual(got.space.steps, [8, 16, 24, 32]);
    assert.deepEqual(got.space.gap, [{ v: 16, n: 1 }]);
    assert.deepEqual(got.radii, [{ v: 4, n: 4 }, { v: 8, n: 4 }, { v: 999, n: 4 }]);
    assert.equal(got.shadows.length, 1);
    assert.deepEqual(got.shadows[0].layers.map((l) => [l.x, l.y, l.blur, l.spread, l.colour]), [
      [0, 8, 24, 0, 'rgba(11, 11, 15, 0.18)'],
      [0, 2, 6, 0, 'rgba(11, 11, 15, 0.12)'],
    ]);
    assert.deepEqual(got.borders, [{ v: '1px solid', n: 4 }]);
    assert.deepEqual(got.breakpoints, [{ px: 768, rules: 3 }, { px: 1024, rules: 2 }, { px: 375, rules: 1 }]);
    assert.deepEqual(got.contrast, [
      { fg: '#0b0b0f', bg: '#ffffff', ratio: 19.64, count: 6 },
      { fg: '#000000', bg: '#ffffff', ratio: 21, count: 2 },
    ]);
    // Hidden colour never appears.
    assert.ok(!JSON.stringify(got.colors).includes('123456'), 'hidden colour leaked');
    assert.ok(!JSON.stringify(got.colors).includes('654321'), 'hidden colour leaked');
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

test('dark.html pairs light↔dark tokens', async () => {
  const { handle, close, snaps, sheets, vu } = await fixtureData('dark.html', [1440]);
  try {
    await handle.page.evaluate(() => document.documentElement.classList.add('dark'));
    await new Promise((r) => setTimeout(r, 500));
    const darkRows = await captureSnapshotTable(handle.cdp);
    const vuDark = await handle.page.evaluate(VAR_USE_SCRIPT);
    const t = extractTokens({
      site: 'dark', capturedAt: 'x', widths: [1440],
      rows1440: snaps[1440], rows768: [], rows375: [], rowsDark: darkRows,
      styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed, darkVars: vuDark.computed,
    });
    assert.deepEqual(t.schemes, ['light', 'dark']);
    assert.deepEqual(t.dark_pairs, [
      { light: '#0b0b0f', dark: '#1a1a1e', sameVar: true },
      { light: '#ff5c00', dark: '#ff5c00', sameVar: true },
      { light: '#ffffff', dark: '#f5f5f4', sameVar: false },
    ]);
    assert.ok((t.colors_dark || []).some((c) => c.hex === '#1a1a1e'), 'dark bg missing from colors_dark');
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 120000 });

test('typeScale detects an even ratio, null otherwise', () => {
  assert.deepEqual(typeScale([{ size: 16 }, { size: 20 }, { size: 25 }]), { steps: [16, 20, 25], ratio: 1.25 });
  assert.equal(typeScale([{ size: 16 }, { size: 24 }, { size: 32 }]).ratio, null);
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
