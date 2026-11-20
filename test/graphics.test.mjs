// Phase 3: graphics + assets on fixtures, plus unit tests for the pure
// pieces (sanitize, sprite resolution, gradients, icon matching) and the
// F30 runCapture-tempdir test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { extractTokens } from '../lib/tokens/index.mjs';
import { snapshotAndStitch } from '../lib/tokens/align.mjs';
import { GRAPHICS_SCRIPT } from '../lib/graphics/collect.mjs';
import { extractGraphics } from '../lib/graphics/index.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { sanitizeSvg, resolveUses, extractSvgs } from '../lib/graphics/svg.mjs';
import { extractFonts } from '../lib/graphics/fonts.mjs';
import { canonicalSvg } from '../lib/graphics/normalize.mjs';
import { matchIcon, aggregateSetGuess } from '../lib/graphics/icons.mjs';
import { parseGradient, splitLayers, linkStops, reconstruct } from '../lib/graphics/gradients.mjs';
import { runCapture } from '../lib/capture.mjs';
import { serve } from './helpers/server.mjs';
import { assertSubset } from './helpers/assert.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');
const expected = (name) => JSON.parse(fs.readFileSync(path.join(FIX, `${name}.expected.json`), 'utf8'));

const LUCIDE_ARROW = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';

async function graphicsFixture() {
  const { server, port } = await serve(0);
  const pageUrl = `http://127.0.0.1:${port}/graphics.html`;
  const handle = await openPage(pageUrl, { kind: 'live', collectAssets: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    await new Promise((r) => setTimeout(r, 1500));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'de-gfx-'));
    const { rows, png: stitch } = await snapshotAndStitch(handle, path.join(tmp, 'p.png'));
    const dom = await handle.page.evaluate(GRAPHICS_SCRIPT);
    const sheets = await collectStyleSheets(handle);
    return { handle, close: () => new Promise((r) => server.close(r)), rows, dom, sheets, pageUrl, stitch };
  } catch (e) {
    await handle.close();
    await new Promise((r) => server.close(r));
    throw e;
  }
}

test('graphics.html matches hand-written graphics.expected.json (subset)', async () => {
  const { handle, close, rows, dom, sheets, pageUrl, stitch } = await graphicsFixture();
  try {
    const tokens = extractTokens({
      site: 'graphics', capturedAt: 'x', widths: [1440],
      rows1440: rows, rows768: [], rows375: [], rowsDark: null,
      styleSheets: sheets, inlineVarUse: {}, computedVars: {}, darkVars: null,
    });
    const { graphics, files } = extractGraphics({
      site: 'graphics', dom, bodies: handle.state.assetBodies || [],
      colors: tokens.colors, styleSheets: sheets, stitch, pageUrl,
    });
    assertSubset(graphics, expected('graphics'));
    // Explicit facts the subset doesn't pin down.
    const byId = Object.fromEntries(graphics.svg.map((s) => [s.id, s]));
    assert.equal(byId.s2.set_name, 'arrow-right');
    assert.deepEqual([byId.s2.size], [[24, 24]]);
    // Dominant colours are the two solid halves, in either order.
    const i1 = graphics.images.find((i) => i.id === 'i1');
    assert.deepEqual(new Set(i1.colors.map((c) => c.hex)), new Set(['#b4231d', '#1a7a2e']));
    assert.ok(Math.abs(i1.colors[0].share - 0.5) < 0.02);
    const i2 = graphics.images.find((i) => i.id === 'i2');
    assert.equal(i2.colors[0].hex, '#616161');
    // Files referenced exist in the file list with content.
    for (const g of graphics.svg) {
      const f = files.find((x) => x.rel === g.file);
      assert.ok(f && f.content.length > 0, `empty file ${g.file}`);
    }
    for (const gr of graphics.gradients) {
      assert.ok(gr.crop, 'gradient has an original crop');
      const f = files.find((x) => x.rel === gr.crop);
      assert.ok(f && Buffer.isBuffer(f.content) && f.content.length > 0, `empty ${gr.crop}`);
      assert.ok(/^radial-gradient\(/.test(gr.css), `reconstructed css renders: ${gr.css}`);
    }
    for (const f of files.filter((x) => x.rel.endsWith('.png') || x.rel.endsWith('.woff2'))) {
      assert.ok(Buffer.isBuffer(f.content) && f.content.length > 0, `empty ${f.rel}`);
    }
    // No commercial/open labels anywhere: licence judgement is the agent's.
    for (const f of graphics.fonts) assert.equal(f.license, null);
    // Sources are absolute http(s) URLs on the fixture host.
    const font = graphics.fonts[0];
    assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/fonts\/de-test\.woff2$/.test(font.src), font.src);
    assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/img-hero\.png$/.test(i1.src), i1.src);
  } finally {
    await handle.close();
    await close();
  }
}, { timeout: 180000 });

