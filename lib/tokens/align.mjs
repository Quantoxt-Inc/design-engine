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
