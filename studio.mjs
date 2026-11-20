// Studio: local web UI for the design engine. node studio.mjs [--port 4321] [--out out] [--no-open]
// → http://127.0.0.1:4321
//
//   GET  /                        the UI (studio/index.html; hash-routed in studio/app.mjs)
//   GET  /api/captures            every capture in out/ (from report.md + evidence files)
//   POST /api/captures            { url } → starts runCapture in-process, 201 { site, status }
//   GET  /api/runs/:site          run status + event log
//   GET  /api/runs/:site/events  server-sent events: live stage progress
//   DELETE /api/runs/:site       cancel a running capture (409 when none active)
//   GET  /api/sites/:site         overview: parsed report + report markdown + evidence list
//   GET  /api/sites/:site/file?path=evidence/page-1440.png  one evidence file (path-safe, CSP-sandboxed)
//
// The UI calls the engine: capture runs the same runCapture() as cli.mjs.
// Everything shown comes from out/<site>/ files; the server never computes
// or "fixes" a value. Binds 127.0.0.1 only; answers only its own Host.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { listCaptures, readCapture, siteFile, validSite, EVIDENCE_TYPES } from './studio/sites.mjs';
import { validateSite } from './lib/validate.mjs';
import { publishSite } from './lib/publish.mjs';
import { runCapture } from './lib/capture.mjs';
import { isLoopbackUrl } from './lib/report.mjs';
import { extname } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));
const UI = join(ROOT, 'studio');
const argv = process.argv.slice(2);
const pi = argv.indexOf('--port');
const PORT = pi >= 0 ? Number(argv[pi + 1]) : 4321;
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : join(ROOT, 'out');
const MAX_BODY = 256 * 1024;

const PUBLIC = {
  'index.html': 'text/html; charset=utf-8',
  'app.mjs': 'text/javascript',
  'style.css': 'text/css',
  'vendor/lottie.min.js': 'text/javascript',
  'fonts/bricolage-latin.woff2': 'font/woff2',
  'fonts/bricolage-latin-ext.woff2': 'font/woff2',
  'fonts/ibmplexmono-400.woff2': 'font/woff2',
  'fonts/ibmplexmono-500.woff2': 'font/woff2',
  'fonts/ibmplexmono-600.woff2': 'font/woff2',
};

