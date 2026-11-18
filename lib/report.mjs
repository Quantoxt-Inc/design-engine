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
  lines.push(`- settled: ${data.settled ? 'yes' : 'no'}${data.pending?.length ? ` (pending: ${data.pending.join(', ')})` : ''}`);
  lines.push(`- overlays hidden: ${data.overlays?.length || 0}${data.overlays?.length ? ` (${data.overlays.map((o) => o.selector).join(', ')})` : ''}`);
  lines.push(`- screenshot: ${data.screenshot?.path || 'none'}${data.screenshot ? ` (${data.screenshot.width}x${data.screenshot.height}, ${data.screenshot.tiles} tiles)` : ''}`);
  lines.push(`- animations seen at load: ${data.animations_seen ?? 0}`);
  lines.push(`- stylesheets: ${data.stylesheets ?? 0}`);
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

export function writeStubJson(dir, site) {
  const base = { site, captured_at: new Date().toISOString(), phase: 0, note: 'stub from phase 0; real extractor lands in later phases' };
  fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ ...base }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'motion.json'), JSON.stringify({ ...base, animations: [] }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'graphics.json'), JSON.stringify({ ...base, svg: [], images: [] }, null, 2) + '\n');
}
