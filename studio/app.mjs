// design-engine studio: measurement lab / specimen plates (see studio/DESIGN.md).
// Hash routes: #/  #/run/:site  #/site/:site  #/site/:site/{colors,type,layout,components,graphics,canvas,motion}
// Everything shown comes from the API (which reads out/<site>/ files).
// Captured files load only through <img>, never inlined.
const app = document.getElementById('app');
const flash = document.getElementById('flash');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ground: light/dark judging surface, persisted, OS default */
const Ground = {
  get() { return document.documentElement.dataset.ground || 'light'; },
  set(g) {
    document.documentElement.dataset.ground = g;
    try { localStorage.setItem('de-ground', g); } catch {}
    const b = document.getElementById('ground');
    if (b) b.textContent = `ground: ${g}`;
  },
  init() {
    let g = null;
    try { g = localStorage.getItem('de-ground'); } catch {}
    if (g !== 'light' && g !== 'dark') g = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    this.set(g);
    document.getElementById('ground').addEventListener('click', () => this.set(this.get() === 'light' ? 'dark' : 'light'));
  },
};

let figNo = 0;
const fig = (label, caption) => {
  figNo += 1;
  const n = String(figNo).padStart(2, '0');
  return `<span class="figmark" aria-hidden="true">${n}</span><figcaption><span class="figno">Fig. ${figNo}</span><span>${esc(label)}</span><span class="spacer"></span><span>${caption}</span></figcaption>`;
};

async function api(path, opts) {
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  const body = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(body?.error || body || `HTTP ${r.status}`);
  return body;
}

/* F48: soft-wrapped source lines join into one paragraph; GFM tables render;
   {group.name} refs render as chips ({colors.x} with a swatch from the
   frontmatter palette, parsed per view before calling renderMd). */
let designColorHex = new Map(); // DESIGN.md frontmatter colors key -> hex
function refCode(c) {
  const m = /^\{(colors|typography|components?|rounded|spacing|motion)\.([A-Za-z0-9_-]+)\}$/.exec(String(c).trim());
  if (!m) return `<code>${esc(c)}</code>`;
  if (m[1] === 'colors') {
    const hex = designColorHex.get(m[2]);
    if (hex) return `<span class="refchip"><i style="background:${esc(hex)}"></i><code>{colors.${esc(m[2])}}</code></span>`;
  }
  return `<code>{${esc(m[1])}.${esc(m[2])}}</code>`;
}
function inline(t) {
  const codes = [];
  let s = String(t).replace(/`([^`]+)`/g, (mm, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = esc(s);
  s = s.replace(/\u0000(\d+)\u0000/g, (mm, i) => refCode(codes[Number(i)]));
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // F48: bare {group.name} refs (no backticks in source) render the same way.
  return s.split(/(<[^>]+>)/g).map((seg, i) => i % 2 ? seg : seg.replace(/\{(colors|typography|components?|rounded|spacing|motion)\.([A-Za-z0-9_-]+)\}/g, (mm, g, n) => refCode(`{${g}.${n}}`))).join('');
}
function renderMd(md) {
  const lines = String(md || '').split('\n');
  let html = '', para = [], inList = false;
  const flushPara = () => { if (para.length) { html += `<p>${inline(para.join(' '))}</p>`; para = []; } };
  const flushList = () => { if (inList) { html += '</ul>'; inList = false; } };
  const clsOf = (line) => /FAILED|failed|TRUNCATED|DISABLED/.test(line) ? ' class="bad"' : (/^All stages passed/.test(line) ? ' class="ok"' : '');
  const cellsOf = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const isSep = (l) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && /-/.test(l) && l.includes('|');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^(#{1,3}) (.*)/);
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      flushPara(); flushList();
      html += '<table><thead><tr>' + cellsOf(line).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        html += '<tr>' + cellsOf(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
        i++;
      }
      html += '</tbody></table>';
      i--;
    } else if (h) {
      flushPara(); flushList();
      html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
    } else if (/^- /.test(line)) {
      flushPara();
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li${clsOf(line)}>${inline(line.slice(2))}</li>`;
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara(); flushList();
  return `<div class="report">${html}</div>`;
}

function badges(cap) {
  return `<span class="badge ${cap.settled ? 'ok' : 'bad'}">${cap.settled ? 'settled' : 'unsettled'}</span>` +
    `<span class="badge ${cap.ok ? 'ok' : 'bad'}">${cap.ok ? 'all stages passed' : 'has failures'}</span>`;
}

/* ruler + crosshair for a shot plate: image-pixel ticks and readout */
function annotateShot(wrap) {
  const img = wrap.querySelector('img.shot');
  if (!img) return;
  const build = () => {
    const natW = img.naturalWidth, natH = img.naturalHeight;
    if (!natW) return;
    let ruler = wrap.querySelector('.ruler');
    if (!ruler) {
      ruler = document.createElement('div');
      ruler.className = 'ruler';
      ruler.setAttribute('aria-hidden', 'true');
      wrap.prepend(ruler);
    }
    ruler.innerHTML = '';
    const step = natW > 6000 ? 500 : 100;
    for (let x = 0; x <= natW; x += step) {
      const t = document.createElement('div');
      t.className = 'tick' + (x % (step * 5) === 0 ? '' : ' minor');
      t.style.left = `${(x / natW) * 100}%`;
      if (x % (step * 5) === 0) t.innerHTML = `<span>${x}</span>`;
      ruler.appendChild(t);
    }
    let v = wrap.querySelector('.crosshair-v'), hh = wrap.querySelector('.crosshair-h'), ro = wrap.querySelector('.coords');
    if (!v) {
      v = document.createElement('div'); v.className = 'crosshair-v';
      hh = document.createElement('div'); hh.className = 'crosshair-h';
      ro = document.createElement('div'); ro.className = 'coords';
      wrap.append(v, hh, ro);
    }
    wrap.onmousemove = (ev) => {
      const r = img.getBoundingClientRect();
      const fx = (ev.clientX - r.left) / r.width, fy = (ev.clientY - r.top) / r.height;
      if (fx < 0 || fx > 1 || fy < 0 || fy > 1) { wrap.classList.remove('live'); return; }
      wrap.classList.add('live');
      const ix = Math.round(fx * natW), iy = Math.round(fy * natH);
      v.style.left = `${fx * 100}%`;
      hh.style.top = `${(ev.clientY - r.top) / r.height * 100}%`;
      ro.textContent = `${ix}, ${iy} px`;
    };
    wrap.onmouseleave = () => wrap.classList.remove('live');
  };
  if (img.complete && img.naturalWidth) build();
  else img.addEventListener('load', build, { once: true });
}
function annotateAll(root = document) {
  root.querySelectorAll('.shotwrap[data-annotate]').forEach(annotateShot);
}

/* F45d: optional evidence (frame sheets, crops, SVG files, gradient crops)
   may be absent from old captures — hide the tile instead of showing a
   broken image or logging a 404. Views mark such imgs data-opt. */
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t && t.tagName === 'IMG' && t.dataset && t.dataset.opt !== undefined) {
    const row = t.closest('.imgrow, .gradrow, .iconcell, .cropwrap, .lottierow');
    if (row) row.classList.add('hide');
    else t.classList.add('hide');
  }
}, true);

/* ---------------- home ---------------- */
async function viewHome() {
  figNo = 0;
  let caps = [];
  try { caps = await api('/api/captures'); } catch (e) { app.innerHTML = `<p class="bad mono">server error: ${esc(e.message)}</p>`; return; }
  app.innerHTML = `
    <h1>Captures</h1>
    <p class="lede">Measured design of public pages. Every number below was read from a real Chromium session — the studio judges nothing, it only files the evidence.</p>
    <figure class="plate"><div class="plate-body">
      <form class="capture oneline" id="capform">
        <input type="url" id="capurl" required placeholder="https://example.com" aria-label="URL to capture">
        <button class="primary" type="submit">Capture</button>
      </form>
    </div>${fig('new plate', 'one page load per run')}</figure>
    <div class="cards" id="homecards">
      ${caps.map((c) => `
        <figure class="plate card" data-site="${esc(c.site)}">
          ${c.screenshot?.path ? `<a href="#/site/${esc(c.site)}"><img loading="lazy" class="shot" src="/api/sites/${esc(c.site)}/file?path=${encodeURIComponent(c.screenshot.path)}" alt=""></a>` : '<div class="plate-body"><p class="muted">no screenshot</p></div>'}
          <div class="plate-body">
            <h3 class="sitename"><a href="#/site/${esc(c.site)}">${esc(c.site)}</a></h3>
            <p>${badges(c)}</p>
            <div class="fprint" aria-hidden="true"><div class="fstrip"></div><div class="ftype">Ag</div></div>
            <p class="mono muted keynums" style="font-size:12px"></p>
            <p><a href="#/run/${esc(c.site)}">run / re-capture</a></p>
          </div>
          ${fig(c.site, 'overview plate')}
        </figure>`).join('') || '<p>No captures yet. Paste a URL above.</p>'}
    </div>`;
  document.getElementById('capform').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const url = document.getElementById('capurl').value.trim();
    flash.textContent = 'starting…';
    try {
      const r = await api('/api/captures', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }) });
      location.hash = `#/run/${r.site}`;
    } catch (e) { flash.textContent = e.message; }
  });
  // Fingerprint strips: palette by share, top type sample in the site's own
  // first saved font, key numbers. Each card wears its own measurements.
  for (const card of document.querySelectorAll('#homecards .card')) {
    const site = card.dataset.site;
    try {
      const [tokens, gfx] = await Promise.all([
        api(`/api/sites/${encodeURIComponent(site)}/file?path=${encodeURIComponent('tokens.json')}`).catch(() => null),
        api(`/api/sites/${encodeURIComponent(site)}/file?path=${encodeURIComponent('graphics.json')}`).catch(() => ({ phase: 0 })),
      ]);
      if (tokens?.colors?.length) {
        card.querySelector('.fstrip').innerHTML = tokens.colors.slice(0, 8).map((c) =>
          `<span style="flex:${Math.max(c.share, 0.004)};background:${esc(c.hex)}" title="${esc(c.hex)} ${(c.share * 100).toFixed(1)}%"></span>`).join('');
        const top = [...(tokens.type || [])].sort((a, b) => b.chars - a.chars)[0];
        if (top && gfx && gfx.phase !== 0) {
          const declared = top.family[0];
          // F44: name the face that renders, not just the declared stack.
          const rendFam = (top.rendered && top.rendered.family) || declared;
          const face = (gfx.fonts || []).find((f) => f.file && f.family === rendFam) || (gfx.fonts || []).find((f) => f.file);
          if (face) {
            const st = document.createElement('style');
            st.textContent = `@font-face{font-family:"FP-${site}";src:url("/api/sites/${encodeURIComponent(site)}/file?path=${encodeURIComponent(face.file)}") format("${esc(face.format || 'woff2')}");font-display:swap;}`;
            document.head.appendChild(st);
            const ft = card.querySelector('.ftype');
            ft.style.fontFamily = `"FP-${site}",sans-serif`;
            ft.textContent = `${rendFam} Ag`;
            ft.title = rendFam !== declared ? `declared ${declared} → renders as ${rendFam}` : `${rendFam} · ${top.size.join(' / ')} px`;
          } else {
            card.querySelector('.ftype').textContent = `${rendFam} Ag`;
          }
        }
        const n = (a) => a?.length ?? 0;
        card.querySelector('.keynums').textContent =
          `${n(tokens.colors)} colours · ${n(tokens.type)} type · ${n(tokens.components)} components · ${n(gfx?.gradients)} gradients · ${n(gfx?.fonts)} fonts`;
      }
    } catch {}
  }
}

