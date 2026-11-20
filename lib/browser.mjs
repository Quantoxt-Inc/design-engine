import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';
import { enableAssetCapture, markAssetsClosed } from './graphics/network.mjs';
import { installMotionRecorder, installInContext, openMotionContext, MOTION_WORLD } from './motion/recorder.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const INSTRUMENTS = ['layout-shift.js', 'recorders.js', 'graphics.js', 'gsap.js'].map((f) =>
  path.join(ROOT, 'lib', 'instruments', f),
);

export const VIEWPORT = { width: 1440, height: 900 };
export const MAX_CAPTURE_HEIGHT = 60000;

// F60b: GPU launch path (real WebGL through ANGLE/Vulkan in the pinned
// headless shell). The full-chrome binary exposes no WebGL at all on this
// box, so the GPU path always launches the pinned shell without
// executablePath — same revision as playwright-core.
export const GPU_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=vulkan',
  '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan'];

// A renderer string counts as software when it names a CPU rasterizer.
// Anything else non-empty (e.g. "ANGLE (Intel, Vulkan ...)") is a real GPU.
export function isSoftwareRenderer(s) {
  if (!s) return true;
  return /swiftshader|swift\s*shader|llvmpipe|softpipe|swrast|software|basic\s*render|basic-render/i
    .test(String(s));
}

// DESIGN_ENGINE_GPU=0 forces the software path off, =1 forces it on.
// Unset (or anything else) means: probe once, use the GPU path only when
// the probe reports a real renderer.
export function gpuMode() {
  const env = process.env.DESIGN_ENGINE_GPU;
  if (env === '0') return { mode: 'off', source: 'forced-off' };
  if (env === '1') return { mode: 'on', source: 'forced-on' };
  return { mode: 'auto', source: 'probe' };
}

let gpuProbeCache = null;
export function resetGpuProbeCache() { gpuProbeCache = null; }

// The real probe: launch the GPU path, read UNMASKED_RENDERER_WEBGL, close.
// Never throws: any failure means { renderer: null, real: false } and the
// caller falls back to the software path silently (CI has no GPU).
// Pass readRenderer to mock the browser launch in tests.
export async function probeGpuRenderer({ readRenderer = null, timeoutMs = 60000 } = {}) {
  if (gpuProbeCache) return gpuProbeCache;
  const read = readRenderer || (() => readGpuRendererReal(timeoutMs));
  let renderer = null;
  try {
    renderer = await read();
  } catch { renderer = null; }
  gpuProbeCache = { renderer: renderer || null, real: !!renderer && !isSoftwareRenderer(renderer) };
  return gpuProbeCache;
}

// The real probe: launch the GPU path, read UNMASKED_RENDERER_WEBGL, close.
// Never throws: any failure means { renderer: null, real: false } and the
// caller falls back to the software path silently (CI has no GPU).
// Pass readRenderer to mock the browser launch in tests.
// F70: the 60 s timeout gate used to resolve null while leaving the probe
// browser alive. The launched handle is now always closed (bounded wait),
// even when the gate wins or the launch itself resolves late.
export async function readGpuRendererReal(timeoutMs, { launch = null } = {}) {
  const doLaunch = launch || launchWithSandboxFallback;
  let browser = null;
  let closed = false;
  const closeBrowser = async () => {
    if (closed || !browser) return;
    closed = true;
    const b = browser;
    try {
      await Promise.race([b.close(), new Promise((r) => setTimeout(r, 5000))]);
    } catch {}
  };
  let timedOut = false;
  let timer = null;
  try {
    const work = (async () => {
      try {
        const launched = await doLaunch({ headless: true, args: GPU_ARGS });
        browser = launched.browser;
        if (timedOut) return null; // gate already won; finally below closes
        const context = await browser.newContext();
        const page = await context.newPage();
        const renderer = await readRendererString(page);
        try { await context.close(); } catch {}
        return renderer;
      } catch {
        return null;
      } finally {
        await closeBrowser();
      }
    })();
    const gate = new Promise((resolve) => {
      timer = setTimeout(() => { timedOut = true; resolve(null); }, timeoutMs);
    });
    return await Promise.race([work, gate]);
  } finally {
    if (timer) clearTimeout(timer);
    await closeBrowser();
  }
}

