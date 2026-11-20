// The engine's capture pipeline as an importable function, so the CLI and
// the studio run the same code (07-studio.md: the UI calls the engine).
// Emits events for live progress; writes report.md in a finally.
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import {
  openPage, waitForSettled, detectAndHideOverlays,
  scrollToWake, captureFullPage, pageContentSize, tileSettle,
} from './browser.mjs';
import { captureSnapshotTable } from './tokens/snapshot-table.mjs';
import { extractTokens } from './tokens/index.mjs';
import { extractType, collectRenderedFonts, resolveWebfontFlags } from './tokens/type.mjs';
import { extractStates } from './tokens/states.mjs';
import { extractComponents, overlayComponents } from './tokens/components.mjs';
import { snapshotAndStitch, cropAligned, writeCrops, snapshotSignature, signaturesMatch, signatureDiag } from './tokens/align.mjs';
import { extractGraphics } from './graphics/index.mjs';
import { VAR_USE_SCRIPT } from './tokens/vars.mjs';
import { captureDarkSnapshot } from './tokens/themes.mjs';
import { runStage, isTargetClosed } from './stages.mjs';
import { PERF, perfLog } from './browser.mjs';
import { siteDir, writeReport, writeStubJson, resolveOutRoot } from './report.mjs';

// F60: sub-stage timer. One line on stderr when DE_PERF=1; zero overhead
// otherwise (Date.now + a branch).
const sub = async (label, fn) => {
  const t = Date.now();
  try { return await fn(); }
  finally { perfLog(`${label}: ${Date.now() - t} ms`); }
};

