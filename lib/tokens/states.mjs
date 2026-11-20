// Interactive states (02-tokens.md): author-declared :hover / :focus /
// :active / :disabled styles, re-read as computed values, stored as diffs.
// Transitions on changed props are recorded here and handed to the motion
// stage later.
//
// Two paths, picked per page:
// - clone (fast everywhere): cloned author rules with the pseudo rewritten to
//   a marker class (same specificity), injected once; one page evaluate per
//   pseudo adds the class, waits out transitions, reads, removes.
// - force (CSP-strict sites like dusk.bot block injected stylesheets): CDP
//   CSS.forcePseudoState per node, one bulk read per pseudo, with a timebox:
//   on a canvas-saturated page each CDP call costs seconds (treg.to: ~4 s),
//   so when the budget runs out the stage stops and reports coverage instead
//   of hanging the run.
import { SNAPSHOT_STYLES } from '../snapshot.mjs';
import { paints } from './color.mjs';
import { withTimeout } from '../stages.mjs';
import { perfLog } from '../browser.mjs';

export const INTERACTIVE_SELECTOR = 'a,button,input,select,textarea,[role="button"],[tabindex]';
export const OUT_KEY = { hover: 'hover', 'focus-visible': 'focus', focus: 'focus', 'focus-within': 'focus', active: 'active', disabled: 'disabled' };

// Props compared for diffs. Layout/box props never change with state;
// transition/animation props are recorded separately (entry.transition).
const DIFF_PROPS = [...new Set(SNAPSHOT_STYLES.filter((p) =>
  !/^(width|height|max-width|display|position|gap|grid|flex|justify|align|overflow|z-index|visibility|transition|animation)/.test(p)))];

// F60b: read only the props a pseudo's own rules can change. A state diff on
// a target must come from a matching clone rule (same declarations — the
// only difference between the base and state reads), so props no matching
// rule declares cannot diff. Shorthands expand to their DIFF_PROPS longhands
// (getComputedStyle reports longhands; reading the shorthand yields '' and
// would record junk diffs). Falls back to DIFF_PROPS when nothing parses.
export function declaredPropsFor(rules, pseudo) {
  const declared = new Set();
  for (const r of rules) {
    if (r.pseudo !== pseudo) continue;
    for (const chunk of String(r.declarations || '').split(';')) {
      const prop = chunk.split(':')[0].trim().toLowerCase();
      if (prop) declared.add(prop);
    }
  }
  if (!declared.size) return DIFF_PROPS;
  // font-size (em dependents) and custom properties (var() dependents) have
  // unknowable computed effects — read everything for those pseudos.
  if ([...declared].some((d) => d === 'font-size' || d.startsWith('--'))) return DIFF_PROPS;
  // border/outline/text-decoration/column-rule colors and the caret follow
  // `color` when left as currentcolor/auto, so a color-only rule still
  // changes them.
  const followers = (p) => /^(border|outline|text-decoration|column-rule)-/.test(p) || p === 'caret-color';
  const colorDeclared = declared.has('color');
  const out = DIFF_PROPS.filter((p) =>
    declared.has(p) ||
    [...declared].some((d) => d !== p && (p === d || p.startsWith(d + '-'))) ||
    (colorDeclared && followers(p)));
  return out.length ? out : DIFF_PROPS;
}

function diffStyles(base, next, tag, { cap = 25 } = {}) {
  const out = {};
  const nextRow = { styles: next, tag };
  for (const k of Object.keys(next)) {
    if (!DIFF_PROPS.includes(k)) continue;
    // A colour that doesn't paint (border-style:none following currentcolor)
    // is cascade noise, not a state style.
    if (!paints(k, nextRow)) continue;
    if (base[k] !== next[k] && Object.keys(out).length < cap) out[k] = [base[k] ?? null, next[k]];
  }
  return out;
}

