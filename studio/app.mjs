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
  app.innerHTML = `
    <h1>${esc(site)}</h1>
    <p>${badges(ov)} <a href="#/run/${esc(site)}">re-capture</a></p>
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

function route() {
  flash.textContent = '';
  const h = location.hash || '#/';
  const run = h.match(/^#\/run\/([^/]+)$/);
  const site = h.match(/^#\/site\/([^/]+)$/);
  if (run) return viewRun(decodeURIComponent(run[1]));
  if (site) return viewSite(decodeURIComponent(site[1]));
  return viewHome();
}
window.addEventListener('hashchange', route);
route();