// UNMASKED_RENDERER_WEBGL on an open page. Cheap (one evaluate); null when
// the page exposes no WebGL at all. A throwaway canvas, never attached.
export async function readRendererString(page) {
  try {
    return await page.evaluate(() => {
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2') || c.getContext('webgl');
        if (!gl) return null;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (!ext) return 'webgl-no-debug-info';
        return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || null;
      } catch { return null; }
    });
  } catch { return null; }
}

// Decide the live launch path before opening the page. Frames (deterministic
// capture) never takes the GPU path.
export async function decideLiveGpu() {
  const m = gpuMode();
  if (m.mode === 'off') return { gpu: false, source: m.source, renderer: null };
  if (m.mode === 'on') return { gpu: true, source: m.source, renderer: null };
  const probe = await probeGpuRenderer();
  return {
    gpu: probe.real,
    source: probe.real ? 'probe-real' : (probe.renderer ? 'probe-software' : 'probe-failed'),
    renderer: probe.renderer,
  };
}

// F60: env-gated perf tracing. DE_PERF=1 logs per-section timings to
// stderr (used for the omniroute profile; the CLI already prints per-stage
// totals). perfLog() is the single gate so call sites stay one-liners.
export const PERF = !!process.env.DE_PERF;
export function perfLog(msg) {
  if (PERF) console.error(`[perf] ${msg}`);
}

// F35: every browser process we launch is tracked by PID so a signal
// handler can SIGKILL them (Playwright's own graceful close hangs under
// begin-frame control, hence handleSIGTERM/...:false at launch).
// Playwright-core exposes no public pid, so PIDs come from a /proc diff
// (Linux) around launch. handle.close() deregisters its PIDs.
export const launchedBrowserPids = new Set();

function procCmdline(pid) {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { return ''; }
}

function childPidsNow() {
  if (process.platform !== 'linux') return [];
  const out = [];
  let dirs;
  try { dirs = fs.readdirSync('/proc'); } catch { return []; }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const status = fs.readFileSync(`/proc/${d}/status`, 'utf8');
      const m = /PPid:\s*(\d+)/.exec(status);
      if (m && Number(m[1]) === process.pid) out.push(Number(d));
    } catch {}
  }
  return out;
}

function registerLaunched(before) {
  const after = new Set(childPidsNow());
  for (const pid of before) after.delete(pid);
  for (const pid of after) launchedBrowserPids.add(pid);
  return [...after];
}

function deregisterLaunched(pids) {
  for (const pid of pids || []) launchedBrowserPids.delete(pid);
}

// SIGKILL every recorded browser PID plus any Chromium descendant of this
// process (renderers are grandchildren; killing only the parent orphans
// them). Leaves-first order, best-effort, bounded by timeoutMs.
export async function forceKillAll({ timeoutMs = 4000 } = {}) {
  const t0 = Date.now();
  const pids = new Set(launchedBrowserPids);
  if (process.platform === 'linux') {
    try {
      // Build ppid map to find the whole subtree under this process.
      const ppidOf = new Map();
      for (const d of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(d)) continue;
        try {
          const m = /PPid:\s*(\d+)/.exec(fs.readFileSync(`/proc/${d}/status`, 'utf8'));
          if (m) ppidOf.set(Number(d), Number(m[1]));
        } catch {}
      }
      const depth = new Map();
      const isDesc = (pid) => {
        let p = pid, n = 0;
        while (ppidOf.has(p) && n < 32) { p = ppidOf.get(p); n++; if (p === process.pid) { depth.set(pid, n); return true; } }
        return false;
      };
      for (const pid of ppidOf.keys()) {
        if (isDesc(pid) && /chrom|headless/i.test(procCmdline(pid))) pids.add(pid);
      }
      // Leaves first so no parent kill orphans a child we then miss.
      var ordered = [...pids].sort((a, b) => (depth.get(b) || 0) - (depth.get(a) || 0));
    } catch { var ordered = [...pids]; }
  } else {
    var ordered = [...pids];
  }
  for (const pid of ordered) {
    if (Date.now() - t0 > timeoutMs) break;
    try { process.kill(pid, 'SIGKILL'); } catch {}
    launchedBrowserPids.delete(pid);
  }
  return { killed: ordered.length };
}
export const KNOWN_OVERLAY_SELECTORS = [
  // consent tools
  '#onetrust-banner-sdk', '#onetrust-consent-sdk', '.onetrust-pc-dark-filter',
  '#cookiebot', '#CybotCookiebotDialog', '#didomi-host', '#usercentrics-root',
  '.osano-cm-widget', '.termly-styles',
  '[id*="cookie"] dialog', '[class*="cookie-banner"]', '[class*="consent-banner"]',
  // chat widgets
  '#intercom-container', '.intercom-', '#crisp-chatbox', '[id*="drift-"]',
  '[id*="chat-widget"]',
];

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function systemChromeCandidates() {
  const cands = [];
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const p = execSync(`command -v ${bin}`, { encoding: 'utf8' }).trim().split('\n')[0];
      if (p) cands.push(p);
    } catch {}
  }
  if (process.platform === 'darwin') {
    cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }
  if (process.platform === 'win32') {
    cands.push(
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    );
  }
  return [...new Set(cands)].filter(fileExists);
}

