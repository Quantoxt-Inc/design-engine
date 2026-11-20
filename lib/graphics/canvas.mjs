// Phase 7: canvas 2D summaries, WebGL shader/uniform capture, Three.js scene
// summary, canvas frame sheets. Pure summarizers (tested in Node) + one
// live sheet pass (scrolls the page, so the pipeline runs it last).
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { tileCrops, cropPng } from '../motion/frames-sheets.mjs';
import { GRAPHICS_SCRIPT } from './collect.mjs';

// Page-side snapshot read: plain records only (drops element refs and
export const CANVAS_SNAPSHOT_SCRIPT = `(() => {
  var out = { c2d: [], gl: { programs: [], uniforms: [] }, three: null };
  try {
    var NS = window.__designEngine || {};
    var list = (NS.canvas2d && NS.canvas2d.ctx) || [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      out.c2d.push({
        id: String(r.id), w: r.w, h: r.h, kind: r.kind,
        frames: r.frames, total: r.total || {},
        compSeen: r.compSeen || {},
        lines: r.lines || { n: 0, sum: 0, bins: [] },
        perFrame: (r.perFrame || []).slice(0, 240),
      });
    }
  } catch (e) {}
  try {
    var NS2 = window.__designEngine || {};
    var progs = (NS2.webgl7 && NS2.webgl7.programs) || [];
    for (var p = 0; p < progs.length; p++) {
      out.gl.programs.push({
        vert: progs[p].vert ? String(progs[p].vert).slice(0, 262144) : null,
        frag: progs[p].frag ? String(progs[p].frag).slice(0, 262144) : null,
      });
    }
    out.gl.uniforms = ((NS2.webgl7 && NS2.webgl7.uniforms) || []).slice(-4000);
    out.gl.draws = (NS2.webgl7 && NS2.webgl7.draws) || { drawArrays: 0, drawElements: 0 };
  } catch (e) {}
  try {
    if (window.THREE) {
      var t = { present: true, revision: String(window.THREE.REVISION || '?'), scene: null };
      var cands = [];
      try {
        if (window.__deRenderer && window.__deRenderer.scene) cands.push(window.__deRenderer);
        if (!cands.length) {
          var keys = Object.keys(window);
          for (var k = 0; k < keys.length; k++) {
            var key = keys[k];
            if (!/render|three|scene|app|engine|stage|view/i.test(key)) continue;
            if (cands.length >= 3) break;
            var v = null;
            try { v = window[key]; } catch (e) { continue; }
            if (v && (typeof v === 'object' || typeof v === 'function') && v.scene && typeof v.render === 'function') {
              try { cands.push(v); } catch (e) {}
            }
          }
        }
      } catch (e) {}
      if (cands.length) {
        try {
          var seen = { nodes: 0, byType: {}, geometries: {}, materials: {}, lights: 0, cameras: [] };
          var stack = [cands[0].scene];
          var guard = 0;
          while (stack.length && guard++ < 600) {
            var n = stack.pop();
            if (!n || typeof n !== 'object') continue;
            seen.nodes++;
            var ty = String(n.type || '?');
            seen.byType[ty] = (seen.byType[ty] || 0) + 1;
            if (/light/i.test(ty)) seen.lights++;
            if (/camera/i.test(ty)) seen.cameras.push(ty);
            try { if (n.geometry && n.geometry.type) seen.geometries[String(n.geometry.type)] = (seen.geometries[String(n.geometry.type)] || 0) + 1; } catch (e) {}
            try { if (n.material && n.material.type) seen.materials[String(n.material.type)] = (seen.materials[String(n.material.type)] || 0) + 1; } catch (e) {}
            try {
              var ch = n.children;
              if (ch && ch.length) for (var c = 0; c < ch.length; c++) stack.push(ch[c]);
            } catch (e) {}
          }
          t.scene = seen;
        } catch (e) {}
      }
      out.three = t;
    }
  } catch (e) {}
  return out;
})()`;

// One CDP round-trip for the whole graphics take: on a saturated page
// (omniroute after full wake) each evaluate costs ~60 s, so the DOM pass
// and the instrument pass share one call and one layout state.
export const GRAPHICS_TAKE_SCRIPT = `(() => {
  const dom = (${GRAPHICS_SCRIPT});
  const snap = (${CANVAS_SNAPSHOT_SCRIPT});
  return { dom, snap };
})()`;

