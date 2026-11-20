// Replay check (phase 9): render one fitted animation per site through the
// bridge replayer and lay it next to the captured frame sheet, for the owner
// to judge "same motion?". Output (untracked): out/replay-check/<site>.png
// plus rows in _internal/reviews.md (verdict left empty for the owner).
//
// What it is: a page per site showing the captured sheet (posed from fitted
// tracks by lib/motion/frames-sheets.mjs) above replay frames drawn in a real
// browser with the actual bridge code (bridge/motion-design/lib/web-motion.js
// play(), lib/replay-example.js commandBeam for treg). The replay objects are
// schematics (a ring dial, a straight beam, a penguin blob) — the motion
// (timing, easing, values) is the measured data; the artwork is not. The
// studio's film renderer paints brand films, not DOM replays, so this page is
// the honest replay surface. omniroute has no captured sheets (its frames
// stage was budget-skipped), so its page is replay-only.
// Foreground only; run: node scripts/replay-check.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'out', 'replay-check');

const SITES = {
  'dusk.bot': {
    animId: 'kf:ring',
    frames: (a) => ringFrames(a),
  },
  'treg.to': {
    animId: 'kf:gateway-flow',
    frames: (a) => beamFrames(a),
  },
  'omniroute.online': {
    animId: 'kf:penguin-land',
    frames: (a) => penguinFrames(a),
  },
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

const RING_DRAW = `
  const v = play(anim, start + t).rotate;
  g.save(); g.clearRect(0, 0, W, H);
  g.translate(W/2, H/2); g.rotate(v * Math.PI / 180);
  g.strokeStyle = '#222'; g.lineWidth = 12;
  g.beginPath(); g.arc(0, 0, 90, 0, Math.PI * 2); g.stroke();
  g.fillStyle = '#C8502B';
  g.beginPath(); g.arc(0, -90, 16, 0, Math.PI * 2); g.fill();
  g.restore();`;
const BEAM_DRAW = `
  commandBeam(g, t, { x0: 14, y0: H/2, x1: W-14, y1: H/2, width: 10, color: '#1c5cff' });`;
const PENGUIN_DRAW = `
  const p = play(anim, start + t);
  g.save(); g.clearRect(0, 0, W, H);
  g.translate(W/2, H/2 + p.translateY * 1.5); g.scale(p.scaleX, p.scaleY);
  g.fillStyle = '#1a1a1a';
  g.beginPath(); g.roundRect(-60, -70, 120, 140, 60); g.fill();
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(-22, -18, 12, 0, Math.PI * 2); g.arc(22, -18, 12, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#1a1a1a';
  g.beginPath(); g.arc(-22, -18, 5, 0, Math.PI * 2); g.arc(22, -18, 5, 0, Math.PI * 2); g.fill();
  g.restore();`;

function ringFrames(a) {
  const sheet = sheetLine('dusk.bot', a.id) ?? { file: a.frames, count: 6, every: 0.056 };
  return { sheet, count: sheet.count, every: sheet.every, W: 268, H: 286, draw: RING_DRAW };
}
function beamFrames(a) {
  const sheet = sheetLine('treg.to', a.id) ?? { file: a.frames, count: 7, every: 0.583 };
  return { sheet, count: sheet.count, every: sheet.every, W: 268, H: 120, draw: BEAM_DRAW };
}
function penguinFrames(a) {
  return { sheet: null, count: 6, every: 0.3, W: 268, H: 268, draw: PENGUIN_DRAW };
}

function page(site, a, spec) {
  const animJson = JSON.stringify(a);
  const start = (a.trigger?.at ?? 0) + (a.delay ?? 0);
  const times = Array.from({ length: spec.count }, (_, i) => +(i * spec.every).toFixed(4));
  const cells = times.map((t) => `<div class="cell"><canvas width="${spec.W}" height="${spec.H}" data-t="${t}"></canvas><div class="cap" data-capt="${t}"></div></div>`).join('\n');
  const captured = spec.sheet
    ? `<h2>captured — ${spec.sheet.file} (${spec.sheet.count} frames, every ${spec.sheet.every} s)</h2><img class="sheet" src="/out/${site}/${spec.sheet.file}">`
    : `<h2>captured — none (frames stage budget-skipped on ${site}; replay only)</h2>`;
  return `<!doctype html><meta charset="utf-8"><title>replay check ${site} ${a.id}</title>
<style>body{font:14px/1.5 system-ui,sans-serif;max-width:1200px;margin:24px;background:#fff;color:#111}
.sheet{max-width:1092px;display:block;border:1px solid #ddd}.row{display:flex;flex-wrap:wrap;gap:8px}
.cell canvas{border:1px solid #ddd;display:block}.cap{font:12px monospace;color:#555;height:1.4em}
h1{font-size:20px}p{max-width:80ch}.verdict{font-weight:bold;margin-top:16px}</style>
<h1>replay check · ${site} · ${a.id}</h1>
<p>trigger ${a.trigger?.type}, duration ${a.duration} s, iterations ${a.iterations}, direction ${a.direction ?? 'normal'}, delay ${a.delay ?? 0} s.
Replay frames drawn with the bridge code (<code>play()</code> from <code>lib/web-motion.js</code>${site === 'treg.to' ? ' + <code>commandBeam</code> from <code>lib/replay-example.js</code>' : ''}),
sampled at the captured sheet's times from animation start (wall-clock trigger offset ignored on both sides).
Schematic objects — the <em>motion</em> is measured, the artwork is not.</p>
${captured}
<h2>replay — ${spec.count} frames, every ${spec.every} s</h2>
<div class="row">${cells}</div>
<p class="verdict">owner verdict (same motion?): ________________</p>
<script type="module">
import { play } from '/bridge/motion-design/lib/web-motion.js';
import { commandBeam } from '/bridge/motion-design/lib/replay-example.js';
const anim = ${animJson};
const start = ${start};
for (const c of document.querySelectorAll('canvas[data-t]')) {
  const t = Number(c.dataset.t), g = c.getContext('2d');
  const W = c.width, H = c.height;
  { ${spec.draw} }
  document.querySelector('.cap[data-capt="' + c.dataset.t + '"]').textContent =
    't=' + t.toFixed(3) + 's ' + Object.entries(play(anim, start + t)).map(([k, v]) => k + '=' + (typeof v === 'number' ? +v.toFixed(1) : v)).join(' ');
}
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
      const spec = s.frames(a);
      writeFileSync(join(OUT, 'pages', `${site}.html`), page(site, a, spec));
      const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      const errs = [];
      p.on('pageerror', (e) => errs.push(String(e)));
      await p.goto(`${base}/out/replay-check/pages/${site}.html`);
      await p.waitForFunction(() => document.querySelectorAll('.cap').length > 0 && [...document.querySelectorAll('.cap')].every((c) => c.textContent.length > 0));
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
