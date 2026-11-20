// Frame sheets + refs for deterministic capture (split from frames.mjs,
// phase 6/F37): pose each entry from its fitted tracks, screenshot through
// the beginFrame param, crop the element region, tile with ffmpeg in the
// studio references format. No behaviour change.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';
import { bezierY, evalDeclared } from './fit.mjs';
import { evalKeysAt, indComps, indUnit } from './frames-value.mjs';
import { stepFrame } from './frames-sample.mjs';
import { perfLog } from '../browser.mjs';

// Evaluate a fitted/declared easing at normalized x.
export function evalFitted(easing, x) {
  if (!easing) return x;
  if (easing.type === 'cubic-bezier' && Array.isArray(easing.p)) return bezierY(x, easing.p);
  if (easing.type === 'steps') return evalDeclared(easing, x);
  return x;
}

// Pose one entry's tracks at effect time tSec (seconds, 0..dur).
function poseValues(tracks, tSec, durSec) {
  const styles = {};
  const tr = {};
  for (const t of tracks || []) {
    const x = durSec > 0 ? Math.min(1, Math.max(0, tSec / durSec)) : 0;
    const segs = t.segments || [{ from: 0, to: 1, easing: t.easing }];
    const seg = segs.find((s) => x >= s.from - 1e-9 && x <= s.to + 1e-9) || segs[0];
    if (!seg) continue;
    const span = seg.to - seg.from;
    const xl = span > 0 ? (x - seg.from) / span : 0;
    const y = evalFitted(seg.easing, xl);
    const pos = seg.from + y * span;
    if (/^(translate|scale|rotate)$/i.test(t.prop)) {
      // Individual property: interpolate per-component ranges with the
      // eased progress. Prefers the fitted observed range (handles var()
      // and single to-only keyframes); falls back to parsed authored keys.
      let rec = seg.easing?.rangeRec || null;
      if (!rec) {
        const kc = (t.keys || []).map(([at, kv]) => [at, indComps(t.prop, kv)]);
        if (kc.some(([, c]) => !c)) continue;
        const dim = Math.max(...kc.map(([, c]) => c.v.length));
        const ident = /^scale$/i.test(t.prop) ? 1 : 0;
        const du = indUnit(t.prop);
        const pad = (c) => {
          const v = [...c.v], u = [...c.u];
          while (v.length < dim) { v.push(ident); u.push(du); }
          return { v, u };
        };
        const P = kc.map(([at, c]) => [at, pad(c)]);
        const compKeys = (i) => P.map(([at, c]) => [at, c.v[i]]);
        const a = [], b = [], u = [];
        for (let i = 0; i < dim; i++) {
          const va = evalKeysAt(compKeys(i), seg.from);
          const vb = evalKeysAt(compKeys(i), seg.to);
          if (va == null || vb == null) break;
          a.push(va); b.push(vb); u.push(P[0][1].u[i] || du);
        }
        if (a.length !== dim) continue;
        rec = { a, b, u, dom: 0 };
      }
      const vals = rec.a.map((av, i) => av + (rec.b[i] - av) * y);
      const rnd = (v) => Math.round(v * 10000) / 10000;
      styles[t.prop] = vals.map((vv, i) => `${rnd(vv)}${rec.u[i] || ''}`).join(' ');
      continue;
    }
    const v = evalKeysAt(t.keys, pos);
    if (v == null) continue;
    if (/^translateX|translateY|scaleX|scaleY|rotate|skew/.test(t.prop)) tr[t.prop] = [v, t.unit];
    else if (t.prop === 'opacity') styles.opacity = String(v);
    else if (t.prop === 'stroke-dashoffset') styles[t.prop] = typeof v === 'number' ? `${v}px` : v;
    else styles[t.prop] = typeof v === 'number' ? String(v) : v;
  }
  const parts = [];
  const px = (p, u) => (p ? `${p[0]}${p[1] || u || ''}` : null);
  if (tr.translateX || tr.translateY) parts.push(`translate(${px(tr.translateX, 'px') || '0px'}, ${px(tr.translateY, 'px') || '0px'})`);
  if (tr.scaleX || tr.scaleY) parts.push(`scale(${px(tr.scaleX) || '1'}, ${px(tr.scaleY) || px(tr.scaleX) || '1'})`);
  if (tr.rotate) parts.push(`rotate(${px(tr.rotate, 'deg')})`);
  if (tr.skewX) parts.push(`skewX(${px(tr.skewX, 'deg')})`);
  if (tr.skewY) parts.push(`skewY(${px(tr.skewY, 'deg')})`);
  if (parts.length) styles.transform = parts.join(' ');
  return styles;
}

