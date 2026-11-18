import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { openPage, resolveBrowser } from '../lib/browser.mjs';
import { twoServers } from './helpers/server.mjs';

test('resolveBrowser: env wins, falls back to playwright cache', () => {
  const before = process.env.DESIGN_ENGINE_BROWSER;
  process.env.DESIGN_ENGINE_BROWSER = '/definitely/not/here';
  assert.throws(() => resolveBrowser('live'), /missing file/);
  if (before === undefined) delete process.env.DESIGN_ENGINE_BROWSER;
  else process.env.DESIGN_ENGINE_BROWSER = before;
  const r = resolveBrowser('live');
  assert.ok(r.path, 'expected a browser path');
  assert.ok(['env:DESIGN_ENGINE_BROWSER', 'playwright-core', 'system'].includes(r.from), `unexpected from=${r.from}`);
});

test('enable-before-navigation: t=0 animation + second-origin stylesheet both seen', async () => {
  const { first, second, close } = await twoServers();
  let handle = null;
  try {
    handle = await openPage(`http://127.0.0.1:${first.port}/phase0-t0.html`, { kind: 'live' });
    // Animation events arrive async after load; poll briefly.
    const deadline = Date.now() + 5000;
    while (handle.state.animationsSeen.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const { cdp, state } = handle;
    // Animation that starts at load must be in the Animation domain events.
    assert.ok(state.animationsSeen.length >= 1, `expected >=1 animation, got ${state.animationsSeen.length}`);
    // Second-origin stylesheet id must be collected via styleSheetAdded.
    const cross = state.styleSheetAdded.filter((h) =>
      (h.sourceURL || '').includes(`127.0.0.1:${second.port}`));
    assert.ok(cross.length >= 1, `expected cross-origin sheet, saw: ${JSON.stringify(state.styleSheetAdded.map((h) => h.sourceURL))}`);
    // Its text must be readable via CDP (page JS could not read it).
    const target = cross[0];
    const { text } = await cdp.send('CSS.getStyleSheetText', { styleSheetId: target.styleSheetId });
    assert.match(text, /#second-origin-probe/, 'cross-origin sheet text missing probe rule');
  } finally {
    if (handle) await handle.close();
    await close();
  }
});

test('pngjs stitch helper sanity: two tiles stack', () => {
  const a = new PNG({ width: 8, height: 4 });
  const b = new PNG({ width: 8, height: 6 });
  a.data.fill(1); b.data.fill(2);
  const out = new PNG({ width: 8, height: 10 });
  PNG.bitblt(a, out, 0, 0, 8, 4, 0, 0);
  PNG.bitblt(b, out, 0, 0, 8, 6, 0, 4);
  assert.equal(out.width, 8);
  assert.equal(out.height, 10);
  assert.equal(out.data[0], 1);
  assert.equal(out.data[(8 * 4 + 0) * 4], 2);
});
