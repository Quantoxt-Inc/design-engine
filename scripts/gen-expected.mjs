#!/usr/bin/env node
// Regenerate fixture expected.json files from the current extractors.
// Review the diff by hand before committing: these files ARE the ground truth,
// never bless output blindly (`npm test` compares them exactly).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { captureSnapshotTable } from '../lib/tokens/snapshot-table.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { extractStates } from '../lib/tokens/states.mjs';
import { extractComponents, overlayComponents } from '../lib/tokens/components.mjs';
import { VAR_USE_SCRIPT } from '../lib/tokens/vars.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { detectThemeToggles, applyThemeToggles } from '../lib/tokens/themes.mjs';
import { serve } from '../test/helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');

async function collect(handle, widths) {
  const snaps = {};
  for (const w of widths) {
    await handle.page.setViewportSize({ width: w, height: 900 });
    await new Promise((r) => setTimeout(r, 500));
    snaps[w] = await captureSnapshotTable(handle.cdp);
  }
  const sheets = await collectStyleSheets(handle);
  const vu = await handle.page.evaluate(VAR_USE_SCRIPT);
  return { snaps, sheets, vu };
}

async function darkSnap(handle, sheets) {
  await handle.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  const toggles = detectThemeToggles(sheets);
  const applied = await applyThemeToggles(handle.page, toggles);
  await new Promise((r) => setTimeout(r, 800));
  const rows = await captureSnapshotTable(handle.cdp);
  const vu = await handle.page.evaluate(VAR_USE_SCRIPT);
  await applied.restore();
  await handle.cdp.send('Emulation.setEmulatedMedia', {});
  return { rows, computed: vu.computed || {} };
}

const { server, port } = await serve(0);
try {
  // tokens.html at 3 widths, light only.
  {
    const handle = await openPage(`http://127.0.0.1:${port}/tokens.html`, { kind: 'live' });
    const { snaps, sheets, vu } = await collect(handle, [1440, 768, 375]);
    const t = extractTokens({ site: 'tokens', capturedAt: new Date().toISOString(), widths: [1440, 768, 375], rows1440: snaps[1440], rows768: snaps[768], rows375: snaps[375], rowsDark: null, styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed });
    fs.writeFileSync(path.join(FIX, 'tokens.expected.json'), JSON.stringify(t, null, 2) + '\n');
    console.log('wrote tokens.expected.json');
    await handle.close();
  }
  // dark.html: media + class.
  {
    const handle = await openPage(`http://127.0.0.1:${port}/dark.html`, { kind: 'live' });
    const { snaps, sheets, vu } = await collect(handle, [1440]);
    const d = await darkSnap(handle, sheets);
    const t = extractTokens({ site: 'dark', capturedAt: new Date().toISOString(), widths: [1440], rows1440: snaps[1440], rows768: [], rows375: [], rowsDark: d.rows, styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed, darkVars: d.computed });
    fs.writeFileSync(path.join(FIX, 'dark.expected.json'), JSON.stringify(t, null, 2) + '\n');
    console.log('wrote dark.expected.json');
    await handle.close();
  }
  // dark-class.html: class only, no media query.
  {
    const handle = await openPage(`http://127.0.0.1:${port}/dark-class.html`, { kind: 'live' });
    const { snaps, sheets, vu } = await collect(handle, [1440]);
    const d = await darkSnap(handle, sheets);
    const t = extractTokens({ site: 'dark-class', capturedAt: new Date().toISOString(), widths: [1440], rows1440: snaps[1440], rows768: [], rows375: [], rowsDark: d.rows, styleSheets: sheets, inlineVarUse: vu.inline, computedVars: vu.computed, darkVars: d.computed });
    fs.writeFileSync(path.join(FIX, 'dark-class.expected.json'), JSON.stringify(t, null, 2) + '\n');
    console.log('wrote dark-class.expected.json');
    await handle.close();
  }
  // states.html: interactive states only (tokens unaffected).
  {
    const handle = await openPage(`http://127.0.0.1:${port}/states.html`, { kind: 'live' });
    const sheets = await collectStyleSheets(handle);
    const rows = await captureSnapshotTable(handle.cdp);
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets);
    fs.writeFileSync(path.join(FIX, 'states.expected.json'), JSON.stringify({ states }, null, 2) + '\n');
    console.log('wrote states.expected.json');
    await handle.close();
  }
  // components.html: overlay banner + clustering (no crops; pipeline fills those).
  {
    const handle = await openPage(`http://127.0.0.1:${port}/components.html`, { kind: 'live' });
    const rows = await captureSnapshotTable(handle.cdp);
    const sheets = await collectStyleSheets(handle);
    const { detectAndHideOverlays } = await import('../lib/browser.mjs');
    const overlays = await detectAndHideOverlays(handle.page);
    const { states } = await extractStates(handle.cdp, handle.page, rows, sheets);
    const { components } = extractComponents(rows, { states, extra: overlayComponents(overlays) });
    fs.writeFileSync(path.join(FIX, 'components.expected.json'), JSON.stringify({ components }, null, 2) + '\n');
    console.log('wrote components.expected.json');
    await handle.close();
  }
} finally {
  await new Promise((r) => server.close(r));
}