function playwrightChromiumPath() {
  try {
    const p = chromium.executablePath();
    return fileExists(p) ? p : null;
  } catch { return null; }
}

export function resolveBrowser(kind = 'live') {
  if (kind === 'frames') {
    // Env override wins. Otherwise let Playwright launch its own pinned
    // headless shell (no executablePath), so the shell revision always
    // matches playwright-core and PLAYWRIGHT_BROWSERS_PATH is respected.
    const env = process.env.DESIGN_ENGINE_HEADLESS_SHELL || process.env.DESIGN_ENGINE_BROWSER;
    if (env) {
      if (!fileExists(env)) throw new Error(`headless-shell override points at missing file: ${env}`);
      return { path: env, from: 'env' };
    }
    return { path: null, from: 'playwright-pinned-shell' };
  }
  const env = process.env.DESIGN_ENGINE_BROWSER;
  if (env) {
    if (!fileExists(env)) throw new Error(`DESIGN_ENGINE_BROWSER points at missing file: ${env}`);
    return { path: env, from: 'env:DESIGN_ENGINE_BROWSER' };
  }
  const pw = playwrightChromiumPath();
  if (pw) return { path: pw, from: 'playwright-core' };
  const sys = systemChromeCandidates();
  if (sys.length > 0) return { path: sys[0], from: 'system' };
  throw new Error(
    'No Chromium found (checked DESIGN_ENGINE_BROWSER, playwright-core browser, system Chrome). Run `npm run setup`.',
  );
}

export function browserVersion(binaryPath) {
  try {
    const out = execSync(`"${binaryPath}" --version`, { encoding: 'utf8', timeout: 15000 }).trim();
    const m = out.match(/(\d+)\./);
    return { raw: out, major: m ? Number(m[1]) : null };
  } catch (e) {
    return { raw: String(e?.message || e), major: null };
  }
}

function readInstruments() {
  return INSTRUMENTS.map((f) => ({ file: f, code: fs.readFileSync(f, 'utf8') }));
}

async function launchWithSandboxFallback(launchOpts) {
  // Sandbox on by default: we load arbitrary third-party pages.
  // Only if the sandboxed launch fails (e.g. CI AppArmor) retry without it.
  // F35: Playwright's own SIGTERM/SIGINT/SIGHUP handlers try a graceful
  // browser close that never finishes under begin-frame control, so the
  // handlers are disabled here; cli.mjs installs its own (partial report,
  // SIGKILL by PID, exit 143, 5 s deadline).
  const noSignals = { handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false };
  try {
    const browser = await chromium.launch({ chromiumSandbox: true, ...noSignals, ...launchOpts });
    return { browser, sandboxDisabled: false };
  } catch (e) {
    const msg = String(e?.message || e);
    if (!/sandbox|permission|namespace/i.test(msg)) throw e;
    const browser = await chromium.launch({ chromiumSandbox: false, ...noSignals, ...launchOpts, args: [...(launchOpts.args || []), '--no-sandbox'] });
    return { browser, sandboxDisabled: true };
  }
}

function checkMajor(version, source) {
  if (version?.major != null && version.major < 120) {
    throw new Error(`browser major ${version.major} < 120 (${source}); refusing to run.`);
  }
}

/**
 * Open a page. Enable order matters (must precede navigation):
 * instruments -> Network -> DOM -> CSS -> Animation -> Emulation -> navigate.
 * Same handle shape for `live` and `frames`.
 */
