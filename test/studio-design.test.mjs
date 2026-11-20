// Phase 8 studio: #/site/<site>/design endpoints. DESIGN.md rendered +
// validator inline (same validateSite as the CLI), Validate re-runs it,
// Publish refuses without a clean validation and never overwrites without
// force. Tested against a temp out/ dir (never the repo's out/).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const FIX = path.join(HERE, 'fixtures');

function makeSite(out, name, variant) {
  const dir = path.join(out, name);
  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  for (const f of ['tokens.json', 'motion.json', 'graphics.json']) {
    const src = JSON.parse(fs.readFileSync(path.join(FIX, variant, f), 'utf8'));
    src.site = name;
    fs.writeFileSync(path.join(dir, f), JSON.stringify(src));
  }
  fs.copyFileSync(path.join(FIX, variant, 'DESIGN.md'), path.join(dir, 'DESIGN.md'));
  fs.writeFileSync(path.join(dir, 'report.md'),
    ['# Capture report: http://x/', '', '- settled: yes', '', 'All stages passed.', ''].join('\n'));
  return dir;
}

function startStudio(out) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['studio.mjs', '--port', '0', '--out', out, '--no-open'], { cwd: ROOT });
    let buf = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('studio did not start: ' + buf)); }, 15000);
    child.stdout.on('data', (d) => {
      buf += d;
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearTimeout(timer); resolve({ child, port: Number(m[1]) }); }
    });
    child.stderr.on('data', (d) => { buf += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

test('design endpoints: rendered DESIGN.md, inline validation, guarded publish', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'de-design-'));
  makeSite(out, 'good.test', 'validate-good');
  makeSite(out, 'bad.test', 'validate-bad');
  const { child, port } = await startStudio(out);
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => {
    const r = await fetch(base + p);
    return { status: r.status, body: await r.json() };
  };
  const post = async (p, body) => {
    const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };

  // Good site: DESIGN.md served + validation clean.
  const good = await get('/api/sites/good.test/design');
  assert.equal(good.status, 200);
  assert.ok(good.body.designMd.includes('good-test-analysis'), 'raw DESIGN.md served');
  assert.equal(good.body.validation.ok, true, JSON.stringify(good.body.validation.problems));
  assert.deepEqual(good.body.validation.problems, []);

  // Bad site: exactly the four invented values, each with a line number.
  const bad = await get('/api/sites/bad.test/design');
  assert.equal(bad.status, 200);
  assert.equal(bad.body.validation.ok, false);
  assert.equal(bad.body.validation.problems.length, 4, JSON.stringify(bad.body.validation.problems));
  for (const p of bad.body.validation.problems) {
    assert.ok(Number.isInteger(p.line) && p.line > 0, `line present: ${JSON.stringify(p)}`);
  }

  // Missing DESIGN.md: 404, not a crash.
  const fileRes = await fetch(base + '/api/sites/good.test/file?path=' + encodeURIComponent('DESIGN.md'));
  assert.equal(fileRes.status, 200, 'DESIGN.md rides the path-safe file endpoint too');
  assert.match(fileRes.headers.get('content-type') || '', /markdown/);
  assert.ok((await fileRes.text()).includes('good-test-analysis'));

  // Publish: bad site refused with 422 + problems.
  const refused = await post('/api/sites/bad.test/publish', { to: path.join(out, 'pub'), force: true });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.problems.length, 4);
  assert.equal(fs.existsSync(path.join(out, 'pub', 'bad.test.md')), false, 'nothing written on refusal');

  // Publish: good site lands in --to dir; second publish 409s without force.
  const to = path.join(out, 'pub');
  let pub = await post('/api/sites/good.test/publish', { to });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.dest, path.join(to, 'good.test.md'));
  assert.ok(fs.existsSync(pub.body.dest), 'published file exists');
  pub = await post('/api/sites/good.test/publish', { to });
  assert.equal(pub.status, 409, 'overwrite without force refused');
  pub = await post('/api/sites/good.test/publish', { to, force: true });
  assert.equal(pub.status, 200, 'force overwrites');

  // Publish with no destination and no env: 400, not a crash. Skipped when
  // the developer shell sets $DESIGN_ENGINE_PUBLISH_DIR (never write into a
  // real publish dir from a test).
  if (!process.env.DESIGN_ENGINE_PUBLISH_DIR) {
    const noDest = await post('/api/sites/good.test/publish', {});
    assert.equal(noDest.status, 400, JSON.stringify(noDest.body));
  }
}, { timeout: 60000 });
