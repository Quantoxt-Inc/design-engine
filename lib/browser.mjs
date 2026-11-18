import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PNG } from 'pngjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const INSTRUMENTS = ['layout-shift.js', 'recorders.js', 'graphics.js'].map((f) =>
  path.join(ROOT, 'lib', 'instruments', f),
);

export const VIEWPORT = { width: 1440, height: 900 };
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

function playwrightHeadlessShellPath() {
  // playwright-core exposes the shell path in recent versions; fall back to cache scan.
  try {
    const anyChromium = chromium;
    if (typeof anyChromium.headlessShellExecutable === 'function') {
      const p = anyChromium.headlessShellExecutable();
      if (p && fileExists(p)) return p;
    }
    if (typeof anyChromium.headlessShellExecutablePath === 'function') {
      const p = anyChromium.headlessShellExecutablePath();
      if (p && fileExists(p)) return p;
    }
  } catch {}
  try {
    const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
    if (!fs.existsSync(cache)) return null;
    for (const entry of fs.readdirSync(cache)) {
      if (!entry.startsWith('chromium_headless_shell-')) continue;
      const base = path.join(cache, entry);
      for (const sub of fs.readdirSync(base)) {
        for (const name of ['headless_shell', 'chrome-headless-shell']) {
          const p = path.join(base, sub, name);
          if (fileExists(p)) return p;
        }
      }
    }
  } catch {}
  return null;
}

export function resolveBrowser(kind = 'live') {
  if (kind === 'frames') {
    const env = process.env.DESIGN_ENGINE_HEADLESS_SHELL || process.env.DESIGN_ENGINE_BROWSER;
    if (env && fileExists(env)) return { path: env, from: 'env' };
    const shell = playwrightHeadlessShellPath();
    if (shell) return { path: shell, from: 'playwright-headless-shell' };
    return { path: null, from: 'missing' };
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

/**
 * Open a page. Enable order matters (must precede navigation):
 * instruments -> Network -> DOM -> CSS -> Animation -> Emulation -> navigate.
 * Same handle shape for `live` and `frames`.
 */
export async function openPage(url, { kind = 'live', width = VIEWPORT.width, height = VIEWPORT.height } = {}) {
  const resolved = resolveBrowser(kind);
  if (!resolved.path) {
    throw new Error(
      'chrome-headless-shell not found (needed for kind:"frames"). Run `npm run setup`.',
    );
  }
  const launchArgs = kind === 'frames'
    ? ['--enable-begin-frame-control', '--deterministic-mode', '--no-sandbox']
    : ['--no-sandbox'];
  const browser = await chromium.launch({ executablePath: resolved.path, args: launchArgs });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  const state = { styleSheetAdded: [], animationsSeen: [], networkInflight: new Set(), settled: false };

  // 1. instruments before anything else
  for (const inst of readInstruments()) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: inst.code });
  }
  // 2. Network (font/Lottie/image bodies + settle detection)
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', (e) => {
    const url = e?.request?.url || '';
    if (/analytics|hotjar|segment|intercom|fullstory|long-?poll|socket/i.test(url)) return;
    if (e?.type === 'WebSocket') return;
    state.networkInflight.add(e.requestId);
  });
  const requestDone = (e) => { if (e?.requestId) state.networkInflight.delete(e.requestId); };
  cdp.on('Network.loadingFinished', requestDone);
  cdp.on('Network.loadingFailed', requestDone);
  // 3. DOM then CSS (collect stylesheet ids incl. cross-origin)
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  cdp.on('CSS.styleSheetAdded', (e) => { if (e?.header) state.styleSheetAdded.push(e.header); });
  // 4. Animation (captures animations that start at load)
  await cdp.send('Animation.enable');
  cdp.on('Animation.animationStarted', (e) => { if (e?.animation) state.animationsSeen.push(e.animation); });
  // 5. Emulation overrides
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: false,
  });

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return {
    browser, context, page, cdp, state, kind,
    resolved,
    async close() { try { await context.close(); } catch {} try { await browser.close(); } catch {} },
  };
}

export async function waitForSettled(handle, { timeoutMs = 30000 } = {}) {
  const { page, cdp, state } = handle;
  const t0 = Date.now();
  let lastNetActive = Date.now();
  let lastShift = 0;
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250));
    let fontsLoaded = true;
    let shiftCount = 0;
    try {
      const r = await page.evaluate(() => ({
        fonts: document.fonts ? document.fonts.status : 'loaded',
        shifts: (window.__designEngine && window.__designEngine.shifts
          ? window.__designEngine.shifts.length : 0),
      }));
      fontsLoaded = r.fonts === 'loaded';
      shiftCount = r.shifts;
    } catch {}
    if (state.networkInflight.size > 0) lastNetActive = Date.now();
    if (shiftCount !== lastShift) { lastShift = shiftCount; }
    const shiftQuiet = await page.evaluate(() => {
      try {
        const arr = (window.__designEngine && window.__designEngine.shifts) || [];
        if (arr.length === 0) return true;
        return Date.now() - (arr[arr.length - 1].t || 0) > 1000;
      } catch { return true; }
    }).catch(() => true);
    const netQuiet = Date.now() - lastNetActive > 500;
    if (fontsLoaded && netQuiet && shiftQuiet) {
      state.settled = true;
      return { settled: true, ms: Date.now() - t0, pending: [] };
    }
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