export async function openPage(url, { kind = 'live', width = VIEWPORT.width, height = VIEWPORT.height, collectAssets = false, collectMotion = false } = {}) {
  const launchedBefore = childPidsNow();
  const resolved = resolveBrowser(kind);
  // F60b: the GPU path is the default for live captures. Probe once per
  // process: a real (non-SwiftShader) renderer through the GPU path means
  // use it, otherwise silently keep today's browser (CI has no GPU).
  // DESIGN_ENGINE_GPU=0 forces it off, =1 forces it on. Frames
  // (deterministic capture) never takes this path.
  let gpuDecision = { gpu: false, source: 'n/a', renderer: null };
  if (kind === 'live') {
    try { gpuDecision = await decideLiveGpu(); }
    catch { gpuDecision = { gpu: false, source: 'probe-failed', renderer: null }; }
  }
  const gpu = kind === 'live' && gpuDecision.gpu;
  const baseArgs = kind === 'frames'
    ? ['--enable-begin-frame-control', '--deterministic-mode']
    : [];
  const launchOpts = gpu
    ? { headless: true, args: GPU_ARGS }
    : resolved.path
      ? { executablePath: resolved.path, args: baseArgs }
      : { headless: true, args: baseArgs };
  const { browser, sandboxDisabled } = await launchWithSandboxFallback(launchOpts);
  // F35: record the browser processes launched above (diff of our children).
  const launchedPids = registerLaunched(launchedBefore);

  // F20: enforce the major >= 120 requirement at launch, not just in doctor.
  let version;
  const fromLabel = gpu ? `playwright-pinned-shell (gpu ${gpuDecision.source})` : resolved.from;
  if (resolved.path && !gpu) {
    version = browserVersion(resolved.path);
    try { checkMajor(version, resolved.path); }
    catch (e) { try { await browser.close(); } catch {} throw e; }
  } else {
    try {
      const v = browser.version();
      const m = String(v).match(/(\d+)\./);
      version = { raw: `playwright-pinned-shell ${v}`, major: m ? Number(m[1]) : null };
      checkMajor(version, 'playwright-pinned-shell');
    } catch (e) {
      if (/major .* < 120/.test(String(e?.message))) { try { await browser.close(); } catch {} throw e; }
      version = { raw: 'playwright-pinned-shell (version unknown)', major: null };
    }
  }

  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  // Guaranteed install path for document-start instruments: Playwright's
  // own init script runs in the main world before any page script. (The raw
  // CDP Page.addScriptToEvaluateOnNewDocument on this session is a verified
  // no-op under Playwright, so the loop below is not the real path — kept
  // for a future non-Playwright driver. Every instrument is idempotent.)
  for (const inst of readInstruments()) {
    try { await context.addInitScript(inst.code); } catch {}
  }
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  const state = { styleSheetAdded: [], animationsSeen: [], animEvents: [], networkInflight: new Set(), settled: false, sandboxDisabled, motionContextId: null, gpu, gpuSource: gpuDecision.source, gpuRenderer: gpuDecision.renderer || null };
  // F36: record WHY the tab died. Renderer crashes on canvas-heavy pages
  // (treg) surface here before every later stage fails with target-closed.
  page.on('crash', () => {
    state.crashCause = state.crashCause || 'page crashed (renderer crash event)';
  });
  try {
    await cdp.send('Inspector.enable').catch(() => {});
    cdp.on('Inspector.targetCrashed', (e) => {
      state.crashCause = state.crashCause || `Inspector.targetCrashed${e?.errorCode ? ` (errorCode ${e.errorCode})` : ''}`;
    });
  } catch {}

  // 1. instruments before anything else
  for (const inst of readInstruments()) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: inst.code });
  }
  // Phase 4: style recorder in an ISOLATED world (never the page's own).
  if (collectMotion) await installMotionRecorder(cdp);
  // 2. Network (font/Lottie/image bodies + settle detection)
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', (e) => {
    const u = e?.request?.url || '';
    if (/analytics|hotjar|segment|intercom|fullstory|long-?poll|socket/i.test(u)) return;
    if (e?.type === 'WebSocket') return;
    state.networkInflight.add(e.requestId);
  });
  const requestDone = (e) => { if (e?.requestId) state.networkInflight.delete(e.requestId); };
  cdp.on('Network.loadingFinished', requestDone);
  cdp.on('Network.loadingFailed', requestDone);
  // Graphics assets (phase 3): response bodies of this page's own load.
  // Opt-in (the pipeline passes collectAssets); tests are unaffected.
  if (collectAssets) await enableAssetCapture(cdp, state);
  // 3. DOM then CSS (collect stylesheet ids incl. cross-origin)
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  cdp.on('CSS.styleSheetAdded', (e) => { if (e?.header) state.styleSheetAdded.push(e.header); });
  // 4. Animation (captures animations that start at load). All three
  // event kinds are kept with arrival timestamps; phase 4 dedupes by id.
  const t0open = Date.now();
  state.t0open = t0open;
  const animStamp = () => Date.now() - t0open;
  await cdp.send('Animation.enable');
  cdp.on('Animation.animationCreated', (e) => { if (e?.id) state.animEvents.push({ ev: 'created', id: e.id, at: animStamp() }); });
  cdp.on('Animation.animationStarted', (e) => { if (e?.animation) { state.animationsSeen.push(e.animation); state.animEvents.push({ ev: 'started', id: e.id || e.animation.id, at: animStamp(), anim: e.animation }); } });
  cdp.on('Animation.animationCanceled', (e) => { if (e?.id) state.animEvents.push({ ev: 'canceled', id: e.id, at: animStamp() }); });
  // 5. Emulation overrides
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  state.loadAt = Date.now();
  // F60b: record which renderer the page actually got (the probe predicts
  // the path; this is the UNMASKED_RENDERER_WEBGL string on the live page).
  // Reported in report.md and doctor. One evaluate, negligible cost.
  try {
    const r = await readRendererString(page);
    if (r) state.gpuRenderer = r;
  } catch {}
  // Open a handle to the isolated recorder world for reads (same worldName
  // the install used), then guarantee the install with a direct evaluate
  // (raw CDP addScript is a no-op under Playwright — verified).
  if (collectMotion) {
    try {
      const tree = await cdp.send('Page.getFrameTree');
      const frameId = tree?.frameTree?.frame?.id;
      if (frameId) {
        state.motionContextId = await openMotionContext(cdp, frameId);
        await installInContext(cdp, state.motionContextId);
      }
    } catch (e) { state.motionContextError = String(e?.message || e); }
  }
  return {
    browser, context, page, cdp, state, kind,
    resolved: gpu ? { path: null, from: fromLabel } : resolved, version,
    async close() {
      try { markAssetsClosed(state); } catch {}
      try { await context.close(); } catch {}
      try { await browser.close(); } catch {}
      deregisterLaunched(launchedPids);
    },
  };
}