// Pure: summarize one 2D canvas from its DOM entry + instrument record.
// rec may be null (JS never ran / instrument missed it). draws is the
// page-wide WebGL draw count fallback: F56 attributes draws per canvas in
// the rec itself (draw hook bumps the owning rec), so a drawing canvas
// reports its OWN counts; the page-wide fallback only covers old captures
// whose recs predate per-canvas attribution.
export function summarize2d(dom, rec, draws) {
  const frames = rec?.frames || 0;
  const total = rec?.total || {};
  const per = {};
  for (const [k, v] of Object.entries(total)) per[k] = frames > 0 ? v / frames : v;
  const compOps = Object.keys(rec?.compSeen || {});
  const compTop = compOps.sort((a, b) => (rec.compSeen[b] || 0) - (rec.compSeen[a] || 0))[0] || null;
  const n = rec?.lines?.n || 0;
  const lineDist = { n, mean: n > 0 ? (rec.lines.sum || 0) / n : 0, bins: (rec.lines?.bins || []).slice() };
  const arcs = per.arc || 0, links = (per.moveTo || 0);
  const parts = [];
  if (arcs > 0.5) parts.push(`${Math.round(arcs)} arcs/frame`);
  if (links > 0.5) parts.push(`${Math.round(links)} connecting lines/frame`);
  if (lineDist.n > 0) parts.push(`line length mean ${lineDist.mean.toFixed(1)} px`);
  if (compTop && compTop !== 'source-over') parts.push(`'${compTop}' blending`);
  // F56: own rec counts first; page-wide only as a labelled fallback.
  const ownDA = total.drawArrays || 0, ownDE = total.drawElements || 0;
  const pgDA = draws?.drawArrays || 0, pgDE = draws?.drawElements || 0;
  const useOwn = (ownDA + ownDE) > 0;
  const da = useOwn ? ownDA : pgDA, de = useOwn ? ownDE : pgDE;
  const drawScope = useOwn ? 'canvas' : ((pgDA + pgDE) > 0 ? 'page' : null);
  if (/webgl/i.test(rec?.kind || '') && (da + de) > 0) {
    parts.push(`${da} drawArrays + ${de} drawElements${useOwn ? '' : ' page-wide'}`);
  }
  return {
    kind: rec?.kind || '2d',
    frames,
    byType: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, Math.round(v * 10) / 10])),
    compOps: compTop ? { [compTop]: rec.compSeen[compTop] } : {},
    lineDist: { n: lineDist.n, mean: Math.round(lineDist.mean * 100) / 100, bins: lineDist.bins },
    perFrame: (rec?.perFrame || []).slice(0, 60),
    summary: parts.length ? parts.join(', ') : 'static or undrawn during capture',
    drawScope,
  };
}