/* ---------------- run ---------------- */
async function viewRun(site) {
  figNo = 0;
  app.innerHTML = `<h1>Run <span class="mono muted" style="font-size:0.6em">${esc(site)}</span></h1>
    <div id="runbody"><p class="muted mono">looking for a run…</p></div>`;
  const body = document.getElementById('runbody');
  let run;
  try { run = await api(`/api/runs/${encodeURIComponent(site)}`); }
  catch {
    body.innerHTML = `<p>No run recorded for ${esc(site)}. Start one from <a href="#/">home</a>.</p>`;
    return;
  }
  body.innerHTML = `
    <figure class="plate"><div class="plate-body">
      <p><span class="livedot${run.status === 'running' ? ' on' : ''}" id="rundot"></span><span class="mono" id="runstatus">${esc(run.status)}</span></p>
      <ul class="stages" id="stages"></ul>
    </div>${fig(`${site} · run`, `started ${esc(run.startedAt || '')}`)}</figure>
    <figure class="plate"><div class="log" id="runlog" aria-live="polite"></div>${fig(`${site} · run log`, 'engine output, verbatim')}</figure>
    <p><button id="cancelbtn" type="button">Cancel run</button> <a class="btn" href="#/site/${esc(site)}">site view</a></p>`;
  const stagesEl = document.getElementById('stages'), logEl = document.getElementById('runlog');
  const addStage = (e) => {
    let li = document.getElementById(`st-${e.name}`);
    if (e.phase === 'start' && !li) {
      li = document.createElement('li'); li.id = `st-${e.name}`; stagesEl.appendChild(li);
    }
    if (!li) return;
    li.innerHTML = e.phase === 'end'
      ? `${esc(e.name)}: <b class="${e.ok ? 'ok' : 'bad'}">${e.ok ? 'ok' : 'FAILED'}</b><span class="ms">${e.ms} ms</span>${e.ok ? '' : ` — ${esc(e.error)}`}`
      : `${esc(e.name)}: running…`;
  };
  const addLog = (msg) => { const d = document.createElement('div'); d.textContent = msg; logEl.appendChild(d); logEl.scrollTop = 1e9; };
  (run.events || []).forEach((e) => {
    if (e.type === 'stage') addStage(e);
    else if (e.type === 'log') addLog(e.msg);
    else if (e.type === 'done') addLog(`finished: ${e.status}`);
  });
  if (run.status !== 'running') {
    document.getElementById('rundot').classList.remove('on');
    document.getElementById('cancelbtn')?.remove();
    if (run.failures?.length) addLog(run.failures.join('\n'));
    return;
  }
  const es = new EventSource(`/api/runs/${encodeURIComponent(site)}/events`);
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'stage') addStage(e);
    else if (e.type === 'log') addLog(e.msg);
    else if (e.type === 'done') {
      addLog(`finished: ${e.status}`);
      document.getElementById('runstatus').textContent = e.status;
      document.getElementById('rundot').classList.remove('on');
      es.close();
    }
  };
  es.onerror = () => es.close();
  document.getElementById('cancelbtn').addEventListener('click', async () => {
    try { await api(`/api/runs/${encodeURIComponent(site)}`, { method: 'DELETE' }); addLog('cancelling…'); }
    catch (e) { addLog(`cancel failed: ${e.message}`); }
  });
}

/* ---------------- site overview ---------------- */
async function viewSite(site, sub) {
  figNo = 0;
  let ov;
  try { ov = await api(`/api/sites/${encodeURIComponent(site)}`); }
  catch (e) { app.innerHTML = `<p class="bad mono">${esc(e.message)}</p><p><a href="#/">back</a></p>`; return; }
  let tokens = null;
  try { tokens = await api(`/api/sites/${esc(site)}/file?path=${encodeURIComponent('tokens.json')}`); } catch {}
  const hasTokens = !!(tokens && tokens.colors);
  const tabs = [['overview', `#/site/${site}`], ['colour', `#/site/${site}/colors`], ['type', `#/site/${site}/type`], ['layout', `#/site/${site}/layout`], ['components', `#/site/${site}/components`], ['graphics', `#/site/${site}/graphics`], ['canvas', `#/site/${site}/canvas`], ['motion', `#/site/${site}/motion`], ['design', `#/site/${site}/design`]];
  const nav = `<nav class="tabs" aria-label="Site views">${tabs.map(([k, h]) => `<a href="${h}" aria-selected="${(sub || 'overview') === k}">${k}</a>`).join('')}</nav>`;
  if (sub && sub !== 'overview') return viewTokens(site, sub, tokens, ov, nav);
  const shots = (ov.evidence || []).filter((f) => f.path.startsWith('evidence/page-'));
  const defaultShot = shots.find((f) => f.path.includes('page-1440')) || shots[0];
  const widths = shots.map((f) => f.path.split('/').pop().replace('page-', '').replace('.png', ''));
  app.innerHTML = `
    <h1>${esc(site)}</h1>
    <p>${badges(ov)} <span class="mono muted" style="font-size:12px">${esc(ov.capturedAt || '')}</span> <a class="btn" href="#/run/${esc(site)}" style="margin-left:12px">re-capture</a></p>
    ${nav}
    <div class="tabs" role="tablist" aria-label="Widths" style="border-top:1px solid var(--hairline)">
      ${shots.map((f, i) => `<button data-f="${esc(f.path)}" aria-selected="${f === defaultShot}" role="tab">${esc(widths[i])}</button>`).join('')}
    </div>
    <figure class="plate"><div class="shotwrap" data-annotate style="max-height:78vh;overflow:auto">
      <img class="shot" id="shot" src="/api/sites/${esc(site)}/file?path=${encodeURIComponent(defaultShot?.path || '')}" alt="full-page screenshot">
      ${(tokens?.components?.length && ov.screenshot?.height) ? `<div class="secmarks" aria-hidden="true">${tokens.components.slice(0, 15).map((c, i) => c.bbox ? `<span class="secmark" style="top:${Math.min(100, Math.max(0, c.bbox[1] / ov.screenshot.height * 100))}%" title="#${i + 1} ${esc(c.name)} ${c.bbox.map((v) => Math.round(v)).join('×')}">${i + 1}</span>` : '').join('')}</div>` : ''}
    </div>${fig(`${site} · page`, defaultShot ? `${ov.screenshot.width}×${ov.screenshot.height} · ${ov.screenshot.tiles} tiles · hover for coordinates` : 'no screenshot')}</figure>
    ${ov.screenshot?.stickyShot ? `<figure class="plate"><div class="plate-body"><img class="shot" style="border:none" src="/api/sites/${esc(site)}/file?path=${encodeURIComponent(ov.screenshot.stickyShot)}" alt="sticky chrome"></div>${fig(`${site} · sticky chrome`, 'fixed chrome, shot once')}</figure>` : ''}
    <figure class="plate"><div class="plate-body reportwrap">${renderMd(ov.reportMd)}</div>${fig(`${site} · report`, ov.ok ? 'all stages passed' : 'has failures — see highlighted lines')}</figure>`;
  annotateAll(app);
  const shotEl = document.getElementById('shot');
  document.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-selected', 'false'));
    b.setAttribute('aria-selected', 'true');
    shotEl.src = `/api/sites/${esc(site)}/file?path=${encodeURIComponent(b.dataset.f)}`;
  }));
}

