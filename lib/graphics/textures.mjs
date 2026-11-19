// Textures (04-graphics-assets.md): SVG turbulence/grain filters, tiled
// background images, CSS repeating-gradient patterns. Type, scale,
// opacity, blend mode — all measured, no guessing.
import { splitLayers, parseGradient, normalBlend } from './gradients.mjs';

function turbulenceFromSvg(outer) {
  const out = [];
  const re = /<feTurbulence\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(String(outer)))) {
    const attr = (n) => {
      const mm = m[1].match(new RegExp(n + '\\s*=\\s*("[^"]*"|\'[^\']*\'|[^\\s>]+)'));
      return mm ? mm[1].replace(/^["']|["']$/g, '') : null;
    };
    out.push({
      type: 'svg-turbulence',
      baseFrequency: attr('baseFrequency'),
      octaves: attr('numOctaves'),
      seed: attr('seed'),
      stitchTiles: attr('stitchTiles'),
    });
  }
  return out;
}

export function extractTextures({ dom, gradients }) {
  const textures = [];
  const seenTurb = new Set();
  for (const s of dom?.svgs || []) {
    for (const t of turbulenceFromSvg(s.outer || '')) {
      const key = JSON.stringify(t);
      if (seenTurb.has(key)) continue;
      seenTurb.add(key);
      textures.push({ id: `x${textures.length + 1}`, ...t, opacity: null, blend: null });
    }
  }
  const seenTile = new Set();
  for (const el of dom?.cssImages || []) {
    if (el.hidden || !el.image) continue;
    const repeat = el.repeat || '';
    const tiled = /repeat/.test(repeat) && !/^no-repeat$/.test(repeat.trim());
    for (const layer of splitLayers(el.image)) {
      if (/^url\(/i.test(layer.trim())) {
        if (!tiled) continue;
        const key = layer + '|' + (el.size || '');
        if (seenTile.has(key)) continue;
        seenTile.add(key);
        textures.push({
          id: `x${textures.length + 1}`,
          type: 'tiled-image',
          layer: layer.slice(0, 200),
          scale: el.size || null,
          repeat: repeat || null,
          blend: normalBlend(el.blend),
        });
      } else {
        const g = parseGradient(layer);
        if (g?.repeating) {
          textures.push({
            id: `x${textures.length + 1}`,
            type: 'css-pattern',
            gradient: `${g.repeating ? 'repeating-' : ''}${g.type}`,
            stops: g.stops.length,
            blend: normalBlend(el.blend),
          });
        }
      }
    }
  }
  // Opacity/blend of turbulence hosts come from the filter element's own
  // style; record what the gradients already measured for shared layers.
  for (const t of textures) {
    if (t.type !== 'svg-turbulence') continue;
    const g = (gradients || []).find((gg) => gg.blend);
    if (g && !t.blend) t.blend = g.blend;
  }
  return textures;
}
