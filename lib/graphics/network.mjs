// Response-body capture for graphics assets (04-graphics-assets.md trap:
// downloads come ONLY from response bodies of the page's own load — never
// re-fetch URLs, one load per run). Enabled before navigation in openPage
// when { collectAssets: true }; bodies are fetched on loadingFinished with
// raised Network buffers, capped per file and per site.
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_SITE_BYTES = 60 * 1024 * 1024;

// mime → capture kind. Stylesheets/scripts are read via CSS domain or
// skipped; only asset bodies are kept.
function kindFor(url, mime) {
  const m = (mime || '').split(';')[0].trim().toLowerCase();
  const u = (url || '').split('?')[0].toLowerCase();
  if (m.startsWith('image/') || /\.svg$/.test(u) || /\.ico$/.test(u)) return 'image';
  if (m.startsWith('font/') || /\.(woff2?|ttf|otf|eot)$/.test(u)) return 'font';
  if (m === 'application/json' || /\.json$/.test(u)) return 'json';
  if (/\.lottie$/.test(u)) return 'lottie';
  if (/\.riv$/.test(u)) return 'rive';
  return null;
}

export async function enableAssetCapture(cdp, state) {
  state.assetBodies = [];
  state.assetsSkipped = [];
  state.assetBytes = 0;
  state.assetsCapped = false;
  state.assetsClosed = false;
  // Raised buffers so getResponseBody succeeds for real assets.
  try {
    await cdp.send('Network.enable', {
      maxTotalBufferSize: 100 * 1024 * 1024,
      maxResourceBufferSize: 12 * 1024 * 1024,
    });
  } catch {
    await cdp.send('Network.enable').catch(() => {});
  }
  const pending = new Map(); // requestId -> { url, mime, kind }
  cdp.on('Network.responseReceived', (e) => {
    try {
      const kind = kindFor(e?.response?.url, e?.response?.mimeType);
      if (kind) pending.set(e.requestId, { url: e.response.url, mime: e.response.mimeType, kind });
    } catch {}
  });
  cdp.on('Network.loadingFinished', (e) => {
    const p = pending.get(e?.requestId);
    pending.delete(e?.requestId);
    if (!p || state.assetsClosed || state.assetsCapped) return;
    const done = e?.encodedDataLength || 0;
    if (done > MAX_FILE_BYTES) {
      state.assetsSkipped.push({ url: p.url, reason: `over file cap (${done} bytes)` });
      return;
    }
    if (state.assetBytes >= MAX_SITE_BYTES) {
      state.assetsCapped = true;
      state.assetsSkipped.push({ url: p.url, reason: 'site budget exhausted' });
      return;
    }
    cdp.send('Network.getResponseBody', { requestId: e.requestId }).then((body) => {
      if (state.assetsClosed) return;
      const buf = body.base64Encoded ? Buffer.from(body.body || '', 'base64') : Buffer.from(body.body || '', 'utf8');
      if (state.assetBytes + buf.length > MAX_SITE_BYTES) {
        state.assetsCapped = true;
        state.assetsSkipped.push({ url: p.url, reason: 'site budget exhausted' });
        return;
      }
      state.assetBytes += buf.length;
      state.assetBodies.push({ url: p.url, mime: p.mime, kind: p.kind, buffer: buf, bytes: buf.length });
    }).catch(() => {
      // Body evicted or unreadable (cached, data:, failed): disclosed, not fatal.
      state.assetsSkipped.push({ url: p.url, reason: 'body unavailable' });
    });
  });
}

export function markAssetsClosed(state) {
  if (state) state.assetsClosed = true;
}
