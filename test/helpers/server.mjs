import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '..', '..', 'fixtures');
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.json': 'application/json' };

/**
 * Serve fixtures over HTTP. Second server on another port acts as the
 * cross-origin stylesheet host (phase 0 enable-before-navigation test).
 */
export function serve(port = 0, { secondOriginPort = null } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = path.join(FIXTURES, decodeURIComponent(url.pathname).replace(/^\/+/, ''));
    if (!file.startsWith(FIXTURES)) { res.writeHead(403); res.end(); return; }
    if (url.pathname === '/' || url.pathname === '') file = path.join(FIXTURES, 'tall.html');
    if (file.endsWith('phase0-t0.html') && secondOriginPort) {
      let html = fs.readFileSync(file, 'utf8');
      html = html.replace(
        '<!-- SECOND_ORIGIN_CSS -->',
        `<link rel="stylesheet" href="http://127.0.0.1:${secondOriginPort}/phase0-second-origin.css">`,
      );
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(html);
      return;
    }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); res.end('nope'); return; }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

export async function twoServers() {
  const second = await serve(0);
  const first = await serve(0, { secondOriginPort: second.port });
  return {
    first, second,
    async close() { await new Promise((r) => first.server.close(r)); await new Promise((r) => second.server.close(r)); },
  };
}
