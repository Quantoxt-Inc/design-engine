// Replay check (phase 9, F55): render one fitted animation per site through
// the bridge replayer and lay it next to the captured frame sheet, for the
// owner to judge "same motion?". Output (untracked): out/replay-check/<site>.png
// plus rows in _internal/reviews.md.
//
// What it is: a page per site pairing each captured sheet cell (posed from
// fitted tracks by lib/motion/frames-sheets.mjs) with a replay canvas drawn
// in a real browser with the actual bridge code
// (bridge/motion-design/lib/web-motion.js play()). The replay canvas draws
// the FIRST captured cell (measured artwork) with the replayed
// transform/opacity values applied, so the two rows are directly comparable.
// Foreground only; run: node scripts/replay-check.mjs
//
// Animation picks (each has a real sheet whose frames visibly change):
// - dusk kf:ring: rotate -16°→-2° over 0.28 s ×2. Last sheet frame sits
//   exactly on the iteration boundary (t = dur); the sheet poses it clamped
//   to end-of-iteration (u=1) while play() at that instant starts the next
//   iteration (u=0), so the replay samples it at dur-1ms. See F55 (b).
// - treg wa:div-bentext#2: opacity 1→0.18 over 1.45 s (6 frames, clean fade).
//   kf:gateway-flow was dropped: its sheet shows no visible change
//   (dashoffset pulse on an SVG path), and dashoffset can't be replayed by
//   transforming a static crop.
// - omniroute kf:viz-pulse#2: opacity 1→0.35→1 loop over 3.2 s (6 frames).
//   The kf:penguin-* sheets capture the page behind the loader (the loader
//   overlay is gone by sheet time), so they are not usable; penguin-land has
//   no sheet at all.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'replay-check');

const SITES = {
  'dusk.bot': { animId: 'kf:ring' },
  'treg.to': { animId: 'wa:div-bentext#2' },
  'omniroute.online': { animId: 'kf:viz-pulse#2' },
};

function motionAnim(site, id) {
  const motion = JSON.parse(readFileSync(join(ROOT, 'out', site, 'motion.json'), 'utf8'));
  const a = motion.animations.find((x) => x.id === id);
  if (!a || !a.tracks?.length) throw new Error(`${site}: ${id} not fitted`);
  return a;
}

// "id: refs/f  ·  N frames  ·  spacing S s" from out/<site>/refs.md, if any.
function sheetLine(site, id) {
  try {
    const md = readFileSync(join(ROOT, 'out', site, 'refs.md'), 'utf8');
    for (const line of md.split('\n')) {
      const m = /^-\s+(.+?):\s+(\S+)\s+·\s+(\d+)\s+frames\s+·\s+spacing\s+([\d.]+)\s+s/.exec(line);
      if (m && m[1] === id) return { file: m[2], count: Number(m[3]), every: Number(m[4]) };
    }
  } catch {}
  return null;
}

