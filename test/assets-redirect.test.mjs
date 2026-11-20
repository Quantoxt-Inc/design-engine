// F61: every image, SVG and font the page actually rendered must be saved
// from network bodies (Network.getResponseBody), keeping the source URL.
// Covers: a cross-origin image behind a redirect (google s2 → gstatic,
// bare host → www), a CSS background-image illustration, an <img> and an
// inline SVG inside a heading (dusk H1 cat), and a font from a second
// origin (fontshare-like CDN, absolute + stylesheet-relative urls).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage } from '../lib/browser.mjs';
import { GRAPHICS_SCRIPT } from '../lib/graphics/collect.mjs';
import { extractImages } from '../lib/graphics/images.mjs';
import { extractFonts } from '../lib/graphics/fonts.mjs';
import { extractSvgs } from '../lib/graphics/svg.mjs';
import { collectStyleSheets } from '../lib/tokens/sheets.mjs';
import { serve } from './helpers/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '..', 'fixtures');

test('F61: redirect, second-origin, background and heading assets are saved', async () => {
  const second = await serve(0);
  const first = await serve(0, { secondOriginPort: second.port });
  const pageUrl = `http://127.0.0.1:${first.port}/assets-redirect.html`;
  const handle = await openPage(pageUrl, { kind: 'live', collectAssets: true });
  try {
    await handle.page.setViewportSize({ width: 1440, height: 900 });
    // Wait until both second-origin families are actually usable.
    await handle.page.waitForFunction(() => {
      try {
        return document.fonts.status === 'loaded'
          && document.fonts.check('20px "DE Second"')
          && document.fonts.check('20px "DE Linked"');
      } catch { return false; }
    }, null, { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 1000)); // let alias bodies land
    const dom = await handle.page.evaluate(GRAPHICS_SCRIPT);
    const sheets = await collectStyleSheets(handle);
    const bodies = handle.state.assetBodies || [];

    const heroBytes = fs.readFileSync(path.join(FIX, 'img-hero.png'));
    const fontBytes = fs.readFileSync(path.join(FIX, 'fonts', 'de-test.woff2'));

    // 1. Cross-origin image behind a redirect: the DOM cites /redir-local,
    //    the bytes arrive under the second origin. The entry keeps the
    //    source URL and resolves to the redirected bytes.
    const redirBody = bodies.find((b) => b.url.endsWith('/redir-local'));
    assert.ok(redirBody, 'a body is indexed under the pre-redirect URL');
    assert.ok(redirBody.buffer.equals(heroBytes), 'alias body holds the redirected bytes');
    assert.ok(redirBody.aliasOf, 'alias entries are marked (lottie scan skips them)');

    const { images, files: imgFiles } = extractImages({ dom, bodies, stitch: null, pageUrl });
    const bySrc = (frag) => images.find((i) => i.src.includes(frag));
    const redir = bySrc('/redir-local');
    assert.ok(redir && redir.fetched, 'redirected image is fetched');
    assert.ok(redir.bytes === heroBytes.length, `byte count matches (${redir.bytes})`);
    const redirFile = imgFiles.find((f) => f.rel === redir.file);
    assert.ok(redirFile && redirFile.content.equals(heroBytes), 'saved file is the redirected bytes');

    // 2. CSS background-image illustration is saved, not just observed.
    const bg = images.find((i) => i.role === 'background');
    assert.ok(bg && bg.fetched, `background illustration fetched, got ${bg && bg.role}/${bg && bg.fetched}`);
    assert.ok(bg.file && imgFiles.some((f) => f.rel === bg.file), 'background file written');

    // 3. <img> inside the heading is saved.
    const h1 = bySrc('img-hero.png');
    assert.ok(h1 && h1.fetched, 'heading img fetched');

    // 4. Inline SVG inside the heading is saved standalone with real size.
    const { svgs, files: svgFiles } = extractSvgs(dom.svgs, dom.symbols);
    const circ = svgs.find((s) => s.size[0] === 34 && s.size[1] === 34);
    assert.ok(circ && circ.file, 'heading svg has a saved file');
    const circFile = svgFiles.find((f) => f.rel === circ.file);
    assert.ok(circFile && circFile.content.includes('xmlns="http://www.w3.org/2000/svg"'), 'saved svg is standalone');
    assert.ok(circFile.content.includes('<circle'), 'geometry survives');

    // 5. Fonts from a second origin: absolute url + stylesheet-relative url.
    const { fonts, files: fontFiles } = extractFonts({
      loaded: dom.fonts, bodies, styleSheets: sheets, pageUrl,
    });
    for (const fam of ['DE Second', 'DE Linked']) {
      const faces = fonts.filter((f) => f.family === fam);
      assert.ok(faces.length >= 1, `${fam} @font-face parsed`);
      assert.ok(faces.every((f) => f.status === 'loaded'), `${fam} reports loaded`);
      assert.ok(faces.every((f) => f.file), `${fam} saved to a file`);
      for (const fc of faces) {
        const saved = fontFiles.find((f) => f.rel === fc.file);
        assert.ok(saved && Buffer.from(saved.content).equals(fontBytes), `${fam} file matches the served woff2`);
      }
    }
    const linked = fonts.find((f) => f.family === 'DE Linked');
    assert.ok(linked.src.startsWith(`http://127.0.0.1:${second.port}/fonts/`),
      `stylesheet-relative url resolves against the stylesheet host, got ${linked.src}`);
  } finally {
    await handle.close();
    await new Promise((r) => first.server.close(r));
    await new Promise((r) => second.server.close(r));
  }
}, { timeout: 180000 });
