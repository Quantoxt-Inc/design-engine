// Phase 8 validator: `node cli.mjs validate out/<site>`.
// Code measures, the model judges — and the validator checks the judge.
// Every hex, px/em/ms, easing and font in DESIGN.md must come from the
// measured JSON (tokens/motion/graphics). Component `{token}` references
// must resolve. Reports each invented value with its line; exit non-zero
// on any. Pure + tested (test/validate.test.mjs); the studio calls the
// same validateSite() the CLI does.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { rgbToOklab, deltaE, DE_VALIDATE } from './tokens/oklch.mjs';

const GENERIC_FAMILIES = new Set([
  'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded',
  '-apple-system', 'blinkmacsystemfont', 'segoe ui', 'roboto', 'helvetica',
  'arial', 'sans', 'apple color emoji', 'segoe ui emoji', 'segoe ui symbol',
  'noto color emoji',
]);

function hexToRgb(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
  if (h.length === 6 || h.length === 8) {
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  return null;
}

function parseCssRgb(s) {
  const m = s.match(/^rgba?\(\s*([^)]+)\)$/i);
  if (!m) return null;
  const parts = m[1].split(',').map((x) => x.trim());
  if (parts.length < 3) return null;
  const nums = parts.slice(0, 3).map((p) => {
    if (p.endsWith('%')) return Math.round((parseFloat(p) / 100) * 255);
    return Math.round(parseFloat(p));
  });
  if (nums.some((n) => !isFinite(n))) return null;
  const a = parts[3] == null ? 1 : parseFloat(parts[3]);
  if (a !== 1) return null; // translucent mixes are not cluster colours
  return nums;
}

export function normHex(h) {
  let s = h.toLowerCase();
  let b = s.slice(1);
  if (b.length === 3) b = [...b].map((c) => c + c).join('');
  if (b.length === 4) b = [...b.slice(0, 3)].map((c) => c + c).join(''); // #rgba -> opaque rgb
  if (b.length === 8) b = b.slice(0, 6); // drop alpha
  return b.length === 6 && /^[0-9a-f]{6}$/.test(b) ? `#${b}` : null;
}

const HEX_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-fA-F])/g;
const RGB_RE = /rgba?\([^)]*\)/gi;
const SIZE_RE = /(-?\d+(?:\.\d+)?)\s?(px|em|rem|ms|s)\b/g;
// Function-syntax easings. Bare CSS keywords handled separately so house
// vocabulary names ("ease-out-expo") are not misread as easings.
const EASE_FN_RE = /(cubic-bezier\([^)]*\)|linear\([^)]*\)|steps\([^)]*\))/gi;
const EASE_KW_RE = /(^|[\s:(,])(ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)(?![-\w])/g;
const REF_RE = /\{([a-z][a-z0-9]*)\.([A-Za-z0-9_-]+)\}/g;

export function normEase(s) {
  return s.toLowerCase().replace(/\s+/g, ' ').trim();
}

function parseCubicParams(s) {
  const m = s.match(/^cubic-bezier\(([^)]*)\)$/i);
  if (!m) return null;
  const ps = m[1].split(',').map((x) => parseFloat(x.trim()));
  return ps.length === 4 && ps.every(isFinite) ? ps : null;
}

// ---- measured sets -------------------------------------------------

function walkStrings(o, fn) {
  if (typeof o === 'string') fn(o);
  else if (Array.isArray(o)) o.forEach((v) => walkStrings(v, fn));
  else if (o && typeof o === 'object') Object.values(o).forEach((v) => walkStrings(v, fn));
}

function sizesInString(s, px, em, ms) {
  for (const m of s.matchAll(SIZE_RE)) {
    const v = parseFloat(m[1]), u = m[2].toLowerCase();
    if (u === 'px') px.add(v);
    else if (u === 'em' || u === 'rem') em.add(v);
    else if (u === 'ms') ms.add(v);
    else if (u === 's') ms.add(v * 1000);
  }
}