// Author rules that declare interactive states: [{kind, selector, base,
// pseudo, declarations, media}]. kind 'self' (`.btn:hover`) or 'ancestor'
// (Tailwind group-hover: `.x:is(:where(.group):hover *)`, triggered by an
// ancestor's hover). Rules inside @media keep their wrapper.
export function stateRulesFromStylesheets(texts) {
  const rules = [];
  const scan = (text, media) => {
    for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const prelude = m[1].trim();
      if (!prelude || prelude.startsWith('@')) continue;
      for (const part of prelude.split(',')) {
        const sel = part.trim();
        if (!sel) continue;
        // Ancestor-triggered first: .x:is(:where(.group):hover *)
        const g = sel.match(/^(.*):is\(:where\(([^)]+)\):(hover|focus-visible|focus|focus-within|active|disabled)(?![\w-]) \*\)$/);
        if (g) {
          rules.push({ kind: 'ancestor', selector: sel, base: g[1].trim(), ancestor: g[2].trim(), pseudo: g[3], declarations: m[2].trim(), media });
          continue;
        }
        const pm = sel.match(/:(hover|focus-visible|focus|focus-within|active|disabled)(?![\w-])/);
        if (!pm) continue;
        const base = sel.slice(0, pm.index).trim() || '*';
        rules.push({ kind: 'self', selector: sel, base, pseudo: pm[1], declarations: m[2].trim(), media });
      }
    }
  };
  for (const { text } of texts) {
    if (typeof text !== 'string') continue;
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
    // Pull @media blocks out first so inner rules keep their wrapper.
    let rest = '', i = 0;
    while (i < clean.length) {
      const at = clean.indexOf('@media', i);
      if (at < 0) { rest += clean.slice(i); break; }
      rest += clean.slice(i, at);
      const open = clean.indexOf('{', at);
      if (open < 0) break;
      let d = 1, j = open + 1;
      while (j < clean.length && d > 0) { if (clean[j] === '{') d++; if (clean[j] === '}') d--; j++; }
      scan(clean.slice(open + 1, j - 1), clean.slice(at, open).trim());
      i = j;
    }
    scan(rest, null);
  }
  return rules;
}

export const STATE_CLASS = {
  hover: 'de-hover', focus: 'de-focus', 'focus-visible': 'de-focus-visible',
  'focus-within': 'de-focuswithin', active: 'de-active', disabled: 'de-disabled',
};

function notSpans(sel) {
  const spans = [];
  let i = 0;
  while ((i = sel.indexOf(':not(', i)) >= 0) {
    let d = 1, j = i + 5;
    while (j < sel.length && d > 0) { if (sel[j] === '(') d++; if (sel[j] === ')') d--; j++; }
    spans.push([i, j]);
    i = j;
  }
  return spans;
}

// Rewrite :pseudo → .cls outside :not(…). Returns null when the rule can't
// be cloned faithfully (pseudo-elements). Same specificity: pseudo-class ==
// class, and the clone is injected after author styles so it wins ties.
export function stateClassSelector(selector, pseudo, cls, kind) {
  if (selector.includes('::')) return null;
  if (kind === 'ancestor') {
    // Rewrite the nested trigger: :is(:where(.group):hover *) →
    // :is(:where(.group).de-hover *). De-hover on .group ancestors replays
    // the group-hover exactly.
    const wi = selector.indexOf(':where(');
    if (wi < 0) return null;
    const inner = ':' + pseudo;
    const hi = selector.indexOf(inner, wi);
    if (hi < 0) return null;
    return selector.slice(0, hi) + '.' + cls + selector.slice(hi + inner.length);
  }
  if (selector.includes(':not(')) {
    const spans = notSpans(selector);
    if (spans.some(([a, b]) => selector.slice(a, b).includes(':' + pseudo))) return null;
  }
  const token = ':' + pseudo;
  let out = '', i = 0, replaced = false;
  while (i < selector.length) {
    const j = selector.indexOf(token, i);
    if (j < 0) { out += selector.slice(i); break; }
    const after = selector[j + token.length] || '';
    if (/[\w-]/.test(after)) { out += selector.slice(i, j + token.length); i = j + token.length; continue; }
    out += selector.slice(i, j) + '.' + cls;
    i = j + token.length;
    replaced = true;
  }
  return replaced ? out : null;
}

export function stateStylesheet(rules) {
  const lines = [];
  for (const r of rules) {
    const cls = STATE_CLASS[r.pseudo];
    const sel = stateClassSelector(r.selector, r.pseudo, cls, r.kind);
    if (!sel || !r.declarations) continue;
    const body = `${sel} { ${r.declarations} }`;
    lines.push(r.media ? `${r.media} { ${body} }` : body);
  }
  return lines.join('\n');
}

function maxWaitMs(base, idx) {
  let waitMs = 120;
  for (const { b } of idx) {
    const m = (b.transition || '').match(/([\d.]+)(m?s)/);
    if (m) {
      const v = parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1);
      if (Number.isFinite(v)) waitMs = Math.max(waitMs, Math.min(v + 120, 1620));
    }
  }
  return waitMs;
}

