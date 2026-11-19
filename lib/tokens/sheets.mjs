// Stylesheet collection: CSS.styleSheetAdded events arrive asynchronously,
// so poll until the set stabilizes instead of reading immediately (which
// flakily yields zero sheets on fast fixtures).
export async function collectStyleSheets(handle, { timeoutMs = 10000 } = {}) {
  let last = -1, stable = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250));
    const n = handle.state.styleSheetAdded.length;
    if (n === last) {
      stable++;
      if (stable >= 2 && n > 0) break;
    } else {
      stable = 0;
      last = n;
    }
  }
  const out = [];
  for (const sh of handle.state.styleSheetAdded) {
    try {
      const { text } = await handle.cdp.send('CSS.getStyleSheetText', { styleSheetId: sh.styleSheetId });
      out.push({ url: sh.sourceURL, text });
    } catch {}
  }
  return out;
}
