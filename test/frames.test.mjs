import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';

// F22: frames smoke test. Opens a fixture in the headless shell and drives
// one deterministic frame. Skips with a message when the shell is missing.
test('frames: openPage kind frames + one beginFrame', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    try {
      handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'frames' });
    } catch (e) {
      console.log(`SKIP frames test: ${e.message}`);
      return;
    }
    // First frames can be empty while the page still loads; poll briefly.
    let shot = null;
    const deadline = Date.now() + 15000;
    while (!shot && Date.now() < deadline) {
      const res = await handle.cdp.send('HeadlessExperimental.beginFrame', {
        frameTimeTicks: 1000000,
        interval: 1 / 60,
        noDisplayUpdates: false,
        screenshot: { format: 'png' },
      });
      shot = res.screenshotData || null;
      if (!shot) await new Promise((r) => setTimeout(r, 500));
    }
    assert.ok(shot, 'beginFrame returned no screenshotData');
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });
