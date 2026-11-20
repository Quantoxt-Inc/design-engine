// Assemble graphics.json (04-graphics-assets.md §Output) from the aligned
// snapshot rows, the DOM collection, network response bodies, colour
// clusters and the aligned stitch. Pure: file writes are the caller's job
// (pipeline writes them, fixture tests assert them).
import { extractSvgs } from './svg.mjs';
import { extractImages } from './images.mjs';
import { extractGradients } from './gradients.mjs';
import { extractTextures } from './textures.mjs';
import { extractFonts } from './fonts.mjs';
import { summarize2d, summarizeWebgl, summarizeThree, mergeCanvas } from './canvas.mjs';
import { cropAligned } from '../tokens/align.mjs';
import { PNG } from 'pngjs';

function lottieCheck(body) {
  if (!body?.buffer) return null;
  try {
    const j = JSON.parse(body.buffer.toString('utf8'));
    if (j && typeof j.v === 'string' && Number.isFinite(j.fr) && Array.isArray(j.layers)) {
      return { version: j.v, frames: j.fr, layers: j.layers.length, name: j.nm || null };
    }
  } catch {}
  return null;
}

export function extractGraphics({ site, dom, bodies, colors, styleSheets, stitch, pageUrl, detail = null }) {
  const files = [];
  const notes = [];

  const { svgs, icon_set, files: svgFiles, notes: svgNotes } = extractSvgs(dom?.svgs, dom?.symbols);
  for (const f of svgFiles) files.push(f);
  for (const n of svgNotes || []) notes.push(n);

  const { images, files: imgFiles } = extractImages({ dom, bodies, stitch, pageUrl });
  for (const f of imgFiles) files.push(f);

  const gradients = extractGradients(dom?.cssImages, colors);
  if (stitch) {
    const { crops, skipped } = cropAligned(stitch, gradients.filter((g) => g.bbox));
    for (const c of crops) {
      const rel = `evidence/gradients/${c.id}.png`;
      files.push({ rel, content: PNG.sync.write(c.png) });
      gradients.find((g) => g.id === c.id).crop = rel;
    }
    if (skipped.length) notes.push(`gradient crops skipped (out of frame): ${skipped.join(', ')}`);
  }

  const textures = extractTextures({ dom, gradients });

  const { fonts, files: fontFiles } = extractFonts({
    loaded: dom?.fonts, bodies, styleSheets, pageUrl,
  });
  for (const f of fontFiles) files.push(f);

  // Lottie / Rive ride the same response bodies: structure-checked, saved.
  const lottie = [], rive = [];
  for (const b of bodies || []) {
    if (b.aliasOf) continue; // redirect alias: the primary URL already saved it
    if (b.kind === 'json') {
      const info = lottieCheck(b);
      if (info) {
        const rel = `assets/lottie/l${lottie.length + 1}.json`;
        files.push({ rel, content: b.buffer });
        lottie.push({ id: `l${lottie.length + 1}`, file: rel, src: b.url, ...info });
      }
    } else if (b.kind === 'lottie' || b.kind === 'rive') {
      const dir = b.kind === 'lottie' ? 'assets/lottie' : 'assets/rive';
      const ext = b.kind === 'lottie' ? 'lottie' : 'riv';
      const rel = `${dir}/${b.kind}${(b.kind === 'lottie' ? lottie.length : rive.length) + 1}.${ext}`;
      files.push({ rel, content: b.buffer });
      (b.kind === 'lottie' ? lottie : rive).push({ id: `${b.kind[0]}${(b.kind === 'lottie' ? lottie.length : rive.length) + 1}`, file: rel, src: b.url, bytes: b.bytes });
    }
  }
  if (rive.length) notes.push('rive state machine names need the Rive runtime to enumerate; files saved for reference');

  const { pairs: canvasPairs, orphans } = detail
    ? mergeCanvas(dom?.canvas, detail)
    : { pairs: (dom?.canvas || []).map((d) => ({ dom: d, rec: null })), orphans: [] };
  // F56: draws ride the rec (per-canvas attribution in the instrument);
  // the page-wide counter is only a labelled fallback for old captures.
  const drawsFor = (s, rec) => {
    const ownDA = rec?.total?.drawArrays || 0, ownDE = rec?.total?.drawElements || 0;
    if ((ownDA + ownDE) > 0) return { draws: { drawArrays: ownDA, drawElements: ownDE }, drawScope: 'canvas' };
    const pg = detail?.gl?.draws;
    if (pg && ((pg.drawArrays || 0) + (pg.drawElements || 0) > 0)) {
      return { draws: { drawArrays: pg.drawArrays || 0, drawElements: pg.drawElements || 0 }, drawScope: 'page' };
    }
    return { draws: null, drawScope: null };
  };
  // F56: a canvas with a fully transparent background composites the page
  // behind it — its region sheet shows page content, not canvas output.
  const isTransparentBg = (bg) => {
    if (!bg) return false;
    const m = String(bg).match(/rgba?\(([^)]+)\)/i);
    if (!m) return String(bg).trim().toLowerCase() === 'transparent';
    const parts = m[1].split(',').map((p) => p.trim());
    const a = parts.length === 4 ? parseFloat(parts[3]) : 1;
    return a === 0;
  };
  const canvas = canvasPairs.map(({ dom: c, rec }, i) => {
    const s = summarize2d(c, rec, detail?.gl?.draws);
    const { draws, drawScope } = drawsFor(s, rec);
    return {
      id: `k${i + 1}`,
      idx: i,
      size: [c.w, c.h],
      kind: s.kind,
      bbox: c.bbox?.map((v) => Math.round(v)),
      frames: s.frames,
      draws,
      drawScope,
      summary: rec ? s.summary : 'presence only — instrument snapshot unavailable',
      byType: s.byType,
      compOps: s.compOps,
      lineDist: s.lineDist,
      perFrame: s.perFrame,
      transparent: isTransparentBg(c.bg) || undefined,
    };
  });

  for (const rec of orphans || []) {
    const { draws, drawScope } = drawsFor(null, rec);
    canvas.push({
      id: `k${canvas.length + 1}`, idx: null,
      size: [rec.w || 0, rec.h || 0], kind: rec.kind || '2d',
      bbox: null, frames: rec.frames || 0,
      draws,
      drawScope,
      summary: 'context created but canvas detached/removed before capture — site fallback (e.g. software-GL removal under headless)',
      byType: {}, compOps: {},
      lineDist: { n: 0, mean: 0, bins: [] },
      perFrame: [],
    });
  }
  if ((orphans || []).length) notes.push(`${orphans.length} canvas context(s) created then removed before capture (fallen back by the site under headless software GL)`);

  // WebGL programs + uniforms come from the instrument snapshot only.
  let webgl = [];
  if (detail) {
    const { entries, files: shaderFiles } = summarizeWebgl(detail.gl?.programs, detail.gl?.uniforms, detail.gl?.draws);
    for (const f of shaderFiles) files.push(f);
    webgl = entries;
  }

  const three = detail ? summarizeThree(detail.three) : null;

  const graphics = {
    site,
    svg: svgs,
    icon_set,
    images,
    gradients: gradients.map(({ bbox, ...g }) => ({ ...g, bbox: bbox?.map((v) => Math.round(v)) || null })),
    textures,
    fonts,
    canvas,
    webgl,
    three,
    lottie,
    rive,
    notes,
  };
  return { graphics, files };
}
