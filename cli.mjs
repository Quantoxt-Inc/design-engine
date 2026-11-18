#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { freemem } from 'node:os';
import { runCapture } from './lib/capture.mjs';
import { resolveBrowser, browserVersion } from './lib/browser.mjs';

function parseCaptureArgs(argv) {
  const out = { url: null, outRoot: 'out' };
  const rest = argv.slice(3);
  if (!rest[0] || rest[0].startsWith('--')) return { error: 'usage: node cli.mjs capture <url> [--out dir]' };
  out.url = rest[0];
  for (let i = 1; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--out') {
      const val = rest[++i];
      if (!val) return { error: '--out needs a directory' };
      out.outRoot = val;
    } else if (flag.startsWith('--')) {
      return { error: `unknown flag ${flag} (capture accepts only --out in phase 0)` };
    } else {
      return { error: `unexpected argument ${rest[i]}` };
    }
  }
  return out;
}

async function cmdCapture() {
  const parsed = parseCaptureArgs(process.argv);
  if (parsed.error) { console.error(parsed.error); process.exit(1); }
  const { dir, failures, status } = await runCapture(parsed.url, {
    outRoot: parsed.outRoot,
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
  if (cmd === 'validate' || cmd === 'publish') {
    console.error(`${cmd} lands in phase 8 (agent pass + validator).`);
    process.exit(1);
  }
  console.log('usage: node cli.mjs <capture|doctor> ...');
  process.exit(1);
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