// Frame sheets: pose each entry from its tracks (fitted or declared),
// screenshot through the beginFrame param, crop the element region, tile
// with ffmpeg. Skips scroll-linked (maps carry timing, not a duration).
// Returns [{id, frames, spacing, dims}] and writes refs/<id>.frames.png +
// refs.md under outDir.
// F60: sheetCap bounds the slowest part of the frames stage (profiled:
// 49 sheets dominated omniroute's 422 s frames stage; each sheet poses +
// screenshots K frames). Priority order keeps the visible motion — loops
// first (marquees, penguin loops), then load/hover/focus/click, then
// scroll-enter. Skipped entries keep their fitted easings in motion.json;
// only the posed sheet is missing. The cap is disclosed in report.md.
const SHEET_PRIO = { loop: 0, load: 1, hover: 2, focus: 2, click: 3, 'scroll-enter': 4 };
const sheetPrio = (e) => SHEET_PRIO[e.trigger?.type] ?? 5;

export async function captureSheets({ cdp, page, entries, outDir, sheetCap = 12 }) {
  const refsDir = path.join(outDir, 'refs');
  fs.mkdirSync(refsDir, { recursive: true });
  const meta = [];
  meta.skipped = 0;
  const vh = await page.evaluate(() => window.innerHeight).catch(() => 900);
  const vw = await page.evaluate(() => window.innerWidth).catch(() => 1440);
  // Neuter rAF for the sheet run: a live rAF loop (fixture spring, site
  // tickers) rewrites inline styles between pose and screenshot, making
  // sheets nondeterministic (verified: springbox sheet flakes when the
  // loop's write lands between pose and shot). Restored afterwards; the
  // handle closes right after sheets anyway.
  await page.evaluate(() => {
    try {
      if (!window.__deRafOrig) window.__deRafOrig = window.requestAnimationFrame;
      window.requestAnimationFrame = () => 0;
    } catch {}
  }).catch(() => {});
  // Flush the one frame that was already scheduled before the neuter: it
  // fires on the next beginFrame and would otherwise overwrite the first
  // entry's posed inline styles before its box is measured (verified: the
  // rAF-driven springbox measured 0x0 when it sheeted first — the stray
  // write of transform:scale(0)/--de-t:0 clobbered the pose). The stray
  // cannot reschedule itself (registration now returns 0), so one flush is
  // enough.
  await stepFrame(cdp, {}).catch(() => {});
  // F67: instant scrolling for the whole sheet run. Smooth scrolling
  // (Lenis / scroll-behavior:smooth) means a plain window.scrollTo is still
  // animating while the box is measured and cells are shot, so cells drift
  // to a different region after cell 0 (verified: omniroute kf:viz-squeeze
  // cells 1-6 show the agent-card rows; on the fixture the scroll never even
  // settles under begin-frame control). Forced to auto here, restored in
  // the finally alongside the rAF neuter.
  const savedScrollBehavior = await page.evaluate(() => {
    try {
      const de = document.documentElement, bo = document.body;
      const saved = [de.style.scrollBehavior, bo ? bo.style.scrollBehavior : ''];
      try { de.style.scrollBehavior = 'auto'; } catch {}
      try { if (bo) bo.style.scrollBehavior = 'auto'; } catch {}
      return saved;
    } catch { return null; }
  }).catch(() => null);
  const readScrollY = () => page.evaluate(() => window.scrollY).catch(() => null);
  // Instant scroll + settle verification. behavior:'instant' jumps
  // synchronously (no animation frames needed under begin-frame control);
  // the poll only confirms the jump landed and stays put.
  const scrollInstant = async (y) => {
    const yy = Math.max(0, Math.round(y));
    await page.evaluate((t) => {
      try {
        try { if (window.lenis && typeof window.lenis.scrollTo === 'function') { try { window.lenis.scrollTo(t, { immediate: true }); } catch {} } } catch {}
        try { window.scrollTo({ top: t, behavior: 'instant' }); }
        catch { try { window.scrollTo(0, t); } catch {} }
      } catch {}
    }, yy).catch(() => {});
    let prev = await readScrollY();
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const cur = await readScrollY();
      if (cur == null || prev == null) return cur;
      if (Math.abs(cur - yy) <= 2 && Math.abs(cur - prev) <= 2) return cur;
      prev = cur;
    }
    return prev;
  };
  // F60: cap the sheet list (see header). Stable priority sort: loops (the
  // visible motion) first, then load/hover/focus/click, scroll-enter last.
  // F67: the cap applies AFTER missing/zero-box filtering, so it fills with
  // present entries. Missing selectors are dropped up front (one evaluate);
  // zero-box entries drop out during the pose path below; the loop stops
  // once sheetCap sheets are produced, and meta.skipped counts only the
  // present entries the cap left out.
  const sheetable = (entries || []).filter((e) =>
    e.trigger?.type !== 'scroll-linked' && (e.tracks || []).length && e.targets?.[0]?.selector &&
    (e.sampledMs ? e.sampledMs / 1000 : (e.duration || e.period || periodOf(e))) > 0);
  const ordered = sheetable
    .map((e, i) => [e, i])
    .sort((a, b) => (sheetPrio(a[0]) - sheetPrio(b[0])) || (a[1] - b[1]))
    .map(([e]) => e);
  // F60b: skip missing targets up front in one evaluate. (Zero-area boxes
  // at rest still go through the pose path: entries starting from scale(0)
  // measure 0x0 until posed mid-animation — verified on the fixture
  // springbox. Only a missing selector is certainly hopeless.)
  let presentOrdered = ordered;
  try {
    const present = await page.evaluate((sels) => sels.map((s) => {
      try { return !!document.querySelector(s); } catch { return false; }
    }), ordered.map((e) => e.targets?.[0]?.selector)).catch(() => null);
    if (Array.isArray(present) && present.length === ordered.length) {
      const gone = ordered.filter((_, i) => !present[i]);
      if (gone.length) {
        perfLog(`frames captureSheets: ${gone.length} target(s) missing, skipped before posing (${gone.map((e) => e.id).join(', ')})`);
        presentOrdered = ordered.filter((_, i) => present[i]);
      }
    }
  } catch {}
  const cap = Math.max(0, sheetCap);
  let attempted = 0;
  try {
  for (const e of presentOrdered) {
    if (meta.length >= cap) break;
    attempted++;
    if (e.trigger?.type === 'scroll-linked' || !(e.tracks || []).length) continue;
    // Capped loops were fitted over a window: pose the fitted window.
    const durSec = e.sampledMs ? e.sampledMs / 1000 : (e.duration || e.period || periodOf(e));
    if (!(durSec > 0)) continue;
    const sel = e.targets?.[0]?.selector;
    if (!sel) continue;
    const K = Math.min(24, Math.max(6, Math.round(durSec * 2)));
    const tSheet0 = Date.now();
    try {
      // Save author inline styles; posing overwrites, restore after.
      const saved = await page.evaluate((s) => {
        try { const el = document.querySelector(s); return el ? el.style.cssText : ''; }
        catch { return ''; }
      }, sel);
      const poseOne = (styles) => page.evaluate(({ s, st }) => {
        try {
          const el = document.querySelector(s);
          if (!el) return false;
          // Clear transform-family inline leftovers first: a stale inline
          // `transform` multiplies the posed `scale`/etc (verified on the
          // fixture springbox). Author colors etc. are preserved.
          for (const p of ['transform', 'scale', 'translate', 'rotate']) {
            try { el.style.removeProperty(p); } catch {}
          }
          // F66: 'important' so the pose wins over a still-running
          // infinite-loop animation (which beats normal inline styles in
          // the cascade). Reverted by the cssText restore below.
          for (const [prop, v] of Object.entries(st)) el.style.setProperty(prop, v, 'important');
          return true;
        } catch { return false; }
      }, { s: sel, st: styles }).catch(() => false);
      const readBox = () => page.evaluate((s) => {
        try {
          const el = document.querySelector(s);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height];
        } catch { return null; }
      }, sel).catch(() => null);
      // Scroll the rest position into view first (instant + verified).
      const restBox = await readBox();
      if (restBox) {
        const docY = await readScrollY().catch(() => 0) || 0;
        await scrollInstant(Math.max(0, docY + restBox[1] - vh / 2 + restBox[3] / 2));
        await stepFrame(cdp, {});
      }
      const settledY = await readScrollY();
      // F67: union region over the whole posed cycle. Measuring only the
      // mid-cycle pose clips loops that change size (omniroute viz-squeeze
      // is scaleY 1 -> 0.34: a mid-only box is ~1/3 tall, so the tall
      // phases get cut to half-height cells). Posing is synchronous layout
      // (no screenshot), so sampling every cell time is cheap.
      const boxAt = async (t) => {
        await poseOne(poseValues(e.tracks, t, durSec));
        return readBox();
      };
      let ux0 = Infinity, uy0 = Infinity, ux1 = -Infinity, uy1 = -Infinity;
      const unionPass = async () => {
        ux0 = Infinity; uy0 = Infinity; ux1 = -Infinity; uy1 = -Infinity;
        for (let k = 0; k < K; k++) {
          const t = (K === 1 ? 0 : k / (K - 1)) * durSec;
          const b = await boxAt(t);
          if (!b || b[2] < 2 || b[3] < 2) continue;
          ux0 = Math.min(ux0, b[0]); uy0 = Math.min(uy0, b[1]);
          ux1 = Math.max(ux1, b[0] + b[2]); uy1 = Math.max(uy1, b[1] + b[3]);
        }
      };
      await unionPass();
      if (!isFinite(ux0) || (ux1 - ux0) < 2 || (uy1 - uy0) < 2) {
        await page.evaluate(({ s, css }) => {
          try { const el = document.querySelector(s); if (el) el.style.cssText = css; } catch {}
        }, { s: sel, css: saved });
        continue;
      }
      // Re-center on the union (matters for translate loops whose posed
      // center differs from rest), then re-union so the region is in the
      // final viewport coordinates.
      const uyCenter = (uy0 + uy1) / 2;
      if (Math.abs(uyCenter - vh / 2) > 4) {
        const curY = await readScrollY();
        if (curY != null) {
          await scrollInstant(Math.max(0, curY + uyCenter - vh / 2));
          await stepFrame(cdp, {});
          await unionPass();
          if (!isFinite(ux0) || (ux1 - ux0) < 2 || (uy1 - uy0) < 2) {
            await page.evaluate(({ s, css }) => {
              try { const el = document.querySelector(s); if (el) el.style.cssText = css; } catch {}
            }, { s: sel, css: saved });
            continue;
          }
        }
      }
      // F66: cancel nothing — the pose below wins by priority instead. A
      // still-running (infinite-loop) CSS/WAAPI animation beats normal
      // inline styles in the cascade, so a plain posed opacity/transform
      // has no visible effect and the sheet captures arbitrary live
      // phases at unrecorded virtual times (verified: omniroute
      // kf:viz-pulse#2 cells follow the live cycle, not the pose times).
      // Posing with 'important' beats a running animation (keyframes
      // can't be important) and is fully reverted by the cssText restore
      // below; the handle closes right after sheets anyway.
      const region = [
        Math.max(0, Math.floor(ux0 - 8)), Math.max(0, Math.floor(uy0 - 8)),
        Math.min(vw, Math.ceil(ux1 - ux0 + 16)), Math.min(vh, Math.ceil(uy1 - uy0 + 16)),
      ];
      const targetY = await readScrollY();
      const crops = [];
      for (let k = 0; k < K; k++) {
        const t = (K === 1 ? 0 : k / (K - 1)) * durSec;
        await poseOne(poseValues(e.tracks, t, durSec));
        // F67: assert the scroll is still settled before every shot; a
        // smooth scroller would still be moving here (verified drift).
        const curY = await readScrollY();
        if (curY != null && targetY != null && Math.abs(curY - targetY) > 2) {
          await scrollInstant(targetY);
        }
        const shot = await stepFrame(cdp, { shot: true });
        const buf = Buffer.from(shot.screenshotData || '', 'base64');
        if (!buf.length) break;
        crops.push(cropPng(buf, region));
      }
      await page.evaluate(({ s, css }) => {
        try {
          const el = document.querySelector(s);
          if (el) el.style.cssText = css;
        } catch {}
      }, { s: sel, css: saved });
      if (crops.length < 2) continue;
      const { file, dims } = tileCrops(crops, refsDir, e.id);
      perfLog(`frames sheet ${e.id}: ${crops.length} crops in ${Date.now() - tSheet0} ms`);
      meta.push({ id: e.id, frames: path.relative(outDir, file), spacing: durSec / Math.max(1, crops.length - 1), dims, count: crops.length });
    } catch (err) {
      if (process.env.DE_DEBUG_FIT) console.log('SHEET SKIP', e.id, String(err?.message || err).slice(0, 120));
      continue;
    }
  }
  meta.skipped = Math.max(0, presentOrdered.length - attempted);
  if (meta.skipped > 0) {
    perfLog(`frames captureSheets: cap ${cap}, sheeting ${meta.length}/${presentOrdered.length} (${meta.skipped} skipped)`);
  }
  } finally {
    await page.evaluate((saved) => {
      try { if (window.__deRafOrig) window.requestAnimationFrame = window.__deRafOrig; } catch {}
      try {
        if (saved) {
          try { document.documentElement.style.scrollBehavior = saved[0] || ''; } catch {}
          try { if (document.body) document.body.style.scrollBehavior = saved[1] || ''; } catch {}
        }
      } catch {}
    }, savedScrollBehavior).catch(() => {});
  }
  perfLog(`frames captureSheets: ${meta.length} sheet(s) from ${entries?.length || 0} entries`);
  writeRefsMd(outDir, meta);
  return meta;
}

