// F28: component crops missed their element because the stitched screenshot
// and the snapshot were taken in different layout states (viewport
// resizes and lazy shifts in between). This helper re-establishes one
// layout state — 1440 wide, scrolled to top, settled — then takes the
// snapshot and the stitched screenshot back to back, so coordinates line
// up. The pipeline's components stage and the crops fixture test both use it.
import { captureSnapshotTable } from './snapshot-table.mjs';
import { captureFullPage, waitForSettled } from '../browser.mjs';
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
    try { await waitForSettled(handle, { timeoutMs: 15000 }); } catch {}
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
  } else {
    await new Promise((r) => setTimeout(r, 900));
  }
  const rows = await captureSnapshotTable(cdp);
  const shot = await captureFullPage(handle, outPath, { stickyOutPath: null });
  const png = PNG.sync.read(fs.readFileSync(outPath));
  return { rows, png, shot };
}

// F58: a crop whose pixels are (near-)uniform shows no element — the box
// was transient or the element hidden at capture (treg's cmp-6: a 248x18
// grey bar). Sampled distinct-colour count; text, images and real UI always
// exceed a handful of colours through antialiasing alone.
export function isBlankPng(png, { maxColors = 4, samples = 4096 } = {}) {
  const total = png.width * png.height;
  if (total <= 0) return true;
  const step = Math.max(1, Math.floor(total / samples));
  const seen = new Set();
  for (let i = 0; i < total; i += step) {
    seen.add(png.data.readUInt32BE(i * 4));
    if (seen.size > maxColors) return false;
  }
  return true;
}

// Crop page-space regions out of an aligned stitch. Returns [{id, png}].
// Regions fully outside the image are skipped (reported, not thrown).
// F58: with dropBlank, uniform crops are dropped into `blank` (reported,
// not shipped) instead of being written as evidence.
export function cropAligned(png, regions, { dropBlank = false } = {}) {
  const out = [];
  const skipped = [];
  const blank = [];
  for (const r of regions) {
    if (!r.bbox) { skipped.push(r.id); continue; }
    let [x, y, w, h] = r.bbox.map((v) => Math.round(v));
    x = Math.max(0, x); y = Math.max(0, y);
    w = Math.min(w, png.width - x); h = Math.min(h, png.height - y);
    if (w <= 0 || h <= 0) { skipped.push(r.id); continue; }
    const crop = new PNG({ width: w, height: h });
    PNG.bitblt(png, crop, x, y, w, h, 0, 0);
    if (dropBlank && isBlankPng(crop)) { blank.push(r.id); continue; }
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
