#!/usr/bin/env node
// Cross-platform setup: installs Playwright browsers + headless shell, checks ffmpeg.
// Never uses sudo; never assumes the motion studio or any machine-specific path.
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

function playwrightCacheHasChromium() {
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    return fs.readdirSync(cache).some((e) => e.startsWith('chromium-'));
  } catch { return false; }
}

const pwBin = (() => {
  const local = path.join(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'playwright-core.cmd' : 'playwright-core');
  // playwright-core ships an install CLI via `npx playwright-core install`.
  return fs.existsSync(local) ? 'npx playwright-core' : 'npx -y playwright-core@1.63.0';
})();

console.log(`node ${process.version} on ${process.platform}/${process.arch}`);

try {
  if (!playwrightCacheHasChromium()) {
    sh(`${pwBin} install chromium`);
  } else {
    console.log('playwright chromium cache present, skipping full install');
  }
  sh(`${pwBin} install chrome-headless-shell`);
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
