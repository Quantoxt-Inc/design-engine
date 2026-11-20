// Phase 8: validator + publish tests. A good DESIGN.md passes; one with an
// invented hex, px, easing and unloaded font fails with exactly those four
// reported lines. Publish is tested against temp dirs only, never PIPELINES.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { validateSite, collectMeasured } from '../lib/validate.mjs';
import { publishSite } from '../lib/publish.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const GOOD = path.join(HERE, 'fixtures', 'validate-good');
const BAD = path.join(HERE, 'fixtures', 'validate-bad');

test('validator accepts a fully measured DESIGN.md', () => {
  const r = validateSite(GOOD);
  assert.equal(r.ok, true, JSON.stringify(r.problems, null, 1));
  assert.equal(r.problems.length, 0);
});

test('validator reports exactly the four invented values with line numbers', () => {
  const r = validateSite(BAD);
  assert.equal(r.ok, false, 'bad fixture must fail');
  assert.equal(r.problems.length, 4, JSON.stringify(r.problems, null, 1));
  const vals = r.problems.map((p) => p.value);
  assert.ok(vals.some((v) => v === '#ff0000'), `invented hex reported: ${vals}`);
  assert.ok(vals.some((v) => v === '17px'), `invented px reported: ${vals}`);
  assert.ok(vals.some((v) => /0\.9, 0\.9/.test(v)), `invented easing reported: ${vals}`);
  assert.ok(vals.some((v) => v === 'MadeUp Sans'), `unloaded font reported: ${vals}`);
  for (const p of r.problems) {
    assert.ok(Number.isInteger(p.line) && p.line > 0, `line number present: ${JSON.stringify(p)}`);
    assert.ok(p.reason && p.reason.length > 0, 'reason present');
  }
});

test('validator accepts a measured lh/size ratio and rejects a wrong one', () => {
  // GOOD display lineHeight 1.17 == measured 56/48; rewriting it to a
  // non-measured ratio must fail with a lineHeight problem.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-val-lh-'));
  for (const f of ['tokens.json', 'motion.json', 'graphics.json']) {
    fs.copyFileSync(path.join(GOOD, f), path.join(dir, f));
  }
  const goodText = fs.readFileSync(path.join(GOOD, 'DESIGN.md'), 'utf8');
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), goodText);
  assert.equal(validateSite(dir).ok, true, 'measured ratio 1.17 must pass');
  const wrongText = goodText.replace('lineHeight: 1.17', 'lineHeight: 1.99');
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), wrongText);
  const r = validateSite(dir);
  assert.equal(r.ok, false, 'wrong ratio must fail');
  assert.ok(r.problems.some((p) => String(p.value) === '1.99' && /lineHeight/.test(p.reason)),
    `lineHeight problem reported: ${JSON.stringify(r.problems)}`);
});

test('validator accepts rendered webfont faces but not fallback faces', () => {
  // F44: "Suisse Intl" ships no file yet renders "Inter" (webfont); the
  // validator must accept the rendered face in fontFamily. A fallback face
  // (webfont false) must stay rejected.
  const tokens = { type: [
    { size: [16], lh: 24, rendered: { family: 'Inter', webfont: true } },
    { size: [14], lh: 21, rendered: { family: 'DejaVu Sans', webfont: false } },
  ] };
  const M = collectMeasured(tokens, { animations: [] }, { fonts: [] });
  assert.ok(M.fonts.has('inter'), 'rendered webfont accepted');
  assert.ok(!M.fonts.has('dejavu sans'), 'fallback face rejected');
});

test('validator rejects broken YAML and dangling token refs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-val-'));
  for (const f of ['tokens.json', 'motion.json', 'graphics.json']) {
    fs.copyFileSync(path.join(GOOD, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), '---\ncolors: [unclosed\n---\nbody {colors.missing}\n');
  const r = validateSite(dir);
  assert.equal(r.ok, false);
  assert.ok(r.problems.length >= 1, 'yaml or ref problem reported');
});

test('publish refuses until validate passes, honours --force', () => {
  const run = (args, env = {}) => spawnSync('node', ['cli.mjs', ...args], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30000,
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-pub-'));

  // Bad dir: publish refuses with exit 1.
  let r = run(['publish', BAD, '--to', tmp]);
  assert.notEqual(r.status, 0, 'publish of invalid DESIGN.md must fail');
  assert.equal(fs.existsSync(path.join(tmp, 'bad.test.md')), false, 'nothing written on refusal');

  // Good dir: publishes to --to.
  r = run(['publish', GOOD, '--to', tmp]);
  assert.equal(r.status, 0, r.stderr);
  const dest = path.join(tmp, 'validate-good.md');
  assert.ok(fs.existsSync(dest), 'published file exists');
  assert.equal(fs.readFileSync(dest, 'utf8'), fs.readFileSync(path.join(GOOD, 'DESIGN.md'), 'utf8'));

  // Second publish without --force refuses to overwrite.
  r = run(['publish', GOOD, '--to', tmp]);
  assert.notEqual(r.status, 0, 'overwrite without --force must fail');

  // With --force it overwrites.
  r = run(['publish', GOOD, '--to', tmp, '--force']);
  assert.equal(r.status, 0, r.stderr);

  // $DESIGN_ENGINE_PUBLISH_DIR fallback.
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'de-pub2-'));
  r = run(['publish', GOOD], { DESIGN_ENGINE_PUBLISH_DIR: tmp2 });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(tmp2, 'validate-good.md')), 'env dir fallback works');

  // validate CLI: clean passes, bad fails non-zero with the four lines.
  r = run(['validate', GOOD]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /validate: clean/);
  r = run(['validate', BAD]);
  assert.notEqual(r.status, 0);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.filter((l) => /^line \d+:/.test(l)).length, 4, r.stdout);
});
