// Builds lib/graphics/icon-sets/*.json from the published icon packages
// (downloaded tarballs in /tmp, or `npm pack <pkg>`). One JSON per set:
// { meta, icons: { name: { g: geometryKey, f: features } } }.
// Geometry = shape elements only (path/circle/rect/line/polyline/polygon/
// ellipse) with presentation attrs stripped and numbers rounded to 3dp, so
// verbatim usage matches even when the site overrides stroke/fill/width.
// Placeholder M0 0hNvNH0z paths are dropped. LICENSE files are copied
// alongside (all four sets are MIT/ISC).
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { canonicalSvg } from '../lib/graphics/normalize.mjs';

const OUT = new URL('../lib/graphics/icon-sets/', import.meta.url).pathname;
const TMP = '/tmp/opencode/iconsets';

const SETS = [
  {
    id: 'lucide', pkg: 'lucide-static-1.75.0.tgz', license: 'ISC',
    svgDirs: ['package/icons'], nameStyle: 'file',
  },
  {
    id: 'heroicons', pkg: 'heroicons-2.2.0.tgz', license: 'MIT',
    svgDirs: ['package/24/outline', 'package/24/solid'], nameStyle: 'dir-file',
  },
  {
    id: 'tabler', pkg: 'tabler-icons-3.52.0.tgz', license: 'MIT',
    svgDirs: ['package/icons/outline', 'package/icons/filled'], nameStyle: 'dir-file',
  },
  {
    id: 'phosphor', pkg: 'phosphor-icons-core-2.1.1.tgz', license: 'MIT',
    svgDirs: ['package/assets/regular'], nameStyle: 'file-nosuffix',
  },
];

function main() {
  fs.mkdirSync(OUT, { recursive: true });
  for (const set of SETS) {
    const tgz = path.join(TMP, set.pkg);
    const work = path.join(TMP, 'build-' + set.id);
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    execSync(`tar xzf ${tgz} -C ${work}`, { stdio: 'inherit' });
    const icons = {};
    for (const dir of set.svgDirs) {
      const abs = path.join(work, dir);
      const style = dir.split('/').pop();
      for (const file of fs.readdirSync(abs)) {
        if (!file.endsWith('.svg')) continue;
        const base = file.slice(0, -4);
        let name = base;
        if (set.nameStyle === 'dir-file') name = `${style}:${base}`;
        if (set.nameStyle === 'file-nosuffix') name = base.replace(/-(regular|bold|light|thin|fill|duotone)$/, '');
        const src = fs.readFileSync(path.join(abs, file), 'utf8');
        try {
          const { key, features } = canonicalSvg(src);
          if (key) icons[name] = { g: key, f: features };
        } catch (e) { console.warn(`skip ${set.id}/${name}: ${e.message}`); }
      }
    }
    // Defaults per style (outline vs solid differ in fill/stroke) plus a
    // global mode. The matcher scores features against each style.
    const styleOf = (name) => (name.includes(':') ? name.split(':')[0] : 'main');
    const byStyle = new Map();
    for (const [name, icon] of Object.entries(icons)) {
      const s = styleOf(name);
      if (!byStyle.has(s)) byStyle.set(s, []);
      byStyle.get(s).push(icon.f);
    }
    const count = (arr) => { const m = new Map(); for (const v of arr) m.set(JSON.stringify(v), (m.get(JSON.stringify(v)) || 0) + 1); return JSON.parse([...m.entries()].sort((a, b) => b[1] - a[1])[0][0]); };
    const styles = {};
    for (const [s, arr] of byStyle) styles[s] = count(arr);
    const feats = Object.values(icons).map((i) => i.f);
    const defaults = feats.length ? count(feats) : [1, 2, 'round', 'round', 24];
    const lic = execSync(`tar xzOf ${tgz} package/LICENSE`, { encoding: 'utf8' });
    fs.writeFileSync(path.join(OUT, `LICENSE-${set.id}`), lic);
    fs.writeFileSync(path.join(OUT, `${set.id}.json`), JSON.stringify({
      meta: { set: set.id, version: set.pkg, license: set.license, count: Object.keys(icons).length, defaults, styles },
      icons,
    }) + '\n');
    console.log(`${set.id}: ${Object.keys(icons).length} icons, defaults ${JSON.stringify(defaults)}`);
  }
}

main();
