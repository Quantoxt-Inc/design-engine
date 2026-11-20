// Phase 7: the studio canvas view renders without JS errors, at 1440, for
// the sample capture (always) and the local treg.to capture when present.
// Screenshots land in _internal/studio-design/ (our UI, committable).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SAMPLE = path.join(HERE, 'fixtures', 'out-sample');
const SHOTS = path.join(ROOT, '_internal', 'studio-design');

function startStudio(outDir) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['studio.mjs', '--port', '0', '--out', outDir, '--no-open'], { cwd: ROOT });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('studio did not start: ' + out)); }, 15000);
    child.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]) }); }
    });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function checkCanvasView(t, base, site, shotName, mustContain) {
  const handle = await openPage(`${base}/#/site/${site}/canvas`, { kind: 'live' });
  t.after(() => handle.close().catch(() => {}));
  const errors = [];
  handle.page.on('pageerror', (e) => errors.push(String(e?.message || e)));
  await handle.page.goto(`${base}/#/site/${site}/canvas`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  for (const text of mustContain) {
    await handle.page.waitForSelector(`text=${text}`, { timeout: 30000 });
  }
  assert.deepEqual(errors, [], `JS errors on the canvas view: ${errors.join('; ')}`);
  fs.mkdirSync(SHOTS, { recursive: true });
  await handle.page.screenshot({ path: path.join(SHOTS, shotName), fullPage: false });
}

test('studio canvas view renders the sample capture at 1440', async (t) => {
  const { child, port } = await startStudio(SAMPLE);
  t.after(() => child.kill());
  await checkCanvasView(t, `http://127.0.0.1:${port}`, 'sample.test', 'phase7-canvas-sample.png',
    ['canvas k1', 'shader w1', 'THREE', 'Lottie']);
}, { timeout: 120000 });

test('studio canvas view renders the local treg.to capture at 1440', async (t) => {
  const gfx = path.join(ROOT, 'out', 'treg.to', 'graphics.json');
  if (!fs.existsSync(gfx)) {
    t.skip('no local out/treg.to (gitignored live capture)');
    return;
  }
  const { child, port } = await startStudio(path.join(ROOT, 'out'));
  t.after(() => child.kill());
  await checkCanvasView(t, `http://127.0.0.1:${port}`, 'treg.to', 'phase7-canvas-treg.png',
    ['software-GL', 'never a replayable timeline']);
}, { timeout: 120000 });
