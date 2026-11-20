import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from './helpers/server.mjs';

// F35: a capture sent SIGTERM mid-run must exit 143 within 6 s with no
// headless shell left behind (Playwright's graceful close hangs under
// begin-frame control, so the CLI SIGKILLs the PIDs it launched).
function procMap() {
  const ppidOf = new Map(), cmdOf = new Map();
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const m = /PPid:\s*(\d+)/.exec(fs.readFileSync(`/proc/${d}/status`, 'utf8'));
      if (m) ppidOf.set(Number(d), Number(m[1]));
      cmdOf.set(Number(d), fs.readFileSync(`/proc/${d}/cmdline`, 'utf8'));
    } catch {}
  }
  return { ppidOf, cmdOf };
}

function chromeDescendantsOf(root) {
  const { ppidOf, cmdOf } = procMap();
  const isDesc = (pid) => {
    let p = pid, n = 0;
    while (ppidOf.has(p) && n < 32) { p = ppidOf.get(p); n++; if (p === root) return true; }
    return false;
  };
  const out = [];
  for (const pid of ppidOf.keys()) {
    if (pid !== root && isDesc(pid) && /chrom|headless/i.test(cmdOf.get(pid) || '')) out.push(pid);
  }
  return out;
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('browser SIGKILL mid-capture: later stages failed: target closed, no data', async () => {
  if (process.platform !== 'linux') return;
  const { server, port } = await serve(0);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-engine-dead-'));
  try {
    const child = spawn('node', ['cli.mjs', 'capture', `http://127.0.0.1:${port}/motion-fit.html`, '--out', outDir], {
      cwd: path.join(path.dirname(new URL(import.meta.url).pathname), '..'),
      stdio: 'ignore',
    });
    await new Promise((r) => setTimeout(r, 5000));
    assert.ok(alive(child.pid), 'capture child should be running before the kill');
    const shells = chromeDescendantsOf(child.pid);
    assert.ok(shells.length > 0, 'capture should have launched a browser');
    // F36: kill the BROWSER (not the CLI) — the run must notice the dead
    // target, record the cause, and fail every later stage with no data.
    for (const pid of shells) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    const code = await new Promise((resolve) => {
      const to = setTimeout(() => resolve('TIMEOUT'), 180000);
      child.on('exit', (c, sig) => { clearTimeout(to); resolve({ c, sig }); });
    });
    assert.notEqual(code, 'TIMEOUT', 'child never exited after browser kill');
    assert.equal(code.c, 2, `exit code with dead target (got ${JSON.stringify(code)})`);
    const report = path.join(outDir, '127.0.0.1', 'report.md');
    assert.ok(fs.existsSync(report), 'report.md exists after target death');
    const text = fs.readFileSync(report, 'utf8');
    assert.ok(/failed: target closed/.test(text), 'report marks later stages failed: target closed');
    assert.ok(/target lost during/.test(text), 'report records where the target was lost');
    const deadStages = text.split('\n').filter((l) => /failed: target closed/.test(l));
    assert.ok(deadStages.length >= 3, `at least 3 stages failed: target closed (got ${deadStages.length})`);
    // No data from the dead tab: extractor outputs stay absent (stubs only).
    for (const f of ['tokens.json']) {
      const p = path.join(outDir, '127.0.0.1', f);
      if (fs.existsSync(p)) {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'));
        assert.ok(j.phase === 0 || !j.colors, `${f} must not carry measured data from a dead tab`);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}, { timeout: 240000 });

test('SIGTERM mid-capture: exit 143 within 6 s, partial report, no shell left', async () => {
  if (process.platform !== 'linux') return; // PID tracking is /proc-based
  const { server, port } = await serve(0);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'design-engine-sig-'));
  try {
    const child = spawn('node', ['cli.mjs', 'capture', `http://127.0.0.1:${port}/motion-fit.html`, '--out', outDir], {
      cwd: path.join(path.dirname(new URL(import.meta.url).pathname), '..'),
      stdio: 'ignore',
    });
    // Let the capture get a browser open (settle/scroll phase).
    await new Promise((r) => setTimeout(r, 4000));
    assert.ok(alive(child.pid), 'capture child should be running before SIGTERM');
    const shellsBefore = chromeDescendantsOf(child.pid);
    assert.ok(shellsBefore.length > 0, `capture should have launched a browser (found ${shellsBefore.length})`);
    const t0 = Date.now();
    child.kill('SIGTERM');
    const code = await new Promise((resolve) => {
      const to = setTimeout(() => resolve('TIMEOUT'), 15000);
      child.on('exit', (c, sig) => { clearTimeout(to); resolve({ c, sig }); });
    });
    const dt = Date.now() - t0;
    assert.notEqual(code, 'TIMEOUT', 'child never exited after SIGTERM');
    assert.equal(code.c, 143, `exit code after SIGTERM (got ${code.c}/${code.sig})`);
    assert.ok(dt <= 6000, `exit took ${dt} ms, budget is 6000 ms`);
    // Partial report was written before the SIGKILL.
    const report = path.join(outDir, '127.0.0.1', 'report.md');
    assert.ok(fs.existsSync(report), 'partial report.md exists');
    const text = fs.readFileSync(report, 'utf8');
    assert.ok(/interrupted: signal/i.test(text), 'report notes the signal interruption');
    // No headless shell left: every browser PID from before is gone.
    await new Promise((r) => setTimeout(r, 1000));
    const lingering = shellsBefore.filter(alive);
    assert.deepEqual(lingering, [], `lingering browser PIDs: ${lingering.join(',')}`);
    const shellsAfter = chromeDescendantsOf(child.pid);
    assert.deepEqual(shellsAfter, [], `browser descendants remain: ${shellsAfter.join(',')}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}, { timeout: 120000 });