test('sanitizeSvg strips script, handlers, foreignObject, js: urls', () => {
  const dirty = '<svg><script>alert(1)</script><g onclick="x()" ONLOAD=\'y\'>'
    + '<foreignObject><body>hi</body></foreignObject>'
    + '<a href="javascript:alert(2)"><path d="M0 0h10v10H0z"/></a></svg>';
  const clean = sanitizeSvg(dirty);
  assert.ok(!/script/i.test(clean));
  assert.ok(!/on(click|load)/i.test(clean));
  assert.ok(!/foreignObject/i.test(clean));
  assert.ok(!/javascript:/i.test(clean));
  assert.ok(/<path/.test(clean), 'geometry survives');
  assert.ok(clean.includes('xmlns="http://www.w3.org/2000/svg"'), 'standalone files carry the namespace');
  const already = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>');
  assert.equal((already.match(/xmlns/g) || []).length, 1, 'xmlns not doubled');
});

test('F31: allowlist sanitizer kills the 5 overseer probes', () => {
  const probes = [
    '<svg><script/>alert(1)</svg>', // self-closing script + loose text
    '<svg><script>alert(1)</svg>', // unclosed script
    '<svg><a href=" \t&#106;avascript:alert(1)"><path d="M0 0h1v1H0z"/></a></svg>', // spaced/entity href
    '<svg><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="x" values="0;1"/></svg>', // SMIL setters
    '<svg><scr<script></script>ipt>alert(1)</svg>', // nested tag trick
  ];
  for (const [i, p] of probes.entries()) {
    const clean = sanitizeSvg(p);
    assert.ok(!/script/i.test(clean.replace(/xmlns[^"]*"[^"]*"/g, '')), `probe ${i + 1} keeps script: ${clean}`);
    assert.ok(!/javascript:/i.test(clean), `probe ${i + 1} keeps js url: ${clean}`);
    assert.ok(!/<set[\s/>]/i.test(clean) && !/<animate/i.test(clean), `probe ${i + 1} keeps SMIL: ${clean}`);
    assert.ok(!/alert\(1\)/.test(clean), `probe ${i + 1} keeps payload text: ${clean}`);
  }
  // Geometry and paint survive; output is a fixpoint.
  const good = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 12h14" stroke-width="2"/><text x="1" y="2" font-size="9">Hi</text></svg>';
  const once = sanitizeSvg(good);
  assert.ok(/<path/.test(once) && /<text/.test(once) && /Hi/.test(once), `legit content survives: ${once}`);
  // F50: case-sensitive names keep their spelling, or browsers ignore them
  // (saved s1/s5 rendered as clipped quarter shapes on `viewbox`).
  assert.ok(/viewBox="0 0 24 24"/.test(once), `viewBox case kept: ${once}`);
  const filt = sanitizeSvg('<svg viewBox="0 0 10 10"><filter id="b"><feGaussianBlur stdDeviation="2"/></filter><rect filter="url(#b)" width="9" height="9"/></svg>');
  assert.ok(/<feGaussianBlur/.test(filt) && /stdDeviation="2"/.test(filt), `filter primitives keep case: ${filt}`);
  assert.equal(sanitizeSvg(once), once, 'sanitize output is stable');
  // External refs die, local + image data refs live.
  const refs = sanitizeSvg('<svg><use href="https://evil/x.svg#y"/><use href="#ok"/><image href="http://evil/x.png"/><image href="data:image/png;base64,iVBORw0KGgo="/></svg>');
  assert.ok(!/evil/.test(refs), `external refs survive: ${refs}`);
  assert.ok(/href="#ok"/.test(refs) && /data:image\/png;base64/.test(refs), `local refs survive: ${refs}`);
});

test('resolveUses inlines sprite symbols before deduping', () => {
  const symbols = { ic: '<path d="M5 12h14"/>' };
  const a = resolveUses('<svg><use href="#ic"/></svg>', symbols);
  assert.ok(a.includes('M5 12h14'), 'symbol inlined');
  const { key } = canonicalSvg(a);
  assert.ok(key.includes('M5 12h14'));
  const missing = resolveUses('<svg><use href="#nope"/></svg>', symbols);
  assert.ok(missing.includes('<use'), 'unknown refs left alone');
});

test('matchIcon: exact lucide hit scores 1, unknown paths say unknown', () => {
  const { key, features } = canonicalSvg(LUCIDE_ARROW);
  const hit = matchIcon(key, features);
  assert.equal(hit.set_guess, 'lucide');
  assert.equal(hit.name, 'arrow-right');
  assert.equal(hit.score, 1);
  const miss = matchIcon('path(d=M0 0L169 42L7 88Z)', [0, 9, 'square', 'miter', 48]);
  assert.equal(miss.set_guess, 'unknown');
  assert.ok(miss.runnerup, 'runner-up still reported');
  assert.ok(miss.score < 0.6, `below threshold, got ${miss.score}`);
  // F50: a set needs ≥ 3 matched icons. Two confident hits name nothing.
  const agg2 = aggregateSetGuess([hit, hit, miss]);
  assert.equal(agg2.set_guess, null);
  assert.ok(/not enough icons/.test(agg2.note || ''), `note explains, got ${agg2.note}`);
  const agg = aggregateSetGuess([hit, hit, hit, miss]);
  assert.equal(agg.set_guess, 'lucide');
  assert.equal(agg.matched, 3);
  assert.equal(agg.runnerup, null);
});

test('parseGradient handles layered radial stacks with transparent stops', () => {
  const css = 'radial-gradient(circle at 20% 30%, rgb(255, 92, 0) 0%, rgba(255, 92, 0, 0) 60%), radial-gradient(circle at 80% 20%, rgb(11, 11, 15) 0%, rgba(11, 11, 15, 0) 50%)';
  const layers = splitLayers(css);
  assert.equal(layers.length, 2);
  const g = parseGradient(layers[0]);
  assert.equal(g.type, 'radial');
  assert.equal(g.repeating, false);
  assert.deepEqual(g.stops.map((s) => s.positions), [['0%'], ['60%']]);
  const linked = linkStops(g.stops, [{ hex: '#ff5c00' }]);
  assert.equal(linked[0].cluster, '#ff5c00');
  assert.equal(linked[1].alpha, 0);
  const css2 = reconstruct(g, linked);
  assert.ok(/^radial-gradient\(circle at 20% 30%, #ff5c00 0%, #ff5c0000 60%\)$/.test(css2), css2);
  assert.equal(parseGradient('url("img-tile.png")'), null, 'url() layers are not gradients');
});

test('F44: font status is the best across the family, not the first face', () => {
  const styleSheets = [{
    url: 'a.css',
    text: '@font-face { font-family: "Fam"; font-weight: 300; src: url("f300.woff2"); }'
      + '@font-face { font-family: "Fam"; font-weight: 500; src: url("f500.woff2"); }',
  }];
  // First-listed face unused, second face loaded: old code read "unloaded".
  const loaded = [
    { family: 'Fam', weight: '300', style: 'normal', status: 'unloaded' },
    { family: 'Fam', weight: '500', style: 'normal', status: 'loaded' },
  ];
  const { fonts } = extractFonts({ styleSheets, loaded, bodies: [], pageUrl: 'http://x/' });
  assert.equal(fonts.length, 2);
  assert.ok(fonts.every((f) => f.status === 'loaded'), `both report loaded, got ${fonts.map((f) => f.status)}`);
  const none = extractFonts({ styleSheets, loaded: [], bodies: [], pageUrl: 'http://x/' });
  assert.ok(none.fonts.every((f) => f.status === 'not-loaded'));
});

test('logo walls: same-height small images sharing a band read as logos', async () => {
  const { PNG } = await import('pngjs');
  const dot = (r, g, b) => {
    const p = new PNG({ width: 1, height: 1 });
    p.data[0] = r; p.data[1] = g; p.data[2] = b; p.data[3] = 255;
    return 'data:image/png;base64,' + PNG.sync.write(p).toString('base64');
  };
  const stitch = new PNG({ width: 200, height: 100 });
  for (let i = 0; i < stitch.data.length; i += 4) { stitch.data[i] = 240; stitch.data[i + 1] = 240; stitch.data[i + 2] = 240; stitch.data[i + 3] = 255; }
  const { extractImages } = await import('../lib/graphics/images.mjs');
  const dom = {
    imgs: [
      { src: dot(10, 20, 30), currentSrc: '', candidates: [], bbox: [10, 10, 20, 20], alt: '', hidden: false, inHeader: false },
      { src: dot(40, 50, 60), currentSrc: '', candidates: [], bbox: [40, 12, 20, 20], alt: '', hidden: false, inHeader: false },
      { src: dot(70, 80, 90), currentSrc: '', candidates: [], bbox: [70, 8, 20, 20], alt: '', hidden: false, inHeader: false },
      { src: dot(100, 110, 120), currentSrc: '', candidates: [], bbox: [100, 11, 20, 20], alt: '', hidden: false, inHeader: false },
      { src: dot(130, 140, 150), currentSrc: '', candidates: [], bbox: [10, 70, 20, 20], alt: '', hidden: false, inHeader: false },
    ],
    cssImages: [], videos: [],
  };
  const { images } = extractImages({ dom, bodies: [], stitch, pageUrl: 'http://x/' });
  assert.equal(images.length, 5);
  for (const im of images.slice(0, 4)) assert.equal(im.role, 'logo', JSON.stringify(im.rendered));
  assert.equal(images[4].role, 'avatar');
  assert.deepEqual(images[0].at, [10, 10]);
});

test('F30: runCapture against a loopback URL writes to a temp dir, not out/', async () => {
  const { server, port } = await serve(0);
  try {
    const { dir, status, failures } = await runCapture(`http://127.0.0.1:${port}/tokens.html`, {});
    assert.ok(dir.startsWith(os.tmpdir()), `dir should be temp, got ${dir}`);
    assert.ok(!fs.existsSync(path.join(HERE, '..', 'out', '127.0.0.1')), 'out/127.0.0.1 must not exist');
    assert.equal(status, 'done', failures.join('; '));
    assert.ok(fs.existsSync(path.join(dir, 'graphics.json')), 'pipeline writes graphics.json');
    assert.ok(fs.existsSync(path.join(dir, 'tokens.json')), 'pipeline writes tokens.json');
    const gfx = JSON.parse(fs.readFileSync(path.join(dir, 'graphics.json'), 'utf8'));
    assert.ok(Array.isArray(gfx.svg) && Array.isArray(gfx.fonts), 'graphics.json shape');
  } finally {
    await new Promise((r) => server.close(r));
  }
}, { timeout: 300000 });