function page(site, a, sheet) {
  const animJson = JSON.stringify(a);
  const start = (a.trigger?.at ?? 0) + (a.delay ?? 0);
  // Sheet frame times, measured from animation start. Sheets pose t=dur
  // clamped to end-of-iteration (u=1); play() at that instant starts the
  // next iteration (u=0, or {} past a single run), so sample the replay
  // 1 ms before the boundary to compare like with like. F55 (b).
  const times = Array.from({ length: sheet.count }, (_, i) => {
    const t = +(i * sheet.every).toFixed(4);
    return { sheet: t, replay: t >= a.duration ? +(a.duration - 0.001).toFixed(4) : t };
  });
  const cells = times.map(({ sheet: t }) =>
    `<div class="pair"><canvas class="cap" data-t="${t}" width="360" height="H"></canvas>` +
    `<canvas class="rep" data-t="${t}" width="360" height="H"></canvas>` +
    `<div class="legend">t=${t.toFixed(3)}s <span data-v="${t}"></span></div></div>`).join('\n');
  return `<!doctype html><meta charset="utf-8"><title>replay check ${site} ${a.id}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:1240px;margin:24px;background:#fff;color:#111}
.row{display:flex;flex-wrap:wrap;gap:12px}.pair{border:1px solid #ddd;padding:4px}
.pair canvas{width:360px;display:block;background:#fff}.rep{margin-top:4px}
.legend{font:12px monospace;color:#555;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
h1{font-size:20px}p{max-width:90ch}.key{font-weight:bold}
.tag{display:inline-block;font:11px monospace;background:#eee;padding:1px 6px;border-radius:8px;margin-right:4px}</style>
<h1>replay check · ${site} · ${a.id}</h1>
<p><span class="tag">top: captured</span><span class="tag">bottom: replay</span>
trigger ${a.trigger?.type}, duration ${a.duration} s, iterations ${a.iterations}, direction ${a.direction ?? 'normal'}, delay ${a.delay ?? 0} s.</p>
<p>Replay frames draw the <span class="key">first captured cell (measured artwork)</span> with the bridge
<code>play()</code> values (rotate/scale/translate about the cell centre, opacity as alpha) applied at the
captured sheet's frame times. When <code>play()</code> returns a colour value (stroke, border-color, color,
background — interpolated in Oklab like browsers), the replay floods it over the artwork
(<code>source-atop</code>, so the artwork's alpha mask is kept). Last frame sampled at dur−1&nbsp;ms: the sheet clamps t=dur to end-of-iteration
while <code>play()</code> there starts the next iteration (or, past a single run, yields {}).</p>
<p>captured sheet: <code>out/${site}/${sheet.file}</code> (${sheet.count} frames, every ${sheet.every} s)</p>
<div class="row">${cells}</div>
<p class="key">owner verdict (same motion?): ________________</p>
<script type="module">
import { play, COLOR_PROPS } from '/bridge/motion-design/lib/web-motion.js';
const anim = ${animJson};
const start = ${start};
const sheetUrl = '/out/${site}/' + '${sheet.file}'.split('/').map(encodeURIComponent).join('/');
const img = new Image();
await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = sheetUrl; });
const K = ${sheet.count};
const cols = Math.ceil(Math.sqrt(K)), rows = Math.ceil(K / cols);
const pitchY = img.naturalHeight / rows, H = Math.round(pitchY - 4);
if (img.naturalWidth !== cols * 364 - 4) document.body.insertAdjacentHTML('beforeend', '<p>SHEET GEOMETRY MISMATCH</p>');
for (const c of document.querySelectorAll('canvas')) {
  c.height = H; c.style.height = H + 'px';
}
function drawCell(g, k) {
  g.save(); g.clearRect(0, 0, 360, H);
  g.drawImage(img, (k % cols) * 364, Math.floor(k / cols) * pitchY, 360, H, 0, 0, 360, H);
  g.restore();
}
document.querySelectorAll('canvas.cap').forEach((c, k) => drawCell(c.getContext('2d'), k));
const vals = [];
document.querySelectorAll('canvas.rep').forEach((c, k) => {
  const tSheet = Number(c.dataset.t);
  const tRep = tSheet >= anim.duration ? anim.duration - 0.001 : tSheet;
  const v = play(anim, start + tRep, 0);
  vals.push([tSheet, v]);
  const g = c.getContext('2d');
  g.save(); g.clearRect(0, 0, 360, H);
  if (v.opacity !== undefined) g.globalAlpha = Math.max(0, Math.min(1, v.opacity));
  g.translate(360 / 2, H / 2);
  const px = (x, unit, base) => unit === '%' ? (x / 100) * base : x;
  g.translate(px(v.translateX ?? 0, undefined, 0), px(v.translateY ?? 0, undefined, 0));
  g.rotate(((v.rotate ?? 0) * Math.PI) / 180);
  g.scale(v.scaleX ?? 1, v.scaleY ?? 1);
  g.drawImage(img, (k % cols) * 364, Math.floor(k / cols) * pitchY, 360, H, -360 / 2, -H / 2, 360, H);
  // F66: apply a played colour (rgb()/rgba() only; var() can't resolve on a
  // raster crop, so it is skipped and stays visible in the legend).
  const colKey = Object.keys(v).find((kk) => {
    if (!COLOR_PROPS.has(kk) || typeof v[kk] !== 'string') return false;
    const c = v[kk].trim();
    return c.startsWith('rgb(') || c.startsWith('rgba(');
  });
  if (colKey) {
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = v[colKey];
    g.fillRect(-360 / 2, -H / 2, 360, H);
    g.globalCompositeOperation = 'source-over';
  }
  g.restore();
  const label = Object.entries(v).map(([kk, vv]) => kk + '=' + (typeof vv === 'number' ? +vv.toFixed(2) : vv)).join(' ') || 'no values {}';
  document.querySelector('span[data-v="' + c.dataset.t + '"]').textContent = label + (tRep !== tSheet ? ' (sampled dur-1ms)' : '');
});
</script>`;
}

const MIME = { '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.js': 'text/javascript' };
async function main() {
  mkdirSync(join(OUT, 'pages'), { recursive: true });
  const srv = createServer(async (req, res) => {
    try {
      const data = await readFile(join(ROOT, decodeURIComponent(req.url.split('?')[0])));
      const ext = req.url.slice(req.url.lastIndexOf('.')).split('?')[0];
      res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end('no'); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  try {
    for (const [site, s] of Object.entries(SITES)) {
      const a = motionAnim(site, s.animId);
      const sheet = sheetLine(site, s.animId);
      if (!sheet) throw new Error(`${site}: no sheet for ${s.animId}`);
      writeFileSync(join(OUT, 'pages', `${site}.html`), page(site, a, sheet));
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errs = [];
      p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto(`${base}/out/replay-check/pages/${site}.html`);
      await p.waitForFunction(() => [...document.querySelectorAll('span[data-v]')].length > 0 && [...document.querySelectorAll('span[data-v]')].every((c) => c.textContent.length > 0));
      if (errs.length) throw new Error(`${site} page errors: ${errs.join('; ')}`);
      await p.screenshot({ path: join(OUT, `${site}.png`), fullPage: true });
      await p.close();
      console.log(`wrote out/replay-check/${site}.png`);
    }
  } finally {
    await browser.close();
    srv.close();
  }
}
await main();
