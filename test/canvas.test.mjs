// Phase 7: canvas 2D counts, WebGL shaders/uniforms, Three stub, lottie/rive
// bodies, and canvas frame sheets — all on fixtures with hand-written
// expected values (fixtures/canvas.expected.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { openPage } from '../lib/browser.mjs';
import { extractGraphics } from '../lib/graphics/index.mjs';
import { CANVAS_SNAPSHOT_SCRIPT, GRAPHICS_TAKE_SCRIPT, summarizeThree, summarizeWebgl, captureCanvasSheets } from '../lib/graphics/canvas.mjs';
import { serve } from './helpers/server.mjs';
import { assertSubset } from './helpers/assert.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tol ${tol})`);

async function canvasFixture() {
  const { server, port } = await serve(0);
  const pageUrl = `http://127.0.0.1:${port}/canvas.html`;
  const handle = await openPage(pageUrl, { kind: 'live', collectAssets: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    // Let the rAF loops draw (dozens of frames) and the lottie/rive fetches land.
    await new Promise((r) => setTimeout(r, 4000));
    // One take (same single-evaluate path the pipeline uses).
    const { dom, snap } = await handle.page.evaluate(GRAPHICS_TAKE_SCRIPT);
    return { handle, close: () => new Promise((r) => server.close(r)), dom, snap, pageUrl };
  } catch (e) {
    await handle.close();
    await new Promise((r) => server.close(r));
    throw e;
  }
}

test('canvas.html matches hand-written canvas.expected.json (subset)', async () => {
  const { handle, close: done, dom, snap, pageUrl } = await canvasFixture();
  try {
    assert.equal(dom.canvas.length, 3, 'three canvases collected');
    assert.deepEqual([dom.canvas[0].w, dom.canvas[0].h], [600, 400]);
    assert.deepEqual([dom.canvas[1].w, dom.canvas[1].h], [320, 240]);
    assert.deepEqual([dom.canvas[2].w, dom.canvas[2].h], [200, 150]);

    const { graphics, files } = extractGraphics({
      site: 'canvas', dom, bodies: handle.state.assetBodies || [],
      colors: [], styleSheets: [], stitch: null, pageUrl, detail: snap,
    });
    assert.ok(Array.isArray(graphics.canvas) && Array.isArray(graphics.webgl), 'canvas/webgl arrays present');

    // 2D: seeded particles — per-frame call counts are exact.
    const exp = expected('canvas');
    const k1 = graphics.canvas.find((c) => c.size[0] === 600);
    assert.ok(k1 && k1.kind === '2d', '2d canvas summarized');
    assert.ok(k1.frames > 10, `enough draw frames, got ${k1.frames}`);
    close(k1.byType.arc, exp.canvas2d.arcsPerFrame, 1, 'arcs/frame');
    close(k1.byType.fill, exp.canvas2d.fillsPerFrame, 1, 'fills/frame');
    close(k1.byType.moveTo, exp.canvas2d.links, exp.canvas2d.links * 0.01, 'links/frame');
    close(k1.byType.lineTo, exp.canvas2d.links, exp.canvas2d.links * 0.01, 'lineTo/frame');
    assert.ok(k1.compOps.lighter > 0, 'lighter blending seen');
    close(k1.lineDist.n / Math.max(1, k1.frames), exp.canvas2d.links, exp.canvas2d.links * 0.01, 'line count');
    close(k1.lineDist.mean, exp.canvas2d.lineMean, 0.5, 'line mean');
    assert.deepEqual(k1.size, [exp.canvas2d.w, exp.canvas2d.h]);

    // WebGL: known fragment shader + uTime uniform with rising values.
    assert.equal(graphics.webgl.length, exp.webgl.count);
    const w1 = graphics.webgl[0];
    for (const u of exp.webgl.uniforms) assert.ok(w1.uniforms.includes(u), `uniform ${u}`);
    assert.ok(w1.hasTime, 'time-like uniform detected in shader');
    const fragFile = files.find((f) => f.rel === w1.shaders.find((s) => s.endsWith('.frag')));
    assert.ok(fragFile && fragFile.content.includes(exp.webgl.fragHas), 'fragment source saved with uTime');
    const series = w1.timeSamples.uTime || w1.timeSamples.u_time || [];
    assert.ok(series.length > 3, `uTime samples, got ${series.length}`);
    assert.ok(series[series.length - 1][1] > series[0][1], 'uTime rises across frames');
    // F39: WebGL draw calls are counted (drawArrays per frame here).
    assert.ok((w1.draws?.drawArrays || 0) > 0, `drawArrays counted, got ${JSON.stringify(w1.draws)}`);
    // F45: every program saves BOTH stages (the fixture's second program is
    // GLSL3: `in vec2` frag, no gl_Position — the old regex classifier dropped
    // it). Draw counts land on the webgl canvas entries, not just webgl[].
    for (const w of graphics.webgl) {
      assert.ok(w.count >= 1, `${w.id} carries its link count`);
      const vert = files.find((f) => f.rel === w.shaders.find((s) => s.endsWith('.vert')));
      const frag = files.find((f) => f.rel === w.shaders.find((s) => s.endsWith('.frag')));
      assert.ok(vert && vert.content.length > 50, `${w.id} saves its vertex stage`);
      assert.ok(frag && frag.content.length > 50, `${w.id} saves its fragment stage`);
    }
    assert.equal(graphics.webgl.length, 2, 'both fixture programs captured');
    assert.ok(graphics.webgl[1].shaders.some((s) => s.endsWith('.frag')), 'GLSL3 program keeps its frag');
    const glCanvas = graphics.canvas.find((c) => c.size[0] === 320);
    assert.ok(glCanvas, 'webgl canvas entry present');
    assert.ok((glCanvas.draws?.drawArrays || 0) > 0, `canvas entry carries drawArrays, got ${JSON.stringify(glCanvas.draws)}`);
    // F56: two WebGL canvases with different draw counts attribute per
    // canvas (1 vs 5 drawArrays/frame) — never repeated page-wide.
    const gl2Canvas = graphics.canvas.find((c) => c.size[0] === 200);
    assert.ok(gl2Canvas, 'second webgl canvas entry present');
    assert.equal(gl2Canvas.drawScope, 'canvas', 'own counts, not the page-wide fallback');
    assert.equal(glCanvas.drawScope, 'canvas');
    assert.ok(!/page-wide/.test(glCanvas.summary || ''), `no page-wide label: ${glCanvas.summary}`);
    assert.ok(glCanvas.frames > 0 && gl2Canvas.frames > 0, `both canvases report draw frames, got ${glCanvas.frames}/${gl2Canvas.frames}`);
    const a1 = glCanvas.draws.drawArrays, a2 = gl2Canvas.draws.drawArrays;
    assert.ok(a1 > 10 && a2 > 10, `both counted draws, got ${a1}/${a2}`);
    const ratio = a2 / a1;
    assert.ok(ratio > 3.5 && ratio < 6.5, `5x draws on gl2, got ratio ${ratio.toFixed(2)} (${a1} vs ${a2})`);
    close(glCanvas.byType.drawArrays, 1, 0.5, 'gl draws/frame');
    close(gl2Canvas.byType.drawArrays, 5, 0.5, 'gl2 draws/frame');

    // Lottie structure-checked, rive saved by extension.
    assert.equal(graphics.lottie.length, exp.lottie.count);
    assert.equal(graphics.lottie[0].version, exp.lottie.version);
    assert.equal(graphics.lottie[0].frames, exp.lottie.frames);
    assert.equal(graphics.lottie[0].layers, exp.lottie.layers);
    assert.ok(files.find((f) => f.rel === graphics.lottie[0].file), 'lottie file saved');
    assert.equal(graphics.rive.length, exp.rive.count);
    assert.ok(files.find((f) => f.rel === graphics.rive[0].file), 'rive file saved');
  } finally {
    await handle.close();
    await done();
  }
}, { timeout: 180000 });

test('canvas frame sheets: refs format, 6-24 frames, 360 px wide', async () => {
  const { handle, close: done, dom, snap } = await canvasFixture();
  try {
    const { graphics } = extractGraphics({
      site: 'canvas', dom, bodies: [], colors: [], styleSheets: [], stitch: null,
      pageUrl: 'http://x/', detail: snap,
    });
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'de-canvas-'));
    const sheets = await captureCanvasSheets({
      page: handle.page, cdp: handle.cdp,
      entries: graphics.canvas.map((c) => ({ id: c.id, idx: c.idx, bbox: c.bbox })),
      outDir,
    });
    assert.equal(sheets.length, 3, `sheets made: ${sheets.map((s) => s.id).join(',')}`);
    for (const s of sheets) {
      assert.ok(s.count >= 6 && s.count <= 24, `${s.id} count ${s.count}`);
      assert.ok(fs.existsSync(path.join(outDir, s.frames)), `${s.id} sheet file`);
      const img = PNG.sync.read(fs.readFileSync(path.join(outDir, s.frames)));
      assert.ok(img.width >= 360, `${s.id} sheet width ${img.width}`);
    }
    const refsMd = fs.readFileSync(path.join(outDir, 'refs.md'), 'utf8');
    for (const s of sheets) {
      assert.ok(refsMd.includes(s.frames) && refsMd.includes(s.spacing.toFixed(3)), `refs.md covers ${s.id}`);
    }
  } finally {
    await handle.close();
    await done();
  }
}, { timeout: 180000 });

