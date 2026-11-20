// F28: component crops missed their element because the stitched screenshot
// and the snapshot were taken in different layout states (viewport
// resizes and lazy shifts in between). This helper re-establishes one
// layout state — 1440 wide, scrolled to top, settled — then takes the
// snapshot and the stitched screenshot back to back, so coordinates line
// up. The pipeline's components stage and the crops fixture test both use it.
import { captureSnapshotTable } from './snapshot-table.mjs';
import { captureFullPage, waitForSettled, perfLog, freezeAnimations, resumeAnimations } from '../browser.mjs';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';

export async function snapshotAndStitch(handle, outPath, { width = 1440, settle = true } = {}) {
  const { page, cdp } = handle;
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  // F49: rows and tiles must share one final layout. A fixed beat is not
  // enough: reveal transitions re-triggered by the scroll-to-top, or lazy
  // content still settling, shift below-fold boxes between the snapshot and
  // the last tile (dusk's download-button crop, treg's nav-item bar).
  // Bounded settle first so both see the same state.
  if (settle) {
    const tSettle = Date.now();
    try { await waitForSettled(handle, { timeoutMs: 15000 }); } catch {}
    perfLog(`snapshotAndStitch settle in ${Date.now() - tSettle} ms`);
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
  } else {
    await new Promise((r) => setTimeout(r, 900));
  }
  const tSnap = Date.now();
  // Marquee sliver: an element inside a transform-animated ancestor (treg's
  // logo row) moves between the snapshot and the tile that covers it, so the
  // crop includes a sliver of the neighbour. Freeze the clocks first: rows
  // and tiles then see the same instant. Resumed after the stitch — but only
  // when this call froze (fresh): a nested freeze must not resume the outer.
  // The 300 ms settle lets the compositor drain its in-flight frame after
  // the pause (verified: ~10 px of drift otherwise).
  const fr = await freezeAnimations(page);
  await new Promise((r) => setTimeout(r, 300));
  let rows, shot;
  try {
    rows = await captureSnapshotTable(cdp);
  } finally {
    perfLog(`snapshotAndStitch snapshot: ${(rows || []).length} rows in ${Date.now() - tSnap} ms`);
  }
  const tShot = Date.now();
  try {
    shot = await captureFullPage(handle, outPath, { stickyOutPath: null });
  } finally {
    if (fr && fr.fresh) await resumeAnimations(page);
    perfLog(`snapshotAndStitch stitch: ${(shot || {}).tiles || 0} tiles in ${Date.now() - tShot} ms`);
  }
  const png = PNG.sync.read(fs.readFileSync(outPath));
  return { rows, png, shot };
}

// F60b: skip the components stage's second full stitch when the layout has
// not changed since the screenshot stage. The screenshot stage stores a box
// signature; components re-snapshots in the same layout state (1440 wide,
// top, settled, frozen) and reuses evidence/page-1440.png when the
// signatures match. Animated marquees sit at different phases in the two
// freezes, so the comparison is majority-based, not exact: counts within
// 1% (min 4), height within 8 px, >= 95% of sampled boxes within 4 px. A
// mismatch falls back to a full re-stitch (today's behavior, disclosed).
export function rowSignature(rows) {
  const boxes = (rows || [])
    .map((r) => r && r.bounds)
    .filter((b) => Array.isArray(b) && b[2] > 0 && b[3] > 0);
  let maxB = 0;
  for (const b of boxes) maxB = Math.max(maxB, b[1] + b[3]);
  // Skeleton only: boxes below 64x64 are excluded from the samples. Small
  // boxes are what moves between two freezes at different animation phases
  // (marquee chips); the skeleton (sections, cards, heroes) is stable, and
  // small components sit inside it. Count and height still cover every box
  // (both are phase-invariant: animation never adds elements or grows the
  // page), so DOM mutations still break the match.
  const big = boxes.filter((b) => b[2] * b[3] >= 4096);
  const q = (v) => Math.round(v / 4);
  const samples = [];
  for (let i = 0; i < big.length; i += 4) {
    const b = big[i];
    samples.push(`${q(b[0])},${q(b[1])},${q(b[2])},${q(b[3])}`);
  }
  return { count: boxes.length, height: Math.round(maxB), samples };
}

export function signaturesMatch(a, b, { tolPx = 8, need = 0.95 } = {}) {
  if (!a || !b) return false;
  if (Math.abs(a.count - b.count) > Math.max(4, Math.round(0.01 * Math.max(a.count, b.count)))) return false;
  if (Math.abs(a.height - b.height) > tolPx) return false;
  const n = Math.min(a.samples.length, b.samples.length);
  if (n === 0) return a.count === b.count;
  let hit = 0;
  for (let i = 0; i < n; i++) {
    if (a.samples[i] === b.samples[i]) { hit++; continue; }
    // One quantum is 4 px: allow a single-quantum drift per box.
    const pa = a.samples[i].split(',').map(Number), pb = b.samples[i].split(',').map(Number);
    if (pa.every((v, k) => Math.abs(v - pb[k]) <= 1)) hit++;
  }
  return hit / Math.max(n, 1) >= need;
}

// One-line mismatch diagnosis for the report (counts, height, sample hits).
export function signatureDiag(a, b) {
  if (!a || !b) return 'missing signature';
  const n = Math.min(a.samples.length, b.samples.length);
  let hit = 0;
  for (let i = 0; i < n; i++) {
    if (a.samples[i] === b.samples[i]) { hit++; continue; }
    const pa = a.samples[i].split(',').map(Number), pb = b.samples[i].split(',').map(Number);
    if (pa.every((v, k) => Math.abs(v - pb[k]) <= 1)) hit++;
  }
  return `count ${a.count}->${b.count}, height ${a.height}->${b.height}, samples ${hit}/${n}`;
}