function msNear(a, b) {
  return Math.abs(a - b) <= 17; // error budget: ±1 frame
}

export function collectMeasured(tokens, motion, graphics) {
  const hexes = new Map(); // normHex -> oklab
  const addHex = (h) => {
    const n = normHex(h);
    if (!n || hexes.has(n)) return;
    const rgb = hexToRgb(n);
    if (rgb) hexes.set(n, rgbToOklab(rgb));
  };
  walkStrings(tokens, (s) => {
    for (const m of s.matchAll(HEX_RE)) addHex(m[0]);
    for (const m of s.matchAll(RGB_RE)) {
      const rgb = parseCssRgb(m[0]);
      if (rgb) {
        const n = '#' + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
        if (!hexes.has(n)) hexes.set(n, rgbToOklab(rgb));
      }
    }
  });

  const px = new Set(), em = new Set(), ms = new Set();
  const pxNum = (v) => { if (typeof v === 'number' && isFinite(v)) px.add(v); };
  const msNum = (v) => { if (typeof v === 'number' && isFinite(v)) ms.add(v); };
  walkStrings(tokens, (s) => sizesInString(s, px, em, ms));
  walkStrings(motion, (s) => sizesInString(s, px, em, ms));
  for (const t of tokens?.type || []) for (const s of t.size || []) pxNum(s);
  for (const f of tokens?.fluid || []) {
    for (const a of f.at || []) pxNum(a.size);
  }
  for (const k of ['padding', 'margin', 'gap']) for (const it of tokens?.space?.[k] || []) pxNum(it.v);
  for (const s of tokens?.space?.steps || []) pxNum(s);
  if (typeof tokens?.space?.base === 'number') pxNum(tokens.space.base);
  for (const g of Object.values(tokens?.space?.gutters || {})) pxNum(g);
  for (const c of tokens?.space?.containers || []) pxNum(c.px);
  for (const r of tokens?.radii || []) pxNum(r.v);
  for (const b of tokens?.breakpoints || []) pxNum(b.px);
  for (const sh of tokens?.shadows || []) {
    for (const l of sh.layers || []) {
      pxNum(l.x); pxNum(l.y); pxNum(l.blur); pxNum(l.spread);
    }
  }
  for (const c of [...(tokens?.components || []), ...(tokens?.components_minor || [])]) {
    for (const v of c.variants || []) {
      if (typeof v.font?.[1] === 'number') pxNum(v.font[1]);
      walkStrings({ bg: v.bg, text: v.text, border: v.border, padding: v.padding, size: v.size }, (s) => sizesInString(s, px, em, ms));
    }
    walkStrings(c.tokens || {}, (s) => sizesInString(s, px, em, ms));
  }
  for (const a of motion?.animations || []) {
    if (typeof a.duration === 'number') ms.add(a.duration * 1000);
    if (typeof a.delay === 'number' && a.delay !== 0) ms.add(a.delay * 1000);
    if (typeof a.sampledMs === 'number') ms.add(a.sampledMs);
    if (typeof a.stagger?.each === 'number' && a.stagger.each !== 0) ms.add(a.stagger.each * 1000);
    if (typeof a.trigger?.at === 'number') ms.add(a.trigger.at * 1000);
    if (typeof a.trigger?.period === 'number') ms.add(a.trigger.period * 1000);
    for (const r of a.scrollRange || []) if (typeof r === 'number') px.add(r);
    for (const p of a.scrollMap || []) if (typeof p?.[0] === 'number') px.add(p[0]);
  }
  for (const s of motion?.scroll_linked || []) {
    for (const r of s.scrollRange || []) if (typeof r === 'number') px.add(r);
    for (const p of s.map || []) if (typeof p?.[0] === 'number') px.add(p[0]);
  }

  const easings = new Set(); // normalized full strings
  const cubics = []; // param arrays for ±0.02 matching
  const keywords = new Set();
  const addEase = (s) => {
    const n = normEase(s);
    if (!n) return;
    easings.add(n);
    const p = parseCubicParams(n);
    if (p) cubics.push(p);
    else if (/^(ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(n)) keywords.add(n);
  };
  walkStrings(tokens, (s) => { for (const m of s.matchAll(EASE_FN_RE)) addEase(m[0]); });
  walkStrings(motion, (s) => { for (const m of s.matchAll(EASE_FN_RE)) addEase(m[0]); });
  for (const a of motion?.animations || []) {
    if (typeof a.easing === 'string') addEase(a.easing);
    if (typeof a.easingRaw === 'string') addEase(a.easingRaw);
    for (const t of a.tracks || []) {
      const e = t.easing;
      if (e?.type === 'cubic-bezier' && Array.isArray(e.p)) addEase(`cubic-bezier(${e.p.join(', ')})`);
      else if (typeof e?.type === 'string') addEase(e.type);
      const d = t.declared;
      if (d?.type === 'cubic-bezier' && Array.isArray(d.p)) addEase(`cubic-bezier(${d.p.join(', ')})`);
      else if (typeof d?.type === 'string') addEase(d.type);
    }
  }

  // Unitless line-height ratios, one per measured type pair (lh / size[0]).
  const ratios = [];
  for (const t of tokens?.type || []) {
    const s0 = t?.size?.[0];
    if (typeof t?.lh === 'number' && isFinite(t.lh) && typeof s0 === 'number' && isFinite(s0) && s0 > 0) {
      ratios.push(t.lh / s0);
    }
  }
  // A family counts as loaded when the page's FontFaceSet actually carries
  // it: status loaded, or observed loaded weights, or a saved file. (Some
  // captures record status 'unloaded' while weights_loaded is non-empty —
  // the faces still supplied those weights to the page.)
  const fonts = new Map(); // lower name -> as-written
  for (const f of graphics?.fonts || []) {
    if (!f?.family) continue;
    const loaded = f.status === 'loaded' || (f.weights_loaded || []).length > 0 || !!f.file;
    if (loaded) fonts.set(String(f.family).toLowerCase(), String(f.family));
  }
  // F44: type groups record the face that actually rendered
  // (CSS.getPlatformFontsForNode). A rendered webfont face counts as a
  // usable family even when its label differs from the @font-face family
  // (e.g. declared "General Sans" renders "General Sans Variable",
  // declared "Suisse Intl" with no embedded file renders "Inter").
  // Fallback faces (webfont false: DejaVu Sans, Noto Sans Math) are local
  // glyph coverage, not design choices, and stay out.
  for (const t of tokens?.type || []) {
    const r = t?.rendered;
    if (r?.webfont && typeof r.family === 'string' && r.family) {
      const k = r.family.toLowerCase();
      if (!fonts.has(k)) fonts.set(k, r.family);
    }
  }
  return { hexes, px, em, ms, easings, cubics, keywords, fonts, ratios };
}

// ---- DESIGN.md scan ------------------------------------------------

function splitFrontMatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { yamlText: null, yamlStart: 1, body: text, bodyStart: 1 };
  const yamlLines = m[1].split('\n').length;
  return { yamlText: m[1], yamlStart: 2, body: text.slice(m[0].length), bodyStart: m[0].split('\n').length };
}

