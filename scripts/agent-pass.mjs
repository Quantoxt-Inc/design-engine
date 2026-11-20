// Phase 8 agent pass, part 1 (mechanical): build the DESIGN.md YAML front
// matter for a site from tokens/motion/graphics/report ONLY. Every literal
// is asserted against collectMeasured() — the script throws instead of
// writing an invented value. Part 2 (prose roles + atmosphere) is the
// agent's own writing in skill/agent-pass.md; prose is validated after.
//
// Usage: node scripts/agent-pass.mjs out/dusk.bot
// (writes DESIGN.md with YAML + section stubs; the agent fills prose,
// then `node cli.mjs validate` must be clean.)
import fs from 'node:fs';
import path from 'node:path';
import { collectMeasured, normHex, normEase, validateSample } from '../lib/validate.mjs';

const dir = process.argv[2];
if (!dir) { console.error('usage: node scripts/agent-pass.mjs out/<site> [--sample]'); process.exit(1); }
const tokens = JSON.parse(fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8'));
const motion = JSON.parse(fs.readFileSync(path.join(dir, 'motion.json'), 'utf8'));
const graphics = JSON.parse(fs.readFileSync(path.join(dir, 'graphics.json'), 'utf8'));
const M = collectMeasured(tokens, motion, graphics);

// Sample mode: assert every literal in out/<site>/sample.html is measured
// (same sets as validate; layout glue exempt). The agent writes the sample
// per skill/agent-pass.md §5, then runs this until clean.
if (process.argv.includes('--sample')) {
  const { ok, problems, missing } = validateSample(dir, M);
  if (missing) { console.error(`no sample.html in ${dir} — write it per skill/agent-pass.md §5 first`); process.exit(1); }
  for (const p of problems) console.log(`sample.html line ${p.line}: ${p.value} — ${p.reason}`);
  console.log(ok ? 'sample: clean' : `sample: ${problems.length} problem(s)`);
  process.exit(ok ? 0 : 1);
}

function needColor(hex) {
  const n = normHex(hex);
  if (!n || !M.hexes.has(n)) throw new Error(`colour not measured: ${hex}`);
  return n;
}
function needPx(v) {
  if (![...M.px].some((m) => Math.abs(m - v) <= 0.01)) throw new Error(`px not measured: ${v}`);
  return v;
}
function needMs(v) {
  if (![...M.ms].some((m) => Math.abs(m - v) <= 17)) throw new Error(`ms not measured: ${v}`);
  return v;
}
function needEase(s) {
  const n = normEase(s);
  if (M.easings.has(n)) return s;
  const m = s.match(/^cubic-bezier\(([^)]*)\)$/i);
  if (m) {
    const p = m[1].split(',').map(Number);
    if (p.length === 4 && p.every(isFinite) && M.cubics.some((c) => c.every((v, i) => Math.abs(v - p[i]) <= 0.02))) return s;
  }
  if (/^(ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(n) && M.keywords.has(n)) return s;
  throw new Error(`easing not measured: ${s}`);
}

// Exact type group by (declared first family, 1440 size, weight); max chars
// wins. lineHeight is the getdesign unitless ratio: measured line-height px
// / measured 1440 font-size px, rounded to 2 decimals.
// F44: the group also records the RENDERED face
// (CSS.getPlatformFontsForNode). The YAML names the rendered face when it is
// a webfont (declared "Suisse Intl" renders "Inter", declared
// "General Sans" renders "General Sans Variable"); fallback glyph coverage
// (DejaVu Sans, Noto Sans Math) never becomes a token. Candidates that
// render a fallback lose to webfont-rendered ones at the same triple.
function needType(family, size, weight) {
  const cands = (tokens.type || []).filter((t) =>
    t.family[0] === family && Math.abs(t.size[0] - size) <= 0.01 && t.weight === weight);
  if (!cands.length) throw new Error(`type group not measured: ${family} ${size} w${weight}`);
  const web = cands.filter((g) => g.rendered?.webfont);
  const pool = web.length ? web : cands;
  pool.sort((a, b) => b.chars - a.chars);
  const g = pool[0];
  if (g.lh == null) throw new Error(`type group has no line-height: ${family} ${size} w${weight}`);
  const ratio = Math.round((g.lh / g.size[0]) * 100) / 100;
  const face = (g.rendered?.webfont && g.rendered.family) ? g.rendered.family : g.family[0];
  return { family: face, size: g.size[0], weight: g.weight, lh: ratio, ls: String(g.ls) };
}

// Per-site role config: the agent's naming judgement; every value asserted.
const SITES = {
  'dusk.bot': {
    name: 'dusk-bot-design-analysis',
    description: 'A playful bot-builder product page: white canvas, ink type, pixel-font headlines and sky-blue illustrated bands, with a marquee tape stitching the sections together.',
    colors: {
      primary: '#131316', ink: '#131316', body: '#44444d', muted: '#55555f',
      canvas: '#ffffff', wash: '#f5f5f3', sky: '#29a9f2', 'sky-bright': '#00cfff',
      'sky-pale': '#a6e1fc', deep: '#0a3c78', cream: '#f6ead0', lilac: '#cdbcff',
      coal: '#1c1c1c', hairline: '#e9e9e6', 'on-dark': '#ffffff',
    },
    type: {
      'display-xl': ['General Sans', 106, 450], 'display-lg': ['General Sans', 104, 500],
      'display-md': ['General Sans', 56, 500], title: ['General Sans', 19, 450],
      body: ['General Sans', 16, 450], caption: ['Geist Variable', 13, 425],
      mono: ['Geist Mono', 12.5, 500], pixel: ['Pixelify Sans', 15, 600],
    },
    rounded: { xs: 2, sm: 6, md: 8, lg: 12, full: 999 },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 48 },
    components: {
      'button-primary': { backgroundColor: '{colors.primary}', textColor: '{colors.on-dark}', typography: '{typography.body}', rounded: '{rounded.sm}', padding: '8px 16px' },
      'button-secondary': { backgroundColor: '{colors.wash}', textColor: '{colors.ink}', typography: '{typography.body}', rounded: '{rounded.sm}', padding: '8px 16px' },
      card: { backgroundColor: '{colors.canvas}', textColor: '{colors.coal}', typography: '{typography.body}', rounded: '{rounded.md}', padding: '24px' },
      'wash-band': { backgroundColor: '{colors.wash}', textColor: '{colors.ink}', typography: '{typography.display-md}', padding: '48px' },
      'sky-band': { backgroundColor: '{colors.sky}', textColor: '{colors.on-dark}', typography: '{typography.display-md}', rounded: '{rounded.md}', padding: '48px' },
      'top-nav': { backgroundColor: '{colors.canvas}', textColor: '{colors.ink}', typography: '{typography.body}', padding: '8px 16px' },
      footer: { backgroundColor: '{colors.deep}', textColor: '{colors.on-dark}', typography: '{typography.body}', padding: '48px' },
    },
    motion: {
      entrance: 'cubic-bezier(0.23, 1, 0.32, 1)', 'entrance-duration': '800ms',
      hover: 'ease', 'hover-duration': '160ms',
      marquee: 'linear', 'marquee-period': '28.8s', stagger: '70ms',
    },
  },
  'treg.to': {
    name: 'treg-to-design-analysis',
    description: 'A quiet developer-tool catalogue on pale grey: dense tool cards, mono labels, one dark key panel and a black footer, with particle canvases behind the hero.',
    colors: {
      primary: '#1a1a1a', ink: '#1a1a1a', body: '#1a1a1a', muted: '#7c7c7c',
      canvas: '#f8f8f8', surface: '#ffffff', panel: '#fbfaf7', key: '#000000',
      teal: '#2ca5b5', green: '#31c069', coral: '#fc6a44', pink: '#e73c75',
      blue: '#2b8bfd', 'on-dark': '#ffffff',
    },
    type: {
      display: ['Geist Pixel', 54.72, 400], title: ['Geist Pixel', 46, 400],
      body: ['DM Mono', 12, 400], caption: ['DM Mono', 10.5, 400],
      button: ['DM Mono', 12, 500], label: ['DM Mono', 10.5, 600],
      // F44: the page's sans stack declares Suisse Intl (no embedded file)
      // and renders Inter — the body face lives in the YAML as rendered.
      'body-sans': ['Suisse Intl', 16, 400],
      'heading-sans': ['Suisse Intl', 17, 650],
    },
    rounded: { xs: 3, sm: 6, md: 8, lg: 16, pill: 999 },
    spacing: { xs: 2, sm: 8, md: 16, lg: 24, xl: 40, xxl: 80 },
    components: {
      'top-nav': { backgroundColor: '{colors.canvas}', textColor: '{colors.ink}', typography: '{typography.caption}', padding: '10px 16px' },
      'tool-card': { backgroundColor: '{colors.surface}', textColor: '{colors.ink}', typography: '{typography.body}', rounded: '{rounded.md}', padding: '10px 16px' },
      'key-panel': { backgroundColor: '{colors.primary}', textColor: '{colors.on-dark}', typography: '{typography.button}', rounded: '{rounded.md}', padding: '10px 16px' },
      button: { backgroundColor: '{colors.surface}', textColor: '{colors.ink}', typography: '{typography.button}', rounded: '{rounded.md}', padding: '10px 16px' },
      footer: { backgroundColor: '{colors.key}', textColor: '{colors.on-dark}', typography: '{typography.caption}', padding: '40px' },
    },
    motion: {
      entrance: 'cubic-bezier(0.22, 1, 0.36, 1)', 'entrance-duration': '200ms',
      hover: 'ease', 'hover-duration': '120ms',
      emphasis: 'cubic-bezier(0.2, 0.72, 0.25, 1)', 'emphasis-duration': '240ms',
      gateway: 'linear', 'gateway-period': '3.5s', catalog: 'linear', 'catalog-period': '36s',
    },
  },
  'omniroute.online': {
    name: 'omniroute-online-design-analysis',
    description: 'A cream editorial page for a routing product: giant Switzer numerals, dark cards on beige, ember accents and a scroll-progress bar, with looping penguin illustrations.',
    colors: {
      primary: '#20211c', ink: '#20211c', body: '#20211c', muted: '#626459',
      canvas: '#f3f1e9', neutral: '#eae8df', cloud: '#e3e1d7', cream: '#faf9f4',
      accent: '#e5ac82', deep: '#201a14', dark: '#11120f', ember: '#ff4500',
      'on-dark': '#f2f0e8', paper: '#ffffff',
    },
    type: {
      'display-xl': ['Switzer', 208, 500], display: ['Switzer', 136, 500],
      'display-sm': ['Switzer', 96, 500], title: ['Switzer', 16, 400],
      body: ['Switzer', 14.4, 400], caption: ['Switzer', 12.16, 400],
      mono: ['monospace', 9, 400],
    },
    rounded: { xs: 1, sm: 4, md: 8, lg: 12, pill: 9999 },
    spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 64, xxl: 100 },
    components: {
      'top-nav': { backgroundColor: '{colors.canvas}', textColor: '{colors.ink}', typography: '{typography.body}', padding: '8px 16px' },
      'stat-display': { backgroundColor: '{colors.canvas}', textColor: '{colors.ink}', typography: '{typography.display}', padding: '64px' },
      card: { backgroundColor: '{colors.cream}', textColor: '{colors.body}', typography: '{typography.body}', rounded: '{rounded.md}', padding: '16px 24px' },
      'card-dark': { backgroundColor: '{colors.dark}', textColor: '{colors.on-dark}', typography: '{typography.body}', rounded: '{rounded.md}', padding: '16px 24px' },
      'button-accent': { backgroundColor: '{colors.accent}', textColor: '{colors.ink}', typography: '{typography.body}', rounded: '{rounded.sm}', padding: '8px 16px' },
      chip: { backgroundColor: '{colors.cloud}', textColor: '{colors.ink}', typography: '{typography.caption}', rounded: '{rounded.pill}', padding: '4px 8px' },
      footer: { backgroundColor: '{colors.canvas}', textColor: '{colors.muted}', typography: '{typography.body}', padding: '64px' },
    },
    motion: {
      entrance: 'cubic-bezier(0.2, 0, 0, 1)', 'entrance-duration': '180ms',
      hover: 'ease', 'hover-duration': '160ms',
      emphasis: 'cubic-bezier(0.22, 1, 0.36, 1)', 'emphasis-duration': '240ms',
      penguin: 'linear', 'penguin-period': '1.8s',
    },
  },
};

