// Theme-toggle dark mode (F24): many sites (Tailwind `dark:` class,
// next-themes) switch only by class/attribute, never by media query.
// Detect the toggle selectors in stylesheet text, apply them on <html>,
// snapshot, restore.
export function detectThemeToggles(texts) {
  const found = [];
  const seen = new Set();
  const push = (t) => {
    const k = `${t.kind}:${t.name}:${t.value || ''}`;
    if (seen.has(k)) return;
    seen.add(k);
    found.push(t);
  };
  for (const { text } of texts) {
    if (typeof text !== 'string') continue;
    // Strip comments so commented-out toggles don't match.
    const clean = text.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of clean.matchAll(/\.([a-zA-Z0-9_-]*dark[a-zA-Z0-9_-]*)\b/g)) {
      push({ kind: 'class', name: m[1] });
    }
    for (const m of clean.matchAll(/\[(data-theme|data-mode|data-color-scheme)\s*=\s*["']?([a-zA-Z0-9_-]+)["']?\]/g)) {
      push({ kind: 'attr', name: m[1], value: m[2] });
    }
  }
  return found;
}

export async function applyThemeToggles(page, toggles) {
  const applied = [];
  await page.evaluate((ts) => {
    const html = document.documentElement;
    for (const t of ts) {
      if (t.kind === 'class') html.classList.add(t.name);
      else html.setAttribute(t.name, t.value);
    }
  }, toggles).catch(() => {});
  for (const t of toggles) {
    applied.push(t.kind === 'class' ? `.${t.name}` : `[${t.name}=${t.value}]`);
  }
  return {
    applied,
    restore: () => page.evaluate((ts) => {
      const html = document.documentElement;
      for (const t of ts) {
        if (t.kind === 'class') html.classList.remove(t.name);
        else html.removeAttribute(t.name);
      }
    }, toggles).catch(() => {}),
  };
}

// Full dark-snapshot flow shared by the pipeline, the tests and gen-expected:
// force dark media, apply any theme-class toggles, snapshot, restore.
export async function captureDarkSnapshot(handle, sheets, { onToggle } = {}) {
  const { cdp, page } = handle;
  let restoreToggles = null;
  try {
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const toggles = detectThemeToggles(sheets);
    if (toggles.length) {
      const applied = await applyThemeToggles(page, toggles);
      restoreToggles = applied.restore;
      if (onToggle) onToggle(applied.applied);
    }
    await new Promise((r) => setTimeout(r, 800));
    const { captureSnapshotTable } = await import('./snapshot-table.mjs');
    const rows = await captureSnapshotTable(cdp);
    const { VAR_USE_SCRIPT } = await import('./vars.mjs');
    const computed = (await page.evaluate(VAR_USE_SCRIPT).catch(() => ({ computed: {} }))).computed || {};
    return { rows, computed, toggles: toggles.map((t) => (t.kind === 'class' ? `.${t.name}` : `[${t.name}=${t.value}]`)) };
  } finally {
    try { if (restoreToggles) await restoreToggles(); } catch {}
    try { await cdp.send('Emulation.setEmulatedMedia', {}); } catch {}
  }
}
