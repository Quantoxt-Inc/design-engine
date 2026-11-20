// Icon-set matching against vendored reference path data
// (lib/graphics/icon-sets/*.json, built by scripts/build-icon-db.mjs).
// Geometry-exact match → score 1. Below that, feature similarity against
// each set style's defaults; best < 0.6 means "unknown". Every guess
// carries its runner-up so the studio can show both.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SETS = ['lucide', 'heroicons', 'tabler', 'phosphor'];

let cache = null;

export function loadIconSets() {
  if (cache) return cache;
  const sets = {};
  const byKey = new Map();
  for (const id of SETS) {
    const j = JSON.parse(fs.readFileSync(path.join(HERE, 'icon-sets', `${id}.json`), 'utf8'));
    sets[id] = j.meta;
    for (const [name, icon] of Object.entries(j.icons)) {
      if (!byKey.has(icon.g)) byKey.set(icon.g, []);
      byKey.get(icon.g).push({ set: id, name });
    }
  }
  cache = { sets, byKey };
  return cache;
}

// features: [fillNone 0/1, strokeWidth, linecap, linejoin, grid]
export function featureScore(f, def) {
  let s = 0;
  if (f[0] === def[0]) s += 0.3;
  if (Math.abs((f[1] || 0) - (def[1] || 0)) <= 0.25) s += 0.3;
  if ((f[2] || '') === (def[2] || '')) s += 0.15;
  if ((f[3] || '') === (def[3] || '')) s += 0.15;
  if (Math.abs((f[4] || 0) - (def[4] || 0)) <= 1) s += 0.1;
  return Math.round(s * 100) / 100;
}

export function matchIcon(geometryKey, features) {
  const { sets, byKey } = loadIconSets();
  const hits = byKey.get(geometryKey) || [];
  if (hits.length === 1) {
    return { set_guess: hits[0].set, name: hits[0].name, score: 1, runnerup: null, how: 'exact' };
  }
  if (hits.length > 1) {
    // Same geometry in several sets: features break the tie, else ambiguity
    // is disclosed instead of guessed.
    const ranked = hits.map((h) => {
      const styles = sets[h.set].styles || { main: sets[h.set].defaults };
      const best = Math.max(...Object.values(styles).map((d) => featureScore(features, d)));
      return { ...h, score: best };
    }).sort((a, b) => b.score - a.score);
    if (ranked.length > 1 && ranked[0].score > ranked[1].score) {
      return { set_guess: ranked[0].set, name: ranked[0].name, score: 0.8, runnerup: ranked[1].set, how: 'exact-tiebreak' };
    }
    return { set_guess: 'unknown', name: null, score: 0.5, runnerup: ranked[0].set, how: 'ambiguous' };
  }
  // No exact geometry: best feature match across set styles.
  const scored = [];
  for (const [id, meta] of Object.entries(sets)) {
    const styles = meta.styles || { main: meta.defaults };
    for (const [style, def] of Object.entries(styles)) {
      scored.push({ set: id, style, score: featureScore(features, def) });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (best.score < 0.6) {
    return { set_guess: 'unknown', name: null, score: best.score, runnerup: best.set, how: 'features' };
  }
  return { set_guess: best.set, name: null, score: best.score, runnerup: second.set === best.set ? null : second.set, how: 'features' };
}

// Site-level aggregate over per-icon guesses: majority of confident
// (score ≥ 0.6) votes wins; score = vote share × mean vote confidence, so
// weak feature-similarity votes don't read as certain as exact path
// matches. Runner-up is the second set by votes. F50: a set is named only
// with ≥ 3 matched icons — one matched icon (treg's GitHub mark reading
// "heroicons 0.9") is not evidence of a set; otherwise set_guess is null
// with a note.
export function aggregateSetGuess(guesses) {
  const votes = new Map();
  const conf = new Map();
  for (const g of guesses) {
    if (g.set_guess !== 'unknown' && g.score >= 0.6) {
      votes.set(g.set_guess, (votes.get(g.set_guess) || 0) + 1);
      conf.set(g.set_guess, (conf.get(g.set_guess) || 0) + g.score);
    }
  }
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { set_guess: 'unknown', score: 0, runnerup: null, matched: 0, of: guesses.length };
  const [winner, n] = ranked[0];
  if (n < 3) {
    return {
      set_guess: null, score: 0, runnerup: null, matched: n, of: guesses.length,
      note: 'not enough icons to name a set (need ≥ 3 matched)',
    };
  }
  const mean = conf.get(winner) / n;
  return {
    set_guess: winner,
    score: Math.round((n / Math.max(guesses.length, 1)) * mean * 100) / 100,
    runnerup: ranked[1]?.[0] || null,
    matched: n,
    of: guesses.length,
  };
}
