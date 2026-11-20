// Page-side graphics DOM collection. Runs in one evaluate, in the same
// layout state as the aligned stitch (caller scrolls to top first, does no
// resizes between this and the screenshot). All bboxes are page-relative
// (rect + scroll offset at collect time).
export const GRAPHICS_SCRIPT = `(() => {
  const out = { svgs: [], symbols: {}, imgs: [], cssImages: [], videos: [], canvas: [], fonts: [] };
  const sx = window.scrollX || 0, sy = window.scrollY || 0;
  const boxOf = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return [r.x + sx, r.y + sy, r.width, r.height];
    } catch { return [0, 0, 0, 0]; }
  };
  const hidden = (el) => {
    try {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return true;
      const r = el.getBoundingClientRect();
      return r.width === 0 && r.height === 0;
    } catch { return true; }
  };
  const inEl = (el, tag) => { try { return !!el.closest(tag); } catch { return false; } };
  const decorative = (el) => {
    try {
      if (el.getAttribute('aria-hidden') === 'true') return true;
      const p = el.parentElement && el.parentElement.closest('[aria-hidden="true"]');
      return !!p;
    } catch { return false; }
  };
  // Symbol defs for <use> sprite resolution.
  try {
    for (const s of document.querySelectorAll('symbol[id]')) {
      try { out.symbols[s.id] = s.innerHTML.slice(0, 262144); } catch {}
    }
  } catch {}
  // Inline SVGs (cap 256 KB each: beyond that the file can't be saved
  // whole, so the entry is flagged truncated and no file is written).
  const SVG_CAP = 262144;
  // Inline SVGs.
  try {
    for (const svg of document.querySelectorAll('svg')) {
      try {
        const brand = (() => {
          const h = svg.closest('header, [role="banner"], nav');
          if (!h) return false;
          const t = (h.textContent || '').trim();
          return t.length > 0 && t.length <= 60;
        })();
        out.svgs.push({
          outer: svg.outerHTML.slice(0, SVG_CAP),
          truncated: svg.outerHTML.length > SVG_CAP,
          bbox: boxOf(svg),
          inHeader: inEl(svg, 'header'),
          inFooter: inEl(svg, 'footer'),
          nearBrand: brand,
          hidden: hidden(svg),
          decorative: decorative(svg),
        });
      } catch {}
    }
  } catch {}
  // Images.
  try {
    for (const img of document.querySelectorAll('img')) {
      try {
        const cands = [];
        const ss = img.getAttribute('srcset');
        if (ss) for (const part of ss.split(',')) {
          const u = part.trim().split(/\\s+/)[0];
          if (u) cands.push(u);
        }
        out.imgs.push({
          src: img.getAttribute('src') || '',
          currentSrc: img.currentSrc || '',
          candidates: cands.slice(0, 8),
          bbox: boxOf(img),
          alt: (img.getAttribute('alt') || '').slice(0, 200),
          loading: img.getAttribute('loading') || '',
          fit: (() => { try { return getComputedStyle(img).objectFit; } catch { return ''; } })(),
          radius: (() => { try { return getComputedStyle(img).borderRadius; } catch { return ''; } })(),
          filter: (() => { try { return getComputedStyle(img).filter; } catch { return ''; } })(),
          inHeader: inEl(img, 'header'),
          hidden: hidden(img),
        });
      } catch {}
    }
  } catch {}
  // Computed background images (gradients + url() layers).
  try {
    for (const el of document.querySelectorAll('body *')) {
      let bi = '';
      try { bi = getComputedStyle(el).backgroundImage || ''; } catch {}
      if (!bi || bi === 'none') continue;
      out.cssImages.push({
        tag: el.tagName.toLowerCase(),
        cls: (el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.'),
        id: el.getAttribute('id') || '',
        bbox: boxOf(el),
        image: bi.slice(0, 4000),
        size: (() => { try { return getComputedStyle(el).backgroundSize; } catch { return ''; } })(),
        repeat: (() => { try { return getComputedStyle(el).backgroundRepeat; } catch { return ''; } })(),
        blend: (() => { try { return getComputedStyle(el).backgroundBlendMode; } catch { return ''; } })(),
        hidden: hidden(el),
      });
      if (out.cssImages.length > 400) break;
    }
  } catch {}
  try {
    for (const v of document.querySelectorAll('video')) {
      try { out.videos.push({ poster: v.getAttribute('poster') || '', bbox: boxOf(v) }); } catch {}
    }
  } catch {}
  try {
    for (const c of document.querySelectorAll('canvas')) {
      let bg = null;
      try { bg = getComputedStyle(c).backgroundColor || null; } catch {}
      out.canvas.push({ w: c.width || 0, h: c.height || 0, bbox: boxOf(c), gid: (c.dataset && c.dataset.deGfx != null ? c.dataset.deGfx : null), bg });
    }
  } catch {}
  try {
    if (document.fonts) {
      for (const f of document.fonts) {
        out.fonts.push({ family: f.family, style: f.style, weight: f.weight, stretch: f.stretch, status: f.status });
      }
    }
  } catch {}
  return out;
})()`;
