import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validSite, siteFile, readCapture, listCaptures } from './sites.mjs';

function makeOut() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-sites-'));
  const dir = path.join(tmp, 'good.test');
  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.md'), [
    '# Capture report: http://good.test/',
    '',
    '- settled: yes',
    '- overlays hidden: 0',
    '- screenshot: evidence/page-1440.png (1440x900, 1 tiles)',
    '- animations seen at load: 3',
    '',
    '## Stages',
    '- open: ok (100 ms, 1 attempt(s))',
    '- settle: FAILED (60 ms, 2 attempt(s)) — boom',
    '',
    '## Failures',
    '- settle: boom',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'evidence', 'page-1440.png'), Buffer.from([1, 2, 3]));
  return tmp;
}

test('validSite rejects traversal and junk', () => {
  assert.ok(validSite('dusk.bot'));
  assert.ok(!validSite('..'));
  assert.ok(!validSite('../x'));
  assert.ok(!validSite('a/b'));
  assert.ok(!validSite(''));
  assert.ok(!validSite(null));
});

test('siteFile stays inside out/<site> and allows only evidence types', () => {
  const out = makeOut();
  assert.ok(siteFile(out, 'good.test', 'evidence/page-1440.png')?.endsWith('page-1440.png'));
  // Phase 7 shaders ride the same endpoint (canvas view fetches them).
  assert.ok(siteFile(out, 'good.test', 'assets/shaders/w1.vert')?.endsWith('w1.vert'));
  assert.ok(siteFile(out, 'good.test', 'assets/shaders/w1.frag')?.endsWith('w1.frag'));
  assert.equal(siteFile(out, 'good.test', '../evil'), null);
  assert.equal(siteFile(out, '../evil', 'report.md'), null);
  assert.equal(siteFile(out, 'good.test', '../../etc/passwd'), null);
  assert.equal(siteFile(out, 'good.test', 'evidence/x.exe'), null);
  assert.equal(siteFile(out, '../evil', 'report.md'), null);
  assert.equal(siteFile(out, 'good.test', ''), null);
  fs.rmSync(out, { recursive: true, force: true });
});

test('readCapture parses the report, lists evidence', () => {
  const out = makeOut();
  const cap = readCapture(out, 'good.test');
  assert.equal(cap.site, 'good.test');
  assert.equal(cap.settled, true);
  assert.equal(cap.ok, false);
  assert.deepEqual(cap.screenshot, { path: 'evidence/page-1440.png', width: 1440, height: 900, tiles: 1, truncated: false });
  assert.equal(cap.animations, 3);
  assert.equal(cap.stages.length, 2);
  assert.equal(cap.evidence.length, 1);
  assert.equal(readCapture(out, 'missing.test'), null);
  assert.equal(readCapture(out, '..'), null);
  fs.rmSync(out, { recursive: true, force: true });
});

test('listCaptures skips dirs without a report', () => {
  const out = makeOut();
  fs.mkdirSync(path.join(out, 'empty.test'));
  const list = listCaptures(out);
  assert.equal(list.length, 1);
  assert.equal(list[0].site, 'good.test');
  assert.deepEqual(listCaptures(path.join(out, 'nope')), []);
  fs.rmSync(out, { recursive: true, force: true });
});