// One layout state, frozen: 1440 wide, top, settled, then the snapshot the
// signature is computed from. Settle only when asked (the components stage
// needs the F49 bounded settle; the screenshot stage just tiled and is
// already settled). Returns { rows, sig }.
export async function snapshotSignature(handle, { width = 1440, settle = false } = {}) {
  const { page, cdp } = handle;
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  if (settle) {
    try { await waitForSettled(handle, { timeoutMs: (handle.state && handle.state.gpu) ? 8000 : 15000 }); } catch {}
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
  } else {
    await new Promise((r) => setTimeout(r, 500));
  }
  const tSnap = Date.now();
  const fr = await freezeAnimations(page);
  await new Promise((r) => setTimeout(r, 300));
  let rows = [];
  try {
    rows = await captureSnapshotTable(cdp);
  } finally {
    if (fr && fr.fresh) await resumeAnimations(page);
    perfLog(`snapshotSignature: ${(rows || []).length} rows in ${Date.now() - tSnap} ms`);
  }
  return { rows, sig: rowSignature(rows) };
}

// F58: a crop whose pixels are (near-)uniform shows no element — the box
// was transient or the element hidden at capture (treg's cmp-6: a 248x18
// grey bar). Sampled distinct-colour count; text, images and real UI always
// exceed a handful of colours through antialiasing alone.
export function pageBg(png, { samples = 2048 } = {}) {
  const total = png.width * png.height;
  if (total <= 0) return [255, 255, 255];
  const step = Math.max(1, Math.floor(total / samples));
  const counts = new Map();
  for (let i = 0; i < total; i += step) {
    const k = png.data.readUInt32BE(i * 4);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null, bestN = -1;
  for (const [k, n] of counts) if (n > bestN) { bestN = n; best = k; }
  if (best == null) return [255, 255, 255];
  return [(best >>> 24) & 255, (best >>> 16) & 255, (best >>> 8) & 255];
}

// F58: a crop whose pixels are (near-)uniform shows no element — the box
// was transient or the element hidden at capture (treg's cmp-6: a 248x18
// grey bar). Sampled distinct-colour count; text, images and real UI always
// exceed a handful of colours through antialiasing alone.
// F64: distinct-count alone drops real solid-colour elements (a solid red
// button is uniform but real) and says nothing about WHAT the uniform
// colour is. Tune: real content has luminance variance (glyphs, images);
// blank means uniform AND that uniform is the page background showing
// through (compared against the page background colour, not white — a
// white page's empty bar is grey, a dark panel's is black).
export function isBlankPng(png, { maxColors = 4, samples = 4096, bg = null, lumStdMin = 6, bgTol = 16 } = {}) {
  const total = png.width * png.height;
  if (total <= 0) return true;
  const step = Math.max(1, Math.floor(total / samples));
  const seen = new Set();
  let n = 0, sum = 0, sum2 = 0, near = 0;
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    seen.add(png.data.readUInt32BE(o));
    const r = png.data[o], g = png.data[o + 1], b = png.data[o + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += lum; sum2 += lum * lum; n++;
    if (bg) {
      const dr = r - bg[0], dg = g - bg[1], db = b - bg[2];
      if (dr * dr + dg * dg + db * db <= bgTol * bgTol) near++;
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  if (std >= lumStdMin) return false; // glyphs/images vary: real content
  if (seen.size > maxColors) return false; // many colours despite flat luminance: keep
  if (bg) return near / n >= 0.9; // uniform: blank only if it IS the page background
  return true;
}

// Crop page-space regions out of an aligned stitch. Returns [{id, png}].
// Regions fully outside the image are skipped (reported, not thrown).
// F58: with dropBlank, uniform crops are dropped into `blank` (reported,
// not shipped) instead of being written as evidence.
// F64: outward rounding + a 2 px bleed (clipped to the image). Snapshot
// boxes are fractional CSS pixels; Math.round clipped dusk cmp-118's
// 'download' glyph by ~2 px on the left, and tile assembly can shift a
// deep box by a pixel. The bleed keeps glyphs intact; sizes grow by at
// most 2-4 px per side, clipped at the image edge (full-bleed containers
// are unaffected).
const BLEED = 2;
export function cropAligned(png, regions, { dropBlank = false, bg = null } = {}) {
  const out = [];
  const skipped = [];
  const blank = [];
  const page = (dropBlank && !bg) ? pageBg(png) : bg;
  for (const r of regions) {
    if (!r.bbox) { skipped.push(r.id); continue; }
    const [fx, fy, fw, fh] = r.bbox;
    const x0 = Math.max(0, Math.floor(fx) - BLEED), y0 = Math.max(0, Math.floor(fy) - BLEED);
    const x1 = Math.min(png.width, Math.ceil(fx + fw) + BLEED), y1 = Math.min(png.height, Math.ceil(fy + fh) + BLEED);
    const w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) { skipped.push(r.id); continue; }
    const crop = new PNG({ width: w, height: h });
    PNG.bitblt(png, crop, x0, y0, w, h, 0, 0);
    if (dropBlank && isBlankPng(crop, { bg: page })) { blank.push(r.id); continue; }
    out.push({ id: r.id, png: crop });
  }
  return { crops: out, skipped, blank };
}

export function writeCrops(dir, relDir, crops) {
  fs.mkdirSync(path.join(dir, relDir), { recursive: true });
  const out = [];
  for (const c of crops) {
    const rel = `${relDir}/${c.id}.png`;
    fs.writeFileSync(path.join(dir, rel), PNG.sync.write(c.png));
    out.push({ id: c.id, rel });
  }
  return out;
}
