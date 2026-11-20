import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage } from '../lib/browser.mjs';
import { serve } from './helpers/server.mjs';
import { sampleTimeline } from '../lib/motion/frames-sample.mjs';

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

// F36 regression (found live on dusk.bot, phase 6): sampleTimeline
// referenced an out-of-scope `localNotes` when an entry's effect clock
// never appeared (stalled null clocks). A plan with an unmatchable target
// must drain to the declared-easing note, not throw ReferenceError.
test('sampleTimeline: unreadable clocks note and drain, no throw', async () => {
  const { server, port } = await serve(0);
  let handle = null;
  try {
    try {
      handle = await openPage(`http://127.0.0.1:${port}/tall.html`, { kind: 'frames' });
    } catch (e) {
      console.log(`SKIP frames test: ${e.message}`);
      return;
    }
    const { cdp } = handle;
    try { await cdp.send('HeadlessExperimental.enable'); } catch {}
    try {
      await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', waitForNavigation: false });
    } catch {}
    try {
      await cdp.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget: 30000, waitForNavigation: false });
    } catch {}
    const notes = [];
    const plan = [{
      entry: { id: 'ghost', tracks: [{ prop: 'opacity', unit: null, keys: [[0, 0], [1, 1]], easing: { type: 'linear' } }], targets: [{ selector: '#no-such-element' }], delay: 0 },
      match: { target: { selector: '#no-such-element' } },
      start: 0, end: 1000, periodMs: 1000, capped: false, iters: 1, offs: [0, 1],
    }];
    const { samples, slices } = await sampleTimeline({ cdp, page: handle.page, state: handle.state, plan, notes });
    assert.ok(slices >= 0);
    assert.ok(notes.some((n) => /no readable clock for ghost/.test(n)), `stall noted, got: ${notes.join(' | ')}`);
    assert.ok(!samples.get('ghost|0')?.length, 'no samples for the ghost read');
  } finally {
    if (handle) await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });
