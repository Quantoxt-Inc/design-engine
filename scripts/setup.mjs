#!/usr/bin/env node
// Cross-platform setup: installs the pinned Playwright Chromium (+ headless
// shell for deterministic capture), checks ffmpeg. Idempotent: always runs
// the installs. Never uses sudo; never assumes machine-specific paths.
import { execSync, spawnSync } from 'node:child_process';

function sh(cmd) {
  console.log(`$ ${cmd}`);
  const r = spawnSync(cmd, { shell: true, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`command failed: ${cmd}`);
}

function hasFfmpeg() {
  try { execSync('ffmpeg -version', { stdio: 'ignore' }); return true; }
  catch { return false; }
}

function ffmpegHint() {
  if (process.platform === 'darwin') return 'brew install ffmpeg';
  if (process.platform === 'win32') return 'winget install ffmpeg  (or choco install ffmpeg)';
  try {
    execSync('command -v apt-get', { stdio: 'ignore' });
    return 'sudo apt-get install -y ffmpeg';
  } catch {}
  return 'install ffmpeg for your OS: https://ffmpeg.org/download.html';
}

const pwBin = 'npx -y playwright-core@1.63.0';

console.log(`node ${process.version} on ${process.platform}/${process.arch}`);

try {
  // Idempotent: re-running is a no-op when already installed.
  // `chromium` includes the headless shell; the second line pins its name
  // (chromium-headless-shell) so a stale install can't linger unnoticed.
  sh(`${pwBin} install chromium`);
  sh(`${pwBin} install chromium-headless-shell`);
} catch (e) {
  console.error(`browser install failed: ${e.message}`);
  console.error('Set DESIGN_ENGINE_BROWSER to a Chromium/Chrome binary you already have, then re-run.');
  process.exit(1);
}

if (hasFfmpeg()) {
  console.log('ffmpeg: present');
} else {
  console.log(`ffmpeg: MISSING (needed for frame sheets/clips). Install: ${ffmpegHint()}`);
}

console.log('done. Run: node cli.mjs doctor');