function periodOf(e) {
  if (e.trigger?.type === 'loop' && e.trigger.period) return e.trigger.period;
  return e.duration || 1;
}

export function cropPng(buf, [x, y, w, h]) {
  const img = PNG.sync.read(buf);
  const cw = Math.min(w, img.width - x), ch = Math.min(h, img.height - y);
  const out = new PNG({ width: cw, height: ch });
  for (let yy = 0; yy < ch; yy++) {
    for (let xx = 0; xx < cw; xx++) {
      const si = ((y + yy) * img.width + (x + xx)) * 4;
      const di = (yy * cw + xx) * 4;
      out.data[di] = img.data[si]; out.data[di + 1] = img.data[si + 1];
      out.data[di + 2] = img.data[si + 2]; out.data[di + 3] = img.data[si + 3];
    }
  }
  return PNG.sync.write(out);
}

export function tileCrops(crops, refsDir, id) {
  const dir = fs.mkdtempSync(path.join(refsDir, '.tile-'));
  const files = crops.map((buf, i) => {
    const f = path.join(dir, `c${i}.png`);
    fs.writeFileSync(f, buf);
    return f;
  });
  const dims = files.map((f) => {
    const img = PNG.sync.read(fs.readFileSync(f));
    return [img.width, img.height];
  });
  // F67: H is the max EVEN-ROUNDED scaled height. scale=360:-2 rounds each
  // crop's height to a multiple of 2, which can round UP past
  // round(h*360/w) (verified: 276x76 -> scale gives 360x100 but H was 99,
  // so pad=360:99 failed and the sheet was skipped). Ceil-to-even per crop
  // can only overshoot what ffmpeg produces, and pad absorbs the slack.
  const H = Math.max(...dims.map(([w, h]) => Math.ceil(h * 360 / Math.max(1, w) / 2) * 2));
  const K = files.length;
  const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
  const filter = files.map((_, i) => `[${i}:v]scale=360:-2,pad=360:${H}:0:(oh-ih)/2:white[c${i}]`).join(';')
    + ';' + files.map((_, i) => `[c${i}]`).join('') + `concat=n=${K}:v=1:a=0[vcat];[vcat]tile=${cols}x${rows}:padding=4:color=white`;
  const outFile = path.join(refsDir, `${id}.frames.png`);
  execFileSync('/usr/bin/ffmpeg', [
    '-y', ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', filter, '-frames:v', '1', outFile,
  ], { timeout: 120000, stdio: 'pipe' });
  for (const f of files) fs.unlinkSync(f);
  fs.rmdirSync(dir);
  return { file: outFile, dims: [cols * (360 + 4), rows * (H + 4)] };
}

