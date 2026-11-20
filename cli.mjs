#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { freemem } from 'node:os';
import { runCapture } from './lib/capture.mjs';
import { resolveBrowser, browserVersion } from './lib/browser.mjs';

function parseCaptureArgs(argv) {
  const out = { url: null, outRoot: null, budgetMs: 240000, budgetAuto: true };
  const rest = argv.slice(3);
  if (!rest[0] || rest[0].startsWith('--')) return { error: 'usage: node cli.mjs capture <url> [--out dir] [--budget seconds]' };
  out.url = rest[0];
  for (let i = 1; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--out') {
      const val = rest[++i];
      if (!val) return { error: '--out needs a directory' };
      out.outRoot = val;
    } else if (flag === '--budget') {
      const val = Number(rest[++i]);
      if (!isFinite(val) || val <= 0) return { error: '--budget needs a positive number of seconds' };
      out.budgetMs = Math.round(val * 1000);
      out.budgetAuto = false;
    } else if (flag.startsWith('--')) {
      return { error: `unknown flag ${flag} (capture accepts only --out and --budget)` };
    } else {
      return { error: `unexpected argument ${rest[i]}` };
    }
  }
  return out;
}

async function cmdCapture() {
  const parsed = parseCaptureArgs(process.argv);
  if (parsed.error) { console.error(parsed.error); process.exit(1); }
  // F35: our own signal handlers (Playwright's are disabled at launch).
  // Partial report first, SIGKILL every browser we launched, exit 143 —
  // all inside a 5 s hard deadline.
  const control = {};
  let signaled = false;
  const onSignal = (sig) => {
    if (signaled) { try { process.exit(143); } catch {} return; }
    signaled = true;
    const killer = setTimeout(() => { try { process.exit(143); } catch {} }, 5000);
    try { killer.unref(); } catch {}
    (async () => {
      try { if (control.finish) control.finish(); } catch {}
      try {
        const { forceKillAll } = await import('./lib/browser.mjs');
        await forceKillAll({ timeoutMs: 4000 });
      } catch {}
      try { clearTimeout(killer); } catch {}
      process.exit(143);
    })();
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);
  process.on('SIGHUP', onSignal);
  const { dir, failures, status } = await runCapture(parsed.url, {
    outRoot: parsed.outRoot,
    budgetMs: parsed.budgetMs,
    budgetAuto: parsed.budgetAuto,
    control,
    onEvent: (e) => {
      if (e.type === 'stage' && e.phase === 'end') {
        console.log(`- ${e.name}: ${e.ok ? 'ok' : 'FAILED'} (${e.ms} ms)${e.ok ? '' : ` — ${e.error}`}`);
      }
    },
  });
  console.log(`wrote ${dir}/`);
  if (status === 'cancelled' || failures.length) {
    console.error(`failures:\n- ${failures.join('\n- ')}`);
    process.exit(2);
  }
}

async function cmdDoctor() {
  console.log(`node ${process.version}`);
  for (const kind of ['live', 'frames']) {
    try {
      const r = resolveBrowser(kind);
      if (!r.path) {
        console.log(`${kind}: playwright pinned headless shell (resolved at launch; run npm run setup) [${r.from}]`);
        continue;
      }
      const v = browserVersion(r.path);
      console.log(`${kind}: ${v.raw} [${r.from}] ${r.path}${v.major && v.major < 120 ? ' (WARN: major < 120)' : ''}`);
    } catch (e) { console.log(`${kind}: ${e.message}`); }
  }
  // F60b: the GPU path is the default for live captures. Probe once (the
  // same probe openPage uses) and report the UNMASKED_RENDERER string plus
  // which path a capture would take. DESIGN_ENGINE_GPU=0 forces off, =1
  // forces on. A failed probe falls back to the software path silently.
  try {
    const { gpuMode, probeGpuRenderer } = await import('./lib/browser.mjs');
    const m = gpuMode();
    if (m.mode === 'off') {
      console.log('gpu: forced off (DESIGN_ENGINE_GPU=0; renderer read at launch, see report.md)');
    } else if (m.mode === 'on') {
      console.log('gpu: forced on (DESIGN_ENGINE_GPU=1; renderer read at launch, see report.md)');
    } else {
      const probe = await probeGpuRenderer({ timeoutMs: 45000 });
      console.log(`gpu: auto → ${probe.real ? 'on' : 'off'} (renderer: ${probe.renderer || 'unavailable'}) [probe]`);
    }
  } catch (e) { console.log(`gpu: probe failed (${e.message}); captures fall back to the software path`); }
  const hasFfmpeg = (() => {
    try { execSync('ffmpeg -version', { stdio: 'ignore' }); return true; }
    catch { return false; }
  })();
  console.log(`ffmpeg: ${hasFfmpeg ? 'yes' : 'missing (see README for install command)'}`);
  console.log(`free memory: ${(freemem() / 1e9).toFixed(1)} GB`);
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'capture') return cmdCapture();
  if (cmd === 'doctor') return cmdDoctor();
  if (cmd === 'validate') return cmdValidate();
  if (cmd === 'publish') return cmdPublish();
  console.log('usage: node cli.mjs <capture|doctor|validate|publish> ...');
  process.exit(1);
}

async function cmdValidate() {
  const { validateSite, formatProblems } = await import('./lib/validate.mjs');
  const dir = process.argv[3];
  if (!dir) { console.error('usage: node cli.mjs validate out/<site>'); process.exit(1); }
  const { ok, problems } = validateSite(dir);
  for (const line of formatProblems(problems)) console.log(line);
  console.log(ok ? 'validate: clean' : `validate: ${problems.length} problem(s)`);
  process.exit(ok ? 0 : 1);
}

async function cmdPublish() {
  const { validateSite, formatProblems } = await import('./lib/validate.mjs');
  const dir = process.argv[3];
  if (!dir) { console.error('usage: node cli.mjs publish out/<site> [--to dir] [--force]'); process.exit(1); }
  const rest = process.argv.slice(4);
  let to = null, force = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--to') { to = rest[++i]; if (!to) { console.error('publish: --to needs a directory'); process.exit(1); } }
    else if (rest[i] === '--force') force = true;
    else { console.error(`publish: unknown flag ${rest[i]} (accepts only --to and --force)`); process.exit(1); }
  }
  const { ok, problems } = validateSite(dir);
  if (!ok) {
    for (const line of formatProblems(problems)) console.log(line);
    console.error(`publish: refused (validate failed with ${problems.length} problem(s))`);
    process.exit(1);
  }
  const { publishSite } = await import('./lib/publish.mjs');
  try {
    const dest = publishSite(dir, { to, force });
    console.log(`published ${dest}`);
  } catch (e) {
    console.error(`publish: refused (${e.message})`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
