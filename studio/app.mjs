// Studio UI: hash routes #/ #/run/<site> #/site/<site>. Vanilla, no build.
// Everything shown comes from the API (which reads out/<site>/ files).
// Captured files load only through <img>, never inlined.
const app = document.getElementById('app');
const flash = document.getElementById('flash');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, opts) {
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  const body = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new Error(body?.error || body || `HTTP ${r.status}`);
  return body;
}

// Minimal markdown render for our own report.md (headings, bold, code, lists).
function renderMd(md) {
  const lines = String(md || '').split('\n');
  let html = '', inList = false;
  const inline = (t) => esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  for (const line of lines) {
    const h = line.match(/^(#{1,3}) (.*)/);
    if (h) {
      if (inList) { html += '</ul>'; inList = false; }
      const lvl = h[1].length;
      html += `<h${lvl}>${inline(h[2])}</h${lvl}>`;
    } else if (/^- /.test(line)) {
      if (!inList) { html += '<ul class="stages">'; inList = true; }
      const item = inline(line.slice(2));
      const cls = /FAILED|failed|TRUNCATED|DISABLED/.test(line) ? ' class="bad"' : (/^All stages passed/.test(line) ? ' class="ok"' : '');
      html += `<li${cls}>${item}</li>`;
    } else if (!line.trim()) {
      if (inList) { html += '</ul>'; inList = false; }
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function badges(cap) {
  return `<span class="badge ${cap.settled ? 'ok' : 'bad'}">${cap.settled ? 'settled' : 'unsettled'}</span>` +
    `<span class="badge ${cap.ok ? 'ok' : 'bad'}">${cap.ok ? 'all stages passed' : 'has failures'}</span>`;
}

async function viewHome() {
  let caps = [];
  try { caps = await api('/api/captures'); } catch (e) { app.innerHTML = `<p class="bad">server error: ${esc(e.message)}</p>`; return; }
  app.innerHTML = `
    <h1>Captures</h1>
    <form class="capture" id="capform">
      <input type="url" id="capurl" required placeholder="https://example.com" size="40">
      <button type="submit">Capture</button>
    </form>
    <fieldset><legend>Coming with later phases (disabled)</legend>
      <label>Widths <input type="text" value="1440, 768, 375" disabled title="phase 1"></label>
      <label><input type="checkbox" disabled title="phase 1"> dark</label>
      <label>Stages <input type="text" value="all" disabled title="phase 8"></label>
    </fieldset>
    <div class="cards">
      ${caps.map((c) => `
        <div class="card">
          ${c.screenshot?.path ? `<a href="#/site/${esc(c.site)}"><img loading="lazy" src="/api/sites/${esc(c.site)}/file?path=${encodeURIComponent(c.screenshot.path)}" alt=""></a>` : '<p>no screenshot</p>'}
          <h3><a href="#/site/${esc(c.site)}">${esc(c.site)}</a></h3>
          <p>${badges(c)}</p>
          <p><small>${c.screenshot ? `${c.screenshot.width}×${c.screenshot.height}, ${c.screenshot.tiles} tiles` : ''} · ${c.animations ?? '?'} animations · ${esc(c.capturedAt || '')}</small></p>
          <p><a href="#/run/${esc(c.site)}">run / re-capture</a></p>
        </div>`).join('') || '<p>No captures yet. Paste a URL above.</p>'}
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
}

async function viewRun(site) {
  app.innerHTML = `<h1>Run: ${esc(site)}</h1><ul class="stages" id="stages"></ul><div class="log" id="log"></div>
    <p><button id="cancel">Cancel</button> <a href="#/site/${esc(site)}">site view</a></p>`;
  const stagesEl = document.getElementById('stages'), logEl = document.getElementById('log');
  const addStage = (e) => {
    let li = document.getElementById(`st-${e.name}`);
    if (e.phase === 'start' && !li) {
      li = document.createElement('li'); li.id = `st-${e.name}`; stagesEl.appendChild(li);
    }
    if (e.phase === 'end' && li) li.innerHTML = `${esc(e.name)}: <b class="${e.ok ? 'ok' : 'bad'}">${e.ok ? 'ok' : 'FAILED'}</b> (${e.ms} ms)${e.ok ? '' : ` — ${esc(e.error)}`}`;
    else if (e.phase === 'start' && li) li.textContent = `${e.name}: running…`;
  };
  const addLog = (msg) => { const d = document.createElement('div'); d.textContent = msg; logEl.appendChild(d); logEl.scrollTop = 1e9; };
  try {
    const run = await api(`/api/runs/${encodeURIComponent(site)}`);
    run.events.forEach((e) => { if (e.type === 'stage') addStage(e); else if (e.type === 'log') addLog(e.msg); });
    if (run.status !== 'running') { addLog(`finished: ${run.status}`); if (run.failures?.length) addLog(run.failures.join('\n')); return; }
  } catch (e) {
    // No run yet for this site: offer to start one from the site name.
    app.innerHTML = `<h1>Run: ${esc(site)}</h1><p>No run recorded. Start one from <a href="#/">home</a>.</p>`;
    return;
  }
  const es = new EventSource(`/api/runs/${encodeURIComponent(site)}/events`);
  es.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'stage') addStage(e);
    else if (e.type === 'log') addLog(e.msg);
    else if (e.type === 'done') { addLog(`finished: ${e.status}`); es.close(); }
  };
  es.onerror = () => { es.close(); };
  document.getElementById('cancel').addEventListener('click', async () => {
    try { await api(`/api/runs/${encodeURIComponent(site)}`, { method: 'DELETE' }); addLog('cancelling…'); }
    catch (e) { addLog(`cancel failed: ${e.message}`); }
  });
}

async function viewSite(site) {
  let ov;
  try { ov = await api(`/api/sites/${encodeURIComponent(site)}`); }
  catch (e) { app.innerHTML = `<p class="bad">${esc(e.message)}</p><p><a href="#/">back</a></p>`; return; }
  const shots = (ov.evidence || []).filter((f) => f.path.startsWith('evidence/page-'));
  const defaultShot = shots.find((f) => f.path.includes('page-1440')) || shots[0];
  let tokens = null;
  try { tokens = await api(`/api/sites/${esc(site)}/file?path=${encodeURIComponent('tokens.json')}`); } catch {}
  const tabs = tokens && tokens.colors ? ' | <a href="#/site/' + esc(site) + '/colors">colors</a> | <a href="#/site/' + esc(site) + '/type">type</a> | <a href="#/site/' + esc(site) + '/layout">layout</a>' : '';
  if (tokens && tokens.components) tabs += ' | <a href="#/site/' + esc(site) + '/components">components</a>';
  app.innerHTML = `
    <h1>${esc(site)}</h1>
    <p>${badges(ov)} <a href="#/run/${esc(site)}">re-capture</a>${tabs}</p>
    <div class="tabs" role="tablist">
      ${shots.map((f, i) => `<button data-f="${esc(f.path)}" aria-selected="${f === defaultShot}">${esc(f.path.split('/').pop().replace('page-', '').replace('.png', ''))}</button>`).join('')}
    </div>
    <div class="shotwrap"><img class="shot" id="shot" src="/api/sites/${esc(site)}/file?path=${encodeURIComponent(defaultShot?.path || '')}" alt=""></div>
    <h2>Report</h2>
    <div>${renderMd(ov.reportMd)}</div>`;
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.setAttribute('aria-selected', 'false'));
    b.setAttribute('aria-selected', 'true');
    document.getElementById('shot').src = `/api/sites/${esc(site)}/file?path=${encodeURIComponent(b.dataset.f)}`;
  }));
}

async function viewTokens(site, which) {
  let tokens;
  try { tokens = await api(`/api/sites/${encodeURIComponent(site)}/file?path=${encodeURIComponent('tokens.json')}`); }
  catch (e) { app.innerHTML = `<p class="bad">no tokens yet for ${esc(site)} (${esc(e.message)})</p><p><a href="#/site/${esc(site)}">back</a></p>`; return; }
  const nav = `<p><a href="#/site/${esc(site)}">overview</a> | <a href="#/site/${esc(site)}/colors">colors</a> | <a href="#/site/${esc(site)}/type">type</a> | <a href="#/site/${esc(site)}/layout">layout</a> | <a href="#/site/${esc(site)}/components">components</a></p>`;
  if (which === 'components') {
    const comps = tokens.components || [];
    const minor = tokens.components_minor || [];
    const states = tokens.states || {};
    const card = (c) => `
        <div class="card">
          ${c.crop ? `<img loading="lazy" src="/api/sites/${esc(site)}/file?path=${encodeURIComponent(c.crop)}" alt="">` : '<p><small>no crop</small></p>'}
          <p><b>${esc(c.name)}</b> <code>${esc(c.id)}</code> ×${c.count}${c.variants?.length > 1 ? ` · ${c.variants.length} variants` : ''}</p>
          ${c.states && states[c.states] ? `<p><small>states: ${Object.keys(states[c.states]).filter((k) => !['tag', 'selector', 'nodeIndex', 'text', 'transition'].includes(k)).join(', ')}${states[c.states].transition ? ` (${esc(states[c.states].transition)})` : ''}</small></p>` : ''}
          ${c.variants?.length > 1 ? `<p><small>variants: ${c.variants.map((v) => `${[v.bg, v.text].filter(Boolean).join('/') || 'noted'}${v.font ? ' ' + v.font[0] + ' ' + v.font[1] : ''} ×${v.count}`).join(' · ')}</small></p>` : ''}
        </div>`;
    app.innerHTML = `<h1>${esc(site)} · components</h1>${nav}
      <p>${comps.length} primary components (${comps.filter((c) => c.count > 1).length} repeated, ${comps.filter((c) => c.count === 1).length} single)${minor.length ? ` · ${minor.length} more in minor` : ''}</p>
      <div class="cards">${comps.map(card).join('')}</div>
      ${minor.length ? `<details><summary>${minor.length} minor clusters (no role signal, no interactive member)</summary><div class="cards">${minor.map(card).join('')}</div></details>` : ''}`;
    return;
  }
  if (which === 'colors') {
    app.innerHTML = `<h1>${esc(site)} · colors</h1>${nav}
      <div class="cards">${(tokens.colors || []).map((c) => `
        <div class="card">
          <div style="height:48px;border-radius:6px;background:${esc(c.hex)};border:1px solid #8884"></div>
          <p><code>${esc(c.hex)}</code> ${c.var ? `<code>${esc(c.var)}</code>` : ''}</p>
          <p><small>oklch ${c.oklch.map((n) => n.toFixed(3)).join(' / ')} · share ${(c.share * 100).toFixed(1)}% · ${c.count} sightings</small></p>
          <p><small>uses: ${Object.entries(c.uses).map(([k, v]) => `${esc(k)} ${v}`).join(', ')}</small></p>
          ${c.boxes?.length ? `<p><button data-boxes='${esc(JSON.stringify(c.boxes.slice(0, 20)))}' data-site="${esc(site)}" class="hl">highlight on screenshot</button> <small>${c.boxCount} areas</small></p><div class="shotwrap hide"></div>` : ''}
        </div>`).join('')}</div>
      ${tokens.contrast?.length ? `<h2>Contrast pairs</h2><ul>${tokens.contrast.map((p) => `<li><code>${esc(p.fg)}</code> on <code>${esc(p.bg)}</code> — ${p.ratio}:1 ×${p.count}</li>`).join('')}</ul>` : ''}`;
    document.querySelectorAll('button.hl').forEach((b) => b.addEventListener('click', () => {
      const wrap = b.parentElement.nextElementSibling;
      const boxes = JSON.parse(b.dataset.boxes);
      wrap.classList.remove('hide');
      wrap.innerHTML = `<div style="position:relative"><img class="shot" src="/api/sites/${encodeURIComponent(b.dataset.site)}/file?path=${encodeURIComponent('evidence/page-1440.png')}"><svg style="position:absolute;inset:0;width:100%;height:100%" preserveAspectRatio="none">${boxes.map((bb) => `<rect x="${bb[0]}" y="${bb[1]}" width="${bb[2]}" height="${bb[3]}" fill="none" stroke="red" stroke-width="6"/>`).join('')}</svg></div>`;
      const img = wrap.querySelector('img'), svg = wrap.querySelector('svg');
      img.addEventListener('load', () => svg.setAttribute('viewBox', `0 0 ${img.naturalWidth} ${img.naturalHeight}`));
    }));
    return;
  }
  if (which === 'type') {
    app.innerHTML = `<h1>${esc(site)} · type</h1>${nav}
      <p>Scale: ${(tokens.type_scale?.steps || []).join(' / ')}${tokens.type_scale?.ratio ? ` (ratio ${tokens.type_scale.ratio})` : ' (no even ratio)'}</p>
      ${(tokens.type || []).map((g) => `
        <div class="card" style="margin-bottom:12px">
          <p style="font-family:${esc(g.family.join(', '))};font-size:${Math.min(g.size[0], 48)}px;font-weight:${g.weight}">${esc(g.family[0])} ${g.size[0]}px / ${g.weight}</p>
          <p><small>sizes 1440/768/375: ${g.size.join(' / ')} · lh ${g.lh ?? 'normal'} · ls ${esc(g.ls)} · ${g.chars} chars${g.roles.length ? ` · roles: ${g.roles.map(esc).join(', ')}` : ''}</small></p>
        </div>`).join('')}
      ${tokens.fluid?.length ? `<h2>Fluid fits</h2><ul>${tokens.fluid.map((f) => `<li>${esc(f.text)}: size = ${f.fit.a}·vw + ${f.fit.b} (err ${f.fit.err}px)</li>`).join('')}</ul>` : ''}`;
    return;
  }
  // layout
  const s = tokens.space || {};
  app.innerHTML = `<h1>${esc(site)} · layout</h1>${nav}
    <h2>Spacing (base unit ${s.base ?? '?'})</h2>
    <p><small>steps: ${(s.steps || []).join(', ')}</small></p>
    <h2>Radii</h2>
    <p>${(tokens.radii || []).map((r) => `<span class="badge" title="${r.n} corners">${r.v}px</span>`).join('')}</p>
    <h2>Shadows</h2>
    ${(tokens.shadows || []).map((sh) => `<div class="card" style="margin-bottom:12px"><div style="width:120px;height:60px;background:#fff;box-shadow:${sh.layers.map((l) => `${l.inset ? 'inset ' : ''}${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${l.colour}`).join(', ')}"></div><p><small>×${sh.count} · ${esc(sh.where)}</small></p></div>`).join('')}
    <h2>Borders</h2><p>${(tokens.borders || []).map((b) => `<span class="badge">${esc(b.v)} ×${b.n}</span>`).join('')}</p>
    <h2>Breakpoints</h2><p>${(tokens.breakpoints || []).map((b) => `<span class="badge">${b.px}px (${b.rules} rules)</span>`).join('')}</p>
    <h2>Containers</h2><p>${(s.containers || []).map((c) => `<span class="badge">max-width ${c.px}px ×${c.n}</span>`).join('') || '<small>none ≥640px</small>'}</p>
    <h2>Gutters</h2><p><small>body padding per width: ${[1440, 768, 375].map((w) => `${w}: ${s.gutters?.[w] ?? '?'}`).join(' · ')}</small></p>
    <h2>Effects</h2>
    <p><small>opacity&lt;1: ${(tokens.effects?.opacity || []).map((o) => `${o.v} ×${o.n}`).join(', ') || '—'}</small></p>
    <p><small>backdrop-filter: ${(tokens.effects?.backdropFilter || []).map((o) => `${esc(o.v)} ×${o.n}`).join(', ') || '—'}</small></p>
    <p><small>blend: ${(tokens.effects?.blendModes || []).map((o) => `${esc(o.v)} ×${o.n}`).join(', ') || '—'}</small></p>
    <p><small>z-index: ${(tokens.effects?.zIndex || []).slice(0, 12).map((o) => `${esc(o.v)} ×${o.n}`).join(', ') || '—'}</small></p>`;
}

function route() {
  flash.textContent = '';
  const h = location.hash || '#/';
  const run = h.match(/^#\/run\/([^/]+)$/);
  const sub = h.match(/^#\/site\/([^/]+)\/(colors|type|layout|components)$/);
  const site = h.match(/^#\/site\/([^/]+)$/);
  if (run) return viewRun(decodeURIComponent(run[1]));
  if (sub) return viewTokens(decodeURIComponent(sub[1]), sub[2]);
  if (site) return viewSite(decodeURIComponent(site[1]));
  return viewHome();
}
window.addEventListener('hashchange', route);
route();
