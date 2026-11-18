// Site's own tokens: custom properties on :root/html/body/theme classes.
// Declarations come from stylesheet text; computed values from the page;
// var() chains resolve to final values (02-tokens.md).
import { resolveVars } from './parse.mjs';

// Every `--name: value` declaration in author stylesheets.
export function declarationsFromStylesheets(texts) {
  const decls = [];
  const re = /(--[\w-]+)\s*:\s*([^;{}]+);/g;
  for (const { url, text } of texts) {
    if (typeof text !== 'string') continue;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      decls.push({ name: m[1], raw: m[2].trim(), url: url || null });
    }
  }
  return decls;
}

// Count var(--name) references in stylesheets + inline style attributes.
// pageCounts: {name: {props: [...], nodes: n}} from one page.evaluate.
export function mergeUseCounts(texts, pageCounts) {
  const counts = {};
  const bump = (name, prop) => {
    counts[name] = counts[name] || { refs: 0, props: {}, nodes: 0 };
    if (prop) counts[name].props[prop] = (counts[name].props[prop] || 0) + 1;
    else counts[name].refs++;
  };
  for (const { text } of texts) {
    if (typeof text !== 'string') continue;
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) bump(m[1], null);
  }
  for (const [name, pc] of Object.entries(pageCounts || {})) {
    counts[name] = counts[name] || { props: {}, nodes: 0 };
    counts[name].nodes += pc.nodes || 0;
    for (const [p, n] of Object.entries(pc.props || {})) counts[name].props[p] = (counts[name].props[p] || 0) + n;
  }
  return counts;
}

// One page.evaluate returns {name: {props, nodes}} for inline var() use and
// the computed values on :root/body/theme elements.
export const VAR_USE_SCRIPT = `(() => {
  const out = {};
  for (const el of document.querySelectorAll('[style]')) {
    const s = el.getAttribute('style') || '';
    for (const m of s.matchAll(/var\\(\\s*(--[-\\w]+)/g)) {
      const o = out[m[1]] = out[m[1]] || { props: {}, nodes: 0 };
      o.nodes++;
    }
  }
  const computed = {};
  const els = [document.documentElement, document.body,
    ...Array.from(document.querySelectorAll('.dark, [data-theme], [class*="theme"]'))].filter(Boolean);
  for (const el of els) {
    const cs = getComputedStyle(el);
    for (let i = 0; i < cs.length; i++) {
      const name = cs[i];
      if (name.startsWith('--') && computed[name] === undefined) computed[name] = cs.getPropertyValue(name).trim();
    }
  }
  return { inline: out, computed };
})()`;

export function extractVars({ texts, inlineUse, computed }) {
  const decls = declarationsFromStylesheets(texts);
  // Last declaration wins per name (cascade approximation, :root-level).
  const decl = {};
  for (const d of decls) decl[d.name] = d.raw;
  // Resolved values: declarations with chains resolved…
  const resolved = {};
  for (const [name, rawValue] of Object.entries(decl)) resolved[name] = resolveVars(rawValue, decl).value;
  // …but computed values from the browser win (they see the real cascade).
  const raw = { ...resolved };
  for (const [name, value] of Object.entries(computed || {})) {
    if (value) raw[name] = value;
  }
  const counts = mergeUseCounts(texts, inlineUse);
  const vars = {};
  for (const [name, value] of Object.entries(raw)) {
    // The var chain comes from the declarations, even when the value does not.
    const { var: via } = resolveVars(decl[name] ?? value, decl);
    const c = counts[name] || { refs: 0, props: {}, nodes: 0 };
    const entry = {
      value,
      used_by: (c.refs || 0) + (c.nodes || 0) + Object.values(c.props || {}).reduce((a, n) => a + n, 0),
      props: Object.keys(c.props || {}),
    };
    if (via && via !== name) entry.via = via;
    vars[name] = entry;
  }
  // Declared-but-unused vars are listed, not dropped (02-tokens.md).
  for (const name of Object.keys(counts)) {
    if (!vars[name]) vars[name] = { value: null, used_by: 0, props: Object.keys(counts[name].props || {}), unused: true };
  }
  return vars;
}