/* ---------------- token views ---------------- */
async function viewTokens(site, which, tokens, ov, nav) {
  figNo = 0;
  if (which === 'motion') return viewMotion(site, nav);
  if (which === 'design') return viewDesign(site, nav);
  if (!tokens || !tokens.colors) {
    app.innerHTML = `<h1>${esc(site)}</h1>${nav}<p>No tokens yet for ${esc(site)} — capture the site first.</p>`;
    return;
  }
  const head = `<h1>${esc(site)} · ${esc(which === 'colors' ? 'colour' : which)}</h1>${nav}`;
  if (which === 'colors') {
    const colors = tokens.colors || [];
    const useTotal = (c) => Object.values(c.uses || {}).reduce((a, v) => a + v, 0) || 1;
    const useKind = (k) => /text/i.test(k) ? 'text' : /surface|background/i.test(k) ? 'surface' : /border/i.test(k) ? 'border' : /shadow/i.test(k) ? 'shadow' : 'accent';
    const useBar = (uses) => {
      const e = Object.entries(uses || {});
      return `<span class="usagebar" title="${esc(e.map(([k, v]) => `${k} ${v}`).join(' · '))}">${e.map(([k, v]) => `<span class="u-${useKind(k)}" style="flex:${v}"></span>`).join('')}</span>`;
    };
    // F53: tiny var-less same-hue clusters (rainbow noise) fold into one
    // "spectrum (n)" row. Named (var) and grey colors always stay.
    const hueOf = (hex) => {
      const m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(String(hex || '')) || /^#([0-9a-fA-F]{3})$/.exec(String(hex || ''));
      if (!m) return null;
      const h1 = m[1];
      const r = parseInt(h1.length === 3 ? h1[0] + h1[0] : h1.slice(0, 2), 16);
      const g = parseInt(h1.length === 3 ? h1[1] + h1[1] : h1.slice(2, 4), 16);
      const b = parseInt(h1.length === 3 ? h1[2] + h1[2] : h1.slice(4, 6), 16);
      const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255;
      if (mx - mn < 0.08 || mx === 0) return null;
      const d = mx - mn;
      let hh = mx === r / 255 ? ((g - b) / 255 / d) % 6 : mx === g / 255 ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
      return ((hh * 60) + 360) % 360;
    };
    const buckets = new Map();
    for (const c of colors) {
      const h = hueOf(c.hex);
      if (!c.var && (c.share || 0) < 0.005 && h != null) {
        const b = Math.floor(h / 30);
        if (!buckets.has(b)) buckets.set(b, []);
        buckets.get(b).push(c);
      }
    }
    const folded = new Set();
    for (const arr of buckets.values()) if (arr.length >= 2) arr.forEach((c) => folded.add(c));
    const colorRow = (c) => `
          <div class="denserow">
            <span class="chip" style="background:${esc(c.hex)}" title="${esc(c.hex)}"></span>
            <code>${esc(c.hex)}</code>
            <span class="mono muted">${esc(c.var || '—')}</span>
            <span class="mono num">${(c.share * 100).toFixed(1)}%</span>
            ${useBar(c.uses)}
            ${c.boxes?.length ? `<button type="button" class="hl mini" data-boxes='${esc(JSON.stringify(c.boxes.slice(0, 60)))}' data-site="${esc(site)}">${c.boxCount}◻</button>` : '<span></span>'}
          </div>
          <div class="shotwrap hide" data-annotate style="max-height:300px;overflow:auto"></div>`;
    const seenBucket = new Set();
    let foldedCount = 0;
    const colorRows = [];
    for (const c of colors) {
      if (folded.has(c)) {
        const b = Math.floor(hueOf(c.hex) / 30);
        if (seenBucket.has(b)) continue;
        seenBucket.add(b);
        const arr = buckets.get(b);
        foldedCount += arr.length;
        const share = arr.reduce((a, x) => a + (x.share || 0), 0);
        const merged = {};
        for (const x of arr) for (const [k, v] of Object.entries(x.uses || {})) merged[k] = (merged[k] || 0) + v;
        colorRows.push(`
          <div class="denserow specrow">
            <span class="specstrip" title="${esc(arr.map((x) => x.hex).join(' '))}">${arr.map((x) => `<i style="background:${esc(x.hex)}"></i>`).join('')}</span>
            <code>spectrum (${arr.length})</code>
            <span class="mono muted">hue ${b * 30}–${b * 30 + 30}°</span>
            <span class="mono num">${(share * 100).toFixed(1)}%</span>
            ${useBar(merged)}
            <span></span>
          </div>`);
      } else colorRows.push(colorRow(c));
    }
    app.innerHTML = head + `
      <p class="ground-note">Judge colours on both grounds — toggle <b>ground</b> above. Swatches sit on neutral grey; the chrome carries no hue of its own.</p>
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Palette <span class="mono muted" style="font-weight:400">· widths = share of measured area</span></h3>
        <div class="pbar" role="img" aria-label="palette by share">${colors.map((c) => `<span style="flex:${Math.max(c.share, 0.004)};background:${esc(c.hex)}" title="${esc(c.hex)} ${(c.share * 100).toFixed(1)}%"></span>`).join('')}</div>
      </div>${fig(`${site} · palette`, `${colors.length} clusters`)}</figure>
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Clusters <span class="mono muted" style="font-weight:400">· usage: <span class="key"><i class="sw u-text"></i>text</span> <span class="key"><i class="sw u-surface"></i>surface</span> <span class="key"><i class="sw u-border"></i>border</span> <span class="key"><i class="sw u-accent"></i>accent</span></span></h3>
        <div class="denserows">
        ${colorRows.join('')}
        </div>
      </div>${fig(`${site} · colours`, `${colorRows.length} rows · ${colors.length} clusters${foldedCount ? ` · ${foldedCount} tiny hues folded` : ''}`)}</figure>
      ${tokens.contrast?.length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Contrast pairs</h3>
        <div class="aatiles">${tokens.contrast.map((p) => `
          <div class="aatile" style="color:${esc(p.fg)};background:${esc(p.bg)}" title="${esc(p.fg)} on ${esc(p.bg)} ×${p.count}"><span aria-hidden="true">Aa</span><span class="mono">${p.ratio}:1</span></div>`).join('')}
        </div></div>${fig(`${site} · contrast`, 'real pairs, WCAG ratios')}</figure>` : ''}`;
    document.querySelectorAll('button.hl').forEach((b) => b.addEventListener('click', () => {
      const wrap = b.closest('.denserows').querySelectorAll('.shotwrap')[Array.from(b.closest('.denserows').querySelectorAll('button.hl')).indexOf(b)];
      const boxes = JSON.parse(b.dataset.boxes);
      wrap.classList.remove('hide');
      wrap.innerHTML = `<div style="position:relative"><img class="shot" src="/api/sites/${esc(b.dataset.site)}/file?path=${encodeURIComponent('evidence/page-1440.png')}" alt=""><svg style="position:absolute;inset:0;width:100%;height:100%" preserveAspectRatio="none" aria-hidden="true">${boxes.map((bb) => `<rect x="${bb[0]}" y="${bb[1]}" width="${bb[2]}" height="${bb[3]}" fill="none" stroke="var(--signal)" stroke-width="8"/>`).join('')}</svg></div>`;
      annotateAll(wrap);
      const img = wrap.querySelector('img'), svg = wrap.querySelector('svg');
      img.addEventListener('load', () => svg.setAttribute('viewBox', `0 0 ${img.naturalWidth} ${img.naturalHeight}`), { once: true });
      if (img.complete && img.naturalWidth) svg.setAttribute('viewBox', `0 0 ${img.naturalWidth} ${img.naturalHeight}`);
    }));
    return;
  }
  if (which === 'type') {
    let gfx = null;
    try { gfx = await api(`/api/sites/${esc(site)}/file?path=${encodeURIComponent('graphics.json')}`); } catch {}
    const faceOf = (fam) => (gfx?.fonts || []).find((f) => f.file && f.family === fam);
    const seenFam = new Set();
    document.getElementById('de-typefonts')?.remove();
    const saved = (gfx?.fonts || []).filter((f) => f.file);
    if (saved.length) {
      const st = document.createElement('style');
      st.id = 'de-typefonts';
      st.textContent = saved.map((f) => `@font-face{font-family:"TY-${esc(f.family)}";src:url("/api/sites/${esc(site)}/file?path=${encodeURIComponent(f.file)}") format("${esc(f.format || 'woff2')}");font-display:swap;}`).join('\n');
      document.head.appendChild(st);
    }
    // F52: ladder covers every measured size step up to the largest display
    // size (scale steps + every group size), each Ag in that step's own face.
    const sizeGroup = new Map();
    for (const g of tokens.type || []) for (const s of g.size || []) if (!sizeGroup.has(s)) sizeGroup.set(s, g);
    const ladderSteps = [...new Set([...(tokens.type_scale?.steps || []), ...sizeGroup.keys()])].sort((a, b) => a - b)
      .map((s) => { const g = sizeGroup.get(s); const fam = g ? g.family[0] : null; const rend = (g && g.rendered && g.rendered.family) || null; return [s, fam, rend]; });
    app.innerHTML = head + `
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Scale ladder <span class="mono muted" style="font-weight:400">· real sizes on baseline rules${tokens.type_scale?.ratio ? ` · ratio ${tokens.type_scale.ratio}` : ''}</span></h3>
        <div class="ladder">${ladderSteps.map(([s, fam, rend]) => `<div class="rung"><span class="mono muted runglab"><span>${s}</span>${fam ? `<span class="face" title="declared ${esc(fam)} renders as ${esc(rend || fam)}">${esc((rend && rend !== fam) ? "→" + rend : fam)}</span>` : ``}</span></span><span class="rungspec" style="font-size:${s}px${faceOf(rend || fam) ? ";font-family:" + "'" + "TY-" + esc(rend || fam) + "'" + ",sans-serif" : ""}">Ag</span></div>`).join("")}
        </div>
      </div>${fig(`${site} · scale`, `${ladderSteps.length} steps · every measured size to the largest display${tokens.type_scale?.minor?.length ? ` · ${tokens.type_scale.minor.length} minor` : ''}`)}</figure>
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Groups <span class="mono muted" style="font-weight:400">· set in the site's own faces${saved.length ? '' : ' (no font files captured — studio grotesk stand-in)'}</span></h3>
        ${(tokens.type || []).slice(0, 24).map((g) => {
          const fam = g.family[0];
          // F44: name the face that renders; `rendered` is absent on old captures.
          const rendFam = (g.rendered && g.rendered.family) || fam;
          const has = !!faceOf(rendFam);
          const rendNote = rendFam !== fam ? ` declared ${fam} \u2192 renders as ${rendFam}${g.rendered.webfont ? ' (web font)' : ' (local)'}` : '';
          const faceNote = !has ? ' (face file not captured — stand-in)' : '';
          const stack = g.family.slice(1).join(', ');
          return `
          <div class="specimen" style="font-family:${has ? `'TY-${esc(rendFam)}',` : ''}sans-serif">
            <div style="font-size:${g.size[0]}px;font-weight:${g.weight};line-height:1.15">${esc(rendFam)} Ag</div>
            <div class="mono muted" style="font-size:11.5px;margin-top:6px;font-family:var(--mono)">${rendNote ? rendNote.slice(1) : esc(fam)}${faceNote}${stack ? ` <button type="button" class="fb linklike" data-stack="${esc(stack)}">+ fallbacks</button><span class="fbfull hide">, ${esc(stack)}</span>` : ''} · ${g.size.join(' / ')} px @1440/768/375 · w${g.weight} · lh ${g.lh ?? 'normal'} · ls ${esc(g.ls)} · ${g.chars} chars${g.roles.length ? ` · ${g.roles.map(esc).join(', ')}` : ''}</div>
          </div>`;
        }).join('')}
        ${(tokens.type || []).length > 24 ? `<p class="mono muted">+ ${(tokens.type || []).length - 24} more groups (see tokens.json)</p>` : ''}
      </div>${fig(`${site} · type`, `${(tokens.type || []).length} groups, top 24 shown`)}</figure>
      ${tokens.fluid?.length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Fluid fits</h3><table class="meta">${tokens.fluid.map((f) => `<tr><th>${esc(f.text)}</th><td class="mono">size = ${f.fit.a}·vw + ${f.fit.b} (err ${f.fit.err}px)</td></tr>`).join('')}</table></div>${fig(`${site} · fluid type`, 'least-squares fit across the three widths')}</figure>` : ''}`;
    document.querySelectorAll('button.fb').forEach((b) => b.addEventListener('click', () => {
      b.nextElementSibling.classList.toggle('hide');
      b.textContent = b.textContent.startsWith('+') ? '– fallbacks' : '+ fallbacks';
    }));
    return;
  }
  if (which === 'layout') {
    const s = tokens.space || {};
    const maxStep = Math.max(1, ...((s.steps || [1]).map((v) => Math.abs(Number(v)))));
    // F51: label at most ~12 ticks so x labels never overlap; the rest keep
    // their value in the title.
    const keepTick = Math.max(1, Math.ceil((s.steps || []).length / 12));
    const barLabel = (v, h, i, n) => ((i % keepTick === 0 || i === n - 1) ? `<span>${v}</span>` : '');
    app.innerHTML = head + `
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Spacing${s.base == null ? ' <span class="mono muted" style="font-weight:400;font-size:12px">· no clean base unit (fractional scale)</span>' : ` · base unit <span class="mono">${s.base}</span>`}</h3>
        <div class="barwrap"><div class="bars" role="img" aria-label="spacing steps">${(s.steps || []).map((v, i, a) => { const h = Math.max(4, (Math.abs(v) / maxStep) * 100); return `<div class="bar" style="height:${h}%" title="${v}px${v < 0 ? ' (negative)' : ''}">${barLabel(v, h, i, a.length)}</div>`; }).join('')}</div></div>
        <p class="mono muted" style="font-size:11.5px">gaps: ${(s.gap || []).map((g) => `${g.v}×${g.n}`).join(', ') || '—'} · gutters 1440/768/375: ${[1440, 768, 375].map((w) => s.gutters?.[w] ?? '?').join(' / ')} px body padding</p>
      </div>${fig(`${site} · spacing`, `${(s.steps || []).length} steps${s.base == null ? ', no clean base' : `, base ${s.base}`}`)}</figure>
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Shape</h3>
        <p>${(tokens.radii || []).map((r) => `<span class="badge" title="${r.n} corners">${r.v}px</span>`).join('') || '<span class="muted">no radii</span>'}</p>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin:12px 0">
          ${(tokens.shadows || []).slice(0, 6).map((sh, i) => `<div><div style="width:110px;height:56px;background:var(--plate);border:1px solid var(--hairline);border-radius:8px;box-shadow:${sh.layers.map((l) => `${l.inset ? 'inset ' : ''}${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.colour}`).join(', ')}"></div><div class="mono muted" style="font-size:10.5px;margin-top:4px">shadow ${i + 1} ×${sh.count}</div></div>`).join('')}
        </div>
        <p>${(tokens.borders || []).map((b) => `<span class="badge">${esc(b.v)} ×${b.n}</span>`).join('')}</p>
      </div>${fig(`${site} · shape`, 'radii, shadows rendered as boxes, borders')}</figure>
      <figure class="plate"><div class="plate-body">
        <h3 style="margin-top:0">Breakpoints & containers</h3>
        <p>${(tokens.breakpoints || []).map((b) => `<span class="badge">${b.px}px · ${b.rules} rules</span>`).join('')}</p>
        <p class="mono muted" style="font-size:11.5px">containers: ${(s.containers || []).map((c) => `max-width ${c.px}px ×${c.n}`).join(' · ') || '—'}</p>
      </div>${fig(`${site} · breakpoints`, 'media widths ranked by rule count')}</figure>
      ${tokens.effects && (tokens.effects.backdropFilter?.length || tokens.effects.blendModes?.length || tokens.effects.zIndex?.length) ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Effects</h3><table class="meta">
        ${tokens.effects.backdropFilter?.length ? `<tr><th>backdrop-filter</th><td class="mono">${tokens.effects.backdropFilter.map((o) => `${esc(o.v)} ×${o.n}`).join('<br>')}</td></tr>` : ''}
        ${tokens.effects.blendModes?.length ? `<tr><th>blend modes</th><td class="mono">${tokens.effects.blendModes.map((o) => `${esc(o.v)} ×${o.n}`).join('<br>')}</td></tr>` : ''}
        ${tokens.effects.zIndex?.length ? `<tr><th>z-index</th><td class="mono">${tokens.effects.zIndex.slice(0, 10).map((o) => `${esc(o.v)} ×${o.n}`).join('<br>')}</td></tr>` : ''}
      </table></div>${fig(`${site} · effects`, 'filter, blend and stacking tokens')}</figure>` : ''}`;
    return;
  }
  if (which === 'graphics') return viewGraphics(site, nav);
  if (which === 'canvas') return viewCanvas(site, nav);
  /* components */
  const comps = tokens.components || [];
  const minor = tokens.components_minor || [];
  const states = tokens.states || {};
  // F64: variant lists name the rendered face, not just the declared
  // stack (treg declares "Suisse Intl" but renders "Inter"; dusk declares
  // "Geist Variable" but renders "Geist"). Lookup by declared family,
  // preferring a webfont rendering when one group disagrees. Component
  // fingerprints keep the quotes (e.g. `"Suisse Intl"`) while type groups
  // strip them, so both sides are quote-normalized.
  const dequote = (s) => String(s || '').trim().replace(/^["']|["']$/g, '');
  const rendByDeclared = new Map();
  for (const g of tokens.type || []) {
    const d = dequote((g.declared && g.declared[0]) || (g.family && g.family[0]));
    const r = g.rendered;
    if (!d || !r || !r.family) continue;
    const cur = rendByDeclared.get(d);
    if (!cur || (!cur.webfont && r.webfont)) rendByDeclared.set(d, r);
  }
  const famLabel = (fam) => {
    const key = dequote(fam);
    const r = rendByDeclared.get(key);
    if (r && r.family !== key) return `${r.family} (declared ${key})`;
    return key;
  };
  // F64: the size label is the evidence size — the crop_box when the crop
  // shows the visual container (treg cmp-48's crop is the full footer, not
  // its 112×326 bbox slice).
  const dimsOf = (c) => ((c.crop_box || c.bbox || []).slice(2));
  const card = (c) => `
    <figure class="plate card">
      ${c.crop ? `<div class="cropwrap"><img loading="lazy" data-opt src="/api/sites/${esc(site)}/file?path=${encodeURIComponent(c.crop)}" alt="">${dimsOf(c).length === 2 ? `<span class="dimlabel">${dimsOf(c).map((v) => Math.round(v)).join('×')}</span>` : ''}</div>` : '<div class="plate-body"><p class="muted">no crop</p></div>'}
      <div class="plate-body">
        <p style="margin-top:0"><b>${esc(c.name)}</b> <code class="mono muted">${esc(c.id)}</code> <span class="mono muted">×${c.count}</span>${c.variants?.length > 1 ? ` <span class="badge solid">${c.variants.length} variants</span>` : ''}</p>
        ${c.states && states[c.states] ? `<p class="mono muted" style="font-size:11.5px">states: ${Object.keys(states[c.states]).filter((k) => !['tag', 'selector', 'text', 'transition'].includes(k)).join(', ')}${states[c.states].transition ? ` · ${esc(states[c.states].transition)}` : ''}</p>` : ''}
                ${c.variants?.length > 1 ? `<p class="mono muted" style="font-size:11.5px">variants:<br>${c.variants.map((v) => `bg ${v.bg || '—'} · text ${v.text || '—'}${v.font ? ` · ${famLabel(v.font[0])} ${v.font[1]}` : ''} ×${v.count}`).join('<br>')}</p>` : ''}
      </div>
      ${fig(`${site} · ${c.name} ${c.id}`, `${c.count} instances${c.items ? ` · ${c.items} items` : ''}`)}
    </figure>`;
  app.innerHTML = head + `
    <p class="lede">${comps.length} primary components${minor.length ? ` · ${minor.length} more below in minor` : ''}. Primary = named kinds and interactive clusters, ranked by count × area.</p>
    <div class="cards">${comps.map(card).join('')}</div>
    ${minor.length ? `<h2>Minor clusters</h2><p class="lede">Repeated with no role signal and no interactive member — decoration, text styles, icons. Still measured, still cropped.</p><div class="cards">${minor.map(card).join('')}</div>` : ''}`;
}

/* ---------------- graphics ---------------- */
async function viewGraphics(site, nav) {
  figNo = 0;
  let gfx = null;
  try { gfx = await api(`/api/sites/${esc(site)}/file?path=${encodeURIComponent('graphics.json')}`); }
  catch { app.innerHTML = `<h1>${esc(site)} · graphics</h1>${nav}<p>No graphics yet for ${esc(site)} — capture the site first.</p>`; return; }
  if (gfx.phase === 0) {
    app.innerHTML = `<h1>${esc(site)} · graphics</h1>${nav}<p>Capture predates phase 3 — re-capture for SVG, images, gradients, textures and fonts.</p>`;
    return;
  }
  const file = (rel) => `/api/sites/${esc(site)}/file?path=${encodeURIComponent(rel)}`;
  const byKind = (k) => (gfx.svg || []).filter((s) => s.kind === k);
  const iconSet = gfx.icon_set || {};
  // Specimens render in the captured faces (reference only, never shipped).
  document.getElementById('de-fonts')?.remove();
  const withFiles = (gfx.fonts || []).filter((f) => f.file);
  if (withFiles.length) {
    const st = document.createElement('style');
    st.id = 'de-fonts';
    st.textContent = withFiles.map((f) => `@font-face{font-family:"DE-${f.id}";src:url("${file(f.file)}") format("${esc(f.format || 'woff2')}");font-display:swap;}`).join('\n');
    document.head.appendChild(st);
  }
  const swatches = (colors) => (colors || []).slice(0, 5).map((c) => `<span class="sw" title="${esc(c.hex)} · ${(c.share * 100).toFixed(0)}%" style="background:${esc(c.hex)}"></span>`).join('');
  app.innerHTML = `<h1>${esc(site)} · graphics</h1>${nav}
    <p class="lede">${(gfx.svg || []).length} SVGs · ${(gfx.images || []).length} images · ${(gfx.gradients || []).length} gradients · ${(gfx.textures || []).length} textures · ${(gfx.fonts || []).length} fonts. Files are internal reference, never shipped.</p>
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">${(() => {
        // F59: a null set guess with a count below threshold is not
        // "unknown · score 0" — say what it means.
        if (iconSet.set_guess && iconSet.set_guess !== 'unknown') {
          return `Icon set: ${esc(iconSet.set_guess)}${iconSet.score != null ? ` <span class="mono muted">score ${iconSet.score}</span>` : ''}${iconSet.runnerup ? ` <span class="mono muted">runner-up ${esc(iconSet.runnerup)}</span>` : ''}`;
        }
        return `Icon set: <span class="mono muted">not enough icons to name a set (${iconSet.matched ?? 0} found, 3 needed)</span>`;
      })()}</h3>
      <p class="mono muted" style="font-size:11.5px">${iconSet.matched ?? 0} of ${iconSet.of ?? 0} icons matched${(() => { const ex = byKind('icon').filter((s) => s.set_score === 1 && s.set_name).length; if (!iconSet.set_guess || iconSet.set_guess === 'unknown') return '.'; return ex === (iconSet.matched ?? 0) ? ' by exact path geometry.' : ` (${ex} by exact path geometry, rest by feature similarity).`; })()}</p>
      ${['icon', 'logo', 'illustration', 'decoration'].map((k) => byKind(k).length ? `
        <h4 class="mono muted" style="margin:14px 0 6px">${k}s ×${byKind(k).reduce((a, s) => a + s.count, 0)}</h4>
        <div class="icongrid">${byKind(k).map((s) => `
          <div class="iconcell${k === 'icon' ? '' : ' wide'}" title="${esc(s.set_name || s.id)} · ×${s.count} · ${esc(s.where || '')}${s.set_guess && s.set_guess !== 'unknown' ? ` · ${esc(s.set_guess)} ${s.set_score}` : ''}">
            ${s.file ? `<img loading="lazy" data-opt src="${file(s.file)}" alt="">` : '<span class="muted">no file</span>'}
            <span>${esc(s.set_name || s.id)} ×${s.count}</span>
          </div>`).join('')}
        </div>` : '').join('')}
    </div>${fig(`${site} · svg`, 'gallery by kind; title gives set guess + score')}</figure>
    ${(gfx.images || []).length ? `<figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Images</h3>
      ${(gfx.images || []).slice(0, 40).map((im) => `
        <div class="imgrow">
          ${im.file ? `<a href="${file(im.file)}" target="_blank" rel="noopener"><img loading="lazy" data-opt src="${file(im.file)}" alt=""></a>` : '<span class="muted">not saved</span>'}
          <div><p class="mono" style="margin:0"><b>${esc(im.role)}</b> · ${im.rendered ? im.rendered.join('×') : '?'} px${im.aspect ? ` · ${im.aspect}:1` : ''}${im.bytes ? ` · ${(im.bytes / 1024).toFixed(1)} KB` : ''}</p>
          <p class="mono muted" style="font-size:11.5px;margin:4px 0">${swatches(im.colors)} ${(im.treatments || []).join(' · ') || 'no treatment'}${im.alt ? ` · alt "${esc(im.alt)}"` : ''}${im.repeat ? ` · repeat ${esc(im.repeat)}` : ''}</p>
          <p class="mono muted" style="font-size:10.5px;margin:0;overflow-wrap:anywhere">${esc(im.src)}</p></div>
        </div>`).join('')}
      ${(gfx.images || []).length > 40 ? `<p class="mono muted">+ ${(gfx.images || []).length - 40} more (see graphics.json)</p>` : ''}
    </div>${fig(`${site} · images`, 'role, rendered size, dominant colours, treatment, source')}</figure>` : ''}
    ${(gfx.gradients || []).length ? `<figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Gradients</h3>
      ${(gfx.gradients || []).map((g) => `
        <div class="gradrow">
          ${g.crop ? `<img loading="lazy" data-opt src="${file(g.crop)}" alt="">` : ''}
          <div class="gradre" style="background:${esc(g.css)}" title="re-rendered from parsed stops"></div>
          <div class="mono" style="font-size:11.5px"><b>${esc(g.type)}${g.repeating ? ' repeating' : ''}</b> · ${esc(g.where)}${g.bbox ? ` · ${g.bbox.slice(2).join('×')} px` : ''}<br>
          <span class="muted">${g.stops.map((s) => `${s.hex}${s.positions.length ? ' ' + s.positions.join(' ') : ''}${s.cluster && s.cluster !== s.hex ? ' → ' + s.cluster : ''}`).join(' · ')}</span></div>
        </div>`).join('')}
    </div>${fig(`${site} · gradients`, 'left: original crop · right: re-rendered from parsed stops')}</figure>` : ''}
    ${(gfx.textures || []).length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Textures</h3><table class="meta">${(gfx.textures || []).map((t) => `<tr><th>${esc(t.type)}</th><td class="mono">${esc([t.baseFrequency && `freq ${t.baseFrequency}`, t.octaves && `${t.octaves} octaves`, t.scale && `scale ${t.scale}`, t.repeat && `repeat ${t.repeat}`, t.blend && `blend ${t.blend}`].filter(Boolean).join(' · ') || '—')}</td></tr>`).join('')}</table></div>${fig(`${site} · textures`, 'turbulence, tiles, patterns')}</figure>` : ''}
    ${(gfx.fonts || []).length ? `<figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Fonts</h3>
      ${(gfx.fonts || []).map((f) => `
        <div class="specimen" style="font-family:'DE-${esc(f.id)}',sans-serif">
          <div style="font-size:30px;line-height:1.2">Ag ${esc(f.family)}</div>
          <div class="mono muted" style="font-size:11.5px;margin-top:6px;font-family:var(--mono)">${Object.entries(f.axes || {}).map(([k, v]) => `${k} ${Array.isArray(v) ? v.join('–') : v}`).join(' · ') || 'static'} · ${esc(f.display || 'auto')} · status ${esc(f.status)}${f.weights_loaded?.length ? ` · loaded ${f.weights_loaded.map(esc).join(', ')}` : ''}<br><span style="overflow-wrap:anywhere">${esc(f.src || 'no file saved')}</span> · reference only, never ship</div>
        </div>`).join('')}
    </div>${fig(`${site} · fonts`, 'specimens in the captured faces; licence judged by the agent')}</figure>` : ''}
    ${((gfx.canvas || []).length || (gfx.lottie || []).length || (gfx.rive || []).length) ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Canvas / Lottie / Rive</h3><table class="meta">
      ${(gfx.canvas || []).map((c) => `<tr><th>canvas ${esc(c.id)}</th><td class="mono">${c.size.join('×')} · ${esc(c.summary)}</td></tr>`).join('')}
      ${(gfx.lottie || []).map((l) => `<tr><th>lottie ${esc(l.id)}</th><td class="mono">${l.frames} frames · ${l.layers} layers · ${l.file ? `<a href="${file(l.file)}">file</a>` : `file not saved`}</td></tr>`).join('')}
      ${(gfx.rive || []).map((r) => `<tr><th>rive ${esc(r.id)}</th><td class="mono"><a href="${file(r.file)}">file</a></td></tr>`).join('')}
    </table></div>${fig(`${site} · motion assets`, 'presence only — phase 7 replays them')}</figure>` : ''}
    ${(gfx.notes || []).length ? `<p class="mono muted" style="font-size:11.5px">notes: ${gfx.notes.map(esc).join(' · ')}</p>` : ''}`;
}

/* ---------------- canvas ---------------- */
async function viewCanvas(site, nav) {
  figNo = 0;
  let gfx = null;
  try { gfx = await api(`/api/sites/${encodeURIComponent(site)}/file?path=${encodeURIComponent('graphics.json')}`); }
  catch { app.innerHTML = `<h1>${esc(site)} · canvas</h1>${nav}<p>No graphics yet for ${esc(site)} — capture the site first.</p>`; return; }
  if (gfx.phase === 0 || !('canvas' in gfx)) {
    app.innerHTML = `<h1>${esc(site)} · canvas</h1>${nav}<p>Capture predates phase 7 — re-capture for canvas, WebGL, Lottie and Rive.</p>`;
    return;
  }
  const file = (rel) => `/api/sites/${esc(site)}/file?path=${encodeURIComponent(rel)}`;
  const canvases = gfx.canvas || [], webgl = gfx.webgl || [];
  const lottie = gfx.lottie || [], rive = gfx.rive || [];
  // F45: GPU draw counts ride several shapes; show whichever is present.
  // F56: program-level totals are page-wide (one counter for the page);
  // canvas entries carry drawScope ('canvas' own vs 'page' fallback).
  const drawsText = (o) => {
    if (!o) return '';
    if (typeof o.draws === 'string') return o.draws;
    const d = (o.draws && typeof o.draws === 'object') ? o.draws : o;
    const num = (v) => (typeof v === 'number' && isFinite(v) ? v.toLocaleString('en-US') : null);
    const a = num(d.drawArrays ?? d.arrays) ?? num(o.drawArrays);
    const e = num(d.drawElements ?? d.elements) ?? num(o.drawElements);
    if (a == null && e == null) return '';
    const scope = o.drawScope === 'canvas' ? '' : ' page-wide';
    return `drawArrays ${a ?? '\u2014'} \u00b7 drawElements ${e ?? '\u2014'}${scope}`;
  };
  // F56: per-frame draw counts for a WebGL canvas. Own rec counts divide by
  // draw frames; old page-wide fallbacks print as totals with their scope.
  const drawsPerFrame = (c) => {
    const d = c.draws || {};
    const has = (d.drawArrays || 0) + (d.drawElements || 0) > 0;
    if (!has) return Object.entries(c.byType || {}).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(' · ') || '—';
    if (c.drawScope === 'canvas' && (c.frames || 0) > 0) {
      const a = (d.drawArrays || 0) / c.frames, e = (d.drawElements || 0) / c.frames;
      const f = (v) => String(Math.round(v * 10) / 10);
      return `drawArrays ${f(a)} · drawElements ${f(e)} / frame`;
    }
    return drawsText(c);
  };
  const hist = (bins) => {
    const b = bins || [];
    const mx = Math.max(1, ...b);
    return `<span class="lhist" title="line-length histogram, 20 px bins">${b.map((v, i) => `<i style="height:${Math.max(2, Math.round(v / mx * 28))}px" title="${i * 20}–${i === b.length - 1 ? '+' : (i + 1) * 20}px: ${v}"></i>`).join('')}</span>`;
  };
  app.innerHTML = `<h1>${esc(site)} · canvas</h1>${nav}
    <p class="lede">${canvases.length} canvas${canvases.length === 1 ? '' : 'es'} · ${webgl.length} WebGL program${webgl.length === 1 ? '' : 's'}${gfx.three ? ' · THREE scene summarized' : ''} · ${lottie.length} Lottie · ${rive.length} Rive. Canvas motion is drawn by code: summaries + frame sheets, never a replayable timeline.</p>
    ${canvases.length ? canvases.map((c) => {
      const isGL = /webgl/i.test(c.kind || '');
      const hasDraws = ((c.draws?.drawArrays || 0) + (c.draws?.drawElements || 0)) > 0;
      // F56: a WebGL canvas with draws never reads "0 draw frames" — its
      // own per-frame counts (or labelled page-wide totals) are the title.
      // 2D-only rows (composite ops, line lengths) hide for WebGL.
      const frameNote = (isGL && hasDraws)
        ? `${((c.draws.drawArrays || 0) + (c.draws.drawElements || 0)).toLocaleString('en-US')} draws${c.drawScope === 'canvas' ? ` · ${(c.frames || 0).toLocaleString('en-US')} draw frames` : ' page-wide'}`
        : `${c.frames || 0} draw frames`;
      return `
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">canvas ${esc(c.id)} <span class="mono muted">· ${c.size.join('×')} px · ${esc(c.kind || '2d')} · ${frameNote}</span></h3>
      <p class="mono" style="font-size:12px">${esc(c.summary || '')}</p>
      ${c.frames_file ? `<div class="shotwrap" style="max-height:320px;overflow:auto"><img loading="lazy" data-opt class="shot" src="${file(c.frames_file)}" alt="frame sheet for ${esc(c.id)}"></div>${c.transparent ? `<p class="mono muted" style="font-size:11px">${((c.frames | 0) > 0) ? 'canvas over page (transparent background)' : 'region behind a transparent canvas'}</p>` : ''}` : '<p class="mono muted">no frame sheet</p>'}
      <table class="meta">
        <tr><th>draw calls / frame</th><td class="mono">${isGL && hasDraws ? esc(drawsPerFrame(c)) : (Object.entries(c.byType || {}).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(' · ') || '—')}</td></tr>
        ${(!isGL) ? `<tr><th>composite ops</th><td class="mono">${Object.entries(c.compOps || {}).map(([k, v]) => `${k} ×${v}`).join(' · ') || (c.frames ? 'source-over only' : 'no draws observed')}</td></tr>` : ``}
        ${(!isGL) ? `<tr><th>line lengths</th><td class="mono">${c.lineDist?.n ? `n=${c.lineDist.n} mean=${c.lineDist.mean}px ${hist(c.lineDist.bins)}` : 'no lines drawn'}</td></tr>` : ``}
      </table>
    </div>${fig(`${site} · ${c.id}`, 'measured summary + region frame sheet')}</figure>`; }).join('') : '<p class="muted">No canvases on this page.</p>'}
    ${webgl.length ? webgl.map((w) => {
      // F45: .vert + .frag shown together; deduped programs carry count/ids.
      const vert = (w.shaders || []).find((s) => s.endsWith('.vert'));
      const frag = (w.shaders || []).find((s) => s.endsWith('.frag'));
      const pair = [vert, frag].filter(Boolean);
      const shown = pair.length ? pair : (w.shaders || []).slice(0, 2);
      return `
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">shader ${esc(w.id)}${w.count > 1 ? ` \u00d7${w.count}` : ''} <span class="mono muted">\u00b7 uniforms: ${(w.uniforms || []).join(', ') || 'none captured'}${w.hasTime ? ' \u00b7 time-like uniform live' : ''}</span></h3>
      ${Array.isArray(w.ids) && w.ids.length > 1 ? `<p class="mono muted" style="font-size:11.5px">programs: ${w.ids.map(esc).join(', ')}</p>` : ''}
      ${drawsText(w) ? `<p class="mono" style="font-size:12px">gpu draws: ${drawsText(w)}</p>` : ''}
      ${shown.length ? `<p>${shown.map((s) => `<a class="btn" href="${file(s)}" target="_blank" rel="noopener">${esc(s.split('/').pop())}</a>`).join(' ')}</p>
      <details><summary class="mono muted">shader source (${shown.map((s) => esc(s.split('/').pop())).join(' + ')})</summary>${shown.map((s) => `<p class="mono muted" style="font-size:11px;margin:8px 0 2px">${esc(s.split('/').pop())}</p><pre class="mono shsrc" data-src="${esc(s)}">loading\u2026</pre>`).join('')}</details>` : '<p class="mono muted">no shader files saved</p>'}
      ${Object.entries(w.timeSamples || {}).map(([n, s]) => `<p class="mono muted" style="font-size:11.5px">${esc(n)}: ${s.length} samples, ${s.length ? `${s[0][1]} \u2192 ${s[s.length - 1][1]}` : '\u2014'}</p>`).join('')}
    </div>${fig(`${site} \u00b7 ${w.id}${w.count > 1 ? ` \u00d7${w.count}` : ''}`, 'GLSL saved from shaderSource; time-like uniform values per frame')}</figure>`; }).join('') : ''}
    ${gfx.three ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Three.js</h3><p class="mono" style="font-size:12px">${esc(gfx.three.summary || '')}</p></div>${fig(`${site} · three`, 'scene summary when a renderer is reachable')}</figure>` : ''}
    ${lottie.length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Lottie ×${lottie.length}</h3>
      ${lottie.map((l) => `<div class="lottierow"><div class="lottieslot" data-file="${esc(l.file)}"></div>
        <p class="mono muted" style="font-size:11.5px">v${esc(l.version || '?')} · ${l.frames} frames · ${l.layers} layers · ${l.file ? `<a href="${file(l.file)}">file</a>` : `file not saved`} · ${esc(l.src || '')}</p></div>`).join('')}
    </div>${fig(`${site} · lottie`, 'played with vendored lottie-web 5.12.2 (MIT, Bodymovin)')}</figure>` : ''}
    ${rive.length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Rive ×${rive.length}</h3><table class="meta">
      ${rive.map((r) => `<tr><th>${esc(r.id)}</th><td class="mono">${r.file ? `<a href="${file(r.file)}">file</a>` : `file not saved`} · ${typeof r.bytes === "number" ? `${(r.bytes / 1024).toFixed(1)} KB` : "size unknown"} · state machine names need the Rive runtime</td></tr>`).join('')}
    </table></div>${fig(`${site} · rive`, 'files saved from network bodies')}</figure>` : ''}
    ${(gfx.notes || []).filter((n) => /canvas|rive|particle/i.test(n)).map((n) => `<p class="mono muted" style="font-size:11.5px">note: ${esc(n)}</p>`).join('')}`;
  // Shader sources on demand (they can be long).
  document.querySelectorAll('pre.shsrc').forEach((pre) => {
    const src = pre.dataset.src;
    if (!src) { pre.textContent = '(not saved)'; return; }
    fetch(file(src)).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); }).then((t) => { pre.textContent = t.slice(0, 6000); }).catch(() => { pre.textContent = '(not saved)'; });
  });
  // Lottie playback, vendored (no CDN, no captured code in the chrome).
  if (lottie.length) {
    try {
      if (!window.lottie) {
        await new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = '/vendor/lottie.min.js';
          s.onload = res; s.onerror = rej;
          document.head.appendChild(s);
        });
      }
      document.querySelectorAll('.lottieslot').forEach((slot) => {
        try {
        if (!slot.dataset.file) { slot.innerHTML = '<p class="muted">file not saved</p>'; return; }
          window.lottie.loadAnimation({
            container: slot, renderer: 'svg', loop: true, autoplay: true,
            path: file(slot.dataset.file),
          });
        } catch { slot.innerHTML = '<p class="muted">player failed</p>'; }
      });
    } catch { document.querySelectorAll('.lottieslot').forEach((s) => { s.innerHTML = '<p class="muted">player unavailable</p>'; }); }
  }
}

/* ---------------- design ---------------- */
async function viewDesign(site, nav) {
  figNo = 0;
  let data;
  try { data = await api(`/api/sites/${encodeURIComponent(site)}/design`); }
  catch (e) {
    app.innerHTML = `<h1>${esc(site)} · design</h1>${nav}<p class="bad mono">${esc(e.message)}</p>`;
    return;
  }
  const { designMd, validation } = data;
  const probs = validation?.problems || [];
  const bodyOnly = String(designMd).replace(/^---[\s\S]*?---\r?\n?/, '');
  // F48: frontmatter palette feeds the {colors.x} swatch chips in renderMd.
  designColorHex = new Map();
  const fm = String(designMd).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) for (const m of fm[1].matchAll(/^  ([A-Za-z0-9_-]+):\s*["']?(#[0-9a-fA-F]{3,8})["']?\s*$/gm)) designColorHex.set(m[1], m[2]);
  const byLine = new Map();
  for (const p of probs) {
    if (!byLine.has(p.line)) byLine.set(p.line, []);
    byLine.get(p.line).push(p);
  }
  const rawLines = String(designMd).split('\n');
  const raw = rawLines.map((ln, i) => {
    const ps = byLine.get(i + 1) || [];
    return `<div class="rawline${ps.length ? ' bad' : ''}"><span class="lineno">${i + 1}</span><span>${esc(ln) || ' '}${ps.length ? ` <b>← ${ps.map((p) => esc(p.value)).join(', ')}</b>` : ''}</span></div>`;
  }).join('');
  app.innerHTML = `<h1>${esc(site)} · design</h1>${nav}
    <p>${validation?.ok
      ? '<span class="badge ok">validate clean</span>'
      : `<span class="badge bad">validate: ${probs.length} problem(s)</span>`}
      <button type="button" id="revalidate" style="margin-left:12px">Validate</button></p>
    <figure class="plate"><div class="plate-body reportwrap">${renderMd(bodyOnly)}</div>${fig(`${site} · DESIGN.md`, 'rendered from the agent pass')}</figure>
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Raw + validator</h3>
      <div class="rawdesign mono">${raw}</div>
      ${probs.length ? `<ul>${probs.map((p) => `<li class="bad mono">line ${p.line}: ${esc(p.value)} — ${esc(p.reason)}</li>`).join('')}</ul>` : '<p class="mono muted">every value measured. publish when ready.</p>'}
    </div>${fig(`${site} · validation`, probs.length ? `${probs.length} invented value(s) highlighted on their lines` : 'clean')}</figure>
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Publish</h3>
      <p class="mono muted" style="font-size:11.5px">copies DESIGN.md to a directory (server default <code>$DESIGN_ENGINE_PUBLISH_DIR</code>). refuses unless validate passes; never overwrites without the force equivalent.</p>
      <div class="pubrow">
        <label class="mono" for="pubto" style="font-size:12px">to</label>
        <input id="pubto" type="text" placeholder="server default">
        <label class="mono overw" style="font-size:12px"><input id="pubforce" type="checkbox"> overwrite</label>
        <button type="button" id="pubbtn" class="primary">Publish</button>
      </div>
      <p class="mono" id="pubmsg" style="font-size:12px"></p>
    </div>${fig(`${site} · publish`, 'confirm + force equivalent')}</figure>`;
  document.getElementById('revalidate').addEventListener('click', () => viewDesign(site, nav));
  document.getElementById('pubbtn').addEventListener('click', async () => {
    const to = document.getElementById('pubto').value.trim();
    const force = document.getElementById('pubforce').checked;
    const dest = to || 'the server default directory';
    if (!window.confirm(`Publish ${site} DESIGN.md to ${dest}${force ? ' (OVERWRITE if it exists)' : ''}?`)) return;
    const msg = document.getElementById('pubmsg');
    msg.textContent = 'publishing…';
    try {
      const r = await api(`/api/sites/${encodeURIComponent(site)}/publish`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: to || null, force }),
      });
      msg.innerHTML = `<span class="ok">published ${esc(r.dest)}</span>`;
    } catch (e) { msg.innerHTML = `<span class="bad">refused: ${esc(e.message)}</span>`; }
  });
}

