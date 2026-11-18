#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { freemem } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  openPage, waitForSettled, detectAndHideOverlays,
  scrollToWake, captureFullPage, resolveBrowser, browserVersion,
} from './lib/browser.mjs';
import { siteDir, writeReport, writeStubJson } from './lib/report.mjs';

function arg(name, def = null) {
  const i = process.argv.indexOf(name);
  if (i < 0) return def;
  return process.argv[i + 1] ?? def;
}
function has(name) { return process.argv.includes(name); }

async function cmdCapture() {
  const url = process.argv[3];
  if (!url) { console.error('usage: node cli.mjs capture <url> [--out dir] [--widths 1440,768,375]'); process.exit(1); }
  const outRoot = arg('--out', 'out');
  const dir = siteDir(url, outRoot);
  const failures = [];
  const notes = [];
  const stagesArg = arg('--stages', 'all');
  void stagesArg; // phase 0 runs all stages; --stages re-run lands with tokens/motion phases.

  let handle = null;
  try {
    handle = await openPage(url, { kind: 'live' });
  } catch (e) {
    console.error(`open failed: ${e.message}`);
    process.exit(1);
  }
  const { page, cdp, state, resolved } = handle;
  const version = browserVersion(resolved.path);

  const settled = await waitForSettled(handle).catch((e) => ({ settled: false, ms: 0, pending: [String(e.message)] }));
  if (!settled.settled) notes.push(`did not settle; pending: ${settled.pending.join(', ')}`);

  const overlays = await detectAndHideOverlays(page);
  await scrollToWake(page, cdp).catch((e) => failures.push(`scroll: ${e.message}`));

  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  let shot = null;
  try {
    shot = await captureFullPage(handle, path.join(dir, 'evidence', 'page-1440.png'));
  } catch (e) { failures.push(`screenshot: ${e.message}`); }

  // Stylesheet bodies incl. cross-origin (proves enable-before-navigation order).
  let sheetCount = state.styleSheetAdded.length;
  let sheetErrors = 0;
  for (const h of state.styleSheetAdded) {
    if (h.origin === 'regular' || !h.sourceURL) continue;
    try { await cdp.send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId }); }
    catch { sheetErrors++; }
  }
  if (sheetErrors) notes.push(`${sheetErrors} cross-origin stylesheet(s) unreadable`);

  // Narrow viewport screenshots (evidence only in phase 0).
  for (const w of [768, 375]) {
    try {
      await page.setViewportSize({ width: w, height: 900 });
      await new Promise((r) => setTimeout(r, 800));
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(dir, 'evidence', `page-${w}.png`), Buffer.from(data, 'base64'));
    } catch (e) { notes.push(`viewport ${w} screenshot failed: ${e.message}`); }
  }

  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } })();
  writeStubJson(dir, host);
  writeReport(dir, {
    url, captured_at: new Date().toISOString(),
    browser: `${version.raw} @ ${resolved.path}`, browser_from: resolved.from,
    settled: settled.settled, pending: settled.pending, overlays,
    screenshot: shot ? { path: 'evidence/page-1440.png', width: shot.width, height: shot.height, tiles: shot.tiles } : null,
    animations_seen: state.animationsSeen.length, stylesheets: sheetCount,
    notes, failures,
  });

  await handle.close();
  console.log(`wrote ${dir}/`);
  if (failures.length) { console.error(`failures:\n- ${failures.join('\n- ')}`); process.exit(2); }
}

async function cmdDoctor() {
  console.log(`node ${process.version}`);
  for (const kind of ['live', 'frames']) {
    try {
      const r = resolveBrowser(kind);
      if (!r.path) { console.log(`${kind}: missing (run npm run setup)`); continue; }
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
