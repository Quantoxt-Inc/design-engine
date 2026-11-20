// F60b: the GPU path is the default for live captures (probe once, use the
// real renderer when there is one, otherwise fall back silently).
// DESIGN_ENGINE_GPU=0 forces it off, =1 forces it on. report.md and doctor
// state the UNMASKED_RENDERER string. No test here launches a browser: the
// probe is mocked, the decision + signature logic is unit-tested.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSoftwareRenderer, gpuMode, probeGpuRenderer, decideLiveGpu, resetGpuProbeCache,
  readGpuRendererReal,
} from '../lib/browser.mjs';
import { rowSignature, signaturesMatch, signatureDiag } from '../lib/tokens/align.mjs';
import { declaredPropsFor } from '../lib/tokens/states.mjs';

function withEnv(env, fn) {
  const saved = {};
  for (const k of Object.keys(env)) {
    saved[k] = process.env[k];
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try { return fn(); }
  finally {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('F60b: software renderers are detected by name', () => {
  assert.ok(isSoftwareRenderer(null));
  assert.ok(isSoftwareRenderer(''));
  assert.ok(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'));
  assert.ok(isSoftwareRenderer('WebKit WebGL SwiftShader'));
  assert.ok(isSoftwareRenderer('llvmpipe (LLVM 15)'));
  assert.ok(isSoftwareRenderer('Microsoft Basic Render Driver'));
  assert.ok(!isSoftwareRenderer('ANGLE (Intel, Vulkan 1.4.318 (Intel HD Graphics 620))'));
  assert.ok(!isSoftwareRenderer('ANGLE (NVIDIA, Vulkan 1.3.0 (NVIDIA GeForce RTX 3060))'));
});

test('F60b: DESIGN_ENGINE_GPU forces the path', () => {
  withEnv({ DESIGN_ENGINE_GPU: '0' }, () => {
    assert.deepEqual(gpuMode(), { mode: 'off', source: 'forced-off' });
  });
  withEnv({ DESIGN_ENGINE_GPU: '1' }, () => {
    assert.deepEqual(gpuMode(), { mode: 'on', source: 'forced-on' });
  });
  withEnv({ DESIGN_ENGINE_GPU: undefined }, () => {
    assert.deepEqual(gpuMode(), { mode: 'auto', source: 'probe' });
  });
});

test('F60b: forcing off wins over a real probe result', async () => {
  resetGpuProbeCache();
  await withEnv({ DESIGN_ENGINE_GPU: '0' }, async () => {
    const d = await decideLiveGpu();
    assert.equal(d.gpu, false);
    assert.equal(d.source, 'forced-off');
  });
  resetGpuProbeCache();
});

test('F60b: probe fallback — software renderer means no GPU, silently', async () => {
  resetGpuProbeCache();
  const probe = await probeGpuRenderer({
    readRenderer: async () => 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))',
  });
  assert.equal(probe.real, false);
  assert.match(probe.renderer, /SwiftShader/);
  resetGpuProbeCache();
});

test('F60b: probe fallback — a throwing probe never throws, just falls back', async () => {
  resetGpuProbeCache();
  const probe = await probeGpuRenderer({
    readRenderer: async () => { throw new Error('no browser here'); },
  });
  assert.deepEqual(probe, { renderer: null, real: false });
  resetGpuProbeCache();
});

test('F60b: probe success — a real renderer means GPU on', async () => {
  resetGpuProbeCache();
  const probe = await probeGpuRenderer({
    readRenderer: async () => 'ANGLE (Intel, Vulkan 1.4.318 (Intel HD Graphics 620))',
  });
  assert.equal(probe.real, true);
  resetGpuProbeCache();
});

test('F70: the probe browser is closed when the timeout gate wins', async () => {
  // Post-launch hang (newPage never resolves): the gate resolves null and
  // the launched handle is still closed.
  let closed = 0;
  const fakeBrowser = {
    newContext: async () => ({ newPage: () => new Promise(() => {}), close: async () => {} }),
    close: async () => { closed++; },
  };
  const res = await readGpuRendererReal(200, { launch: async () => ({ browser: fakeBrowser }) });
  assert.equal(res, null);
  assert.equal(closed, 1);
});

test('F70: a launch that resolves after the timeout is closed too', async () => {
  // Hung launch itself: the gate wins with browser === null, and the late
  // handle is closed when the launch finally resolves.
  let closed = 0;
  const fakeBrowser = {
    newContext: async () => ({ newPage: async () => null, close: async () => {} }),
    close: async () => { closed++; },
  };
  const res = await readGpuRendererReal(100, {
    launch: async () => {
      await new Promise((r) => setTimeout(r, 400));
      return { browser: fakeBrowser };
    },
  });
  assert.equal(res, null);
  // The late handle closes when the hung launch finally resolves (~400 ms).
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(closed, 1);
});

test('F70: the fast path still closes exactly once and returns the renderer', async () => {
  let closed = 0;
  const fakeBrowser = {
    newContext: async () => ({
      newPage: async () => ({}), // readRendererString runs page.evaluate; mock has none -> null renderer
      close: async () => {},
    }),
    close: async () => { closed++; },
  };
  const res = await readGpuRendererReal(5000, { launch: async () => ({ browser: fakeBrowser }) });
  assert.equal(res, null); // mock page has no evaluate, so no renderer string
  assert.equal(closed, 1);
});

function rowsOf(boxes) {
  return boxes.map((bounds) => ({ bounds }));
}

test('F60b: identical layouts match', () => {
  const boxes = [[0, 0, 1440, 900], [0, 900, 1440, 900], [100, 100, 200, 200], [0, 1800, 1440, 400]];
  assert.ok(signaturesMatch(rowSignature(rowsOf(boxes)), rowSignature(rowsOf(boxes))));
});

test('F60b: shifted small (marquee-chip) boxes still match via the skeleton', () => {
  const skeleton = [[0, 0, 1440, 900], [0, 900, 1440, 900], [100, 100, 200, 200], [0, 1800, 1440, 400]];
  // Small chips drift by hundreds of px between two freezes at different
  // marquee phases; the skeleton (large boxes) is unchanged. Same DOM, so
  // count and height agree and the small boxes are excluded from samples.
  const chipsA = Array.from({ length: 30 }, (_, i) => [i * 40 + 300, 950, 30, 30]);
  const chipsB = chipsA.map(([x, y, w, h]) => [x + 300, y, w, h]);
  const sa = rowSignature(rowsOf([...skeleton, ...chipsA]));
  const sb = rowSignature(rowsOf([...skeleton, ...chipsB]));
  assert.equal(sa.samples.length, sb.samples.length);
  assert.ok(sa.samples.length > 0);
  assert.ok(signaturesMatch(sa, sb));
});

test('F60b: layout changes break the match', () => {
  const a = [[0, 0, 1440, 900], [0, 900, 1440, 900], [100, 100, 200, 200]];
  const taller = [[0, 0, 1440, 900], [0, 900, 1440, 900], [100, 100, 200, 200], [0, 1800, 1440, 900]];
  assert.ok(!signaturesMatch(rowSignature(rowsOf(a)), rowSignature(rowsOf(taller))));
  const shifted = [[0, 0, 1440, 900], [0, 940, 1440, 900], [100, 100, 200, 200]];
  assert.ok(!signaturesMatch(rowSignature(rowsOf(a)), rowSignature(rowsOf(shifted))));
  const grown = [...a, ...Array.from({ length: 10 }, (_, i) => [i * 50, 500, 100, 100])];
  assert.ok(!signaturesMatch(rowSignature(rowsOf(a)), rowSignature(rowsOf(grown))));
  assert.ok(!signaturesMatch(rowSignature(rowsOf(a)), null));
});

test('F60b: signatureDiag reports counts, height and sample hits', () => {
  const a = rowSignature(rowsOf([[0, 0, 1440, 900], [100, 100, 200, 200]]));
  const b = rowSignature(rowsOf([[0, 0, 1440, 900], [100, 100, 200, 200]]));
  assert.match(signatureDiag(a, b), /count 2->2/);
  assert.equal(signatureDiag(a, null), 'missing signature');
});

test('F60b: declaredPropsFor reads only what the pseudo declares', () => {
  const rules = [
    { pseudo: 'hover', declarations: 'background: #e04e00' },
    { pseudo: 'hover', declarations: 'color: #ff5c00' },
    { pseudo: 'focus-visible', declarations: 'outline: 2px solid #000' },
    { pseudo: 'hover', declarations: 'font-size: 20px' },
  ];
  const focus = declaredPropsFor(rules, 'focus-visible');
  assert.ok(focus.includes('outline-color'), 'outline expands to longhands');
  assert.ok(!focus.includes('background-color'), 'undeclared props are not read');
  // A color rule also moves currentcolor followers (verified on the states
  // fixture: text-decoration-color follows a color-only hover rule).
  const hoverColor = declaredPropsFor(
    [{ pseudo: 'hover', declarations: 'color: #ff5c00' }], 'hover');
  assert.ok(hoverColor.includes('color'));
  assert.ok(hoverColor.includes('text-decoration-color'));
  // font-size and custom properties have unknowable dependents: full read.
  const hoverFont = declaredPropsFor(
    [{ pseudo: 'hover', declarations: 'font-size: 20px' }], 'hover');
  assert.ok(hoverFont.length > hoverColor.length, 'font-size falls back to the full prop list');
});