function applyDiffs(states, base, idx, read, key) {
  for (const { b, i } of idx) {
    const next = read[i];
    if (!next) continue;
    const d = diffStyles(b.base, next, b.tag);
    if (Object.keys(d).length) {
      const entry = states[b.selector] || (states[b.selector] = { tag: b.tag, selector: b.selector });
      if (b.text) entry.text = b.text;
      entry[key] = { ...(entry[key] || {}), ...d };
    }
  }
}

function attachTransitions(states, base) {
  for (const sel of Object.keys(states)) {
    const meta = base.find((b) => b.selector === sel);
    const tp = (meta?.transition || '').trim();
    if (tp && tp !== 'none 0s ease 0s' && !tp.startsWith('none')) {
      const parts = tp.split(/\s+/);
      if (parts[0] === 'all') {
        if (parts[1] && parts[1] !== '0s') states[sel].transition = tp;
      } else states[sel].transition = tp;
    }
  }
}

export async function extractStates(cdp, page, rows = [], styleSheets = []) {
  void rows;
  // Base info + base computed values in one evaluate (before anything is
  // forced; document order matches DOM.querySelectorAll order).
  const base = await withTimeout(page.evaluate(({ sel, props }) => {
    const selOf = (el) => {
      if (el.id) return '#' + el.id;
      const parts = [];
      let n = el;
      while (n && n !== document.body && parts.length < 4) {
        let s = n.tagName.toLowerCase();
        const cls = (typeof n.className === 'string' ? n.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
        if (cls) s += '.' + cls;
        const sib = n.parentNode ? Array.from(n.parentNode.children).filter((x) => x.tagName === n.tagName) : [];
        if (sib.length > 1) s += ':nth-of-type(' + (sib.indexOf(n) + 1) + ')';
        parts.unshift(s);
        n = n.parentNode;
      }
      return parts.join(' > ');
    };
    return Array.from(document.querySelectorAll(sel)).map((el) => {
      const cs = getComputedStyle(el);
      const vals = {};
      for (const p of props) vals[p] = cs.getPropertyValue(p);
      const t = [cs.transitionProperty, cs.transitionDuration, cs.transitionTimingFunction].join(' ').trim();
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || null,
        selector: selOf(el),
        text: (el.textContent || '').trim().slice(0, 80),
        box: [r.x, r.y, r.width, r.height],
        transition: t, base: vals,
      };
    });
  }, { sel: INTERACTIVE_SELECTOR, props: DIFF_PROPS }), 60000, 'states base').catch(() => []) || [];
  if (!base.length) return { states: {}, coverage: { candidates: 0, forced: 0, pseudos: [], stopped: false, method: 'none' } };
  const rules = stateRulesFromStylesheets(styleSheets);
  // Match candidates against rule bases (one evaluate, no CDP per node).
  const matched = await withTimeout(page.evaluate(({ sel, rules }) => {
    const doc = Array.from(document.querySelectorAll(sel));
    return doc.map((el) => {
      const set = new Set();
      for (let i = 0; i < rules.length; i++) {
        try { if (el.matches(rules[i].base)) set.add(i); } catch {}
      }
      return [...set];
    });
  }, { sel: INTERACTIVE_SELECTOR, rules: rules.map((r) => ({ base: r.base })) }), 60000, 'states match').catch(() => []) || [];
  // Clone path when the page accepts injected stylesheets (fast everywhere),
  // CDP forcing when CSP blocks injection (dusk.bot). Probe once: strict CSP
  // (default-src without 'unsafe-inline') makes injected <style> inert.
  const injectable = await withTimeout(page.evaluate(() => {
    try {
      const html = document.documentElement;
      const s = document.createElement('style');
      s.id = 'de-csp-probe';
      s.textContent = 'html.de-csp-probe{--de-csp-probe:1px}';
      (document.head || html).appendChild(s);
      html.classList.add('de-csp-probe');
      const ok = getComputedStyle(html).getPropertyValue('--de-csp-probe').trim() === '1px';
      html.classList.remove('de-csp-probe');
      s.remove();
      return ok;
    } catch { return false; }
  }), 30000, 'states csp probe').catch(() => false);
  const states = {};
  const coverage = { candidates: 0, forced: 0, pseudos: [], stopped: false, method: injectable ? 'clone' : 'force' };
  const deadline = Date.now() + 150000;
  if (injectable) {
    const css = stateStylesheet(rules);
    await withTimeout(page.evaluate((cssText) => {
      let s = document.getElementById('de-states');
      if (!s) { s = document.createElement('style'); s.id = 'de-states'; document.documentElement.appendChild(s); }
      s.textContent = cssText;
    }, css), 30000, 'states inject').catch(() => {});
  }
  try {
    const pseudos = [...new Set(rules.map((r) => r.pseudo))];
    for (const pseudo of pseudos) {
      const key = OUT_KEY[pseudo];
      if (!key) continue;
      const idx = base.map((b, i) => ({ b, i })).filter(({ i }) =>
        (matched[i] || []).some((ri) => rules[ri] && rules[ri].pseudo === pseudo));
      if (!idx.length) continue;
      if (Date.now() > deadline) { coverage.stopped = true; break; }
      coverage.candidates += idx.length;
      const waitMs = maxWaitMs(base, idx);
      const at = idx.map((x) => x.i);
      perfLog(`states :${pseudo}: ${idx.length} candidate(s), wait ${waitMs} ms, method ${injectable ? 'clone' : 'force'}`);
      const tPseudo = Date.now();
      // F60b: one saturated pseudo must not eat the stage. A fixed sleep on
      // a saturated main thread can overrun by a minute (measured: a
      // focus-visible pass on an animation-heavy page), so each pseudo gets
      // 40 s; on timeout the classes are removed and the stage keeps the
      // coverage it has, disclosed as stopped (the mechanism already
      // exists for the whole-stage deadline).
      const PSEUDO_BUDGET_MS = 40000;
      // F60b: read only the props this pseudo's rules declare (see
      // declaredPropsFor) — a state diff must come from a matching rule.
      const props = declaredPropsFor(rules, pseudo);
      if (props.length !== DIFF_PROPS.length) perfLog(`states :${pseudo}: reading ${props.length}/${DIFF_PROPS.length} props`);
      let read = null;
      if (injectable) {
        const cls = STATE_CLASS[pseudo];
        const ancSels = [...new Set(idx.flatMap(({ i }) =>
          (matched[i] || []).map((ri) => rules[ri]).filter((r) => r && r.kind === 'ancestor' && r.pseudo === pseudo).map((r) => r.ancestor)))];
        read = await withTimeout(page.evaluate(({ sel, cls: clsName, props: pr, at: atIdx, ancestors, wait }) => {
          const els = Array.from(document.querySelectorAll(sel));
          const ancEls = [];
          for (const a of ancestors) {
            try { ancEls.push(...document.querySelectorAll(a)); } catch {}
          }
          const targets = atIdx.map((i) => els[i]).filter(Boolean);
          const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
          return (async () => {
            const marks = { n: targets.length, anc: ancEls.length };
            for (const el of ancEls) el.classList.add(clsName);
            for (const el of targets) el.classList.add(clsName);
            marks.added = Date.now();
            await sleep(wait);
            marks.slept = Date.now();
            const out = {};
            targets.forEach((el, k) => {
              const cs = getComputedStyle(el);
              const vals = {};
              for (const p of pr) vals[p] = cs.getPropertyValue(p);
              out[atIdx[k]] = vals;
              el.classList.remove(clsName);
            });
            marks.read = Date.now();
            for (const el of ancEls) el.classList.remove(clsName);
            out.__marks = marks;
            return out;
          })();
        }, { sel: INTERACTIVE_SELECTOR, cls, props, at, ancestors: ancSels, wait: waitMs }), PSEUDO_BUDGET_MS, `states ${pseudo}`).catch(() => null);
        if (!read) {
          // Saturated page: the single evaluate overran the pseudo budget.
          // Remove any classes it managed to add, keep prior coverage.
          await page.evaluate((clsName) => {
            for (const el of document.querySelectorAll(`.${CSS.escape ? CSS.escape(clsName) : clsName}`)) {
              try { el.classList.remove(clsName); } catch {}
            }
          }, cls).catch(() => {});
          coverage.stopped = true;
          perfLog(`states :${pseudo} pseudo budget exceeded (${PSEUDO_BUDGET_MS} ms) — coverage kept, disclosed as stopped`);
        } else {
          if (read.__marks) {
            const mk = read.__marks;
            delete read.__marks;
            perfLog(`states :${pseudo} marks: add ${mk.added != null ? mk.added - tPseudo : '?'} ms, sleep ${mk.slept - mk.added} ms, read ${mk.read - mk.slept} ms, anc ${mk.anc}`);
          }
          coverage.forced += at.length;
        }
      } else {
        const { root } = await withTimeout(cdp.send('DOM.getDocument', { depth: 0 }), 30000, 'states root');
        const { nodeIds } = await withTimeout(cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: INTERACTIVE_SELECTOR }), 30000, 'states nodes');
        const ancSels = [...new Set(idx.flatMap(({ i }) =>
          (matched[i] || []).map((ri) => rules[ri]).filter((r) => r && r.kind === 'ancestor' && r.pseudo === pseudo).map((r) => r.ancestor)))];
        const ancIds = [];
        for (const a of ancSels) {
          const r = await withTimeout(cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: a }), 30000, 'states ancestors').catch(() => null);
          if (r?.nodeIds) ancIds.push(...r.nodeIds);
        }
        const ids = idx.map(({ i }) => nodeIds[i]).filter(Boolean);
        const dead = new Set();
        try {
          for (const id of [...ids, ...ancIds]) {
            if (Date.now() > deadline || Date.now() - tPseudo > PSEUDO_BUDGET_MS) throw new Error('states budget exhausted');
            try {
              await withTimeout(cdp.send('CSS.forcePseudoState', { nodeId: id, forcedPseudoClasses: [pseudo] }), 15000, `force ${pseudo}`);
            } catch (e) {
              // Dynamic DOM: the node is gone. Skip it, don't fail the state.
              if (/no node with given id|No node|Could not find/i.test(String(e && e.message))) { dead.add(id); continue; }
              throw e;
            }
          }
          await new Promise((r) => setTimeout(r, waitMs));
          read = await withTimeout(page.evaluate(({ sel, props: pr, at: atIdx }) => {
            const els = Array.from(document.querySelectorAll(sel));
            const out = {};
            for (const i of atIdx) {
              const el = els[i];
              if (!el) continue;
              const cs = getComputedStyle(el);
              const vals = {};
              for (const p of pr) vals[p] = cs.getPropertyValue(p);
              out[i] = vals;
            }
            return out;
          }, { sel: INTERACTIVE_SELECTOR, props, at }), 60000, `states read ${pseudo}`).catch(() => null);
          for (const id of [...ids, ...ancIds]) {
            try { await cdp.send('CSS.forcePseudoState', { nodeId: id, forcedPseudoClasses: [] }); } catch {}
          }
          if (read) coverage.forced += idx.filter(({ i }) => !dead.has(nodeIds[i])).length;
        } catch (e) {
          for (const id of [...ids, ...ancIds]) {
            try { await cdp.send('CSS.forcePseudoState', { nodeId: id, forcedPseudoClasses: [] }); } catch {}
          }
          if (/budget exhausted/.test(String(e.message))) { coverage.stopped = true; break; }
          throw new Error(`state ${pseudo} failed: ${e.message}`);
        }
      }
      if (!read) continue;
      perfLog(`states :${pseudo} read in ${Date.now() - tPseudo} ms`);
      coverage.pseudos.push(pseudo);
      applyDiffs(states, base, idx, read, key);
    }
    attachTransitions(states, base);
  } finally {
    if (injectable) {
      await page.evaluate(() => document.getElementById('de-states')?.remove()).catch(() => {});
    }
  }
  return { states, coverage };

  function applyDiffs(states, base, idx, read, key) {
    for (const { b, i } of idx) {
      const next = read[i];
      if (!next) continue;
      const d = diffStyles(b.base, next, b.tag);
      if (Object.keys(d).length) {
        const entry = states[b.selector] || (states[b.selector] = { tag: b.tag, selector: b.selector });
        if (b.text) entry.text = b.text;
        entry[key] = { ...(entry[key] || {}), ...d };
      }
    }
  }

  function attachTransitions(states, base) {
    for (const sel of Object.keys(states)) {
      const meta = base.find((b) => b.selector === sel);
      const tp = (meta?.transition || '').trim();
      if (tp && tp !== 'none 0s ease 0s' && !tp.startsWith('none')) {
        const parts = tp.split(/\s+/);
        if (parts[0] === 'all') {
          if (parts[1] && parts[1] !== '0s') states[sel].transition = tp;
        } else states[sel].transition = tp;
      }
    }
  }
}
