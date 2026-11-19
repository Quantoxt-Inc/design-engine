// Assemble graphics.json (04-graphics-assets.md §Output) from the aligned
// snapshot rows, the DOM collection, network response bodies, colour
// clusters and the aligned stitch. Pure: file writes are the caller's job
// (pipeline writes them, fixture tests assert them).
import { extractSvgs } from './svg.mjs';
import { extractImages } from './images.mjs';
import { extractGradients } from './gradients.mjs';
import { extractTextures } from './textures.mjs';
import { extractFonts } from './fonts.mjs';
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

export function extractGraphics({ site, dom, bodies, colors, styleSheets, stitch, pageUrl }) {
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

  const canvas = (dom?.canvas || []).map((c, i) => ({
    id: `k${i + 1}`, kind: '2d', size: [c.w, c.h],
    bbox: c.bbox?.map((v) => Math.round(v)),
    summary: 'presence only — per-frame draw-call summary lands in phase 7',
  }));

  const graphics = {
    site,
    svg: svgs,
    icon_set,
    images,
    gradients: gradients.map(({ bbox, ...g }) => ({ ...g, bbox: bbox?.map((v) => Math.round(v)) || null })),
    textures,
    fonts,
    canvas,
    lottie,
    rive,
    notes,
  };
  return { graphics, files };
}
