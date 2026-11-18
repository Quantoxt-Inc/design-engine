// DOMSnapshot → normalized node table. One row per layout node:
// { tag, text, styles, bounds, paintOrder, hidden }.
// Computed styles are exactly SNAPSHOT_STYLES (02-tokens.md); DOMSnapshot
// returns only the properties asked for, so the list is the contract.
import { SNAPSHOT_STYLES } from '../snapshot.mjs';

export async function captureSnapshotTable(cdp) {
  const res = await cdp.send('DOMSnapshot.captureSnapshot', {
    computedStyles: SNAPSHOT_STYLES,
    includePaintOrder: true,
    includeDOMRects: true,
  });
  const strings = res.strings || [];
  const s = (i) => (typeof i === 'number' && i >= 0 ? strings[i] : null);
  const doc = (res.documents || [])[0];
  if (!doc) return [];
  const nodes = doc.nodes || {};
  const layout = doc.layout || {};
  const nameOf = (i) => s(nodes.nodeName?.[i]);
  const valueOf = (i) => s(nodes.nodeValue?.[i]);
  const nodeIndex = layout.nodeIndex || [];
  const bounds = layout.bounds || [];
  const paintOrders = layout.paintOrders || [];
  const layoutStyles = layout.styles || [];
  const layoutText = layout.text || [];
  const parents = nodes.parentIndex || [];
  const nodeType = nodes.nodeType || [];
  const nodeValue = nodes.nodeValue || [];
  const byNode = new Map();
  const out = [];
  // Element text comes from #text children (layout.text is not reliable).
  const textByParent = new Map();
  for (let ni = 0; ni < (nodes.nodeName || []).length; ni++) {
    if (nodeType[ni] !== 3) continue; // TEXT_NODE
    const v = s(nodeValue[ni]);
    if (!v) continue;
    const p = parents[ni];
    if (typeof p !== 'number' || p < 0) continue;
    textByParent.set(p, (textByParent.get(p) || '') + v);
  }
  for (let li = 0; li < nodeIndex.length; li++) {
    const ni = nodeIndex[li];
    const tag = (nameOf(ni) || '').toLowerCase();
    if (tag === '#text' || (nodes.nodeType?.[ni] === 3)) {
      // Text is attributed to its parent element (font styles live there).
      continue;
    }
    // CDP encodes computed styles positionally: styles[li][k] is the value
    // of SNAPSHOT_STYLES[k] (verified against a live snapshot).
    const styles = {};
    const vals = layoutStyles[li] || [];
    for (let k = 0; k < SNAPSHOT_STYLES.length && k < vals.length; k++) {
      const v = s(vals[k]);
      if (v != null) styles[SNAPSHOT_STYLES[k]] = v;
    }
    const b = bounds[li] || [0, 0, 0, 0];
    const textIdx = layoutText[li];
    out.push({
      tag,
      text: textByParent.get(ni) || '',
      styles,
      bounds: [b[0] || 0, b[1] || 0, b[2] || 0, b[3] || 0],
      paintOrder: typeof paintOrders[li] === 'number' ? paintOrders[li] : 0,
      nodeIndex: ni,
      parent: typeof parents[ni] === 'number' ? parents[ni] : -1,
    });
    byNode.set(ni, out[out.length - 1]);
  }
  for (const row of out) row.parentRow = byNode.get(row.parent) || null;
  return out;
}
