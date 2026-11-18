// The engine's capture pipeline as an importable function, so the CLI and
// the studio run the same code (07-studio.md: the UI calls the engine).
// Emits events for live progress; writes report.md in a finally.
import fs from 'node:fs';
import path from 'node:path';
import {
  openPage, waitForSettled, detectAndHideOverlays,
  scrollToWake, captureFullPage, pageContentSize,
} from './browser.mjs';
import { captureSnapshotTable } from './tokens/snapshot-table.mjs';
import { extractTokens } from './tokens/index.mjs';
import { VAR_USE_SCRIPT } from './tokens/vars.mjs';
import { runStage } from './stages.mjs';
import { siteDir, writeReport, writeStubJson } from './report.mjs';

export async function runCapture(url, { outRoot = 'out', runToken = null, onEvent = null } = {}) {
  const emit = (e) => { try { onEvent && onEvent(e); } catch {} };
  const cancelled = () => !!(runToken && runToken.cancelled);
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
    writeStubJson(dir, host, { skipTokens: !!reportData.tokens });
    writeReport(dir, reportData);
  };
  const track = async (name, fn, opts) => {
    emit({ type: 'stage', name, phase: 'start' });
    const s = await runStage(name, fn, opts);
    stages.push({ name: s.name, ok: s.ok, ms: s.ms, attempts: s.attempts, error: s.error });
    emit({ type: 'stage', name, phase: 'end', ok: s.ok, ms: s.ms, error: s.error });
    return s;
  };
  const stopIfCancelled = (label) => {
    if (cancelled()) {
      failures.push(`${label}: cancelled`);
      emit({ type: 'log', msg: `${label} cancelled` });
      return true;
    }
    return false;
  };

  const openStage = await track('open', (t) => openPage(url, { kind: 'live' }), { timeoutMs: 90000 });
  if (!openStage.ok) {
    failures.push(`open: ${openStage.error}`);
    finish();
    return { dir, host, failures, reportData, status: 'failed' };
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

    const combine = (stageToken) => ({
      get cancelled() { return !!(stageToken.cancelled || cancelled()); },
    });

    if (!stopIfCancelled('settle')) {
      const settleStage = await track('settle', () => waitForSettled(handle), { timeoutMs: 60000 });
      const settled = settleStage.ok ? settleStage.result : { settled: false, pending: [settleStage.error] };
      reportData.settled = !!settled.settled;
      reportData.pending = settled.pending || [];
      if (!settled.settled) failures.push(`settle: ${(settled.pending || []).join(', ')}`);
      else if (settleStage.ms > 0) notes.push(`settle took ${settleStage.ms} ms`);
    }

    if (!stopIfCancelled('overlays')) {
      const overlayStage = await track('overlays', () => detectAndHideOverlays(page), { timeoutMs: 60000 });
      if (!overlayStage.ok) failures.push(`overlays: ${overlayStage.error}`);
      else reportData.overlays = overlayStage.result;
    }

    if (!stopIfCancelled('scroll')) {
      let scrollBudget = 60000;
      try {
        const h0 = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 9000);
        const estSteps = Math.min(40, Math.ceil(h0 / 300));
        scrollBudget = Math.min(300000, Math.max(60000, estSteps * 6000));
        notes.push(`scroll budget ${scrollBudget} ms for ~${estSteps} steps`);
      } catch {}
      const scrollStage = await track('scroll', (t) => scrollToWake(page, cdp, combine(t)), { timeoutMs: scrollBudget });
      if (!scrollStage.ok) failures.push(`scroll: ${scrollStage.error}`);
    }

    if (!stopIfCancelled('stylesheets')) {
      const sheetStage = await track('stylesheets', async () => {
        let read = 0, failed = 0;
        const texts = [];
        for (const h of state.styleSheetAdded) {
          try {
            const { text } = await cdp.send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId });
            read++;
            texts.push({ url: h.sourceURL || null, text });
          } catch { failed++; }
        }
        state.sheetTexts = texts;
        return { total: state.styleSheetAdded.length, read, failed };
      }, { timeoutMs: 60000 });
      if (!sheetStage.ok) failures.push(`stylesheets: ${sheetStage.error}`);
      else {
        reportData.stylesheets = sheetStage.result.total;
        reportData.sheetsRead = sheetStage.result.read;
        reportData.sheetsFailed = sheetStage.result.failed;
        if (sheetStage.result.failed) notes.push(`${sheetStage.result.failed} stylesheet(s) unreadable via CDP`);
      }
      reportData.animations_seen = state.animationsSeen.length;
    }

    if (!stopIfCancelled('screenshot')) {
      let shotBudget = 60000;
      try {
        const { height: h } = await pageContentSize(cdp);
        const tiles = Math.ceil(Math.min(h, 60000) / 900);
        shotBudget = Math.min(300000, Math.max(60000, tiles * 20000));
        notes.push(`screenshot budget ${shotBudget} ms for ~${tiles} tiles`);
      } catch (e) { notes.push(`could not pre-measure page height: ${e.message}`); }
      const shotStage = await track('screenshot', (t) => captureFullPage(handle, path.join(dir, 'evidence', 'page-1440.png'), {
        stickyOutPath: path.join(dir, 'evidence', 'sticky-header.png'),
        cancelled: combine(t),
      }), { timeoutMs: shotBudget });
      if (!shotStage.ok) failures.push(`screenshot: ${shotStage.error}`);
      else {
        const shot = shotStage.result;
        reportData.screenshot = {
          path: 'evidence/page-1440.png', width: shot.width, height: shot.height,
          tiles: shot.tiles, truncated: shot.truncated,
          stickyShot: shot.stickyShot ? 'evidence/sticky-header.png' : null,
        };
        if (shot.truncated) notes.push('page taller than 60000 px cap; screenshot truncated (see plan: stitching limit)');
        if (shot.stickyCount > 0 && !shot.stickyShot) notes.push(`${shot.stickyCount} fixed/sticky element(s) hidden after first tile; no separate crop (empty bbox)`);
      }
    }

    if (!stopIfCancelled('viewports')) {
      const widthsStage = await track('viewports', async () => {
        for (const w of [768, 375]) {
          if (cancelled()) throw new Error('cancelled');
          await page.setViewportSize({ width: w, height: 900 });
          await new Promise((r) => setTimeout(r, 800));
          const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
          fs.writeFileSync(path.join(dir, 'evidence', `page-${w}.png`), Buffer.from(data, 'base64'));
        }
      }, { timeoutMs: 180000 });
      if (!widthsStage.ok) failures.push(`viewports: ${widthsStage.error}`);
    }

    // Phase 1: static tokens. Snapshots at 3 widths + dark; extractor is
    // pure (lib/tokens), the stage only collects browser data.
    if (!stopIfCancelled('tokens')) {
      const tokensStage = await track('tokens', async (t) => {
        const cancel = () => t.cancelled || cancelled();
        const snapAt = async (width, scheme) => {
          if (cancel()) throw new Error('cancelled');
          await page.setViewportSize({ width, height: 900 });
          await new Promise((r) => setTimeout(r, 800));
          return captureSnapshotTable(cdp);
        };
        const rows1440 = await snapAt(1440);
        const rows768 = await snapAt(768);
        const rows375 = await snapAt(375);
        const varUse = await page.evaluate(VAR_USE_SCRIPT).catch(() => ({ inline: {}, computed: {} }));
        let rowsDark = null, darkVars = null;
        try {
          await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
          await new Promise((r) => setTimeout(r, 800));
          if (cancel()) throw new Error('cancelled');
          rowsDark = await captureSnapshotTable(cdp);
          darkVars = (await page.evaluate(VAR_USE_SCRIPT).catch(() => ({ computed: {} }))).computed || {};
        } catch (e) {
          if (/cancelled/.test(String(e?.message))) throw e;
          notes.push(`dark snapshot failed: ${e.message}`);
        } finally {
          try { await cdp.send('Emulation.setEmulatedMedia', {}); } catch {}
          await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
        }
        const tokens = extractTokens({
          site: host, captured_at: new Date().toISOString(),
          widths: [1440, 768, 375],
          rows1440, rows768, rows375, rowsDark,
          styleSheets: state.sheetTexts || [],
          inlineVarUse: varUse.inline || {}, computedVars: varUse.computed || {},
          darkVars,
        });
        fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify(tokens, null, 2) + '\n');
        return { colors: tokens.colors.length, type: tokens.type.length };
      }, { timeoutMs: 300000 });
      if (!tokensStage.ok) failures.push(`tokens: ${tokensStage.error}`);
      else {
        reportData.tokens = tokensStage.result;
        notes.push(`tokens: ${tokensStage.result.colors} colour clusters, ${tokensStage.result.type} type groups`);
      }
    }
  } finally {
    try { await handle.close(); } catch {}
    finish();
  }

  const status = cancelled() ? 'cancelled' : (failures.length ? 'failed' : 'done');
  return { dir, host, failures, reportData, status };
}
