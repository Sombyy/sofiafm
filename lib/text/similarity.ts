/**
 * String-similarity metrics used by the ranker.
 *
 * Deliberately dependency-free: each metric is small, hot, and easy to reason
 * about. They all return 0..1 where 1 means "identical".
 *
 * Which metric catches which mistake:
 *   levenshtein   typos and dropped letters      "rapsody" ~ "rhapsody"
 *   jaroWinkler   prefix-preserving slips        "blinding light" ~ "blinding lights"
 *   tokenSet      word order + extra words       "queen bohemian" ~ "bohemian rhapsody"
 *   dice bigrams  scrambled/garbled input        "shpae of you" ~ "shape of you"
 *   phonetic      sounds-alike spellings         "kure" ~ "cure"
 */

import { contentTokens, normalizeText, phoneticPhrase, tokenize } from './normalize';

/* ─────────────────────────────  edit distance  ────────────────────────── */

/** Damerau-Levenshtein distance (with transposition), capped for speed. */
export function editDistance(a: string, b: string, max = 64): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;
  if (Math.abs(la - lb) > max) return max;

  let prevPrev = new Uint32Array(lb + 1);
  let prev = new Uint32Array(lb + 1);
  let curr = new Uint32Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;

  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    let rowMin = curr[0] ?? i;
    for (let j = 1; j <= lb; j += 1) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let v = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
      if (
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === cb
      ) {
        v = Math.min(v, (prevPrev[j - 2] ?? 0) + 1);
      }
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max;
    const spare = prevPrev;
    prevPrev = prev;
    prev = curr;
    curr = spare;
  }
  return Math.min(prev[lb] ?? max, max);
}

/** Edit distance mapped to 0..1. */
export function editSimilarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - editDistance(a, b, longest) / longest;
}

/* ───────────────────────────────  jaro-winkler  ───────────────────────── */

export function jaro(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;

  const window = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aFlags = new Uint8Array(la);
  const bFlags = new Uint8Array(lb);
  let matches = 0;

  for (let i = 0; i < la; i += 1) {
    const start = Math.max(0, i - window);
    const end = Math.min(i + window + 1, lb);
    for (let j = start; j < end; j += 1) {
      if (bFlags[j] === 1) continue;
      if (a.charCodeAt(i) !== b.charCodeAt(j)) continue;
      aFlags[i] = 1;
      bFlags[j] = 1;
      matches += 1;
      break;
    }
  }
  if (matches === 0) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < la; i += 1) {
    if (aFlags[i] !== 1) continue;
    while (bFlags[k] !== 1) k += 1;
    if (a.charCodeAt(i) !== b.charCodeAt(k)) transpositions += 1;
    k += 1;
  }
  const t = transpositions / 2;
  return (matches / la + matches / lb + (matches - t) / matches) / 3;
}

/** Jaro-Winkler: rewards shared prefixes, which is how people mistype titles. */
export function jaroWinkler(a: string, b: string, scale = 0.1): number {
  const j = jaro(a, b);
  if (j <= 0.7) return j;
  let prefix = 0;
  const limit = Math.min(4, a.length, b.length);
  while (prefix < limit && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix += 1;
  }
  return j + prefix * scale * (1 - j);
}

/* ────────────────────────────────  bigrams  ───────────────────────────── */

function bigrams(input: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let i = 0; i < input.length - 1; i += 1) {
    const g = input.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Sorensen-Dice over character bigrams. Robust to scrambled words. */
export function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const n of ga.values()) totalA += n;
  for (const [g, n] of gb) {
    totalB += n;
    overlap += Math.min(n, ga.get(g) ?? 0);
  }
  const total = totalA + totalB;
  return total === 0 ? 0 : (2 * overlap) / total;
}

/* ─────────────────────────────  token metrics  ─────────────────────────── */

/**
 * Token-set ratio (fuzzywuzzy-style). Compares the shared token core against
 * each side's remainder, so "queen bohemian rhapsody" still scores ~1.0 against
 * "Bohemian Rhapsody".
 */