const site = tokens.site;
const cfg = SITES[site];
if (!cfg) throw new Error(`no agent config for ${site}`);

// Assert + resolve every literal before writing anything.
for (const [k, v] of Object.entries(cfg.colors)) cfg.colors[k] = needColor(v);
const typeOut = {};
for (const [role, [fam, size, wt]] of Object.entries(cfg.type)) {
  const g = needType(fam, size, wt);
  typeOut[role] = { fontFamily: `"${g.family}, ${fam === 'monospace' ? 'monospace' : 'sans-serif'}"`, fontSize: `${g.size}px`, fontWeight: g.weight, lineHeight: g.lh, letterSpacing: g.ls === 'normal' ? 0 : g.ls };
}
const px = (v) => `${needPx(v)}px`;
const ms = (v) => (typeof v === 'string' ? v : `${v}ms`);
for (const [k, v] of Object.entries(cfg.rounded)) cfg.rounded[k] = px(v);
for (const [k, v] of Object.entries(cfg.spacing)) cfg.spacing[k] = px(v);
for (const [name, vals] of Object.entries(cfg.components)) {
  for (const [k, v] of Object.entries(vals)) {
    if (typeof v !== 'string' || v.startsWith('{')) continue;
    const m = v.match(/^(-?\d+(?:\.\d+)?)(px|ms|s)$/);
    if (m) {
      if (m[2] === 'px') needPx(parseFloat(m[1]));
      else needMs(m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]));
      continue;
    }
    // Compound like "8px 16px": every unit must be measured.
    for (const mm of v.matchAll(/(-?\d+(?:\.\d+)?)(px|ms|s)/g)) {
      if (mm[2] === 'px') needPx(parseFloat(mm[1]));
      else needMs(mm[2] === 's' ? parseFloat(mm[1]) * 1000 : parseFloat(mm[1]));
    }
  }
}
for (const [k, v] of Object.entries(cfg.motion)) {
  if (/cubic|linear\(|steps\(/.test(v)) needEase(v);
  else if (/^(ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(v)) needEase(v);
  else if (/^(-?\d+(?:\.\d+)?)(ms|s)$/.test(v)) {
    const m = v.match(/^(-?\d+(?:\.\d+)?)(ms|s)$/);
    needMs(m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]));
  }
}

const q = (s) => `"${s}"`;
let y = '---\nversion: alpha\n';
y += `name: ${cfg.name}\n`;
y += `description: "${cfg.description}"\n\ncolors:\n`;
for (const [k, v] of Object.entries(cfg.colors)) y += `  ${k}: ${q(v)}\n`;
y += '\ntypography:\n';
for (const [role, t] of Object.entries(typeOut)) {
  y += `  ${role}:\n    fontFamily: ${t.fontFamily}\n    fontSize: ${t.fontSize}\n    fontWeight: ${t.fontWeight}\n    lineHeight: ${t.lineHeight}\n    letterSpacing: ${t.letterSpacing}\n`;
}
y += '\nrounded:\n';
for (const [k, v] of Object.entries(cfg.rounded)) y += `  ${k}: ${v}\n`;
y += '\nspacing:\n';
for (const [k, v] of Object.entries(cfg.spacing)) y += `  ${k}: ${v}\n`;
y += '\ncomponents:\n';
for (const [name, vals] of Object.entries(cfg.components)) {
  y += `  ${name}:\n`;
  for (const [k, v] of Object.entries(vals)) y += `    ${k}: ${v.startsWith('{') || /":/.test(v) ? v : v}\n`;
}
y += '\nmotion:\n';
for (const [k, v] of Object.entries(cfg.motion)) y += `  ${k}: ${v}\n`;
y += '---\n';

const STUBS = ['Overview', 'Colors', 'Typography', 'Layout', 'Elevation & Depth',
  'Shapes', 'Components', 'Motion', 'Graphics', "Do's and Don'ts",
  'Responsive Behavior', 'Known Gaps'];
y += STUBS.map((s) => `\n## ${s}\n\nTODO prose.\n`).join('');

fs.writeFileSync(path.join(dir, 'DESIGN.md'), y);
console.log(`wrote ${path.join(dir, 'DESIGN.md')} (YAML asserted, prose TODO)`);
