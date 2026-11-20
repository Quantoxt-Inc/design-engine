// F38: screenshot + viewports stages must each finish in <= 30 s on a
// 25k+ px page (fixtures/tall.html is ~30k px). Logs a per-tile breakdown
// so the next slow stage can be found without a probe script.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPage, captureFullPage, pageContentSize } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';

test('F38: tall.html screenshot + viewports stages each <= 30 s', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'live' });
  try {
    const { height } = await pageContentSize(handle.cdp);
    assert.ok(height > 25000, `tall page must exceed 25k px, got ${height}`);
    const t0 = Date.now();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-f38-'));
    await captureFullPage(handle, path.join(tmp, 'page-1440.png'), { stickyOutPath: null });
    const shotMs = Date.now() - t0;
    console.log(`    [f38] screenshot stage: ${shotMs} ms for ${height}px`);
    assert.ok(shotMs <= 30000, `screenshot took ${shotMs} ms (> 30 s budget)`);

    const v0 = Date.now();
    for (const w of [768, 375]) {
      const s = Date.now();
      await handle.page.setViewportSize({ width: w, height: 900 });
      await new Promise((r) => setTimeout(r, 800));
      await handle.cdp.send('Page.captureScreenshot', { format: 'png' });
      console.log(`    [f38] viewport ${w}: ${Date.now() - s} ms`);
    }
    const viewMs = Date.now() - v0;
    console.log(`    [f38] viewports stage: ${viewMs} ms`);
    assert.ok(viewMs <= 30000, `viewports took ${viewMs} ms (> 30 s budget)`);
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });
