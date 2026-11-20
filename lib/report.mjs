import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function siteDir(url, outRoot = 'out') {
  let host = 'site';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  return path.join(outRoot, host);
}

// F30: fixture/manual runs against loopback hosts must not pollute the
// repo's out/ (they showed up as out/127.0.0.1 in the studio's captures
// list). Callers that pass no outRoot get a temp dir for loopback URLs;
// explicit outRoot (tests, --out) is always honoured.
export function isLoopbackUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch { return false; }
}

export function resolveOutRoot(url, outRoot = null) {
  if (outRoot) return outRoot;
  if (isLoopbackUrl(url)) return fs.mkdtempSync(path.join(os.tmpdir(), 'design-engine-'));
  return 'out';
}

export function writeReport(dir, data) {
  const lines = [];
  lines.push(`# Capture report: ${data.url}`);
  lines.push('');
  lines.push(`- captured_at: ${data.captured_at}`);
  lines.push(`- browser: ${data.browser} (${data.browser_from})`);
  if (data.sandboxDisabled) lines.push('- sandbox: DISABLED (sandboxed launch failed; see notes)');
  if (data.gpu) lines.push(`- gpu: ${data.gpu}`);
  if (data.gpuRenderer) lines.push(`- renderer: ${data.gpuRenderer} (gpu path: ${data.gpu ? 'on' : 'off'}, ${data.gpuSource || 'source unknown'})`);
  else if (data.gpuSource && data.gpuSource !== 'n/a') lines.push(`- renderer: unavailable (gpu path: ${data.gpu ? 'on' : 'off'}, ${data.gpuSource})`);
  lines.push(`- settled: ${data.settled ? 'yes' : 'no'}${data.pending?.length ? ` (pending: ${data.pending.join(', ')})` : ''}`);
  lines.push(`- overlays hidden: ${data.overlays?.length || 0}${data.overlays?.length ? ` (${data.overlays.map((o) => `${o.tag}/${o.reason}`).join(', ')})` : ''}`);
  lines.push(`- screenshot: ${data.screenshot?.path || 'none'}${data.screenshot ? ` (${data.screenshot.width}x${data.screenshot.height}, ${data.screenshot.tiles} tiles${data.screenshot.truncated ? ', TRUNCATED at 60000px' : ''})` : ''}`);
  if (data.screenshot?.stickyShot) lines.push(`- sticky crop: ${data.screenshot.stickyShot}`);
  lines.push(`- animations seen at load: ${data.animations_seen ?? 0}`);
  if (data.motion) {
    const mt = data.motion;
    lines.push(`- motion: ${mt.animations} animation(s) (${Object.entries(mt.byTrigger || {}).map(([k, v]) => `${v} ${k}`).join(', ')}) · ${mt.loops} loop(s) · ${mt.scroll_linked} scroll-linked · keyframes ${mt.keyframes_used} used / ${mt.keyframes_unused} unused`);
    if ((mt.keyframes_list || []).length) lines.push(`- motion keyframes used: ${mt.keyframes_list.join(', ')}${mt.keyframes_unused ? ` (${mt.keyframes_unused} unused — see motion.json)` : ''}`);
    lines.push(`- reduced motion: ${mt.reduced ? `respected${(mt.reduced_killed || []).length ? ` (kills ${(mt.reduced_killed || []).join(', ')})` : ''}` : 'no observable change (matchMedia-at-load limit: scripts that read matchMedia only at load will not notice the emulated change)'}`);
    if (data.frames) lines.push(`- frames: one headless-shell load · ${data.frames.fitted} fitted + ${data.frames.movers} rAF mover(s) · ${data.frames.sheets} frame sheet(s) in refs/ (${data.frames.slices} virtual steps)`);
  }
  lines.push(`- stylesheets: ${data.stylesheets ?? 0} seen, ${data.sheetsRead ?? 0} read, ${data.sheetsFailed ?? 0} unreadable`);
  if (data.stages?.length) {
    lines.push('');
    lines.push('## Stages');
    for (const s of data.stages) {
      if (s.skipped) lines.push(`- ${s.name}: SKIPPED (${s.ms} ms, ${s.attempts} attempt(s)) — ${s.error}`);
      else lines.push(`- ${s.name}: ${s.ok ? 'ok' : 'FAILED'} (${s.ms} ms, ${s.attempts} attempt(s))${s.ok ? '' : ` — ${s.error}`}`);
    }
  }
  if (data.notes?.length) {
    lines.push('');
    lines.push('## Notes');
    for (const n of data.notes) lines.push(`- ${n}`);
  }
  if (data.sources?.length) {
    lines.push('');
    lines.push('## Sources');
    lines.push('Every downloaded file and the URL it came from (internal reference only, never ship).');
    for (const s of data.sources) lines.push(`- ${s.file || '(not saved)'} ← ${s.url}`);
  }
  if (data.failures?.length) {
    lines.push('');
    lines.push('## Failures');
    for (const f of data.failures) lines.push(`- ${f}`);
  } else {
    lines.push('');
    lines.push('All stages passed.');
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.md'), lines.join('\n') + '\n');
}

export function writeStubJson(dir, site, { skipTokens = false } = {}) {
  // Stubs only fill gaps: never overwrite a real extractor's output.
  // (The graphics stage used to lose graphics.json to this stub.)
  const base = { site, captured_at: new Date().toISOString(), phase: 0, note: 'stub from phase 0; real extractor lands in later phases' };
  const put = (name, obj) => {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
  };
  if (!skipTokens) put('tokens.json', { ...base });
  put('motion.json', { ...base, animations: [] });
  put('graphics.json', { ...base, svg: [], images: [] });
}
