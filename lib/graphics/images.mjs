// Images (04-graphics-assets.md): every <img>, <picture> source,
// CSS url() background, <video> poster. Files come only from response
// bodies of the page's own load (never re-fetched); dominant colours come
// from the rendered crop of the stitched screenshot (what the visitor
// sees), via k-means (k=5). Roles are documented heuristics, provisional.
import { PNG } from 'pngjs';
import { parseColor, toHex } from '../tokens/parse.mjs';

const IMAGE_MIME_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg',
  'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
};

export function extForBody(body) {
  const fromMime = IMAGE_MIME_EXT[(body.mime || '').split(';')[0].trim().toLowerCase()];
  if (fromMime) return fromMime;
  const m = (body.url || '').split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  return 'bin';
}

export function resolveUrl(base, ref) {
  try { return new URL(ref, base).href; } catch { return null; }
}

export function bodyBuffer(body) {
  if (body.buffer) return body.buffer;
  if (body.base64) return Buffer.from(body.base64, 'base64');
  if (body.text) return Buffer.from(body.text, 'utf8');
  return null;
}

function pixelRows(png, max = 10000) {
  const px = [];
  const step = Math.max(1, Math.floor((png.width * png.height) / max));
  for (let i = 0; i < png.width * png.height; i += step) {
    const o = i * 4;
    if (png.data[o + 3] < 128) continue; // skip transparent
    px.push([png.data[o], png.data[o + 1], png.data[o + 2]]);
  }
  return px;
}

function dist2(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

// Deterministic k-means: quantiles as seeds, 12 iterations max.
export function kmeans(px, k = 5) {
  if (!px.length) return [];
  const sorted = [...px].sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
  let centroids = [];
  for (let i = 0; i < k; i++) centroids.push([...sorted[Math.floor(sorted.length * (i + 0.5) / k)]]);
  let assign = new Array(px.length).fill(0);
  for (let it = 0; it < 12; it++) {
    let moved = false;
    for (let i = 0; i < px.length; i++) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < centroids.length; c++) {
        const d = dist2(px[i], centroids[c]);
        if (d < bd) { bd = d; best = c; }
      }
      if (assign[i] !== best) { assign[i] = best; moved = true; }
    }
    const sums = centroids.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < px.length; i++) {
      const s = sums[assign[i]];
      s[0] += px[i][0]; s[1] += px[i][1]; s[2] += px[i][2]; s[3]++;
    }
    for (let c = 0; c < centroids.length; c++) {
      if (sums[c][3]) centroids[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
    }
    if (!moved) break;
  }
  const counts = new Array(centroids.length).fill(0);
  for (const a of assign) counts[a]++;
  return centroids
    .map((c, i) => ({ hex: toHex([c[0], c[1], c[2], 1]), share: Math.round(counts[i] / px.length * 1000) / 1000 }))
    .filter((c) => c.share > 0)
    .sort((a, b) => b.share - a.share);
}

function saturation([r, g, b]) {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255;
  return mx === 0 ? 0 : (mx - mn) / mx;
}

function hue([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx === mn) return -1;
  const d = mx - mn;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}

export function detectTreatment(px, { radius, filter, tiled } = {}) {
  const t = [];
  if (!px.length) return t;
  const sat = px.reduce((a, p) => a + saturation(p), 0) / px.length;
  if (sat < 0.06) t.push('grayscale');
  else {
    const hues = new Set();
    for (const p of px) {
      if (saturation(p) < 0.15) continue;
      hues.add(Math.round(hue(p) / 30));
    }
    if (hues.size <= 2 && hues.size > 0) t.push('duotone');
  }
  if (tiled) t.push('tiled');
  if (radius && radius !== '0px' && radius !== '0%') t.push('rounded');
  if (filter && filter !== 'none') t.push(`filter:${filter.slice(0, 80)}`);
  return t;
}

export function guessRole({ w, h, top, inHeader }) {
  const area = w * h;
  const aspect = h > 0 ? w / h : 0;
  if (inHeader && Math.max(w, h) <= 120) return 'logo';
  if (w <= 120 && h <= 120 && aspect > 0.7 && aspect < 1.4) return 'avatar';
  if (area >= 400000 && top < 1200) return 'hero';
  if (aspect >= 3 && h <= 240) return 'banner';
  return 'inline';
}

function cropOf(stitch, bbox) {
  if (!stitch || !bbox) return null;
  let [x, y, w, h] = bbox.map((v) => Math.round(v));
  x = Math.max(0, x); y = Math.max(0, y);
  w = Math.min(w, stitch.width - x); h = Math.min(h, stitch.height - y);
  if (w <= 0 || h <= 0) return null;
  const crop = new PNG({ width: w, height: h });
  PNG.bitblt(stitch, crop, x, y, w, h, 0, 0);
  return crop;
}