export function tokenSetRatio(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (ta.size === 0 || tb.size === 0) return 0;

  const shared: string[] = [];
  const onlyA: string[] = [];
  const onlyB: string[] = [];
  for (const t of ta) (tb.has(t) ? shared : onlyA).push(t);
  for (const t of tb) if (!ta.has(t)) onlyB.push(t);

  shared.sort();
  onlyA.sort();
  onlyB.sort();

  const core = shared.join(' ');
  const left = [core, onlyA.join(' ')].filter(Boolean).join(' ');
  const right = [core, onlyB.join(' ')].filter(Boolean).join(' ');

  return Math.max(
    editSimilarity(core, left),
    editSimilarity(core, right),
    editSimilarity(left, right),
  );
}

/** Order-insensitive full comparison: sort both token lists, then edit-compare. */
export function tokenSortRatio(a: string, b: string): number {
  const sa = tokenize(a).sort().join(' ');
  const sb = tokenize(b).sort().join(' ');
  return editSimilarity(sa, sb);
}

/**
 * Fraction of `needle`'s meaningful tokens present in `haystack`, with credit
 * for near-misses so a single typo does not zero out a token.
 */
export function tokenContainment(needle: string, haystack: string): number {
  const want = contentTokens(needle);
  if (want.length === 0) return 0;
  const have = contentTokens(haystack);
  if (have.length === 0) return 0;
  const haveSet = new Set(have);

  let score = 0;
  for (const token of want) {
    if (haveSet.has(token)) {
      score += 1;
      continue;
    }
    let best = 0;
    for (const candidate of have) {
      if (Math.abs(candidate.length - token.length) > 3) continue;
      const sim = jaroWinkler(token, candidate);
      if (sim > best) best = sim;
    }
    if (best >= 0.86) score += best * 0.9;
  }
  return Math.min(1, score / want.length);
}

/** Jaccard index over content tokens. */
export function tokenJaccard(a: string, b: string): number {
  const sa = new Set(contentTokens(a));
  const sb = new Set(contentTokens(b));
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  return inter / (sa.size + sb.size - inter);
}

/* ────────────────────────────────  phonetic  ──────────────────────────── */

/** Similarity of the phonetic skeletons — catches sounds-alike spellings. */
export function phoneticSimilarity(a: string, b: string): number {
  const pa = phoneticPhrase(a);
  const pb = phoneticPhrase(b);
  if (pa.length === 0 || pb.length === 0) return 0;
  if (pa === pb) return 1;
  return Math.max(jaroWinkler(pa, pb), tokenSetRatio(pa, pb));
}

/* ─────────────────────────────  the composite  ────────────────────────── */

/**
 * The one metric the ranker actually calls.
 *
 * We take a weighted blend and then a `max` against the strongest individual
 * signal, because a perfect hit on *any* single metric is strong evidence — but
 * we discount that shortcut slightly so blended agreement still wins ties.
 */
export function similarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (na.length === 0 || nb.length === 0) return 0;
  if (na === nb) return 1;

  const jw = jaroWinkler(na, nb);
  const set = tokenSetRatio(na, nb);
  const dice = diceCoefficient(na, nb);
  const sort = tokenSortRatio(na, nb);
  const phon = phoneticSimilarity(na, nb);

  const blended = jw * 0.3 + set * 0.3 + dice * 0.2 + sort * 0.1 + phon * 0.1;
  const strongest = Math.max(jw, set, dice, sort, phon * 0.95);

  return Math.min(1, Math.max(blended, strongest * 0.94));
}

/**
 * Asymmetric variant for "is the query contained in this field?", which is the
 * right question for artist-only or partial-title searches.
 */
export function coverage(query: string, field: string): number {
  return Math.max(tokenContainment(query, field), similarity(query, field) * 0.9);
}

/** Clamp helper shared by the scorer. */
export function clamp01(n: number): number {
  if (Number.isNaN(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}