export async function waitForSettled(handle, { timeoutMs = 30000 } = {}) {
  const { page, state } = handle;
  const t0 = Date.now();
  let lastNetActive = Date.now();
  let lastShiftCount = -1;
  let lastShiftTime = 0;
  while (Date.now() - t0 < timeoutMs) {
    // F36: fail fast on a dead target instead of polling to the timeout.
    try { if (page.isClosed && page.isClosed()) return { settled: false, ms: Date.now() - t0, pending: ['target closed'] }; } catch {}
    await new Promise((r) => setTimeout(r, 250));
    let fontsLoaded = true;
    try {
      const r = await page.evaluate(() => ({
        fonts: document.fonts ? document.fonts.status : 'loaded',
        shifts: (window.__designEngine && window.__designEngine.shifts) || [],
      }));
      fontsLoaded = r.fonts === 'loaded';
      if (r.shifts.length !== lastShiftCount) {
        lastShiftCount = r.shifts.length;
        lastShiftTime = r.shifts.length ? (r.shifts[r.shifts.length - 1].t || 0) : lastShiftTime;
      }
      if (state.networkInflight.size > 0) lastNetActive = Date.now();
      const shiftQuiet = r.shifts.length === 0 || Date.now() - lastShiftTime > 1000;
      const netQuiet = Date.now() - lastNetActive > 500;
      if (fontsLoaded && netQuiet && shiftQuiet) {
        state.settled = true;
        return { settled: true, ms: Date.now() - t0, pending: [] };
      }
    } catch {}
  }
  const pending = [];
  try {
    const fonts = await page.evaluate(() => (document.fonts ? document.fonts.status : '?'));
    if (fonts !== 'loaded') pending.push(`fonts:${fonts}`);
  } catch {}
  if (state.networkInflight.size > 0) pending.push(`network:${state.networkInflight.size}-inflight`);
  pending.push('settle-timeout');
  return { settled: false, ms: timeoutMs, pending };
}

/**
 * F14 fix: tag candidates in the SAME evaluate that finds them
 * (`data-de-overlay`), hide by that attribute. Never rebuild a selector:
 * the old code turned any SVG into a tag selector and hid every SVG.
 *
 * Overlay = known consent/chat match, OR fixed/sticky + >15% viewport cover
 * + stacked above content (z-index > 0) + interactive or text-bearing
 * + not pointer-events:none. Decorative backgrounds are never overlays.
 */
