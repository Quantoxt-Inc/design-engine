// F44: type groups record the rendered face, not just the declared stack.
// A stack whose first face doesn't exist must report the fallback as
// rendered (family + whether it's a webfont).
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { extractType, resolveWebfontFlags } from '../lib/tokens/type.mjs';
import { serve } from './helpers/server.mjs';

async function renderedTokens() {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/type-fallback.html`, { kind: 'live' });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 1500));
    const rows = await captureSnapshotTable(handle.cdp);
    const sheets = await collectStyleSheets(handle);
    const webFonts = await handle.page.evaluate(() => [...document.fonts].map((f) => f.family));
    const { collectRenderedFonts } = await import('../lib/tokens/type.mjs');
    const bids = extractType(rows).map((g) => g.repBid);
    const renderedNames = await collectRenderedFonts(handle.cdp, bids);
    const renderedFonts = resolveWebfontFlags(renderedNames, webFonts);
    const tokens = extractTokens({
      site: 'type-fallback', capturedAt: 'x', widths: [1440],
      rows1440: rows, rows768: [], rows375: [], rowsDark: null,
      styleSheets: sheets, inlineVarUse: {}, computedVars: {}, darkVars: null,
      renderedFonts,
    });
    await handle.close();
    await new Promise((r) => server.close(r));
    return { tokens };
  } catch (e) {
    await handle.close();
    await new Promise((r) => server.close(r));
    throw e;
  }
}

test('F44: missing first face reports the rendered fallback (live)', async () => {
  const { tokens } = await renderedTokens();
  // 20 px stack: "__de_missing_face_1", "Space Grotesk Light" (a @font-face
  // served from the fixture's own woff2) -> the webfont renders.
  const good = tokens.type.find((g) => g.declared[0] === '__de_missing_face_1');
  assert.ok(good, 'good stack group present');
  assert.deepEqual(good.declared.slice(0, 2), ['__de_missing_face_1', 'Space Grotesk Light']);
  assert.ok(good.rendered, 'rendered resolved');
  assert.equal(good.rendered.family, 'Space Grotesk Light');
  assert.equal(good.rendered.webfont, true);
  // 16 px stack: "__de_missing_face_2", monospace -> a local face renders.
  const fb = tokens.type.find((g) => g.declared[0] === '__de_missing_face_2');
  assert.ok(fb, 'fallback stack group present');
  assert.ok(fb.rendered, 'rendered resolved');
  assert.notEqual(fb.rendered.family, '__de_missing_face_2');
  assert.equal(fb.rendered.webfont, false);
}, { timeout: 120000 });

test('F44: resolveWebfontFlags (unit)', () => {
  // Exact and containment matches: "Geist" vs author "Geist Variable",
  // "General Sans Variable" vs author "General Sans", style-suffixed
  // platform names vs the bare author family. Local fallbacks match nothing.
  const names = new Map([
    [1, 'DM Mono'],
    [2, 'Geist'],
    [3, 'General Sans Variable'],
    [4, 'Space Grotesk Light'],
    [5, 'DejaVu Sans Mono'],
  ]);
  const out = resolveWebfontFlags(names, ['DM Mono', 'Geist Variable', 'General Sans', 'Space Grotesk']);
  assert.deepEqual(out.get(1), { family: 'DM Mono', webfont: true });
  assert.deepEqual(out.get(2), { family: 'Geist', webfont: true });
  assert.deepEqual(out.get(3), { family: 'General Sans Variable', webfont: true });
  assert.deepEqual(out.get(4), { family: 'Space Grotesk Light', webfont: true });
  assert.deepEqual(out.get(5), { family: 'DejaVu Sans Mono', webfont: false });
});

test('F44: extractType attaches declared/rendered (unit)', () => {
  const styles = (family, size) => ({
    'font-family': family, 'font-size': `${size}px`, 'font-weight': '400',
    'line-height': 'normal', 'letter-spacing': 'normal', 'text-transform': 'none',
    'font-feature-settings': 'normal', 'font-variation-settings': 'normal',
    'font-style': 'normal', 'text-align': 'start', display: 'block',
  });
  const rows = [
    { tag: 'p', text: 'hello world one', styles: styles('"Nope", "DE Test"', 20), bounds: [0, 0, 100, 24], backendNodeId: 42 },
    { tag: 'p', text: 'hello world two', styles: styles('"Nope", monospace', 16), bounds: [0, 30, 100, 20], backendNodeId: 43 },
  ];
  const groups = extractType(rows, { renderedFonts: new Map([[42, { family: 'DE Test', webfont: true }]]) });
  assert.equal(groups.length, 2);
  const good = groups.find((g) => g.repBid === 42);
  assert.deepEqual(good.declared, ['Nope', 'DE Test']);
  assert.deepEqual(good.rendered, { family: 'DE Test', webfont: true });
  const fb = groups.find((g) => g.repBid === 43);
  assert.equal(fb.rendered, null);
  // No lookup map: rendered stays null, declared still recorded.
  const plain = extractType(rows);
  assert.ok(plain.every((g) => g.rendered === null && Array.isArray(g.declared)));
});
