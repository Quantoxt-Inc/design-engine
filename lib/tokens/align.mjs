// F28: component crops missed their element because the stitched screenshot
// and the snapshot were taken in different layout states (viewport
// resizes and lazy shifts in between). This helper re-establishes one
// layout state — 1440 wide, scrolled to top, settled — then takes the
// snapshot and the stitched screenshot back to back, so coordinates line
// up. The pipeline's components stage and the crops fixture test both use it.
import { captureSnapshotTable } from './snapshot-table.mjs';
import { captureFullPage } from '../browser.mjs';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';

export async function snapshotAndStitch(handle, outPath, { width = 1440 } = {}) {
  const { page, cdp } = handle;
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await new Promise((r) => setTimeout(r, 900));
  const rows = await captureSnapshotTable(cdp);
  const shot = await captureFullPage(handle, outPath, { stickyOutPath: null });
  const png = PNG.sync.read(fs.readFileSync(outPath));
  return { rows, png, shot };
}

// Crop page-space regions out of an aligned stitch. Returns [{id, png}].
// Regions fully outside the image are skipped (reported, not thrown).
export function cropAligned(png, regions) {
  const out = [];
  const skipped = [];
  for (const r of regions) {
    if (!r.bbox) { skipped.push(r.id); continue; }
    let [x, y, w, h] = r.bbox.map((v) => Math.round(v));
    x = Math.max(0, x); y = Math.max(0, y);
    w = Math.min(w, png.width - x); h = Math.min(h, png.height - y);
    if (w <= 0 || h <= 0) { skipped.push(r.id); continue; }
    const crop = new PNG({ width: w, height: h });
    PNG.bitblt(png, crop, x, y, w, h, 0, 0);
    out.push({ id: r.id, png: crop });
  }
  return { crops: out, skipped };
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