// Best-effort: locate a typography role's fontFamily line in the raw YAML.
function fontLineNo(yamlText, roleKey) {
  const lines = yamlText.split('\n');
  let inRole = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(line) && line.slice(2).replace(/:\s*$/, '') === roleKey) inRole = true;
    else if (/^  [A-Za-z0-9_-]+:\s*$/.test(line)) inRole = false;
    else if (/^[^ ]/.test(line)) inRole = false;
    if (inRole && /fontFamily:/.test(line)) return i + 2; // +2: 1-based + front-matter offset
  }
  return 2;
}

export function validateSite(dir) {
  const problems = []; // {line, value, reason}
  const mdPath = path.join(dir, 'DESIGN.md');
  let text;
  try { text = fs.readFileSync(mdPath, 'utf8'); }
  catch { return { ok: false, problems: [{ line: 0, value: 'DESIGN.md', reason: 'missing DESIGN.md' }] }; }
  const { yamlText, yamlStart, body, bodyStart } = splitFrontMatter(text);
  if (yamlText == null) {
    return { ok: false, problems: [{ line: 1, value: 'front matter', reason: 'missing YAML front matter (--- block)' }] };
  }
  let doc;
  try {
    doc = YAML.parse(yamlText);
  } catch (e) {
    const m = String(e?.message || e).match(/line (\d+)/i);
    return { ok: false, problems: [{ line: m ? yamlStart + Number(m[1]) - 1 : 1, value: 'YAML', reason: `front matter does not parse: ${String(e?.message || e).split('\n')[0]}` }] };
  }
  if (!doc || typeof doc !== 'object') {
    return { ok: false, problems: [{ line: 1, value: 'YAML', reason: 'front matter is not a mapping' }] };
  }
  const needSections = ['version', 'name', 'description', 'colors', 'typography', 'rounded', 'spacing', 'components'];
  for (const s of needSections) {
    if (doc[s] == null) problems.push({ line: yamlStart, value: s, reason: `missing required section '${s}'` });
  }

  let tokens = null, motion = null, graphics = null;
  try { tokens = JSON.parse(fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8')); }
  catch { problems.push({ line: 0, value: 'tokens.json', reason: 'unreadable tokens.json' }); }
  try { motion = JSON.parse(fs.readFileSync(path.join(dir, 'motion.json'), 'utf8')); }
  catch { problems.push({ line: 0, value: 'motion.json', reason: 'unreadable motion.json' }); }
  try { graphics = JSON.parse(fs.readFileSync(path.join(dir, 'graphics.json'), 'utf8')); }
  catch { problems.push({ line: 0, value: 'graphics.json', reason: 'unreadable graphics.json' }); }
  if (!tokens || !motion || !graphics) return { ok: false, problems };

  const M = collectMeasured(tokens, motion, graphics);
  const seen = new Set(); // dedupe identical line+value
  const flag = (line, value, reason) => {
    const k = `${line}::${value}`;
    if (seen.has(k)) return;
    seen.add(k);
    problems.push({ line, value, reason });
  };

  // Colours: every literal in YAML + prose must match a measured colour.
  const checkColor = (raw, line) => {
    const n = normHex(raw);
    if (!n) return;
    const rgb = hexToRgb(n);
    if (!rgb) return;
    const lab = rgbToOklab(rgb);
    let best = Infinity;
    for (const ref of M.hexes.values()) best = Math.min(best, deltaE(lab, ref));
    if (!(best <= DE_VALIDATE)) flag(line, n, `colour ${n} not measured (nearest ΔE ${(best * 100).toFixed(2)} > 1)`);
  };
  const scanColors = (chunk, startLine) => {
    const lines = chunk.split('\n');
    lines.forEach((ln, i) => {
      const line = startLine + i;
      for (const m of ln.matchAll(HEX_RE)) {
        // Skip URL fragments (#/site/…) and markdown anchors — not colours.
        if (/#[0-9a-fA-F]{3,8}\//.test(ln.slice(Math.max(0, m.index - 1), m.index + 10))) continue;
        checkColor(m[0], line);
      }
      for (const m of ln.matchAll(RGB_RE)) {
        const rgb = parseCssRgb(m[0]);
        if (!rgb) continue;
        const n = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
        checkColor(n, line);
      }
    });
  };
  scanColors(yamlText, yamlStart);
  scanColors(body, bodyStart);

  // Sizes: px/em exact (±0.01), ms/s within a frame.
  const checkSize = (v, unit, line) => {
    if (unit === 'px') {
      for (const m of M.px) if (Math.abs(m - v) <= 0.01) return;
      flag(line, `${v}${unit}`, `size ${v}${unit} not measured`);
    } else if (unit === 'em' || unit === 'rem') {
      for (const m of M.em) if (Math.abs(m - v) <= 0.001) return;
      flag(line, `${v}${unit}`, `size ${v}${unit} not measured`);
    } else if (unit === 'ms' || unit === 's') {
      const asMs = unit === 's' ? v * 1000 : v;
      for (const m of M.ms) if (msNear(m, asMs)) return;
      flag(line, `${v}${unit}`, `duration ${v}${unit} not measured (±1 frame)`);
    }
  };
  const scanSizes = (chunk, startLine) => {
    const lines = chunk.split('\n');
    lines.forEach((ln, i) => {
      for (const m of ln.matchAll(SIZE_RE)) checkSize(parseFloat(m[1]), m[2].toLowerCase(), startLine + i);
    });
  };
  scanSizes(yamlText, yamlStart);
  scanSizes(body, bodyStart);

  // Easings: full-string match or cubic-bezier within ±0.02/control point.
  const checkEaseFn = (raw, line) => {
    const n = normEase(raw);
    if (M.easings.has(n)) return;
    const p = parseCubicParams(n);
    if (p) {
      for (const c of M.cubics) {
        if (c.every((v, i) => Math.abs(v - p[i]) <= 0.02)) return;
      }
    }
    flag(line, raw, `easing ${raw} not measured`);
  };
  const scanEasing = (chunk, startLine) => {
    const lines = chunk.split('\n');
    lines.forEach((ln, i) => {
      const line = startLine + i;
      for (const m of ln.matchAll(EASE_FN_RE)) checkEaseFn(m[0], line);
      for (const m of ln.matchAll(EASE_KW_RE)) {
        const kw = m[2].toLowerCase();
        if (!M.keywords.has(kw) && ![...M.easings].some((e) => e === kw)) {
          flag(line, kw, `easing ${kw} not measured`);
        }
      }
    });
  };
  scanEasing(yamlText, yamlStart);
  scanEasing(body, bodyStart);

  // Fonts: YAML fontFamily first-names must be loaded families.
  const typo = doc.typography || {};
  for (const [role, val] of Object.entries(typo)) {
    const ff = val?.fontFamily;
    if (typeof ff !== 'string') continue;
    const first = ff.split(',')[0].trim().replace(/^["']|["']$/g, '').trim();
    if (!first || GENERIC_FAMILIES.has(first.toLowerCase())) continue;
    if (!M.fonts.has(first.toLowerCase())) {
      flag(fontLineNo(yamlText, role), first, `font '${first}' was not loaded by the page`);
    }
  }

  // Line heights: YAML typography lineHeight must be a unitless ratio equal
  // to a measured lh/size[0] pair (±0.01). The getdesign format writes ratios
  // (e.g. 1.1), never px.
  for (const [role, val] of Object.entries(typo)) {
    const lh = val?.lineHeight;
    if (lh == null) continue;
    if (typeof lh === 'number' && isFinite(lh)) {
      if (!M.ratios.some((r) => Math.abs(r - lh) <= 0.01)) {
        flag(fontLineNo(yamlText, role), String(lh), `lineHeight ${lh} is not a measured lh/size ratio (±0.01)`);
      }
      continue;
    }
    if (typeof lh === 'string') {
      const s = lh.trim();
      if (/px|em|rem|ms|s\b/i.test(s)) {
        flag(fontLineNo(yamlText, role), s, `lineHeight ${s} must be a unitless ratio, not a length`);
        continue;
      }
      const n = parseFloat(s);
      if (isFinite(n) && !M.ratios.some((r) => Math.abs(r - n) <= 0.01)) {
        flag(fontLineNo(yamlText, role), s, `lineHeight ${s} is not a measured lh/size ratio (±0.01)`);
      }
    }
  }

  // Refs: {section.key} must resolve against the YAML itself.
  const sections = new Set(['colors', 'typography', 'rounded', 'spacing', 'components', 'component', 'motion']);
  const scanRefs = (chunk, startLine) => {
    const lines = chunk.split('\n');
    lines.forEach((ln, i) => {
      for (const m of ln.matchAll(REF_RE)) {
        const [sec, key] = [m[1], m[2]];
        const table = sec === 'component' ? doc.components : doc[sec];
        if (!sections.has(sec)) { flag(startLine + i, m[0], `unknown token section '${sec}'`); continue; }
        if (!table || typeof table !== 'object' || !(key in table)) {
          flag(startLine + i, m[0], `token reference ${m[0]} does not resolve`);
        }
      }
    });
  };
  scanRefs(yamlText, yamlStart);
  scanRefs(body, bodyStart);

  problems.sort((a, b) => a.line - b.line || (a.value < b.value ? -1 : 1));

  // Sample: validated automatically with the same measured sets when the
  // site ships one. Pure layout glue is exempt inside validateSample().
  for (const p of validateSample(dir, M).problems) problems.push(p);

  problems.sort((a, b) => a.line - b.line || (a.value < b.value ? -1 : 1));
  return { ok: problems.length === 0, problems, site: tokens.site };
}

// ---- sample.html scan (phase 8 fix F42) -----------------------------------
// Samples rebuild the look from DESIGN.md literals only. Same rules as
// DESIGN.md, minus pure layout glue: `display`, `flex*` and `grid-template*`
// declarations are dropped before scanning, and `%`, `auto` and `0` values
// are exempt (they carry no design decision). Everything else — every hex,
// px/em/ms, easing, font and unitless line-height ratio — must be measured.
const SAMPLE_GLUE_PROPS = new Set([
  'display', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'flex-flow',
  'flex-direction', 'flex-wrap', 'grid-template', 'grid-template-columns',
  'grid-template-rows', 'grid-template-areas',
]);

function stripSampleLine(ln) {
  let s = ln;
  // HTML entities (`&#183;`, `&amp;`) are copy, never colours.
  s = s.replace(/&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, ' ');
  // Drop whole glue declarations: `prop: ...;` on this line.
  s = s.replace(/([a-z-]+)\s*:[^;}]*;?/gi, (m, p) =>
    SAMPLE_GLUE_PROPS.has(String(p).toLowerCase()) ? '' : m);
  // Exempt value shapes: percentages, auto, and zero (any unit or bare).
  // Zero is stripped only as a whole declaration value (`margin:0`) or a
  // bare function argument (`translateY(0)`), never inside another literal
  // such as cubic-bezier(0.42, 0, 0.58, 1).
  s = s.replace(/-?\d+(?:\.\d+)?%/g, '');
  s = s.replace(/(^|[\s:(,])auto(?![-\w])/gi, '$1');
  s = s.replace(/:\s*0(?:px|em|rem|ms|s)(?=\s*[;}])/gi, ':0');
  s = s.replace(/\(0(?:px|em|rem|ms|s)\)/g, '()');
  return s;
}

export function validateSample(dir, M) {
  const problems = []; // {file, line, value, reason}
  const p = path.join(dir, 'sample.html');
  let text;
  try { text = fs.readFileSync(p, 'utf8'); }
  catch { return { ok: true, problems, missing: true }; }
  const lines = text.split('\n');
  const seen = new Set();
  const flag = (line, value, reason) => {
    const k = `${line}::${value}`;
    if (seen.has(k)) return;
    seen.add(k);
    problems.push({ file: 'sample.html', line, value, reason });
  };
  lines.forEach((raw, i) => {
    const line = i + 1;
    const ln = stripSampleLine(raw);
    for (const m of ln.matchAll(HEX_RE)) {
      if (/#[0-9a-fA-F]{3,8}\//.test(ln.slice(Math.max(0, m.index - 1), m.index + 10))) continue;
      const n = normHex(m[0]);
      if (!n) continue;
      const rgb = hexToRgb(n);
      if (!rgb) continue;
      const lab = rgbToOklab(rgb);
      let best = Infinity;
      for (const ref of M.hexes.values()) best = Math.min(best, deltaE(lab, ref));
      if (!(best <= DE_VALIDATE)) flag(line, n, `colour ${n} not measured (nearest ΔE ${(best * 100).toFixed(2)} > 1)`);
    }
    for (const m of ln.matchAll(RGB_RE)) {
      const rgb = parseCssRgb(m[0]);
      if (!rgb) continue;
      const n = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
      const lab = rgbToOklab(rgb);
      let best = Infinity;
      for (const ref of M.hexes.values()) best = Math.min(best, deltaE(lab, ref));
      if (!(best <= DE_VALIDATE)) flag(line, n, `colour ${n} not measured (nearest ΔE ${(best * 100).toFixed(2)} > 1)`);
    }
    for (const m of ln.matchAll(SIZE_RE)) {
      const v = parseFloat(m[1]), u = m[2].toLowerCase();
      if (u === 'px') {
        let ok = false;
        for (const ref of M.px) if (Math.abs(ref - v) <= 0.01) { ok = true; break; }
        if (!ok) flag(line, `${m[1]}${m[2]}`, `size ${m[1]}${m[2]} not measured`);
      } else if (u === 'em' || u === 'rem') {
        let ok = false;
        for (const ref of M.em) if (Math.abs(ref - v) <= 0.001) { ok = true; break; }
        if (!ok) flag(line, `${m[1]}${m[2]}`, `size ${m[1]}${m[2]} not measured`);
      } else if (u === 'ms' || u === 's') {
        const asMs = u === 's' ? v * 1000 : v;
        let ok = false;
        for (const ref of M.ms) if (msNear(ref, asMs)) { ok = true; break; }
        if (!ok) flag(line, `${m[1]}${m[2]}`, `duration ${m[1]}${m[2]} not measured (±1 frame)`);
      }
    }
    for (const m of ln.matchAll(EASE_FN_RE)) {
      const n = normEase(m[0]);
      if (M.easings.has(n)) continue;
      const ps = parseCubicParams(n);
      if (ps && M.cubics.some((c) => c.every((x, k) => Math.abs(x - ps[k]) <= 0.02))) continue;
      flag(line, m[0], `easing ${m[0]} not measured`);
    }
    for (const m of ln.matchAll(EASE_KW_RE)) {
      const kw = m[2].toLowerCase();
      if (!M.keywords.has(kw) && ![...M.easings].some((e) => e === kw)) {
        flag(line, kw, `easing ${kw} not measured`);
      }
    }
    // font-family first-names (skip url() and generic stacks).
    const noUrls = ln.replace(/url\([^)]*\)/gi, '');
    for (const m of noUrls.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
      const first = m[1].split(',')[0].trim().replace(/^["']|["']$/g, '').trim();
      if (!first || first.toLowerCase() === 'inherit' || GENERIC_FAMILIES.has(first.toLowerCase())) continue;
      if (!M.fonts.has(first.toLowerCase())) {
        flag(line, first, `font '${first}' was not loaded by the page`);
      }
    }
    // Unitless line-height ratios, same rule as DESIGN.md.
    for (const m of ln.matchAll(/line-height\s*:\s*([\d.]+)(?![\d.%a-z])/gi)) {
      const r = parseFloat(m[1]);
      if (!M.ratios.some((x) => Math.abs(x - r) <= 0.01)) {
        flag(line, m[1], `lineHeight ${m[1]} is not a measured lh/size ratio (±0.01)`);
      }
    }
  });
  problems.sort((a, b) => a.line - b.line || (a.value < b.value ? -1 : 1));
  return { ok: problems.length === 0, problems };
}

export function formatProblems(problems) {
  return problems.map((p) => `${p.file ? p.file + ' ' : ''}line ${p.line}: ${p.value} — ${p.reason}`);
}
