// Phase 10: ensure-engine.sh installs the pinned engine from a file:// repo
// into a temp HOME and is idempotent. Skips npm ci / setup behind
// DESIGN_ENGINE_SKIP_INSTALL=1 so it stays fast; the full install path is
// exercised by the phase's manual end-to-end check, not here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const SCRIPT = path.join(ROOT, 'skill', 'design-capture', 'scripts', 'ensure-engine.sh');

function run(envExtra) {
  return spawnSync(BASH, [SCRIPT], {
    env: { ...process.env, ...envExtra },
    encoding: 'utf8',
    timeout: 120000,
  });
}

// Resolved before any test wipes PATH (spawnSync needs it to find bash).
const BASH = (() => {
  const r = spawnSync('command', ['-v', 'bash'], { shell: true, encoding: 'utf8' });
  const p = (r.stdout || '').trim();
  assert.ok(p, 'bash must be on PATH');
  return p;
})();

// A throwaway clone with its own branch, so the test works on a detached
// HEAD (CI checks out a commit, not a branch) and never touches this repo.
function sourceRepo(tmp) {
  const src = path.join(tmp, 'src');
  const git = (args, cwd) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  git(['clone', '--quiet', '--no-hardlinks', ROOT, src], tmp);
  git(['checkout', '--quiet', '-b', 'de-skill-test'], src);
  return { repo: `file://${src}`, tag: 'de-skill-test' };
}

test('ensure-engine installs from a file:// repo and is idempotent', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'de-skill-'));
  const src = sourceRepo(home);
  const env = {
    DESIGN_ENGINE_HOME: path.join(home, 'home'),
    DESIGN_ENGINE_REPO: src.repo,
    DESIGN_ENGINE_TAG: src.tag,
    DESIGN_ENGINE_SKIP_INSTALL: '1',
  };
  const first = run(env);
  assert.equal(first.status, 0, `first run must succeed: ${first.stderr}`);
  const m = /^DESIGN_ENGINE=(.+)$/m.exec(first.stdout);
  assert.ok(m, `prints DESIGN_ENGINE=<path>: ${first.stdout}`);
  const dest = m[1].trim();
  assert.ok(dest.startsWith(env.DESIGN_ENGINE_HOME), `installs under DESIGN_ENGINE_HOME: ${dest}`);
  assert.ok(fs.existsSync(path.join(dest, 'cli.mjs')), 'engine checkout contains cli.mjs');
  // F63: the skip-install hook must NOT write .ready (a later real run must
  // still install). It leaves a separate .cloned marker instead.
  assert.ok(fs.existsSync(path.join(dest, '.cloned')), '.cloned marker written');
  assert.ok(!fs.existsSync(path.join(dest, '.ready')), '.ready must be absent after a skipped install');
  const second = run(env);
  assert.equal(second.status, 0, `second run must succeed: ${second.stderr}`);
  assert.ok(second.stdout.includes(`DESIGN_ENGINE=${dest}`), 'second run prints the same path');
});

test('ensure-engine doctor stops when tools are missing', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'de-skill-empty-'));
  // A PATH with only the coreutils the script itself needs, so the failure
  // is the doctor (node/ffmpeg), not script startup.
  const stubBin = path.join(empty, 'bin');
  fs.mkdirSync(stubBin);
  for (const tool of ['dirname', 'cat']) {
    const r = spawnSync('command', ['-v', tool], { shell: true, encoding: 'utf8' });
    fs.symlinkSync(r.stdout.trim(), path.join(stubBin, tool));
  }
  const r = run({
    DESIGN_ENGINE_HOME: path.join(empty, 'home'),
    PATH: stubBin,
  });
  assert.notEqual(r.status, 0, 'must fail with no tools on PATH');
  assert.match(r.stderr, /ensure-engine: .*(node|ffmpeg)/, `says what is missing: ${r.stderr}`);
  assert.ok(!fs.existsSync(path.join(empty, 'home')), 'nothing installed on doctor failure');
});
