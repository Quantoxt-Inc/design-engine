#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { freemem } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  openPage, waitForSettled, detectAndHideOverlays,
  scrollToWake, captureFullPage, pageContentSize,
  resolveBrowser, browserVersion,
} from './lib/browser.mjs';
import { runStage } from './lib/stages.mjs';
import { siteDir, writeReport, writeStubJson } from './lib/report.mjs';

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
      return { error: `unexpected argument ${flag}` };
    }
  }
  return out;
}

async function cmdCapture() {
  const parsed = parseCaptureArgs(process.argv);
  if (parsed.error) { console.error(parsed.error); process.exit(1); }
  const { url, outRoot } = parsed;
  const dir = siteDir(url, outRoot);
  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  const failures = [];
  const notes = [];
  const stages = [];
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } })();

  const reportData = {
    url, captured_at: new Date().toISOString(),
    browser: 'not launched', browser_from: '-',
    settled: false, pending: [], overlays: [],
    screenshot: null, animations_seen: 0,
    stylesheets: 0, sheetsRead: 0, sheetsFailed: 0,
    notes, failures, stages,
  };
  const finish = () => {
    reportData.captured_at = reportData.captured_at;
    writeStubJson(dir, host);
    writeReport(dir, reportData);
  };

  // Open (own timeout; a failed open still writes a report).
  const openStage = await runStage('open', () => openPage(url, { kind: 'live' }), { timeoutMs: 90000 });
  stages.push({ name: openStage.name, ok: openStage.ok, ms: openStage.ms, attempts: openStage.attempts, error: openStage.error });
  if (!openStage.ok) {
    failures.push(`open: ${openStage.error}`);
    finish();
    console.error(`open failed: ${openStage.error}`);
    process.exit(1);
  }
  const handle = openStage.result;
  try {
    const { page, cdp, state, resolved, version } = handle;
    reportData.browser = `${version.raw} @ ${resolved.path || 'playwright default (pinned headless shell)'}`;
    reportData.browser_from = resolved.from;
    if (state.sandboxDisabled) {
      reportData.sandboxDisabled = true;
      notes.push('chromium sandbox disabled: sandboxed launch failed, retried with --no-sandbox');
    }

    const settleStage = await runStage('settle', () => waitForSettled(handle), { timeoutMs: 60000 });
    stages.push({ name: settleStage.name, ok: settleStage.ok, ms: settleStage.ms, attempts: settleStage.attempts, error: settleStage.error });
    const settled = settleStage.ok ? settleStage.result : { settled: false, pending: [settleStage.error] };
    reportData.settled = !!settled.settled;
    reportData.pending = settled.pending || [];
    if (!settled.settled) {
      failures.push(`settle: ${(settled.pending || []).join(', ')}`);
    } else if (settleStage.ms > 0) {
      notes.push(`settle took ${settleStage.ms} ms`);
    }

    const overlayStage = await runStage('overlays', () => detectAndHideOverlays(page), { timeoutMs: 60000 });
    stages.push({ name: overlayStage.name, ok: overlayStage.ok, ms: overlayStage.ms, attempts: overlayStage.attempts, error: overlayStage.error });
    if (!overlayStage.ok) failures.push(`overlays: ${overlayStage.error}`);
    else reportData.overlays = overlayStage.result;

    // Scroll budget scales with page height (treg.to needs ~56 s best case
    // with 4 live canvases). Default 60 s, cap 300 s, disclosed in report.
    let scrollBudget = 60000;
    try {
      const h0 = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 9000);
      const estSteps = Math.min(40, Math.ceil(h0 / 300));
      scrollBudget = Math.min(300000, Math.max(60000, estSteps * 6000));
      notes.push(`scroll budget ${scrollBudget} ms for ~${estSteps} steps`);
    } catch {}
    const scrollStage = await runStage('scroll', (token) => scrollToWake(page, cdp, token), { timeoutMs: scrollBudget });
    stages.push({ name: scrollStage.name, ok: scrollStage.ok, ms: scrollStage.ms, attempts: scrollStage.attempts, error: scrollStage.error });
    if (!scrollStage.ok) failures.push(`scroll: ${scrollStage.error}`);

    // F17: read EVERY stylesheet body (author sheets included, not just
    // cross-origin). Phase 1 parses this text; failures are counted, not fatal.
    const sheetStage = await runStage('stylesheets', async () => {
      let read = 0, failed = 0;
      for (const h of state.styleSheetAdded) {
        try { await cdp.send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId }); read++; }
        catch { failed++; }
      }
      return { total: state.styleSheetAdded.length, read, failed };
    }, { timeoutMs: 60000 });
    stages.push({ name: sheetStage.name, ok: sheetStage.ok, ms: sheetStage.ms, attempts: sheetStage.attempts, error: sheetStage.error });
    if (!sheetStage.ok) {
      failures.push(`stylesheets: ${sheetStage.error}`);
    } else {
      reportData.stylesheets = sheetStage.result.total;
      reportData.sheetsRead = sheetStage.result.read;
      reportData.sheetsFailed = sheetStage.result.failed;
      if (sheetStage.result.failed) notes.push(`${sheetStage.result.failed} stylesheet(s) unreadable via CDP`);
    }
    reportData.animations_seen = state.animationsSeen.length;

    // Screenshot budget scales with page height: canvas-heavy pages cost
    // ~7 s per tile (treg.to: 4 canvases). Default 60 s, cap 300 s.
    // Measured first so the timeout is disclosed in the report, not a hang.
    let shotBudget = 60000;
    try {
      const { height: h } = await pageContentSize(cdp);
      const tiles = Math.ceil(Math.min(h, 60000) / 900);
      shotBudget = Math.min(300000, Math.max(60000, tiles * 20000));
      notes.push(`screenshot budget ${shotBudget} ms for ~${tiles} tiles`);
    } catch (e) { notes.push(`could not pre-measure page height: ${e.message}`); }
    const shotStage = await runStage('screenshot', (token) => captureFullPage(handle, path.join(dir, 'evidence', 'page-1440.png'), {
      stickyOutPath: path.join(dir, 'evidence', 'sticky-header.png'),
      cancelled: token,
    }), { timeoutMs: shotBudget });
    stages.push({ name: shotStage.name, ok: shotStage.ok, ms: shotStage.ms, attempts: shotStage.attempts, error: shotStage.error });
    if (!shotStage.ok) {
      failures.push(`screenshot: ${shotStage.error}`);
    } else {
      const shot = shotStage.result;
      reportData.screenshot = {
        path: 'evidence/page-1440.png', width: shot.width, height: shot.height,
        tiles: shot.tiles, truncated: shot.truncated,
        stickyShot: shot.stickyShot ? 'evidence/sticky-header.png' : null,
      };
      if (shot.truncated) notes.push('page taller than 60000 px cap; screenshot truncated (see plan: stitching limit)');
      if (shot.stickyCount > 0 && !shot.stickyShot) notes.push(`${shot.stickyCount} fixed/sticky element(s) hidden after first tile; no separate crop (empty bbox)`);
    }

    const widthsStage = await runStage('viewports', async () => {
      for (const w of [768, 375]) {
        await page.setViewportSize({ width: w, height: 900 });
        await new Promise((r) => setTimeout(r, 800));
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(dir, 'evidence', `page-${w}.png`), Buffer.from(data, 'base64'));
      }
    }, { timeoutMs: 60000 });
    stages.push({ name: widthsStage.name, ok: widthsStage.ok, ms: widthsStage.ms, attempts: widthsStage.attempts, error: widthsStage.error });
    if (!widthsStage.ok) failures.push(`viewports: ${widthsStage.error}`);
  } finally {
    try { await handle.close(); } catch {}
    finish();
  }

  console.log(`wrote ${dir}/`);
  if (failures.length) { console.error(`failures:\n- ${failures.join('\n- ')}`); process.exit(2); }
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