export function extractImages({ dom, bodies, stitch, pageUrl }) {
  const byUrl = new Map(); // resolved URL -> body
  for (const b of bodies || []) {
    if (!b.url || b.kind !== 'image') continue;
    if (!byUrl.has(b.url)) byUrl.set(b.url, b);
  }
  const dataUriBody = (uri) => {
    const m = String(uri).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) return null;
    const mime = m[1] || 'application/octet-stream';
    const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    return { url: uri.slice(0, 120), mime, buffer: buf, bytes: buf.length, dataUri: true };
  };

  const entries = []; // {url, body, bbox, role-hint, extra}
  const push = (ref, bbox, hint) => {
    if (!ref) return;
    if (String(ref).startsWith('data:')) {
      entries.push({ url: ref.slice(0, 120), body: dataUriBody(ref), bbox, hint });
      return;
    }
    const url = resolveUrl(pageUrl, ref);
    if (!url) return;
    entries.push({ url, body: byUrl.get(url) || null, bbox, hint });
  };

  for (const img of dom?.imgs || []) {
    if (img.hidden) continue;
    const ref = img.currentSrc || img.src;
    // Largest variant the page requested: prefer the fetched currentSrc,
    // record srcset candidates as alternates.
    push(ref, img.bbox, {
      kind: 'img', alt: img.alt, fit: img.fit || null, radius: img.radius || null,
      filter: img.filter || null, candidates: img.candidates || [], inHeader: !!img.inHeader,
    });
  }
  for (const el of dom?.cssImages || []) {
    if (el.hidden || !el.image) continue;
    const urls = [];
    const re = /url\(\s*("([^"]+)"|'([^']+)'|([^)"']+))\s*\)/g;
    let m;
    while ((m = re.exec(el.image))) urls.push(m[2] || m[3] || m[4]);
    for (const u of urls) {
      if (/^data:/.test(u)) continue; // tiny inline assets, skip
      push(u, el.bbox, {
        kind: 'background', repeat: el.repeat, size: el.size,
        tiled: /repeat/.test(el.repeat || '') && !/no-repeat/.test(el.repeat || ''),
      });
    }
  }
  for (const v of dom?.videos || []) {
    if (v.poster) push(v.poster, v.bbox, { kind: 'poster' });
  }

  // Dedupe by URL: one asset, possibly several placements.
  const grouped = new Map();
  for (const e of entries) {
    if (!grouped.has(e.url)) grouped.set(e.url, []);
    grouped.get(e.url).push(e);
  }
  const images = [];
  const files = [];
  let n = 0;
  for (const [url, list] of grouped) {
    n++;
    const body = list.find((e) => e.body)?.body || null;
    const rep = [...list].sort((a, b) => (b.bbox?.[2] * b.bbox?.[3] || 0) - (a.bbox?.[2] * a.bbox?.[3] || 0))[0];
    const [x, y, w, h] = rep.bbox || [0, 0, 0, 0];
    const crop = cropOf(stitch, rep.bbox);
    const px = crop ? pixelRows(crop) : [];
    const colors = kmeans(px);
    const hint = rep.hint || {};
    const tiled = hint.tiled || (hint.repeat && /repeat/.test(hint.repeat) && !/no-repeat/.test(hint.repeat));
    const treatments = detectTreatment(px, { radius: hint.radius, filter: hint.filter, tiled });
    const role = hint.kind === 'background'
      ? (tiled ? 'texture-tile' : 'background')
      : hint.kind === 'poster' ? 'poster'
      : guessRole({ w, h, top: y, inHeader: !!hint.inHeader });
    const file = body ? `assets/images/i${n}.${extForBody(body)}` : null;
    if (body && file) {
      const buf = bodyBuffer(body);
      if (buf) files.push({ rel: file, content: buf });
    }
    images.push({
      id: `i${n}`, role: hint.kind === 'img' ? role : hint.kind,
      file, src: url.length > 300 ? url.slice(0, 300) + '…' : url,
      fetched: !!body, bytes: body?.bytes ?? null,
      rendered: [Math.round(w), Math.round(h)],
      at: [Math.round(x), Math.round(y)],
      aspect: h > 0 ? Math.round(w / h * 100) / 100 : null,
      fit: hint.fit || null, radius: hint.radius || null,
      alt: hint.alt || null,
      repeat: hint.repeat || null,
      colors, treatments,
      count: list.length,
    });
  }
  // Logo walls: ≥3 small same-height images sharing a horizontal band
  // (model-logo rows, client strips) read as logos, not avatars.
  const smalls = images.filter((i) => i.role !== 'background' && i.role !== 'poster'
    && Math.max(i.rendered[0], i.rendered[1]) <= 64);
  const bands = new Map();
  for (const i of smalls) {
    const key = `${i.rendered[1]}@${Math.round(i.at[1] / 40)}`;
    if (!bands.has(key)) bands.set(key, []);
    bands.get(key).push(i);
  }
  for (const group of bands.values()) {
    if (group.length >= 3) for (const i of group) i.role = 'logo';
  }
  return { images, files };
}