/* ---------------- motion ---------------- */
async function viewMotion(site, nav) {
  figNo = 0;
  let mo = null;
  try { mo = await api(`/api/sites/${esc(site)}/file?path=${encodeURIComponent('motion.json')}`); }
  catch { app.innerHTML = `<h1>${esc(site)} · motion</h1>${nav}<p>No motion yet for ${esc(site)} — capture the site first.</p>`; return; }
  if (!mo || mo.phase === 0 || !mo.animations) {
    app.innerHTML = `<h1>${esc(site)} · motion</h1>${nav}<p>Capture predates phase 4 — re-capture for the animation inventory, triggers and replay.</p>`;
    return;
  }
  const anims = mo.animations || [];
  const groups = new Map();
  // F57: old captures carry unrounded durations (0.6729618882509409s);
  // the engine rounds new data, the view rounds what it prints.
  const fmtD = (v) => (typeof v === 'number' && isFinite(v) ? String(Math.round(v * 1000) / 1000) : v);
  for (const a of anims) {
    const t = a.trigger?.type || 'unknown';
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(a);
  }
  const trigLine = (a) => {
    const t = a.trigger || {};
    if (t.type === 'load') return `load @${Math.max(0, t.at ?? 0)}s`;
    if (t.type === 'loop') return `loop · period ${fmtD(t.period ?? a.duration) ?? '?'}s`;
    if (t.type === 'hover' || t.type === 'focus') return `${t.type} · ${esc(t.via || 'forced')}`;
    if (t.type === 'scroll-enter') return `scroll-enter @${t.at}px`;
    if (t.type === 'scroll-linked') {
      const st = t.scrollTrigger ? ` · ST ${t.scrollTrigger.start ?? '?'}→${t.scrollTrigger.end ?? '?'}` : '';
      const js = t.js ? ' · js map' : '';
      return `scroll-linked${t.keyframes ? ` · ${esc(t.keyframes)}` : ''}${st}${js}`;
    }
    if (t.type === 'click') return 'click';
    if (t.type === 'unknown' && t.at != null) return `unclassified @${t.at}s`;
    return esc(t.type || 'unknown');
  };
  // F47: repeated selectors collapse to `sel ×n`; stagger prints only what
  // the engine measured (no "from ?"); CSS transitions are labelled as such.
  const selLine = (a) => {
    const m = new Map();
    for (const t of a.targets || []) { const s = t.selector || '?'; m.set(s, (m.get(s) || 0) + 1); }
    if (!m.size) return 'no target';
    const parts = [...m.entries()].map(([s, n]) => (n > 1 ? `${s} ×${n}` : s));
    return parts.slice(0, 4).join(', ') + (parts.length > 6 ? ` +${parts.length - 4} more` : '');
  };
  const stagLine = (a) => {
    const s = a.stagger;
    if (!s) return '';
    const bits = [`stagger each ${fmtD(s.each)}s`, `×${s.count ?? '?'}`];
    if (s.order) bits.push(s.order);
    if (s.from) bits.push(`from ${s.from}`);
    if (s.verified) bits.push(`verified ${s.verified}`);
    return bits.join(' · ');
  };
  const noTracks = (a) => {
    if (a.source === 'raf') return `JS-sampled \u00b7 ${a.samples?.length ?? 0} recorder samples`;
    if (a.source === 'transition') return `transition \u00b7 ${a.easing || a.easingRaw || '?'}`;
    return `${a.source} \u00b7 no keyframe tracks${a.timing && a.timing !== 'declared-only' ? ` (${a.timing})` : ''}`;
  };

  const effDur = (a) => (a.sampledMs ? a.sampledMs / 1000 : a.duration) || 0;
  const maxT = Math.max(0.001, ...anims.map((a) => (a.delay || 0) + effDur(a)));
  const bar = (a) => {
    const d = effDur(a), dl = a.delay || 0;
    if (!d) return '<span class="mono muted">—</span>';
    const l = (dl / maxT * 100).toFixed(1), w = Math.max(2, d / maxT * 100).toFixed(1);
    return `<span class="tlbar" title="delay ${fmtD(dl)}s · duration ${fmtD(d)}s${a.sampledMs ? ` · fitted window of ${fmtD(a.duration)}s loop` : ''}"><i style="left:${l}%;width:${w}%"></i></span>`;
  };
  const easeSvg = (decl, e) => {
    const curve = (p) => {
      const [x1, y1, x2, y2] = p;
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        // cubic-bezier sample (CSS definition, y = progress)
        const mt = 1 - t;
        const x = 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t;
        const y = 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t;
        pts.push(`${(x * 60).toFixed(1)},${(40 - y * 40).toFixed(1)}`);
      }
      return pts.join(' ');
    };
    const fp = e?.p, dp = decl?.p;
    if (Array.isArray(fp) && fp.length === 4) {
      const fit = `<polyline points="${curve(fp)}" fill="none" stroke="currentColor" stroke-width="1.5"/>`;
      const dec = (Array.isArray(dp) && dp.length === 4 && dp.join() !== fp.join())
        ? `<polyline points="${curve(dp)}" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="3 2" opacity="0.55"/>` : '';
      const err = (e?.err != null) ? `<div class="mono muted" style="font-size:10px">fitted err ${e.err}</div>` : '';
      return `<svg class="easeplot" viewBox="0 0 60 40" role="img" aria-label="fitted vs declared easing curve">${dec}${fit}</svg>${err}`;
    }
    if (e?.type === 'spring') return `<span class="mono">spring k=${e.k} d=${e.d}</span><div class="mono muted" style="font-size:10px">fitted err ${e.err ?? '?'}</div>`;
    if (e?.type === 'steps') return `<span class="mono">steps(${e.steps})</span><div class="mono muted" style="font-size:10px">err ${e.err ?? 0}</div>`;
    if (e?.type === 'sampled') return `<span class="mono muted">sampled · replay from keys below</span>`;
    if (e?.type === 'linear' && Array.isArray(e.points)) return `<span class="mono muted">linear() · ${e.points.length} pts · err ${e.err ?? '?'}</span>`;
    if (Array.isArray(dp) && dp.length === 4) return `<svg class="easeplot" viewBox="0 0 60 40" role="img" aria-label="declared easing curve"><polyline points="${curve(dp)}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><div class="mono muted" style="font-size:10px">declared-only</div>`;
    return `<span class="mono muted">${esc(e?.type || decl?.type || '?')}</span>`;
  };
  const scrollSpark = (map) => {
    if (!Array.isArray(map) || map.length < 2) return '';
    const xs = map.map(([x]) => x), vs = map.map(([, v]) => v).filter((v) => typeof v === 'number' && isFinite(v));
    if (!vs.length) return '';
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const v0 = Math.min(...vs), v1 = Math.max(...vs);
    const px = (x) => (x1 > x0 ? (x - x0) / (x1 - x0) * 116 + 2 : 60);
    const py = (v) => (v1 > v0 ? 26 - (v - v0) / (v1 - v0) * 22 : 15);
    const pts = map.filter(([, v]) => typeof v === 'number' && isFinite(v))
      .map(([x, v]) => `${px(x).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
    return `<svg viewBox="0 0 120 30" role="img" aria-label="value against scrollY map" style="width:120px;height:30px;border:1px solid var(--line)"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
  };
  const kfTable = (a) => (a.tracks || []).map((t) => {
    const segs = t.segments ? t.segments.map((s) => `[${s.from}–${s.to}] ${s.easing?.type === 'cubic-bezier' ? `cubic-bezier(${s.easing.p.join(', ')})` : esc(s.easing?.type || '?')} err ${s.easing?.err ?? '?'}`).join('<br>') : '';
    return `
    <tr><th>${esc(t.prop)}${t.unit ? ` (${esc(t.unit)})` : ''}</th>
    <td class="mono">${t.keys.map((k) => `[${k[0]}, ${typeof k[1] === 'number' ? k[1] : esc(k[1])}]`).join(' ')}</td>
    <td>${easeSvg(t.declared, t.easing)}${segs ? `<div class="mono muted" style="font-size:10px">${segs}</div>` : ''}<div class="mono muted" style="font-size:10px">timing ${esc(a.timing || 'declared-only')}</div></td></tr>`;
  }).join('');
  app.innerHTML = `<h1>${esc(site)} · motion</h1>${nav}
    <p class="lede">${anims.length} animations · ${(mo.scroll_linked || []).length} scroll-linked · keyframes ${(mo.keyframes?.used || []).length} used / ${(mo.keyframes?.unused || []).length} unused · reduced motion ${mo.global?.reduced_motion_respected ? 'respected' : 'no observable change'}.</p>
    ${[...groups.entries()].map(([t, list], gi) => {
      // F47: unsampled raf loops fold into one line; groups show the top 10.
      const isZero = (a) => a.source === 'raf' && !(a.samples?.length) && !(a.tracks?.length);
      const rafZero = list.filter(isZero);
      const rest = list.filter((a) => !isZero(a));
      const rowHtml = (a) => {
        // Essence line for the collapsed details: the classification at a glance.
        const essence = [
          a.stagger ? `stagger ×${a.stagger.count ?? '?'}` : '',
          a.repeat ? `repeat ×${a.repeat.count ?? '?'}${a.repeat.period != null ? ` every ${fmtD(a.repeat.period)}s` : ''}` : '',
          (a.tracks || []).length ? `tracks (${a.tracks.length})` : 'no tracks',
          a.trigger?.type === 'scroll-enter' ? `thr ${a.trigger.threshold ?? '?'}${a.trigger.confirmed === false ? ' unconfirmed' : ''}` : '',
          a.scrollMap ? 'scroll map' : '',
          a.source === 'gsap' ? `gsap ${a.easing?.gsap || a.easing?.type || ''}`.trim() : '',
          a.source === 'raf' ? 'JS-sampled' : '',
        ].filter(Boolean).join(' · ');
        return `
      <div class="mrow">
        <p style="margin:0"><b class="mono">${esc(a.id)}</b> <span class="mono muted">${esc(a.source)} · ${trigLine(a)} · ${esc(selLine(a))}${new Set((a.targets || []).map((t) => t.selector)).size > 1 && a.count > 1 ? ` · ×${a.count} total` : ``}</span></p>
        <div class="tltrack"><span class="mono muted" style="font-size:10.5px">delay ${fmtD(a.delay ?? 0)}s · dur ${fmtD(a.duration) ?? '—'}s</span>${bar(a)}</div>
        <details><summary class="mono muted">${esc(essence)}</summary>
        ${a.source === 'gsap' ? `<div class="mono muted" style="font-size:10.5px">gsap ease ${esc(a.easing?.gsap || a.easing?.type || '?')} · dur ${a.duration ?? '?'}s · delay ${a.delay ?? 0}s${a.trigger?.scrollTrigger ? ` · ScrollTrigger ${a.trigger.scrollTrigger.start ?? '?'}→${a.trigger.scrollTrigger.end ?? '?'}` : ''}</div>` : ''}
        ${a.stagger ? `<div class="mono muted" style="font-size:10.5px">${stagLine(a)}</div>` : ``}
        ${a.repeat ? `<div class="mono muted" style="font-size:10.5px">repeat ×${a.repeat.count ?? '?'}${a.repeat.period != null ? ` · every ${fmtD(a.repeat.period)}s` : ''}</div>` : ``}
        ${a.scrollMap ? `<div class="mono muted" style="font-size:10.5px">scroll map · ${a.scrollMap.length} pts · range ${(a.scrollRange || []).join('–')}${a.timing === 'beginframe' ? ' · fitted' : ''}</div>${scrollSpark(a.scrollMap)}` : ''}
        ${(a.tracks || []).length ? `<table class="meta motionkf">${kfTable(a)}</table>` : `<p class="mono muted" style="font-size:11px">${noTracks(a)}</p>`}
        </details>
      </div>`;
      };

      const shown = rest.slice(0, 6), extra = rest.slice(6);
      const tlabel = t === 'unknown' ? 'unclassified' : t;
      return `
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">${esc(tlabel)} <span class="mono muted" style="font-weight:400">· ${list.length}</span></h3>
      ${rafZero.length ? `<p class="mono muted" style="font-size:11.5px" title="${esc(rafZero.map((a) => a.id).join(', '))}">${rafZero.length} JS loop${rafZero.length === 1 ? '' : 's'} not sampled (no recorder samples — run the frames stage to fit): ${rafZero.slice(0, 8).map((a) => esc(a.id)).join(', ')}${rafZero.length > 8 ? ` · +${rafZero.length - 8} more` : ''}</p>` : ''}
      ${shown.map((a) => rowHtml(a)).join('')}
      ${extra.length ? `<div class="hide" data-more="${gi}">${extra.map((a) => rowHtml(a)).join('')}</div><button type="button" class="btn" data-showall="${gi}">show all ${rest.length} (${extra.length} more)</button>` : ''}
</div>${fig(`${site} · ${tlabel}`, `${list.length} animation(s)${rafZero.length ? ` · ${rafZero.length} unsampled loop(s) folded` : ``}`)}</figure>`; }).join('')}

    ${(mo.scroll_linked || []).length ? `<figure class="plate"><div class="plate-body"><h3 style="margin-top:0">Scroll-linked</h3><table class="meta">
      ${(mo.scroll_linked || []).map((s) => `<tr><th>${esc(s.id)}</th><td class="mono">${esc(s.prop)} · ${(s.map || []).length} pts · range ${(s.scrollRange || []).join('–')} · ${esc(s.target?.selector || '')} · ${esc(s.source || 'css')}</td><td>${scrollSpark(s.map)}</td></tr>`).join('')}
    </table></div>${fig(`${site} · scroll-linked`, 'value vs scrollY maps, not durations')}</figure>` : ''}
    <figure class="plate"><div class="plate-body">
      <h3 style="margin-top:0">Replay <span class="mono muted" style="font-weight:400">· WAAPI on a stand-in box from motion.json tracks</span></h3>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
        <label class="mono" style="font-size:12px">animation <select id="moreplay-sel">${anims.map((a, i) => `<option value="${i}">${esc(a.id)}</option>`).join('')}</select></label>
        <button type="button" id="moreplay-play" class="btn">play</button>
        <label class="mono" style="font-size:12px">speed <input type="range" id="moreplay-speed" min="0.1" max="1" step="0.1" value="1" style="width:110px;vertical-align:middle"> <span id="moreplay-speedv">1×</span></label>
        <label class="mono" style="font-size:12px">scrub <input type="range" id="moreplay-scrub" min="0" max="1000" step="1" value="0" style="width:140px;vertical-align:middle"></label>
      </div>
      <div class="replaystage"><div id="moreplay-box"></div></div>
      <p class="mono muted" id="moreplay-meta" style="font-size:11px"></p>
    </div>${fig(`${site} · replay`, 'stand-in box, tracks only — no site styles')}</figure>
    ${(mo.notes || []).length ? `<p class="mono muted" style="font-size:11.5px">notes: ${mo.notes.map(esc).join(' · ')}</p>` : ''}`;
  // F47: collapsed groups reveal the rest on demand.
  document.querySelectorAll('button[data-showall]').forEach((b) => b.addEventListener('click', () => {
    const more = b.parentElement.querySelector(`[data-more="${b.dataset.showall}"]`);
    if (more) more.classList.remove('hide');
    b.remove();
  }));
  // --- WAAPI replay on the stand-in box ---
  const box = document.getElementById('moreplay-box');
  const sel = document.getElementById('moreplay-sel');
  const playBtn = document.getElementById('moreplay-play');
  const speed = document.getElementById('moreplay-speed');
  const speedv = document.getElementById('moreplay-speedv');
  const meta = document.getElementById('moreplay-meta');
  let player = null;
  const trackKfs = (a) => {
    // motion.json normalized keys (0–1) → WAAPI keyframes.
    const byOff = new Map();
    for (const t of a.tracks || []) {
      for (const [at, v] of t.keys || []) {
        if (!byOff.has(at)) byOff.set(at, { offset: at });
        const val = typeof v === 'number' ? `${v}${t.unit || ''}` : v;
        const cur = byOff.get(at);
        if (['translateX', 'translateY', 'scaleX', 'scaleY', 'rotate'].includes(t.prop)) {
          cur._tr = cur._tr || {};
          cur._tr[t.prop] = val;
        } else cur[t.prop] = val;
      }
    }
    const kfs = [...byOff.values()].sort((x, y) => x.offset - y.offset);
    // Per-segment fitted easing on the keyframe that opens each interval
    // (WAAPI keyframe easing applies to the interval after the keyframe).
    const segOf = (t) => t.segments || [{ from: 0, to: 1, easing: t.easing }];
    for (const k of kfs) {
      const easings = (a.tracks || []).map((t) => {
        const s = segOf(t).find((sg) => Math.abs(sg.from - k.offset) < 1e-9);
        return s ? easeStr(a, { easing: s.easing }) : null;
      }).filter(Boolean);
      if (easings.length) k.easing = easings[0];
    }
    for (const k of kfs) {
      if (k._tr) {
        const tr = [];
        if (k._tr.translateX) tr.push(`translateX(${k._tr.translateX})`);
        if (k._tr.translateY) tr.push(`translateY(${k._tr.translateY})`);
        if (k._tr.scaleX || k._tr.scaleY) tr.push(`scale(${k._tr.scaleX || '1'}, ${k._tr.scaleY || k._tr.scaleX || '1'})`);
        if (k._tr.rotate) tr.push(`rotate(${k._tr.rotate})`);
        k.transform = tr.join(' ') || 'none';
        delete k._tr;
      }
    }
    return kfs;
  };
  const easeStr = (a, track) => {
    const e = track?.easing || a.tracks?.[0]?.easing;
    if (e?.type === 'cubic-bezier' && Array.isArray(e.p)) return `cubic-bezier(${e.p.join(', ')})`;
    if (e?.type === 'steps') return `steps(${e.steps || 2}${e.jump && e.jump !== 'end' ? `, ${e.jump}` : ''})`;
    return 'linear';
  };
  const describe = (a) => {
    const t0 = a.tracks?.[0];
    const e = t0?.easing, d = t0?.declared;
    const fit = e?.type === 'cubic-bezier' && Array.isArray(e.p) ? `cubic-bezier(${e.p.join(', ')})` : (e?.type || '?');
    const dec = d?.type === 'cubic-bezier' && Array.isArray(d.p) ? `cubic-bezier(${d.p.join(', ')})` : (d?.type || '—');
    const dur = fmtD(effDur(a));
    const durNote = a.sampledMs ? `${dur}s fitted window of ${fmtD(a.duration)}s loop` : `${fmtD(a.duration) ?? '—'}s`;
    meta.textContent = `${a.id} · delay ${fmtD(a.delay || 0)}s · duration ${durNote} · iterations ${a.iterations ?? 1} · fitted ${fit} (err ${e?.err ?? '?'}) vs declared ${dec} · timing ${a.timing || 'declared-only'}${a.frames ? ` · sheet ${a.frames}` : ''}`;
  };
  const stop = () => { try { player && player.cancel(); } catch {} player = null; playBtn.textContent = 'play'; };
  playBtn.addEventListener('click', () => {
    if (player) { try { player.pause(); } catch {} player = null; playBtn.textContent = 'play'; return; }
    const a = anims[Number(sel.value)];
    const kfs = trackKfs(a);
    if (!kfs.length) { meta.textContent = `${a.id}: no keyframe tracks to replay`; return; }
    const it = a.iterations === 'infinite' ? 3 : (a.iterations || 1);
    player = box.animate(kfs, { duration: effDur(a) * 1000 || 1000, delay: (a.delay || 0) * 1000, easing: easeStr(a), iterations: it, fill: 'both' });
    player.playbackRate = Number(speed.value);
    playBtn.textContent = 'pause';
    try { player.finished.then(() => { player = null; playBtn.textContent = 'play'; }).catch(() => {}); } catch {}
    describe(a);
  });
  sel.addEventListener('change', () => { stop(); describe(anims[Number(sel.value)]); });
  speed.addEventListener('input', () => { speedv.textContent = `${Number(speed.value).toFixed(1)}×`; if (player) player.playbackRate = Number(speed.value); });
  const scrub = document.getElementById('moreplay-scrub');
  const scrubTick = () => {
    if (!player || !scrub) return;
    try {
      const dur = effDur(anims[Number(sel.value)]) * 1000 || 1000;
      scrub.value = String(Math.round((player.currentTime || 0) / dur * 1000));
    } catch {}
  };
  let scrubRaf = 0;
  const scrubLoop = () => { scrubTick(); if (player) scrubRaf = requestAnimationFrame(scrubLoop); };
  scrub.addEventListener('input', () => {
    const a = anims[Number(sel.value)];
    const dur = effDur(a) * 1000 || 1000;
    const t = Number(scrub.value) / 1000 * dur;
    if (player) { try { player.currentTime = t; } catch {} }
    else {
      // No player yet: start paused at the scrub position (replay from fitted tracks).
      const kfs = trackKfs(a);
      if (!kfs.length) return;
      const it = a.iterations === 'infinite' ? 3 : (a.iterations || 1);
      player = box.animate(kfs, { duration: dur, delay: (a.delay || 0) * 1000, easing: easeStr(a, a.tracks?.[0]), iterations: it, fill: 'both' });
      try { player.pause(); player.currentTime = t; } catch {}
      player.playbackRate = Number(speed.value);
      playBtn.textContent = 'pause';
      scrubRaf = requestAnimationFrame(scrubLoop);
    }
  });
  describe(anims[0]);
}

async function route() {
  flash.textContent = '';
  const h = location.hash || '#/';
  const run = h.match(/^#\/run\/([^/]+)$/);
  const sub = h.match(/^#\/site\/([^/]+)\/(colors|type|layout|components|graphics|canvas|motion|design)$/);
  const site = h.match(/^#\/site\/([^/]+)$/);
  if (run) await viewRun(decodeURIComponent(run[1]));
  else if (sub) await viewSite(decodeURIComponent(sub[1]), sub[2]);
  else if (site) await viewSite(decodeURIComponent(site[1]), null);
  else await viewHome();
  const active = document.querySelector('.tabs [aria-selected="true"]');
  if (active) active.scrollIntoView({ inline: 'center', block: 'nearest' });
}
Ground.init();
window.addEventListener('hashchange', route);
route();
