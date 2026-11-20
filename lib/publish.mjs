// Phase 8 publish: copy a validated DESIGN.md to `--to <dir>` (or
// $DESIGN_ENGINE_PUBLISH_DIR)/<site>.md. Refuses unless validate passes
// (checked by the caller) and never overwrites without force. Pure except
// the final copy; tested in test/validate.test.mjs against temp dirs only.
import fs from 'node:fs';
import path from 'node:path';

export function publishTarget(site, to) {
  const dir = to || process.env.DESIGN_ENGINE_PUBLISH_DIR;
  if (!dir) throw new Error('no destination: pass --to <dir> or set $DESIGN_ENGINE_PUBLISH_DIR');
  return path.join(dir, `${site}.md`);
}

export function publishSite(siteDir, { to = null, force = false } = {}) {
  const site = path.basename(path.resolve(siteDir));
  if (!site || site === '.' || site === '/') throw new Error(`bad site dir ${siteDir}`);
  const src = path.join(siteDir, 'DESIGN.md');
  if (!fs.existsSync(src)) throw new Error(`no DESIGN.md in ${siteDir}`);
  const dest = publishTarget(site, to);
  if (fs.existsSync(dest) && !force) {
    throw new Error(`${dest} exists (pass --force to overwrite)`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  return dest;
}