export async function detectAndHideOverlays(page) {
  const found = await page.evaluate((selectors) => {
    const out = [];
    const vw = window.innerWidth, vh = window.innerHeight;
    const area = vw * vh;
    const matchesKnown = (el) => selectors.some((s) => {
      try { return el.matches(s); } catch { return false; }
    });
    for (const el of document.querySelectorAll('body *')) {
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        if (cs.pointerEvents === 'none') continue;
        const pos = cs.position;
        if (pos !== 'fixed' && pos !== 'sticky') {
          if (!matchesKnown(el)) continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cover = (r.width * r.height) / area;
        const known = matchesKnown(el);
        const threshold = known ? 0.02 : 0.15;
        if (cover < threshold) continue;
        const zRaw = cs.zIndex;
        const z = zRaw === 'auto' ? 0 : (parseInt(zRaw, 10) || 0);
        const hasControls = (() => {
          try {
            if (el.matches('button,a,input,select,textarea,dialog,[role="button"],[role="dialog"]')) return true;
            return !!el.querySelector('button,a,input,select,textarea,dialog,[role="button"]');
          } catch { return false; }
        })();
        const hasText = (el.textContent || '').trim().length > 0;
        if (!known && (z <= 0 || (!hasControls && !hasText))) continue; // decorative background
        el.setAttribute('data-de-overlay', '1');
        el.style.setProperty('display', 'none', 'important');
        out.push({
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute && el.getAttribute('role'),
          cover: Math.round(cover * 100) / 100,
          reason: known ? 'known-tool' : 'fixed-cover',
          bbox: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
        });
      } catch {}
    }
    return out.slice(0, 20);
  }, KNOWN_OVERLAY_SELECTORS).catch(() => []);
  return found;
}

export async function disableSmoothScroll(page) {
  await page.evaluate(() => {
    try {
      // Destroy, not just stop: a stopped Lenis still hijacks window.scrollTo
      // (smooth animation per step), which made scroll-to-wake take 90+ s.
      if (window.lenis) {
        try { window.lenis.destroy(); }
        catch { try { window.lenis.stop(); } catch {} }
      }
    } catch {}
    try { document.documentElement.style.scrollBehavior = 'auto'; } catch {}
  }).catch(() => {});
}

// F60: freeze the page's animation clocks so a snapshot and a stitched
// screenshot see the same instant (the marquee sliver: rows and tiles must
// agree). Used by snapshotAndStitch (tokens/align.mjs), which resumes unless
// the page was already frozen. WAAPI pause only: it freezes currentTime and
// the rendered box exactly (verified), while an injected
// animation-play-state stylesheet proved inert in this Chromium (playState
// stayed running, currentTime kept advancing). After pausing, the
// compositor drains at most one in-flight frame (~17 ms of motion), so the
// caller must wait ~300 ms before measuring. fresh tells the caller whether
// it owns the resume (a nested freeze that paused nothing resumes nothing).
export async function freezeAnimations(page) {
  return page.evaluate(() => {
    let waapi = 0;
    try {
      for (const a of document.getAnimations()) {
        try { if (a.playState === 'running') { a.pause(); a.__deFrozen = true; waapi++; } } catch {}
      }
    } catch {}
    return { waapi, fresh: waapi > 0 };
  }).catch(() => ({ waapi: 0, fresh: false }));
}

export async function resumeAnimations(page) {
  await page.evaluate(() => {
    try {
      for (const a of document.getAnimations()) {
        try { if (a.__deFrozen) { a.play(); delete a.__deFrozen; } } catch {}
      }
    } catch {}
  }).catch(() => {});
}