const send = (res, code, body, type = 'application/json') =>
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }).end(type === 'application/json' ? JSON.stringify(body) : body);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
    req.on('end', () => (size > MAX_BODY ? reject(new Error('too large')) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

const sameOrigin = (origin) => origin === `http://127.0.0.1:${BOUND}` || origin === `http://localhost:${BOUND}`;
// Only our own host names are answered. BOUND tracks the real port when
// --port 0 picks an ephemeral one.
let BOUND = PORT;
const ownHost = (host) => host === `127.0.0.1:${BOUND}` || host === `localhost:${BOUND}`;

// Active + recent runs, keyed by site. In-memory only; out/<site>/ is the record.
const runs = new Map(); // site -> { site, url, status, events, failures, startedAt, endedAt, token, subs:Set }
const sseWrite = (res, obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

function getRun(site) { return runs.get(site) || null; }

async function startRun(url) {
  let host = null;
  try { host = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  if (!host || !validSite(host)) return { status: 400, body: { error: 'Give a full http(s) URL.' } };
  const existing = runs.get(host);
  if (existing && existing.status === 'running') return { status: 409, body: { error: `A capture for ${host} is already running.`, site: host } };
  const run = { site: host, url, status: 'running', events: [], failures: [], startedAt: new Date().toISOString(), endedAt: null, token: { cancelled: false }, subs: new Set(), dirRoot: null };
  runs.set(host, run);
  const emit = (e) => {
    const full = { ...e, at: new Date().toISOString() };
    run.events.push(full);
    for (const sub of run.subs) { try { sseWrite(sub, full); } catch {} }
  };
  emit({ type: 'log', msg: `capture started: ${url}` });
  // F30: loopback (fixture/manual) runs go to a temp dir, never the repo's
  // out/ — otherwise out/127.0.0.1 shows in the captures list. Sites
  // endpoints below read through run.dirRoot while the run is remembered.
  runCapture(url, { outRoot: isLoopbackUrl(url) ? null : OUT, runToken: run.token, onEvent: emit, budgetAuto: true }).then((r) => {
    run.status = r.status;
    run.failures = r.failures;
    run.endedAt = new Date().toISOString();
    try { run.dirRoot = dirname(r.dir); } catch {}
    emit({ type: 'done', status: r.status, failures: r.failures });
    for (const sub of [...run.subs]) { try { sub.end(); } catch {} }
    run.subs.clear();
    console.log(`capture ${host}: ${r.status}`);
  }).catch((e) => {
    run.status = 'failed';
    run.failures = [String(e?.message || e)];
    run.endedAt = new Date().toISOString();
    emit({ type: 'done', status: 'failed', failures: run.failures });
    for (const sub of [...run.subs]) { try { sub.end(); } catch {} }
    run.subs.clear();
  });
  return { status: 201, body: { site: host, status: 'running' } };
}

async function api(req, res, pathname, query) {
  if (pathname === '/api/captures' && req.method === 'GET') {
    return send(res, 200, listCaptures(OUT));
  }
  if (pathname === '/api/captures' && req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && !sameOrigin(origin)) return send(res, 403, { error: 'Cross-origin request refused.' });
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { return e.message === 'too large' ? send(res, 413, { error: 'Body over 256 KB.' }) : send(res, 400, { error: 'Request body must be JSON.' }); }
    const url = body?.url;
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    } catch { return send(res, 400, { error: 'Give a full http(s) URL.' }); }
    const r = await startRun(url);
    return send(res, r.status, r.body);
  }

  const runEv = pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
  if (runEv) {
    const site = decodeURIComponent(runEv[1]);
    const run = getRun(site);
    if (!validSite(site) || !run) return send(res, 404, { error: 'No such run.' });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    for (const e of run.events) sseWrite(res, e);
    if (run.status !== 'running') {
      sseWrite(res, { type: 'done', status: run.status, failures: run.failures });
      return res.end();
    }
    run.subs.add(res);
    const beat = setInterval(() => { try { res.write(':beat\n\n'); } catch {} }, 20000);
    req.on('close', () => { clearInterval(beat); run.subs.delete(res); });
    return undefined;
  }

  const runOne = pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (runOne) {
    const site = decodeURIComponent(runOne[1]);
    const run = getRun(site);
    if (!validSite(site) || !run) return send(res, 404, { error: 'No such run.' });
    if (req.method === 'GET') {
      const { subs, token, ...pub } = run;
      return send(res, 200, { ...pub, eventCount: run.events.length });
    }
    if (req.method === 'DELETE') {
      const origin = req.headers.origin;
      if (origin && !sameOrigin(origin)) return send(res, 403, { error: 'Cross-origin request refused.' });
      if (run.status !== 'running') return send(res, 409, { error: 'Run is not active.' });
      run.token.cancelled = true;
      return send(res, 200, { site, status: 'cancelling' });
    }
    return send(res, 405, { error: 'Method not allowed.' });
  }

  const siteOv = pathname.match(/^\/api\/sites\/([^/]+)$/);
  if (siteOv && req.method === 'GET') {    const site = decodeURIComponent(siteOv[1]);
    const root = getRun(site)?.dirRoot || OUT;
    const cap = readCapture(root, site);
    if (!cap) return send(res, 404, { error: `No capture for ${site}.` });
    let md = null;
    try { md = await readFile(join(root, site, 'report.md'), 'utf8'); } catch {}
    return send(res, 200, { ...cap, reportMd: md });
  }

  // Phase 8: DESIGN.md + validator result for #/site/<site>/design.
  // Same validateSite() the CLI uses; the UI never computes a value.
  const designOne = pathname.match(/^\/api\/sites\/([^/]+)\/design$/);
  if (designOne && req.method === 'GET') {
    const site = decodeURIComponent(designOne[1]);
    const root = getRun(site)?.dirRoot || OUT;
    if (!validSite(site)) return send(res, 404, { error: `No capture for ${site}.` });
    let md = null;
    try { md = await readFile(join(root, site, 'DESIGN.md'), 'utf8'); } catch {}
    if (md == null) return send(res, 404, { error: `No DESIGN.md for ${site} yet — run the agent pass.` });
    let validation;
    try { validation = validateSite(join(root, site)); }
    catch (e) { validation = { ok: false, problems: [{ line: 0, value: 'DESIGN.md', reason: String(e?.message || e) }] }; }
    return send(res, 200, { site, designMd: md, validation });
  }

  // Phase 8: publish a validated DESIGN.md. Same publishSite() as the CLI:
  // refuses when validate fails, never overwrites without force.
  const pubOne = pathname.match(/^\/api\/sites\/([^/]+)\/publish$/);
  if (pubOne && req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && !sameOrigin(origin)) return send(res, 403, { error: 'Cross-origin request refused.' });
    const site = decodeURIComponent(pubOne[1]);
    const root = getRun(site)?.dirRoot || OUT;
    if (!validSite(site)) return send(res, 404, { error: `No capture for ${site}.` });
    let body = {};
    try { body = JSON.parse(await readBody(req)); }
    catch (e) { return e.message === 'too large' ? send(res, 413, { error: 'Body over 256 KB.' }) : send(res, 400, { error: 'Request body must be JSON.' }); }
    let validation;
    try { validation = validateSite(join(root, site)); }
    catch (e) { return send(res, 422, { error: `validate failed: ${String(e?.message || e)}` }); }
    if (!validation.ok) return send(res, 422, { error: `validate failed with ${validation.problems.length} problem(s)`, problems: validation.problems });
    try {
      const dest = publishSite(join(root, site), { to: body.to || null, force: body.force === true });
      return send(res, 200, { site, dest });
    } catch (e) {
      const msg = String(e?.message || e);
      if (/exists \(pass --force/.test(msg)) return send(res, 409, { error: msg });
      return send(res, 400, { error: msg });
    }
  }

  if (pathname.match(/^\/api\/sites\/[^/]+\/file$/) && req.method === 'GET') {
    const site = decodeURIComponent(pathname.split('/')[3]);
    const root = getRun(site)?.dirRoot || OUT;
    const rel = query.get('path') || '';
    const file = siteFile(root, site, rel);
    if (!file || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
    const type = EVIDENCE_TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      // Captured files are someone else's content: sandbox them so embedded
      // script/SVG handlers can never run in the studio's origin. Images are
      // only ever loaded through <img>, never inlined.
      'content-security-policy': 'sandbox; default-src \'none\'',
    });
    return createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  return send(res, 404, { error: 'Unknown endpoint.' });
}

const server = createServer(async (req, res) => {
  if (!ownHost(req.headers.host)) return send(res, 421, 'Unknown host', 'text/plain');
  try {
    const u = new URL(req.url, 'http://x');
    const pathname = u.pathname;
    if (pathname.startsWith('/api/')) return await api(req, res, pathname, u.searchParams);
    if (req.method !== 'GET') return send(res, 405, 'Method not allowed', 'text/plain');
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!Object.hasOwn(PUBLIC, file)) return send(res, 404, 'Not found', 'text/plain');
    return send(res, 200, await readFile(join(UI, file)), PUBLIC[file]);
  } catch (err) {
    if (err.code === 'ENOENT') return send(res, 404, 'Not found', 'text/plain');
    console.error(err);
    return send(res, 500, { error: 'Server error, see the terminal.' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  BOUND = server.address().port;
  const url = `http://127.0.0.1:${BOUND}`;
  console.log(`Studio running at ${url}  (Ctrl+C to stop)`);
  if (!argv.includes('--no-open')) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    spawn(opener, [url], { stdio: 'ignore', detached: true, shell: process.platform === 'win32' }).on('error', () => {}).unref();
  }
});
server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try: node studio.mjs --port ${PORT + 1}` : err.message);
  process.exit(1);
});
