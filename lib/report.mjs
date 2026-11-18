import fs from 'node:fs';
import path from 'node:path';

export function siteDir(url, outRoot = 'out') {
  let host = 'site';
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  return path.join(outRoot, host);
}

export function writeReport(dir, data) {
  const lines = [];
  lines.push(`# Capture report: ${data.url}`);
  lines.push('');
  lines.push(`- captured_at: ${data.captured_at}`);
  lines.push(`- browser: ${data.browser} (${data.browser_from})`);
  if (data.sandboxDisabled) lines.push('- sandbox: DISABLED (sandboxed launch failed; see notes)');
  lines.push(`- settled: ${data.settled ? 'yes' : 'no'}${data.pending?.length ? ` (pending: ${data.pending.join(', ')})` : ''}`);
  lines.push(`- overlays hidden: ${data.overlays?.length || 0}${data.overlays?.length ? ` (${data.overlays.map((o) => `${o.tag}/${o.reason}`).join(', ')})` : ''}`);
  lines.push(`- screenshot: ${data.screenshot?.path || 'none'}${data.screenshot ? ` (${data.screenshot.width}x${data.screenshot.height}, ${data.screenshot.tiles} tiles${data.screenshot.truncated ? ', TRUNCATED at 60000px' : ''})` : ''}`);
  if (data.screenshot?.stickyShot) lines.push(`- sticky crop: ${data.screenshot.stickyShot}`);
  lines.push(`- animations seen at load: ${data.animations_seen ?? 0}`);
  lines.push(`- stylesheets: ${data.stylesheets ?? 0} seen, ${data.sheetsRead ?? 0} read, ${data.sheetsFailed ?? 0} unreadable`);
  if (data.stages?.length) {
    lines.push('');
    lines.push('## Stages');
    for (const s of data.stages) {
      lines.push(`- ${s.name}: ${s.ok ? 'ok' : 'FAILED'} (${s.ms} ms, ${s.attempts} attempt(s))${s.ok ? '' : ` — ${s.error}`}`);
    }
  }
  if (data.notes?.length) {
    lines.push('');
    lines.push('## Notes');
    for (const n of data.notes) lines.push(`- ${n}`);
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
  const base = { site, captured_at: new Date().toISOString(), phase: 0, note: 'stub from phase 0; real extractor lands in later phases' };
  if (!skipTokens) fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ ...base }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'motion.json'), JSON.stringify({ ...base, animations: [] }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'graphics.json'), JSON.stringify({ ...base, svg: [], images: [] }, null, 2) + '\n');
}