function writeRefsMd(outDir, meta) {
  // Phase 7: canvas sheets append their own lines to refs.md (graphics runs
  // before frames). Preserve lines for ids this pass didn't produce.
  const ids = new Set((meta || []).map((m) => m.id));
  const keep = [];
  try {
    const ex = fs.readFileSync(path.join(outDir, 'refs.md'), 'utf8');
    for (const ln of ex.split('\n')) {
      const m = /^- (\S+): /.exec(ln);
      if (m && !ids.has(m[1])) keep.push(ln);
    }
  } catch {}
  const lines = ['# Frame sheets', '', 'Posed from fitted tracks; spacing is seconds between frames.', ''];
  for (const m of meta) {
    lines.push(`- ${m.id}: ${m.frames} · ${m.count} frames · spacing ${m.spacing.toFixed(3)} s · sheet ${m.dims[0]}x${m.dims[1]}`);
  }
  const extra = keep.length ? ['', ...keep] : [];
  fs.writeFileSync(path.join(outDir, 'refs.md'), lines.join('\n') + '\n' + (extra.length ? extra.join('\n') + '\n' : ''));
}

// Merge fitted easings + sheets into the phase-4 motion inventory.
// Per track: declared keeps the authored easing; easing becomes the fitted
// one (single segment) with err; multi-segment tracks also get segments[].
// Entries without fresh samples keep declared easing, timing
// 'declared-only'; sampled ones get 'beginframe'. Stagger gains
// from:'first' (offsets were measured from the first sibling).