export async function detectAndHideOverlays(page) {
  const found = await page.evaluate((selectors) => {
    const out = [];
    const vw = window.innerWidth, vh = window.innerHeight;
    const area = vw * vh;
    const els = Array.from(document.querySelectorAll('body *'));
    for (const el of els) {
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const pos = cs.position;
        if (pos !== 'fixed' && pos !== 'sticky') {
          if (!selectors.some((s) => { try { return el.matches(s); } catch { return false; } })) continue;
        }
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const cover = (r.width * r.height) / area;
        const known = selectors.some((s) => { try { return el.matches(s); } catch { return false; } });
        if (cover > 0.15 || (known && cover > 0.02)) {
          const sel = el.id ? `#${el.id}` : (el.className && typeof el.className === 'string'
            ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : el.tagName.toLowerCase());
          out.push({ selector: sel, tag: el.tagName.toLowerCase(), cover: Math.round(cover * 100) / 100 });
        }
      } catch {}
    }
    return out.slice(0, 20);
  }, KNOWN_OVERLAY_SELECTORS).catch(() => []);
  // Hide with injected display:none (never click accept).
  try {
    await page.addStyleTag({ content: found.map(() => '').join('') || '/* no overlays */' });
    await page.evaluate((items) => {
      for (const it of items) {
        try {
          const els = it.selector.startsWith('#')
            ? [document.getElementById(it.selector.slice(1))].filter(Boolean)
            : Array.from(document.querySelectorAll(it.selector));
          for (const el of els) el.style.setProperty('display', 'none', 'important');
        } catch {}
      }
    }, found);
  } catch {}
  return found;
}

export async function disableSmoothScroll(page) {
  await page.evaluate(() => {
    try {
      if (window.lenis && typeof window.lenis.stop === 'function') window.lenis.stop();
    } catch {}
    try { document.documentElement.style.scrollBehavior = 'auto'; } catch {}
  }).catch(() => {});
}

export async function scrollToWake(page, cdp) {
  await disableSmoothScroll(page);
  const vh = await page.evaluate(() => window.innerHeight).catch(() => VIEWPORT.height);
  const step = Math.max(200, Math.floor(vh / 3));
  let footerSeenAt = -1;
  for (let i = 0; i < 40; i++) {
    const y = await page.evaluate(() => window.scrollY).catch(() => 0);
    const max = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight).catch(() => 0);
    const footer = await page.evaluate(() => {
      const f = document.querySelector('footer,[role="contentinfo"]');
      if (!f) return -1;
      return f.getBoundingClientRect().top + window.scrollY;
    }).catch(() => -1);
    if (footer > 0 && footerSeenAt < 0) footerSeenAt = footer;
    if (footerSeenAt > 0 && y > footerSeenAt + vh * 5) break;
    if (y >= max - 2) break;
    await page.evaluate((s) => window.scrollTo(0, window.scrollY + s), step).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
  }
  await new Promise((r) => setTimeout(r, 1000));
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
}

export async function pageContentSize(cdp) {
  const { contentSize } = await cdp.send('Page.getLayoutMetrics');
  return { width: Math.ceil(contentSize.width), height: Math.ceil(contentSize.height) };
}

/** Viewport tiles stitched with pngjs. Hides fixed/sticky after first tile, shoots them once. */
export async function captureFullPage(handle, outPath) {
  const { page, cdp } = handle;
  const vw = await page.evaluate(() => window.innerWidth).catch(() => VIEWPORT.width);
  const vh = await page.evaluate(() => window.innerHeight).catch(() => VIEWPORT.height);
  const { height: fullH } = await pageContentSize(cdp);
  const totalH = Math.min(fullH, 60000);

  // First tile with sticky elements visible.
  const tiles = [];
  const stickyHidden = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('body *')).filter((el) => {
      try {
        const p = getComputedStyle(el).position;
        return p === 'fixed' || p === 'sticky';
      } catch { return false; }
    });
    els.forEach((el) => el.setAttribute('data-de-sticky', '1'));
    return els.length;
  }).catch(() => 0);

  for (let y = 0; y < totalH; y += vh) {
    const h = Math.min(vh, totalH - y);
    if (y > 0 && stickyHidden > 0) {
      await page.evaluate(() => {
        document.querySelectorAll('[data-de-sticky]').forEach((el) =>
          el.style.setProperty('visibility', 'hidden', 'important'));
      }).catch(() => {});
    }
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png', clip: { x: 0, y, width: vw, height: h, scale: 1 },
      captureBeyondViewport: true,
    });
    tiles.push(PNG.sync.read(Buffer.from(data, 'base64')));
    if (y === 0 && stickyHidden > 0) {
      // Sticky elements appear on every tile: restore after first, they get their own crop later.
      await page.evaluate(() => {
        document.querySelectorAll('[data-de-sticky]').forEach((el) =>
          el.style.removeProperty('visibility'));
      }).catch(() => {});
      // Re-hide for remaining tiles.
      await page.evaluate(() => {
        document.querySelectorAll('[data-de-sticky]').forEach((el) =>
          el.style.setProperty('visibility', 'hidden', 'important'));
      }).catch(() => {});
    }
  }
  await page.evaluate(() => {
    document.querySelectorAll('[data-de-sticky]').forEach((el) => {
      el.style.removeProperty('visibility');
      el.removeAttribute('data-de-sticky');
    });
  }).catch(() => {});

  const width = tiles[0].width;
  const total = tiles.reduce((a, t) => a + t.height, 0);
  const out = new PNG({ width, height: total });
  let dy = 0;
  for (const t of tiles) {
    PNG.bitblt(t, out, 0, 0, t.width, t.height, 0, dy);
    dy += t.height;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, PNG.sync.write(out));
  return { path: outPath, width, height: total, tiles: tiles.length };
}
