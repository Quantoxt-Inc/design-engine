import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { openPage, waitForSettled, scrollToWake, captureFullPage } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';

test('tall.html stitches to ~30k px with sticky header intact', async () => {
  const { server, port } = await serve(0);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-tall-'));
  let handle = null;
  try {
    handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'live' });
    await waitForSettled(handle, { timeoutMs: 15000 });
    await scrollToWake(handle.page, handle.cdp);
    const outPath = path.join(tmp, 'tall.png');
    const shot = await captureFullPage(handle, outPath);
    assert.ok(fs.existsSync(outPath), 'screenshot not written');
    // 30 blocks x 1000px + header 64 + footer 200 = ~30264
    assert.ok(shot.height > 29000 && shot.height < 33000, `unexpected stitched height ${shot.height}`);
    assert.ok(shot.tiles >= 30, `expected many tiles, got ${shot.tiles}`);
    const png = PNG.sync.read(fs.readFileSync(outPath));
    assert.equal(png.height, shot.height);
    // F22: sticky header appears once (top) and not on later tiles.
    // Header bg #0b0b0f (11,11,15); blocks are light (#f2f2f2 / #e0e0e0).
    const px = (x, y) => {
      const i = (y * png.width + x) * 4;
      return [png.data[i], png.data[i + 1], png.data[i + 2]];
    };
    const top = px(720, 32);
    assert.deepEqual(top, [11, 11, 15], `header colour at top tile, got ${top}`);
    for (const y of [1000, 20000]) {
      const c = px(720, y);
      const dark = c[0] < 40 && c[1] < 40 && c[2] < 40;
      assert.ok(!dark, `sticky header repeated at y=${y}, got ${c}`);
    }
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}, { timeout: 120000 });
