import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SAMPLE = path.join(HERE, 'fixtures', 'out-sample');

function startStudio() {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['studio.mjs', '--port', '0', '--out', SAMPLE, '--no-open'], { cwd: ROOT });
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

test('studio routes serve the sample capture and block traversal', async (t) => {
  const { child, port } = await startStudio();
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;

  const caps = await (await fetch(`${base}/api/captures`)).json();
  assert.equal(caps.length, 1);
  assert.equal(caps[0].site, 'sample.test');
  assert.equal(caps[0].settled, true);

  const ov = await (await fetch(`${base}/api/sites/sample.test`)).json();
  assert.ok(ov.reportMd.includes('# Capture report'));
  assert.equal(ov.evidence.length, 2);

  // Phase-1 tokens ride the same path-safe file endpoint the views use.
  const tokens = await (await fetch(`${base}/api/sites/sample.test/file?path=${encodeURIComponent('tokens.json')}`)).json();
  assert.equal(tokens.colors[0].hex, '#0b0b0f');
  assert.equal(tokens.colors[0].var, '--bg');
  // Phase 7: canvas view data rides the same endpoint.
  const gfx = await (await fetch(`${base}/api/sites/sample.test/file?path=${encodeURIComponent('graphics.json')}`)).json();
  assert.ok(Array.isArray(gfx.svg) && Array.isArray(gfx.canvas), 'graphics.json shape');

  const png = await fetch(`${base}/api/sites/sample.test/file?path=${encodeURIComponent('evidence/page-1440.png')}`);
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.ok((png.headers.get('content-security-policy') || '').includes('sandbox'));
  assert.equal(png.headers.get('x-content-type-options'), 'nosniff');
  assert.ok((await png.arrayBuffer()).byteLength > 0);

  // Phase 7: vendored lottie-web serves as JS (no CDN in the chrome).
  const vendor = await fetch(`${base}/vendor/lottie.min.js`);
  assert.equal(vendor.status, 200);
  assert.equal(vendor.headers.get('content-type'), 'text/javascript');
  assert.ok((await vendor.text()).includes('lottie'), 'lottie player body');

  for (const bad of [
    `/api/sites/..%2f..%2fetc/file?path=${encodeURIComponent('report.md')}`,
    `/api/sites/sample.test/file?path=${encodeURIComponent('../../package.json')}`,
    `/api/sites/sample.test/file?path=${encodeURIComponent('evidence/x.exe')}`,
  ]) {
    const r = await fetch(base + bad);
    assert.ok([400, 404].includes(r.status), `${bad} -> ${r.status}`);
  }

  // Unknown host is refused (DNS rebinding guard). fetch forbids the Host
  // header, so use a raw request.
  const { default: http } = await import('node:http');
  const rebStatus = await new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: '/api/captures', headers: { host: 'evil.example' } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject);
    r.end();
  });
  assert.equal(rebStatus, 421);

  // POST validation: bad URL rejected; foreign Origin refused on write endpoints.
  const badPost = await fetch(`${base}/api/captures`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'nope' }),
  });
  assert.equal(badPost.status, 400);
  const crossPost = await fetch(`${base}/api/captures`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
    body: JSON.stringify({ url: 'https://example.com/' }),
  });
  assert.equal(crossPost.status, 403);

  // UI shell serves; nothing else in studio/ is reachable.
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal(await (await fetch(`${base}/package.json`)).status, 404);
  // Vendored fonts serve with the right type.
  const font = await fetch(`${base}/fonts/bricolage-latin.woff2`);
  assert.equal(font.status, 200);
  assert.match(font.headers.get('content-type') || '', /font\/woff2/);
}, { timeout: 60000 });