// Pure: WebGL programs + uniform ring + draw counts -> entries + shader files.
// F45: programs dedupe by source hash (Three.js links one program per
// material variant; treg had 19 links for a handful of sources). One entry
// per unique program with a count; shader files are saved once.
function hashSource(s) {
  let h = 2166136261;
  const str = String(s || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function summarizeWebgl(programs, uniforms, draws) {
  const names = [];
  const seen = new Set();
  for (const u of uniforms || []) {
    if (u?.n && !seen.has(u.n)) { seen.add(u.n); names.push(u.n); }
  }
  names.sort();
  const timeLike = names.filter((n) => /time/i.test(n));
  const samples = {};
  for (const n of timeLike) {
    const series = (uniforms || []).filter((u) => u?.n === n && typeof u.v === 'number' && isFinite(u.v));
    const step = Math.max(1, Math.floor(series.length / 120));
    samples[n] = series.filter((_, i) => i % step === 0).map((u) => [u.f, Math.round(u.v * 1000) / 1000]).slice(0, 120);
  }
  const drawCounts = {
    drawArrays: draws?.drawArrays || 0,
    drawElements: draws?.drawElements || 0,
  };
  // Dedupe identical programs (same vert + frag source hash), keeping
  // first-link order. Entries and files index the UNIQUE programs.
  const uniq = [];
  const byHash = new Map();
  (programs || []).forEach((p) => {
    const key = `${hashSource(p?.vert)}:${hashSource(p?.frag)}`;
    let u = byHash.get(key);
    if (!u) {
      u = { prog: p, count: 0 };
      byHash.set(key, u);
      uniq.push(u);
    }
    u.count++;
  });
  const entries = uniq.map(({ prog: p, count }, i) => {
    const frag = p?.frag || null, vert = p?.vert || null;
    const hasTime = !!((frag && /uTime|u_time|\btime\b/i.test(frag)) || (vert && /uTime|u_time|\btime\b/i.test(vert)));
    return {
      id: `w${i + 1}`,
      count,
      shaders: [
        ...(vert ? [`assets/shaders/w${i + 1}.vert`] : []),
        ...(frag ? [`assets/shaders/w${i + 1}.frag`] : []),
      ],
      uniforms: names,
      draws: { ...drawCounts },
      hasTime,
      timeSamples: samples,
    };
  });
  const files = [];
  uniq.forEach(({ prog: p }, i) => {
    if (p?.vert) files.push({ rel: `assets/shaders/w${i + 1}.vert`, content: p.vert });
    if (p?.frag) files.push({ rel: `assets/shaders/w${i + 1}.frag`, content: p.frag });
  });
  return { entries, files, names };
}

// Pure: format the Three.js snapshot for graphics.json.
export function summarizeThree(three) {
  if (!three?.present) return null;
  const s = three.scene;
  const parts = [`THREE r${three.revision}`];
  if (s) {
    parts.push(`${s.nodes} nodes (${Object.entries(s.byType || {}).map(([k, v]) => `${v}×${k}`).join(', ')})`);
    const geoms = Object.entries(s.geometries || {}).map(([k, v]) => `${v}×${k}`).join(', ');
    if (geoms) parts.push(`geometries ${geoms}`);
    const mats = Object.entries(s.materials || {}).map(([k, v]) => `${v}×${k}`).join(', ');
    if (mats) parts.push(`materials ${mats}`);
    if (s.lights) parts.push(`${s.lights} light(s)`);
    if ((s.cameras || []).length) parts.push(`camera ${s.cameras[0]}`);
  } else {
    parts.push('no renderer scene reachable — skipped');
  }
  return { revision: three.revision, summary: parts.join('; '), scene: s || null };
}

// Live: frame sheets of canvas regions in the refs format (~2 fps,
// 6-24 frames, 360 px wide, ffmpeg tile). entries carry {id, idx, bbox}.
// Scrolls the page; the pipeline runs this after all DOM reads.
export async function captureCanvasSheets({ page, cdp, entries, outDir, K = 8, gapMs = 500 }) {
  const refsDir = path.join(outDir, 'refs');
  fs.mkdirSync(refsDir, { recursive: true });
  const meta = [];
  const vh = await page.evaluate(() => window.innerHeight).catch(() => 900);
  const vw = await page.evaluate(() => window.innerWidth).catch(() => 1440);
  for (const e of entries || []) {
    if (!e?.bbox || e.bbox[2] < 4 || e.bbox[3] < 4 || e.idx == null) continue;
    try {
      await page.evaluate((i) => {
        try {
          const all = document.querySelectorAll('canvas');
          const el = all[i];
          if (!el) return false;
          el.scrollIntoView({ block: 'start' });
          window.scrollBy(0, -60);
          return true;
        } catch { return false; }
      }, e.idx).catch(() => false);
      await new Promise((r) => setTimeout(r, 300));
      const rect = await page.evaluate((i) => {
        try {
          const el = document.querySelectorAll('canvas')[i];
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        } catch { return null; }
      }, e.idx).catch(() => null);
      if (!rect || rect[2] < 4 || rect[3] < 4) continue;
      const region = [
        Math.max(0, Math.floor(rect[0])), Math.max(0, Math.floor(rect[1])) ,
        Math.min(vw - Math.max(0, Math.floor(rect[0])), Math.ceil(rect[2])),
        Math.min(vh - Math.max(0, Math.floor(rect[1])), Math.ceil(rect[3])),
      ];
      if (region[2] < 4 || region[3] < 4) continue;
      const count = Math.min(24, Math.max(6, K));
      const crops = [];
      for (let k = 0; k < count; k++) {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const buf = Buffer.from(data, 'base64');
        if (!buf.length) break;
        try { crops.push(cropPng(buf, region)); } catch { break; }
        if (k < count - 1) await new Promise((r) => setTimeout(r, gapMs));
      }
      if (crops.length < 2) continue;
      const { file, dims } = tileCrops(crops, refsDir, e.id);
      meta.push({ id: e.id, frames: path.relative(outDir, file), count: crops.length, spacing: gapMs / 1000, dims });
    } catch { continue; }
  }
  if (meta.length) appendRefsMd(outDir, meta);
  try { await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {}); } catch {}
  // F60: imported lazily to avoid a cycle (browser.mjs has no graphics import).
  try { (await import('../browser.mjs')).perfLog(`canvas sheets: ${meta.length} sheet(s) from ${(entries || []).length} entries`); } catch {}
  return meta;
}

export function appendRefsMd(outDir, meta) {
  const p = path.join(outDir, 'refs.md');
  let existing = '';
  try { existing = fs.readFileSync(p, 'utf8'); } catch {}
  if (!existing) existing = '# Frame sheets\n\nCanvas region captures: ~2 fps spacing.\n\n';
  const lines = meta.map((m) => `- ${m.id}: ${m.frames} · ${m.count} frames · spacing ${m.spacing.toFixed(3)} s · sheet ${m.dims[0]}x${m.dims[1]}`);
  fs.writeFileSync(p, existing.replace(/\s*$/, '\n') + lines.join('\n') + '\n');
  return meta;
}

// Merge instrument snapshot into DOM canvas entries (match by the stable
// gid the getContext hook tags; fall back to order for untagged canvases).
export function mergeCanvas(domCanvas, snap) {
  const recs = snap?.c2d || [];
  const byGid = new Map(recs.map((r) => [String(r.id), r]));
  const used = new Set();
  const pairs = (domCanvas || []).map((d, i) => {
    let rec = d.gid != null && byGid.has(String(d.gid)) ? byGid.get(String(d.gid)) : null;
    if (!rec) rec = recs.find((r, j) => !used.has(j) && (r.kind || '2d') === '2d') || null;
    if (rec) used.add(recs.indexOf(rec));
    return { dom: d, rec };
  });
  // Contexts the page created but detached/removed before the DOM take
  // (treg.to removes its particle canvases under software GL and keeps a
  // gradient fallback). They never drew a captured frame, but the attempt
  // itself is measured evidence — report it, don't silently drop it.
  const orphans = recs.filter((r) => !used.has(recs.indexOf(r)));
  return { pairs, orphans };
}