export async function scrollToWake(page, cdp, cancelled = null) {
  void cdp;
  const t0 = Date.now();
  const check = () => { if (cancelled && cancelled.cancelled) throw new Error('stage cancelled'); };
  await disableSmoothScroll(page);
  const vh = await page.evaluate(() => window.innerHeight).catch(() => VIEWPORT.height);
  const step = Math.max(200, Math.floor(vh / 3));
  let footerSeenAt = -1, steps = 0;
  for (let i = 0; i < 40; i++) {
    steps++;
    check();
    // F36: dead target — stop scrolling a corpse.
    try { if (page.isClosed && page.isClosed()) throw new Error('Target page, context or browser has been closed'); } catch (e) { if (/closed/i.test(e?.message || '')) throw e; }
    // One roundtrip per step: canvas-busy pages answer slowly.
    const s = await page.evaluate(() => {
      const foot = document.querySelector('footer,[role="contentinfo"]');
      return {
        y: window.scrollY,
        max: document.documentElement.scrollHeight - window.innerHeight,
        footer: foot ? foot.getBoundingClientRect().top + window.scrollY : -1,
        vh: window.innerHeight,
      };
    }).catch(() => null);
    if (!s) break;
    if (s.footer > 0 && footerSeenAt < 0) footerSeenAt = s.footer;
    if (footerSeenAt > 0 && s.y > footerSeenAt + s.vh * 5) break;
    if (s.y >= s.max - 2) break;
    await page.evaluate((st) => window.scrollTo(0, window.scrollY + st), step).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
  }
  await new Promise((r) => setTimeout(r, 1000));
  // F36: dying mid-wake must fail the stage, not report ok with no data.
  try { if (page.isClosed && page.isClosed()) throw new Error('Target page, context or browser has been closed'); } catch (e) { if (/closed/i.test(e?.message || '')) throw e; }
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  perfLog(`scrollToWake: ${steps} steps in ${Date.now() - t0} ms`);
}

export async function pageContentSize(cdp) {
  const { contentSize } = await cdp.send('Page.getLayoutMetrics');
  return { width: Math.ceil(contentSize.width), height: Math.ceil(contentSize.height) };
}

async function waitTileReady(page, state, { quietBudgetMs = 2000, fixedMs = 800 } = {}) {
  const t0 = Date.now();
  let lastActive = Date.now();
  while (Date.now() - t0 < quietBudgetMs) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      if (state.networkInflight.size > 0) lastActive = Date.now();
    } catch {}
    if (Date.now() - lastActive > 400) break;
  }
  await new Promise((r) => setTimeout(r, fixedMs));
}

// F38: the full settle wait above costs ~1.2 s per tile even on a static
// page (34 tiles on tall.html = 40 s of waiting for nothing). A tile only
// needs the full wait when something could still be moving: network in
// flight, Animation-domain events seen since load, or live WAAPI/CSS
// animations right now (catches scroll-created reveals the load-time count
// misses). Otherwise one compositor beat is enough.
// F60b: on the GPU path the main thread is not saturated by software
// rasterization, so the full wait's budgets shrink (800/300 ms) and the
// quiet beat drops to 80 ms. Same conditions, shorter waits.
const tileSettleFull = (state) => (state && state.gpu
  ? { quietBudgetMs: 800, fixedMs: 300 }
  : {});
export async function tileSettle(page, state, first) {
  if (first) return waitTileReady(page, state, tileSettleFull(state));
  try {
    if (state.networkInflight.size > 0) return waitTileReady(page, state, tileSettleFull(state));
  } catch {}
  try {
    if ((state.animationsSeen || []).length > 0) return waitTileReady(page, state, tileSettleFull(state));
  } catch {}
  let live = 0;
  try {
    live = await page.evaluate(() => {
      try { return document.getAnimations({ subtree: true }).length; }
      catch { try { return document.getAnimations().length; } catch { return 0; } }
    }).catch(() => 0) || 0;
  } catch {}
  if (live > 0) return waitTileReady(page, state, tileSettleFull(state));
  await new Promise((r) => setTimeout(r, (state && state.gpu) ? 80 : 150));
}

/**
 * F15 fix: scroll to each tile and capture the viewport instead of one
 * giant offscreen clip. The old `captureBeyondViewport` clip stalled for
 * minutes on omniroute (24.5k px, 334 live animations) and resized `100vh`
 * elements by expanding the viewport. Fixed/sticky are hidden after the
 * first tile and shot once on their own (evidence crop).
 */