test('F45: summarizeWebgl dedupes identical programs with a count', () => {
  const { entries, files } = summarizeWebgl(
    [
      { vert: 'vert-A', frag: 'frag-B' },
      { vert: 'vert-A', frag: 'frag-B' },
      { vert: 'vert-C', frag: null },
    ],
    [],
    { drawArrays: 10, drawElements: 4 },
  );
  assert.equal(entries.length, 2, 'identical sources merge');
  assert.equal(entries[0].count, 2);
  assert.equal(entries[1].count, 1);
  assert.deepEqual(entries[0].shaders, ['assets/shaders/w1.vert', 'assets/shaders/w1.frag']);
  assert.deepEqual(entries[1].shaders, ['assets/shaders/w2.vert']);
  assert.deepEqual(
    files.map((f) => f.rel).sort(),
    ['assets/shaders/w1.frag', 'assets/shaders/w1.vert', 'assets/shaders/w2.vert'],
  );
  assert.deepEqual(entries[0].draws, { drawArrays: 10, drawElements: 4 });
});

test('orphan contexts are reported, not dropped', () => {
  const { graphics } = extractGraphics({
    site: 'x', dom: { canvas: [] }, bodies: [], colors: [], styleSheets: [],
    stitch: null, pageUrl: 'http://x/',
    detail: {
      c2d: [{ id: '0', w: 300, h: 150, kind: 'webgl', frames: 0, total: {}, compSeen: {}, lines: { n: 0, sum: 0, bins: [] }, perFrame: [] }],
      gl: { programs: [], uniforms: [] }, three: null,
    },
  });
  assert.equal(graphics.canvas.length, 1);
  assert.match(graphics.canvas[0].summary, /detached\/removed/);
  assert.equal(graphics.canvas[0].kind, 'webgl');
});

test('three stub: revision + scene summary, null when absent', async () => {
  const { server, port } = await serve(0);
  const handle = await openPage(`http://127.0.0.1:${port}/three-stub.html`, { kind: 'live' });
  try {
    await new Promise((r) => setTimeout(r, 1000));
    const snap = await handle.page.evaluate(CANVAS_SNAPSHOT_SCRIPT);
    assert.ok(snap.three?.present, 'THREE detected');
    const s = summarizeThree(snap.three);
    assert.equal(s.revision, '168');
    assert.ok(/BoxGeometry/.test(s.summary), `geometries counted: ${s.summary}`);
    assert.ok(/PerspectiveCamera/.test(s.summary), `camera counted: ${s.summary}`);
    assert.equal(summarizeThree(null), null);
    assert.equal(summarizeThree({ present: false }), null);
  } finally {
    await handle.close();
    await new Promise((r) => server.close(r));
  }
}, { timeout: 120000 });
