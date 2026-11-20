// Phase 8 fix F42: sample.html is validated with the same measured sets as
// DESIGN.md (layout glue exempt). An invented value in a sample fails; the
// three shipped samples validate clean.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectMeasured, validateSample, validateSite } from '../lib/validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const GOOD = path.join(HERE, 'fixtures', 'validate-sample-good');
const BAD = path.join(HERE, 'fixtures', 'validate-sample-bad');

function measured(dir) {
  const tokens = JSON.parse(fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8'));
  const motion = JSON.parse(fs.readFileSync(path.join(dir, 'motion.json'), 'utf8'));
  const graphics = JSON.parse(fs.readFileSync(path.join(dir, 'graphics.json'), 'utf8'));
  return collectMeasured(tokens, motion, graphics);
}

test('validateSample accepts a measured sample with layout glue', () => {
  const r = validateSample(GOOD, measured(GOOD));
  assert.equal(r.ok, true, JSON.stringify(r.problems, null, 1));
});

test('validateSample reports invented hex, px, duration, easing and font with lines', () => {
  const r = validateSample(BAD, measured(BAD));
  assert.equal(r.ok, false, 'bad sample must fail');
  const vals = r.problems.map((p) => p.value);
  assert.ok(vals.some((v) => v === '#ff0000'), `invented hex reported: ${vals}`);
  assert.ok(vals.some((v) => v === '17px'), `invented px reported: ${vals}`);
  assert.ok(vals.some((v) => v === '300ms'), `invented duration reported: ${vals}`);
  assert.ok(vals.some((v) => /0\.9, 0\.9/.test(v)), `invented easing reported: ${vals}`);
  assert.ok(vals.some((v) => v === 'MadeUp Sans'), `unloaded font reported: ${vals}`);
  for (const p of r.problems) {
    assert.equal(p.file, 'sample.html');
    assert.ok(Number.isInteger(p.line) && p.line > 0, `line present: ${JSON.stringify(p)}`);
  }
});

test('validateSample reports missing sample as missing, not as failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-nosample-'));
  const r = validateSample(dir, measured(GOOD));
  assert.equal(r.ok, true);
  assert.equal(r.missing, true);
});

test('all three shipped samples validate clean', () => {
  for (const site of ['treg.to', 'dusk.bot', 'omniroute.online']) {
    const dir = path.join(ROOT, 'out', site);
    const r = validateSample(dir, measured(dir));
    assert.equal(r.ok, true, `${site}: ${JSON.stringify(r.problems, null, 1)}`);
  }
});

test('validateSite covers the sample automatically', () => {
  // The bad DESIGN fixture has no sample; graft the bad sample in and the
  // site validation must fail on sample lines too.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-site-sample-'));
  for (const f of ['tokens.json', 'motion.json', 'graphics.json', 'DESIGN.md']) {
    fs.copyFileSync(path.join(HERE, 'fixtures', 'validate-good', f), path.join(dir, f));
  }
  fs.copyFileSync(path.join(BAD, 'sample.html'), path.join(dir, 'sample.html'));
  const r = validateSite(dir);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.file === 'sample.html' && p.value === '#ff0000'),
    `sample problem surfaced: ${JSON.stringify(r.problems)}`);
});