export async function runCapture(url, { outRoot = null, runToken = null, onEvent = null, budgetMs = 240000, budgetAuto = false, control = null } = {}) {
  const emit = (e) => { try { onEvent && onEvent(e); } catch {} };
  const cancelled = () => !!(runToken && runToken.cancelled);
  outRoot = resolveOutRoot(url, outRoot);
  const dir = siteDir(url, outRoot);
  fs.mkdirSync(path.join(dir, 'evidence'), { recursive: true });
  const failures = [];
  const notes = [];
  const stages = [];
  const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } })();
  const runT0 = Date.now();
  // F36: once the page or browser is gone, every remaining stage is
  // failed: target closed with no data (code measures — no numbers from
  // a dead tab). targetDead carries the recorded crash cause.
  let targetDead = null;
  let liveState = null;
  let liveHandle = null;
  let budgetNoted = false;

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
  // F35: the CLI signal handler calls control.finish() for a partial
  // report before SIGKILLing the browsers.
  if (control) control.finish = () => {
    failures.push('interrupted: signal received, partial report');
    finish();
  };
  const recordSkip = (name, reason, skipped) => {
    const s = { name, ok: false, ms: 0, attempts: 0, error: reason };
    if (skipped) s.skipped = true;
    stages.push(s);
    failures.push(`${name}: ${reason}`);
    emit({ type: 'stage', name, phase: 'end', ok: false, ms: 0, error: reason });
    return s;
  };
  const markTargetDead = (cause, where) => {
    if (targetDead) return;
    targetDead = `failed: target closed (${cause})`;
    notes.push(`target lost during ${where}: ${cause} — every later stage is failed: target closed with no data (code measures, no numbers from a dead tab)`);
  };
  const track = async (name, fn, opts) => {
    // F36: a dead target short-circuits everything downstream. The browser
    // can also die between stages, so check the connection first — a
    // SIGKILLed browser never answers another CDP call.
    if (name !== 'open' && liveHandle) {
      let connected = true;
      try { connected = liveHandle.browser.isConnected(); } catch { connected = false; }
      if (!connected) markTargetDead((liveState && liveState.crashCause) || 'browser disconnected', name);
    }
    if (name !== 'open' && targetDead) return recordSkip(name, targetDead, false);
    // F35: whole-run budget — stages past it are skipped and listed.
    if (name !== 'open' && Date.now() - runT0 > budgetMs) {
      if (!budgetNoted) {
        budgetNoted = true;
        notes.push(`whole-run budget ${budgetMs} ms exceeded: later stages skipped and listed below`);
      }
      return recordSkip(name, 'skipped (whole-run budget exceeded)', true);
    }
    emit({ type: 'stage', name, phase: 'start' });
    // F60: per-stage CDP/page.evaluate counts (DE_PERF only). page.evaluate
    // calls ride the Runtime domain, cdp.send everything else; both go
    // through the saturated main thread, so the counts explain stage time.
    let unpatch = () => {};
    let cdpCalls = 0, evalCalls = 0;
    if (PERF && liveHandle) {
      try {
        const cdpObj = liveHandle.cdp, pageObj = liveHandle.page;
        const origSend = cdpObj.send.bind(cdpObj);
        const origEval = pageObj.evaluate.bind(pageObj);
        cdpObj.send = (...a) => { cdpCalls++; return origSend(...a); };
        pageObj.evaluate = (...a) => { evalCalls++; return origEval(...a); };
        unpatch = () => { try { cdpObj.send = origSend; } catch {} try { pageObj.evaluate = origEval; } catch {} };
      } catch {}
    }
    let s;
    try {
      s = await runStage(name, fn, opts);
    } finally {
      try { unpatch(); } catch {}
    }
    if (PERF) perfLog(`stage ${name}: ${cdpCalls} cdp.send + ${evalCalls} page.evaluate`);
    stages.push({ name: s.name, ok: s.ok, ms: s.ms, attempts: s.attempts, error: s.error, ...(s.skipped ? { skipped: true } : {}) });
    emit({ type: 'stage', name, phase: 'end', ok: s.ok, ms: s.ms, error: s.error });
    if (!s.ok && !targetDead && isTargetClosed(s.error)) {
      markTargetDead((liveState && liveState.crashCause) || s.error, name);
    }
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

  const openStage = await track('open', (t) => openPage(url, { kind: 'live', collectAssets: true, collectMotion: true }), { timeoutMs: 90000 });
  if (!openStage.ok) {
    failures.push(`open: ${openStage.error}`);
    finish();
    return { dir, host, failures, reportData, status: 'failed' };
  }
  const handle = openStage.result;
  try {
    const { page, cdp, state, resolved, version } = handle;
    liveState = state;
    liveHandle = handle;
    reportData.browser = `${version.raw} @ ${resolved.path || 'playwright default (pinned headless shell)'}`;
    reportData.browser_from = resolved.from;
    if (state.gpuSource && state.gpuSource !== 'n/a') reportData.gpuSource = state.gpuSource;
    if (state.gpu) {
      reportData.gpu = `real GPU (headless shell + ANGLE/Vulkan, ${state.gpuSource})`;
      notes.push(`gpu: live browser ran on the pinned headless shell with a real GPU (ANGLE/Vulkan, ${state.gpuSource}); canvas checks run unspoofed`);
    } else if (state.gpuSource && state.gpuSource !== 'n/a') {
      notes.push(`gpu: software WebGL path (${state.gpuSource}) — pages that require a real GPU may remove their canvases (see canvas entries)`);
    }
    if (state.gpuRenderer) reportData.gpuRenderer = state.gpuRenderer;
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
      if (!settled.settled && !settleStage.skipped) failures.push(`settle: ${(settled.pending || []).join(', ')}`);
      // F36: waitForSettled reports a dead target as an unsettled soft-fail
      // (the stage fn resolved) — promote it to the short-circuit here.
      if (!settled.settled && (settled.pending || []).some((p) => isTargetClosed(p))) {
        markTargetDead((liveState && liveState.crashCause) || settled.pending.join(', '), 'settle');
      }
      else if (settleStage.ms > 0) notes.push(`settle took ${settleStage.ms} ms`);
    }

    if (!stopIfCancelled('overlays')) {
      const overlayStage = await track('overlays', async () => {
        const found = await detectAndHideOverlays(page);
        // Crop overlays before hiding: the stitched screenshot won't have them.
        let n = 0;
        for (const o of found) {
          if (!o.bbox || o.bbox[2] <= 0 || o.bbox[3] <= 0) continue;
          n++;
          try {
            const [x, y, w, h] = o.bbox;
            const { data } = await cdp.send('Page.captureScreenshot', {
              format: 'png', clip: { x, y, width: w, height: h, scale: 1 },
              captureBeyondViewport: false,
            });
            const rel = `evidence/overlays/overlay-${n}.png`;
            fs.writeFileSync(path.join(dir, rel), Buffer.from(data, 'base64'));
            o.crop = rel;
          } catch (e) { notes.push(`overlay crop failed: ${e.message}`); }
        }
        return found;
      }, { timeoutMs: 60000 });
      if (!overlayStage.ok && !overlayStage.skipped) failures.push(`overlays: ${overlayStage.error}`);
      else if (overlayStage.ok) reportData.overlays = overlayStage.result;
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
      if (!scrollStage.ok && !scrollStage.skipped) failures.push(`scroll: ${scrollStage.error}`);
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
      if (!sheetStage.ok && !sheetStage.skipped) failures.push(`stylesheets: ${sheetStage.error}`);
      else if (sheetStage.ok) {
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
        // F38: the default whole-run budget (240 s) never lets tall pages
        // reach motion/canvas. When the caller left the default, scale it
        // with measured page height (capped at 600 s); an explicit --budget
        // is always honoured exactly.
        if (budgetAuto) {
          const scaled = Math.min(600000, Math.max(budgetMs, tiles * 20000 + 180000));
          if (scaled > budgetMs) {
            budgetMs = scaled;
            notes.push(`whole-run budget auto-scaled to ${Math.round(scaled / 1000)} s for ~${tiles} tiles (page height ${h} px)`);
          }
        }
        notes.push(`screenshot budget ${shotBudget} ms for ~${tiles} tiles`);
      } catch (e) { notes.push(`could not pre-measure page height: ${e.message}`); }
      const shotStage = await track('screenshot', (t) => captureFullPage(handle, path.join(dir, 'evidence', 'page-1440.png'), {
        stickyOutPath: path.join(dir, 'evidence', 'sticky-header.png'),
        cancelled: combine(t),
      }), { timeoutMs: shotBudget });
      if (!shotStage.ok && !shotStage.skipped) failures.push(`screenshot: ${shotStage.error}`);
      else if (shotStage.ok) {
        const shot = shotStage.result;
        reportData.screenshot = {
          path: 'evidence/page-1440.png', width: shot.width, height: shot.height,
          tiles: shot.tiles, truncated: shot.truncated,
          stickyShot: shot.stickyShot ? 'evidence/sticky-header.png' : null,
        };
        if (shot.truncated) notes.push('page taller than 60000 px cap; screenshot truncated (see plan: stitching limit)');
        if (shot.stickyCount > 0 && !shot.stickyShot) notes.push(`${shot.stickyCount} fixed/sticky element(s) hidden after first tile; no separate crop (empty bbox)`);
        // F60b: box signature of the stitched layout, for the components
        // stage's reuse check (one snapshot, no tiling). Skipped silently
        // when the snapshot fails — components then re-stitches as before.
        try {
          const sigged = await sub('screenshot rows-sig', () => snapshotSignature(handle));
          state.screenshotSig = sigged.sig;
          state.screenshotShot = { width: shot.width, height: shot.height, tiles: shot.tiles };
        } catch (e) {
          state.screenshotSig = null;
          notes.push(`screenshot signature failed, components will re-stitch: ${String(e?.message || e).slice(0, 120)}`);
        }
      }
    }

    if (!stopIfCancelled('viewports')) {
      const widthsStage = await track('viewports', async () => {
        // F38: one hung width must not kill the other; settle adaptively
        // (quiet pages skip the old fixed 800 ms beats entirely). Each width
        // is also time-boxed so a saturated compositor can't eat the stage.
        const failed = [];
        const withTimeout = (p, ms, label) => Promise.race([
          p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timed out after ${ms} ms`)), ms)),
        ]);
        for (const w of [768, 375]) {
          try {
            if (cancelled()) throw new Error('cancelled');
            await sub(`viewports setViewport ${w}`, () => withTimeout(page.setViewportSize({ width: w, height: 900 }), 90000, `setViewport ${w}`));
            await sub(`viewports settle ${w}`, () => withTimeout(tileSettle(page, state, false), 90000, `settle ${w}`));
            const { data } = await sub(`viewports shot ${w}`, () => withTimeout(
              cdp.send('Page.captureScreenshot', { format: 'png' }), 90000, `screenshot ${w}`));
            fs.writeFileSync(path.join(dir, 'evidence', `page-${w}.png`), Buffer.from(data, 'base64'));
          } catch (e) {
            failed.push(`${w}: ${e.message}`);
          }
        }
        if (failed.length === 2) throw new Error(failed.join('; '));
        if (failed.length) notes.push(`viewports partial: ${failed.join('; ')}`);
        // F60: no retry — a hung setViewportSize burns the full per-width
        // 90 s and a second attempt just burns it again (profiled: 2 widths
        // × 2 attempts = 360 s on omniroute). Partial widths are disclosed.
      }, { timeoutMs: 180000, retries: 0 });
      if (!widthsStage.ok && !widthsStage.skipped) failures.push(`viewports: ${widthsStage.error}`);
    }

    // Phase 1: static tokens. Snapshots at 3 widths + dark; extractor is
    // pure (lib/tokens), the stage only collects browser data.
    let tokensStage = null;
    if (!stopIfCancelled('tokens')) {
      tokensStage = await track('tokens', async (t) => {
        const cancel = () => t.cancelled || cancelled();
        const snapAt = async (width, scheme) => {
          if (cancel()) throw new Error('cancelled');
          await page.setViewportSize({ width, height: 900 });
          await new Promise((r) => setTimeout(r, 800));
          return sub(`tokens snapshot ${width}`, () => captureSnapshotTable(cdp));
        };
        const rows1440 = await snapAt(1440);
        // F44: resolve the face that actually renders per type group, on
        // the 1440 rows, before later viewports disturb layout.
        let renderedFonts = null;
        try {
          const webFonts = await page.evaluate(() => {
            try { return [...document.fonts].map((f) => f.family); } catch { return []; }
          }).catch(() => []);
          const bids = extractType(rows1440).map((g) => g.repBid);
          const renderedNames = await sub('tokens rendered-faces', () => collectRenderedFonts(cdp, bids));
          renderedFonts = resolveWebfontFlags(renderedNames, webFonts);
          notes.push(`rendered faces: resolved ${renderedFonts.size}/${new Set(bids.filter((b) => b != null)).size} type groups via CSS.getPlatformFontsForNode`);
        } catch (e) {
          notes.push(`rendered faces lookup failed: ${String(e?.message || e).slice(0, 120)}`);
        }
        const rows768 = await snapAt(768);
        const rows375 = await snapAt(375);
        const varUse = await page.evaluate(VAR_USE_SCRIPT).catch(() => ({ inline: {}, computed: {} }));
        let rowsDark = null, darkVars = null;
        try {
          const d = await captureDarkSnapshot(handle, state.sheetTexts || [], {
            onToggle: (applied) => notes.push(`dark: applied theme toggle(s) ${applied.join(', ')}`),
          });
          if (cancel()) throw new Error('cancelled');
          rowsDark = d.rows;
          darkVars = d.computed;
        } catch (e) {
          if (/cancelled/.test(String(e?.message))) throw e;
          notes.push(`dark snapshot failed: ${e.message}`);
        } finally {
          await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
        }
        const tokens = extractTokens({
          site: host, captured_at: new Date().toISOString(),
          widths: [1440, 768, 375],
          rows1440, rows768, rows375, rowsDark,
          styleSheets: state.sheetTexts || [],
          inlineVarUse: varUse.inline || {}, computedVars: varUse.computed || {},
          darkVars, renderedFonts,
        });
        return { tokens, rows1440 };
      }, { timeoutMs: 300000 });
      if (!tokensStage.ok && !tokensStage.skipped) failures.push(`tokens: ${tokensStage.error}`);
      else if (tokensStage.ok) {
        reportData.tokens = { colors: tokensStage.result.tokens.colors.length, type: tokensStage.result.tokens.type.length };
        notes.push(`tokens: ${tokensStage.result.tokens.colors.length} colour clusters, ${tokensStage.result.tokens.type.length} type groups`);
      }
    }

    const haveTokens = tokensStage?.ok && tokensStage.result?.tokens;
    const baseTokens = haveTokens ? tokensStage.result.tokens : null;
    const rows1440 = haveTokens ? tokensStage.result.rows1440 : null;
    // Stages past a dead target or an exhausted budget are already listed
    // by track(); stages gated on tokens need explicit records when the
    // gate never opens, so the report lists every stage.
    if (!baseTokens) {
      const reason = targetDead || (Date.now() - runT0 > budgetMs
        ? 'skipped (whole-run budget exceeded)'
        : 'skipped (tokens stage produced nothing to build on)');
      for (const n of ['states', 'components', 'graphics', 'motion', 'frames']) {
        recordSkip(n, reason, !targetDead && /budget/.test(reason));
      }
    }
    // F28: fresh rows + stitch from the components stage, in one layout
    // state. The graphics stage reuses them so crops and bboxes line up.
    let aligned = null;

    // Phase 2: states + components. States force pseudo-classes on the live
    // page; components cluster the 1440 snapshot and crop the stitched shot.
    if (!stopIfCancelled('states') && baseTokens && rows1440) {
      const statesStage = await track('states', async () => {
        const { states, coverage } = await extractStates(cdp, page, rows1440, state.sheetTexts || []);
        return { states, coverage };
      }, { timeoutMs: 300000 });
      if (!statesStage.ok && !statesStage.skipped) failures.push(`states: ${statesStage.error}`);
      else if (statesStage.ok) {
        baseTokens.states = statesStage.result.states;
        baseTokens.states_coverage = statesStage.result.coverage;
        const cov = statesStage.result.coverage;
        const n = Object.keys(statesStage.result.states).length;
        notes.push(`states: ${n} interactive element(s) with style diffs (${cov.forced}/${cov.candidates} forced${cov.stopped ? ', STOPPED EARLY' : ''})`);
        // Partial coverage is disclosed, not fatal — unless nothing at all
        // was captured, which means the stage itself is broken.
        if (cov.stopped && n === 0) failures.push('states: budget exhausted with zero states captured');
      }
    }

    if (!stopIfCancelled('components') && baseTokens && rows1440) {
      const compStage = await track('components', async () => {
        const extra = overlayComponents(reportData.overlays || []).map((c, i) => {
          const ov = (reportData.overlays || [])[i];
          if (ov?.crop) c.crop = ov.crop;
          return c;
        });
        // F28: re-establish one layout state and re-cluster on fresh rows,
        // then crop from the stitch taken in that same state. The tokens
        // stage resized viewports after the screenshot stage, so the old
        // rows no longer line up with evidence/page-1440.png.
        // F60b: reuse the screenshot-stage stitch when the layout hasn't
        // changed (box signatures match) — the stitch is a second full
        // tiling (100 s on omniroute) and usually redundant. A mismatch
        // falls back to snapshotAndStitch (today's behavior).
        const stitchPath = path.join(dir, 'evidence', 'page-1440.png');
        let rows = rows1440, shot = null;
        try {
          const fresh = await sub('components realign+snapshot', () => snapshotSignature(handle, { settle: true }));
          rows = fresh.rows;
          if (state.screenshotSig && signaturesMatch(state.screenshotSig, fresh.sig) &&
              state.screenshotShot && fs.existsSync(stitchPath)) {
            shot = state.screenshotShot;
            notes.push('components: reused screenshot-stage stitch (box signatures match — no re-stitch)');
          } else {
            if (state.screenshotSig) {
              const diag = signatureDiag(state.screenshotSig, fresh.sig);
              perfLog(`components: signature mismatch (${diag}) — re-stitching`);
              notes.push(`components: layout changed since screenshot (signature mismatch: ${diag}) — re-stitched`);
            }
            const stitched = await sub('components stitch', () => snapshotAndStitch(handle, stitchPath));
            rows = stitched.rows;
            shot = stitched.shot;
          }
        } catch (e) {
          notes.push(`component re-align failed, cropping from earlier screenshot: ${e.message}`);
        }
        const { components, components_minor } = await sub('components cluster', async () => extractComponents(rows, {
          base: baseTokens.space?.base || 8, states: baseTokens.states || {}, extra,
        }));
        // Crops come from the aligned stitched shot (page space == pixels).
        const all = [...components, ...components_minor];
        try {
          const stitched = PNG.sync.read(fs.readFileSync(stitchPath));
          // F58 follow-up: a cluster of narrow inner columns crops its visual
          // container (crop_box), not the inner column's own bbox.
          const regions = all
            .filter((c) => c.crop == null && c.bbox && !c.cropSkip)
            .map((c) => ({ id: c.id, bbox: c.crop_box || c.bbox }));
          const transient = all.filter((c) => c.crop == null && c.bbox && c.cropSkip);
          const { crops, skipped, blank } = await sub('components crops', async () => cropAligned(stitched, regions, { dropBlank: true }));
          for (const { id, rel } of writeCrops(dir, 'evidence/components', crops)) {
            all.find((c) => c.id === id).crop = rel;
          }
          if (skipped.length) notes.push(`component crops skipped (out of frame): ${skipped.join(', ')}`);
          if (transient.length) notes.push(`component crops skipped (transient box): ${transient.map((c) => `${c.id} (${c.cropSkip})`).join(', ')}`);
          if ((blank || []).length) notes.push(`component crops skipped (blank/uniform region): ${blank.join(', ')}`);
        } catch (e) {
          notes.push(`component crops failed: ${e.message}`);
        }
        if (shot && reportData.screenshot) {
          reportData.screenshot = {
            ...reportData.screenshot, width: shot.width, height: shot.height, tiles: shot.tiles,
          };
        }
        aligned = { rows };
        return { components, components_minor };
      }, { timeoutMs: 300000 });
      if (!compStage.ok && !compStage.skipped) failures.push(`components: ${compStage.error}`);
      else if (compStage.ok) {
        baseTokens.components = compStage.result.components;
        baseTokens.components_minor = compStage.result.components_minor;
        notes.push(`components: ${compStage.result.components.length} primary + ${compStage.result.components_minor.length} minor`);
      }
    }

    // Phase 3: graphics + assets. Reuses the aligned rows + stitch from
    // the components stage (same layout state); DOM collection does no
    // resizes between the screenshot and the evaluate.
    if (!stopIfCancelled('graphics') && baseTokens && aligned) {
      const gfxStage = await track('graphics', async () => {
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        await new Promise((r) => setTimeout(r, 500));
        // Phase 7: DOM + instrument snapshot (canvas frames, shaders,
        // uniforms, three) in one evaluate — one layout state, one CDP
        // round-trip (each costs ~60 s on a saturated page).
        const { GRAPHICS_TAKE_SCRIPT } = await import('./graphics/canvas.mjs');
        const { dom, snap } = await sub('graphics take', () => page.evaluate(GRAPHICS_TAKE_SCRIPT).catch(() => ({})));
        const stitch = PNG.sync.read(fs.readFileSync(path.join(dir, 'evidence', 'page-1440.png')));
        const { graphics, files } = await sub('graphics extract', async () => extractGraphics({
          site: host, dom, bodies: state.assetBodies || [],
          colors: baseTokens.colors || [], styleSheets: state.sheetTexts || [],
          stitch, pageUrl: url, detail: snap,
        }));
        for (const f of files) {
          const abs = path.join(dir, f.rel);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          if (Buffer.isBuffer(f.content)) fs.writeFileSync(abs, f.content);
          else fs.writeFileSync(abs, String(f.content), 'utf8');
        }
        fs.writeFileSync(path.join(dir, 'graphics.json'), JSON.stringify(graphics, null, 2) + '\n');
        // Phase 7: canvas region sheets run last (they scroll the page).
        try {
          const { captureCanvasSheets } = await import('./graphics/canvas.mjs');
          const sheets = await sub('graphics canvas-sheets', () => captureCanvasSheets({
            page, cdp,
            entries: (graphics.canvas || []).map((c) => ({ id: c.id, idx: c.idx, bbox: c.bbox })),
            outDir: dir,
          }));
          for (const s of sheets) {
            const e = graphics.canvas.find((c) => c.id === s.id);
            if (e) e.frames_file = s.frames;
          }
          if (sheets.length) {
            fs.writeFileSync(path.join(dir, 'graphics.json'), JSON.stringify(graphics, null, 2) + '\n');
            notes.push(`canvas sheets: ${sheets.length} region sheet(s) in refs/ (~2 fps, 6-24 frames, 360 px)`);
          }
        } catch (e) {
          notes.push(`canvas sheets failed: ${e.message}`);
        }
        // Hard limits (03-motion.md "Hard limits"): canvas is not a
        // replayable timeline; random particles are distributions.
        notes.push('canvas motion is drawn by code, not styles: summaries + frame sheets only, not a replayable timeline — replay means re-implementing from evidence');
        if ((graphics.canvas || []).some((c) => (c.byType?.arc || 0) > 0)) {
          notes.push('randomized particle motion is captured as parameters and distributions (counts, composite ops, line-length histogram), never frame-for-frame');
        }
        if (state.assetsCapped) notes.push('asset capture hit the 60 MB site budget; some files skipped (see graphics.json notes)');
        for (const s of (state.assetsSkipped || []).slice(0, 10)) notes.push(`asset skipped: ${s.url} (${s.reason})`);
        return graphics;
      }, { timeoutMs: 300000 });
      if (!gfxStage.ok && !gfxStage.skipped) failures.push(`graphics: ${gfxStage.error}`);
      else if (gfxStage.ok) {
        const g = gfxStage.result;
        baseTokens.graphics_summary = {
          svg: g.svg.length, icons: g.svg.filter((s) => s.kind === 'icon').length,
          icon_set: g.icon_set.set_guess,
          images: g.images.length, gradients: g.gradients.length,
          textures: g.textures.length, fonts: g.fonts.length,
          canvas: g.canvas.length, lottie: g.lottie.length, rive: g.rive.length,
        };
        notes.push(`graphics: ${g.svg.length} svg (${g.icon_set.set_guess}), ${g.images.length} images, ${g.gradients.length} gradients, ${g.textures.length} textures, ${g.fonts.length} fonts, ${g.canvas.length} canvas, ${(g.webgl || []).length} webgl, ${g.lottie.length} lottie${g.three ? ' (THREE scene summarized)' : ''}`);
        reportData.sources = [
          ...g.fonts.filter((f) => f.src).map((f) => ({ file: f.file, url: f.src })),
          ...g.images.filter((i) => i.fetched).map((i) => ({ file: i.file, url: i.src })),
          ...g.lottie.map((l) => ({ file: l.file, url: l.src })),
          ...g.rive.map((r) => ({ file: r.file, url: r.src })),
          ...(g.webgl || []).flatMap((w) => (w.shaders || []).map((f) => ({ file: f, url: '(captured from live shaderSource)' }))),
        ];
      }
    }

    // Phase 4: motion inventory. Runs on the same live load (no reload):
    // Animation-domain events collected since open + hover/focus, scroll,
    // click-safe and scroll-enter probes + isolated style recorder + the
    // @keyframes text already collected above. Viewport reset first so
    // scroll steps and thresholds are deterministic.
    if (!stopIfCancelled('motion') && baseTokens && aligned) {
      const motionStage = await track('motion', async (t) => {
        await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
        const { buildMotion } = await import('./motion/index.mjs');
        const { motion } = await buildMotion({
          site: host, handle, rows: aligned.rows, baseTokens,
          styleSheets: state.sheetTexts || [], loadAt: state.loadAt, notes: [],
        });
        // A timed-out attempt keeps running in the background: never let it
        // overwrite the winning attempt's file.
        if (t.cancelled || cancelled()) throw new Error('cancelled');
        if ((reportData.sheetsFailed || 0) > 0) {
          motion.notes.push(`${reportData.sheetsFailed} stylesheet(s) unreadable via CDP (cross-origin); @keyframes from those sheets are missing — same fallback as tokens`);
        }
        motion.notes.push('limit: scripts that read matchMedia only at load will not notice the emulated reduced-motion change, so JS-driven sites can under-report; CSS media queries update at once');
        fs.writeFileSync(path.join(dir, 'motion.json'), JSON.stringify(motion, null, 2) + '\n');
        return motion;
      }, { timeoutMs: 900000 });
      if (!motionStage.ok && !motionStage.skipped) failures.push(`motion: ${motionStage.error}`);
      else if (motionStage.ok) {
        const m = motionStage.result;
        const byTrigger = {};
        for (const a of m.animations || []) {
          const t = a.trigger?.type || 'unknown';
          byTrigger[t] = (byTrigger[t] || 0) + 1;
        }
        reportData.motion = {
          animations: (m.animations || []).length,
          byTrigger,
          loops: (m.animations || []).filter((a) => a.trigger?.type === 'loop').length,
          scroll_linked: (m.scroll_linked || []).length,
          keyframes_used: (m.keyframes?.used || []).length,
          keyframes_unused: (m.keyframes?.unused || []).length,
          keyframes_list: (m.keyframes?.used || []).slice(0, 40),
          reduced: !!m.global?.reduced_motion_respected,
          reduced_killed: (m.global?.reduced_killed || []).slice(0, 8),
        };
        reportData.animations_seen = state.animationsSeen.length;
        notes.push(`motion: ${(m.animations || []).length} animation(s) (${Object.entries(byTrigger).map(([k, v]) => `${v} ${k}`).join(', ')}) · ${(m.scroll_linked || []).length} scroll-linked · keyframes ${(m.keyframes?.used || []).length} used / ${(m.keyframes?.unused || []).length} unused${m.global?.reduced_motion_respected ? ' · reduced-motion respected' : ''}`);
        for (const n of (m.notes || []).slice(0, 12)) notes.push(`motion: ${n}`);
      }
    }

    // Phase 5: deterministic capture + fitting. ONE frames load per run in
    // chrome-headless-shell with begin-frame control (O1): virtual-time
    // stepping, seek-free sampling, fitted easings, frame sheets, refs.
    // Merges into the motion.json the live stage wrote (never rewrites the
    // inventory).
    if (!stopIfCancelled('frames') && baseTokens && aligned) {
      const framesStage = await track('frames', async (t) => {
        const liveMotion = JSON.parse(fs.readFileSync(path.join(dir, 'motion.json'), 'utf8'));
        const { runFramesCapture, captureSheets, mergeFits } = await import('./motion/frames.mjs');
        const fc = await sub('frames capture+sample+fit', () => runFramesCapture({
          url, entries: liveMotion.animations || [], notes: [],
          outDir: dir,
          onEvent: (e) => emit({ type: 'motion-fit', ...e }),
        }));
        if (t.cancelled || cancelled()) { try { await fc.handle.close(); } catch {} throw new Error('cancelled'); }
        const merged = mergeFits(liveMotion, fc.fitted, fc.movers, []);
        const sheetsMeta = await sub('frames sheets', () => captureSheets({ cdp: fc.handle.cdp, page: fc.handle.page, entries: merged.animations, outDir: dir }));
        try { await fc.handle.close(); } catch {}
        for (const s of sheetsMeta) {
          const e = merged.animations.find((a) => a.id === s.id);
          if (e) e.frames = s.frames;
        }
        fs.writeFileSync(path.join(dir, 'motion.json'), JSON.stringify(merged, null, 2) + '\n');
        return { fitted: fc.fitted.length, movers: fc.movers.length, sheets: sheetsMeta.length, sheetSkipped: sheetsMeta.skipped || 0, slices: fc.slices, ms: fc.ms, notes: fc.notes };
      }, { timeoutMs: 900000, retries: 0 });
      if (!framesStage.ok && !framesStage.skipped) failures.push(`frames: ${framesStage.error}`);
      else if (framesStage.ok) {
        const f = framesStage.result;
        reportData.frames = { fitted: f.fitted, movers: f.movers, sheets: f.sheets, slices: f.slices };
        notes.push(`frames: ${f.fitted} animation(s) fitted + ${f.movers} rAF mover(s) in one headless-shell load (${f.slices} virtual steps); ${f.sheets} frame sheet(s) in refs/`);
        // F60: sheet cap disclosed (loops first, then load/hover/focus/click,
        // scroll-enter last; skipped entries keep fitted easings, only the
        // posed sheet is missing).
        if (f.sheetSkipped > 0) notes.push(`frames: sheets capped at 12 by priority, ${f.sheetSkipped} sheetable entr${f.sheetSkipped === 1 ? 'y' : 'ies'} without a posed sheet`);
        for (const n of (f.notes || []).slice(0, 8)) notes.push(`frames: ${n}`);
        const skipped = (f.notes || []).filter((n) => /skipped \(budget\)/.test(n));
        for (const n of skipped.slice(0, 15)) notes.push(n);
        if (skipped.length > 15) notes.push(`frames: ... and ${skipped.length - 15} more skipped (budget)`);
      }
    }

    if (baseTokens) {
      fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify(baseTokens, null, 2) + '\n');
    }
  } finally {
    try { await handle.close(); } catch {}
    finish();
  }

  const status = cancelled() ? 'cancelled' : (failures.length ? 'failed' : 'done');
  return { dir, host, failures, reportData, status };
}
