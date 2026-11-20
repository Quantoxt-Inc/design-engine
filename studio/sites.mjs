// Pure helpers for the studio server: reading captures from out/<site>/
// and keeping every file access inside out/. Tested in sites.test.mjs.
import fs from 'node:fs';
import path from 'node:path';

export const EVIDENCE_TYPES = {
  '.png': 'image/png',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  // Phase 7: WebGL shader sources the canvas view fetches + shows together.
  '.vert': 'text/plain; charset=utf-8',
  '.frag': 'text/plain; charset=utf-8',
  '.glsl': 'text/plain; charset=utf-8',
  // Rive files are linked only (the runtime limit is stated in the view).
  '.riv': 'application/octet-stream',
};

export function validSite(site) {
  return typeof site === 'string' && /^[a-z0-9][a-z0-9.-]*$/i.test(site) && site.length <= 128;
}

// Resolve a path inside out/<site>. Returns null when it escapes.
export function siteFile(outRoot, site, rel) {
  if (!validSite(site)) return null;
  if (typeof rel !== 'string' || rel.length === 0) return null;
  const base = path.resolve(outRoot, site);
  const target = path.resolve(base, rel);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  const ext = path.extname(target).toLowerCase();
  if (!Object.hasOwn(EVIDENCE_TYPES, ext)) return null;
  return target;
}

function parseReport(md) {
  const info = { settled: false, ok: null, screenshot: null, stages: [], animations: null, stylesheets: null };
  if (typeof md !== 'string') return info;
  info.settled = /^- settled: yes/m.test(md);
  info.ok = /^All stages passed\.$/m.test(md);
  const shot = md.match(/^- screenshot: (\S+)(?: \((\d+)x(\d+), (\d+) tiles(,[^)]*)?)?\)?/m);
  if (shot) {
    info.screenshot = {
      path: shot[1] === 'none' ? null : shot[1],
      width: shot[2] ? Number(shot[2]) : null,
      height: shot[3] ? Number(shot[3]) : null,
      tiles: shot[4] ? Number(shot[4]) : null,
      truncated: /TRUNCATED/.test(shot[5] || ''),
    };
  }
  const anim = md.match(/^- animations seen at load: (\d+)/m);
  if (anim) info.animations = Number(anim[1]);
  const sheets = md.match(/^- stylesheets: (\d+) seen, (\d+) read, (\d+) unreadable/m);
  if (sheets) info.stylesheets = { seen: Number(sheets[1]), read: Number(sheets[2]), failed: Number(sheets[3]) };
  for (const m of md.matchAll(/^- ([a-z0-9_]+): (ok|FAILED) \((\d+) ms/mg)) {
    info.stages.push({ name: m[1], ok: m[2] === 'ok', ms: Number(m[3]) });
  }
  return info;
}

export function readCapture(outRoot, site) {
  if (!validSite(site)) return null;
  const dir = path.resolve(outRoot, site);
  const base = path.resolve(outRoot);
  if (dir !== base && !dir.startsWith(base + path.sep)) return null;
  let reportMd = null;
  try { reportMd = fs.readFileSync(path.join(dir, 'report.md'), 'utf8'); } catch {}
  if (reportMd == null) return null;
  const info = parseReport(reportMd);
  let capturedAt = null;
  const m = reportMd.match(/^# Capture report: (\S+)/m);
  const stat = (() => { try { return fs.statSync(path.join(dir, 'report.md')); } catch { return null; } })();
  capturedAt = stat ? stat.mtime.toISOString() : null;
  void m;
  const evidence = [];
  for (const f of ['page-1440.png', 'page-768.png', 'page-375.png', 'sticky-header.png']) {
    try {
      const st = fs.statSync(path.join(dir, 'evidence', f));
      evidence.push({ path: `evidence/${f}`, size: st.size });
    } catch {}
  }
  return { site, capturedAt, ...info, evidence };
}

export function listCaptures(outRoot) {
  let entries = [];
  try { entries = fs.readdirSync(outRoot, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !validSite(e.name)) continue;
    const cap = readCapture(outRoot, e.name);
    if (cap) out.push(cap);
  }
  return out.sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
}
