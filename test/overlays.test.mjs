import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, detectAndHideOverlays } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';

// F14 regression: only the cookie banner is an overlay. The fixed decorative
// SVG (no id-safe selector games), the fixed gradient background and the
// sticky content wrapper must stay visible.
test('overlays: only the cookie banner is hidden', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    handle = await openPage(`http://127.0.0.1:${port}/overlays.html`, { kind: 'live' });
    const found = await detectAndHideOverlays(handle.page);
    assert.equal(found.length, 1, `expected 1 overlay, got ${JSON.stringify(found)}`);
    assert.equal(found[0].reason, 'known-tool');
    const vis = await handle.page.evaluate(() => {
      const get = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return 'missing';
        const cs = getComputedStyle(el);
        return cs.display === 'none' ? 'hidden' : 'visible';
      };
      return {
        banner: get('#onetrust-banner-sdk'),
        svg: get('#bg-svg'),
        grad: get('#bg-grad'),
        wrap: get('#wrap'),
        svgCount: document.querySelectorAll('svg').length,
        svgHidden: Array.from(document.querySelectorAll('svg')).filter((el) => getComputedStyle(el).display === 'none').length,
      };
    });
    assert.equal(vis.banner, 'hidden', 'cookie banner must be hidden');
    assert.equal(vis.svg, 'visible', 'decorative SVG background must stay visible');
    assert.equal(vis.grad, 'visible', 'gradient background must stay visible');
    assert.equal(vis.wrap, 'visible', 'sticky content wrapper must stay visible');
    assert.equal(vis.svgHidden, 0, 'no SVG may be hidden');
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
});