export async function captureFullPage(handle, outPath, { stickyOutPath = null, cancelled = null } = {}) {
  const checkCancelled = () => { if (cancelled && cancelled.cancelled) throw new Error('stage cancelled'); };
  const { page, cdp, state } = handle;
  const vw = await page.evaluate(() => window.innerWidth).catch(() => VIEWPORT.width);
  const vh = await page.evaluate(() => window.innerHeight).catch(() => VIEWPORT.height);
  const { height: fullH } = await pageContentSize(cdp);
  const truncated = fullH > MAX_CAPTURE_HEIGHT;
  const totalH = Math.min(fullH, MAX_CAPTURE_HEIGHT);

  // Only viewport chrome repeats on every tile: `fixed` elements, and
  // `sticky` elements that stick for the whole page (direct body children,
  // e.g. a sticky site header). Sticky CONTENT wrappers (treg.to's
  // div.wrap drum, parallax pins) belong to their section: hiding them
  // blanks the design, so they stay visible.
  const stickyCount = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('body *')).filter((el) => {
      try {
        const p = getComputedStyle(el).position;
        if (p === 'fixed') return true;
        if (p === 'sticky') {
          const parent = el.parentElement;
          if (!parent) return true;
          const pt = parent.tagName;
          if (pt === 'BODY' || pt === 'HTML') return true;
        }
        return false;
      } catch { return false; }
    });
    els.forEach((el) => el.setAttribute('data-de-sticky', '1'));
    return els.length;
  }).catch(() => 0);

  // Fixed/sticky shot once on their own: bbox of the first sticky element at top.
  let stickyShot = null;
  if (stickyCount > 0 && stickyOutPath) {
    try {
      await page.evaluate(() => window.scrollTo(0, 0));
      await new Promise((r) => setTimeout(r, 300));
      const box = await page.evaluate(() => {
        const el = document.querySelector('[data-de-sticky]');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      });
      if (box && box.width > 0 && box.height > 0) {
        const { data } = await cdp.send('Page.captureScreenshot', {
          format: 'png',
          clip: { ...box, scale: 1 },
          captureBeyondViewport: false,
        });
        fs.mkdirSync(path.dirname(stickyOutPath), { recursive: true });
        fs.writeFileSync(stickyOutPath, Buffer.from(data, 'base64'));
        stickyShot = stickyOutPath;
      }
    } catch {}
  }

  const tiles = [];
  const tTiles0 = Date.now();
  let waitMs = 0, shotMs = 0;
  for (let y = 0; y < totalH; y += vh) {
    checkCancelled();
    // F36: dead target — stop tiling a corpse.
    try { if (page.isClosed && page.isClosed()) throw new Error('Target page, context or browser has been closed'); } catch (e) { if (/closed/i.test(e?.message || '')) throw e; }
    const sT = Date.now();
    await page.evaluate((yy) => window.scrollTo(0, yy), y).catch(() => {});
    const tSc = Date.now();
    // Jump-scrolls re-trigger scroll reveals; shoot mid-transition and the
    // tile comes out blank (treg.to catalog band). Wait for network quiet
    // (lazy images) plus a fixed beat for reveal transitions — full wait on
    // tile 0 and lively pages, one beat on quiet tiles (F38).
    await tileSettle(page, state, y === 0);
    const tW = Date.now();
    waitMs += tW - tSc;
    if (y > 0 && stickyCount > 0) {
      await page.evaluate(() => {
        document.querySelectorAll('[data-de-sticky]').forEach((el) =>
          el.style.setProperty('visibility', 'hidden', 'important'));
      }).catch(() => {});
    }
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const tSh = Date.now();
    shotMs += tSh - tW;
    if (process.env.DE_TILE_TIMING) console.error(`[tile] y=${y} scroll=${tSc - sT} wait=${tW - tSc} shot=${tSh - tW} inflight=${state.networkInflight.size} anims=${state.animationsSeen.length}`);
    // F28: the last tile's scroll clamps (page shorter than y + vh), so a
    // tile pasted at its requested offset drifts from page coordinates.
    // Record the real scrollY and assemble tiles at their true offsets.
    const realY = await page.evaluate(() => window.scrollY).catch(() => y);
    tiles.push({ png: PNG.sync.read(Buffer.from(data, 'base64')), y: Math.round(realY) });
  }
  await page.evaluate(() => {
    document.querySelectorAll('[data-de-sticky]').forEach((el) => {
      el.style.removeProperty('visibility');
      el.removeAttribute('data-de-sticky');
    });
    window.scrollTo(0, 0);
  }).catch(() => {});
  void state;

  const width = tiles[0].png.width;
  const total = Math.min(totalH, tiles[tiles.length - 1].y + tiles[tiles.length - 1].png.height);
  const out = new PNG({ width, height: total });
  for (const t of tiles) {
    const h = Math.min(t.png.height, total - t.y);
    if (h <= 0) continue;
    PNG.bitblt(t.png, out, 0, 0, t.png.width, h, 0, t.y);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, PNG.sync.write(out));
  perfLog(`captureFullPage: ${tiles.length} tiles in ${Date.now() - tTiles0} ms (tileSettle ${waitMs} ms, shots ${shotMs} ms)`);
  return { path: outPath, width, height: total, tiles: tiles.length, truncated, stickyShot, stickyCount };
}
