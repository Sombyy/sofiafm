/**
 * The ranking algorithm.
 *
 * Every candidate gets seven weighted sub-scores in 0..1, plus three additive
 * bonuses. The weighted part is renormalised per query so that signals which
 * carry no information for *this* query do not silently deflate every score —
 * that matters because the number we print as MATCH CONFIDENCE has to mean
 * something.
 *
 *   WEIGHTED (renormalised over the signals that are active)
 *     title        0.28  fuzzy/phonetic similarity to the intended title
 *     artist       0.20  similarity to the intended artist, or presence of the
 *                        candidate's artist in the raw query
 *     popularity   0.20  Deezer rank / Spotify popularity / YouTube views
 *     version      0.13  studio original vs live/remix/karaoke, versus intent
 *     tokens       0.10  containment of query tokens across artist+title+album
 *     providerRank 0.06  best position any catalogue gave it, decayed
 *     agreement    0.03  how many independent catalogues found it
 *
 *   ADDITIVE (evidence that should be able to overturn the weighted order)
 *     lyric  +0.00..0.20  the fragment was found in this song's REAL lyrics
 *     ai     +0.00..0.12  corroborates a semantic hypothesis
 *     year   -0.06..0.05  release year agrees with a year in the query
 *
 *   MULTIPLICATIVE (categorical mismatches, applied last)
 *     karaoke/tribute  x0.45   never what was asked for unless asked for
 *     cover            x0.70
 *     cover-act artist x0.75
 *
 * Two-pass by design: pass one computes raw sub-scores, pass two drops any
 * signal that turned out to be uninformative and renormalises the weights.
 */

import { DERIVATIVE_TAGS, looksLikeCoverAct, tokenize } from '@/lib/text/normalize';
import {
  clamp01,
  coverage,
  similarity,
  tokenContainment,
} from '@/lib/text/similarity';
import type {
  AiHypothesis,
  QueryIntent,
  ScoreBreakdown,
  SearchCandidate,
  SearchConfidence,
  Track,
  VersionTag,
} from '@/types';

/*
 * Weights, calibrated against the live catalogues rather than guessed.
 *
 * The decisive change from the first cut: POPULARITY is a first-class signal,
 * not a tiebreak. Measured on Deezer, the canonical "Blinding Lights" scores
 * 985k while five same-titled covers sit between 495k and 660k — so when the
 * query names no artist, popularity is the only thing that can tell the real
 * song from a soundalike. Conversely PROVIDER RANK was demoted: iTunes returns
 * Teddy Swims above The Weeknd for "blinding lights", so its ordering is a weak
 * signal that was actively producing wrong answers at its old weight.
 */
const WEIGHTS = {
  title: 0.28,
  artist: 0.2,
  tokens: 0.1,
  providerRank: 0.06,
  popularity: 0.2,
  version: 0.13,
  agreement: 0.03,
} as const;

/**
 * What to assume when NO provider reported a popularity for a track. Scoring it
 * as 0 would punish iTunes-only results for a missing field rather than for
 * being wrong, so we use a below-average prior instead.
 */
const POPULARITY_PRIOR = 0.35;

/**
 * How much of a candidate's artist name must appear in the query before we
 * treat it as the user having named that artist.
 */
const ARTIST_MENTION_FLOOR = 0.7;

/**
 * Categorical mismatches are multiplied, not subtracted.
 *
 * A karaoke backing track can match the title perfectly, come from a popular
 * upload, and be found by both catalogues — every additive signal says yes. But
 * it is categorically not the recording anyone asked for, so weighing it is the
 * wrong model: it needs to be knocked out of contention regardless of how much
 * other evidence it accumulates. Same idea, more gently, for covers.
 */
const CATEGORY_PENALTY = {
  karaoke: 0.45,
  cover: 0.7,
  /** Artist name looks like a karaoke mill even though the title is clean. */
  coverAct: 0.75,
} as const;

function categoricalMultiplier(
  track: Track,
  hints: readonly VersionTag[],
  coverAct: boolean,
): number {
  const tags = new Set(track.versionTags);
  const asked = new Set(hints);
  let multiplier = 1;

  if (
    (tags.has('karaoke') || tags.has('tribute')) &&
    !asked.has('karaoke') &&
    !asked.has('tribute')
  ) {
    multiplier *= CATEGORY_PENALTY.karaoke;
  }
  if (tags.has('cover') && !asked.has('cover')) {
    multiplier *= CATEGORY_PENALTY.cover;
  }
  if (coverAct) multiplier *= CATEGORY_PENALTY.coverAct;

  return multiplier;
}

type SignalKey = keyof typeof WEIGHTS;

export interface ScoringContext {
  intent: QueryIntent;
  hypotheses: readonly AiHypothesis[];
  /** trackId -> 0..1 strength of a verified lyric match. */
  lyricMatches: ReadonlyMap<string, number>;
  /** How many catalogues actually ran, for the agreement denominator. */
  providersQueried: number;
}

/* ─────────────────────────────  sub-scores  ───────────────────────────── */

/**
 * Remove the candidate's own artist words from the query before comparing
 * titles.
 *
 * "bohemian rapsody queen" carries the artist inside the title text. Compared
 * naively, the real "Bohemian Rhapsody" is penalised for not containing
 * "queen", while every other Queen song is rewarded for the artist word it
 * shares. Stripping the artist first asks the question we actually mean:
 * "ignoring who made it, is this the right title?"
 */
function withoutArtistWords(query: string, artist: string): string {
  const drop = new Set(tokenize(artist));
  if (drop.size === 0) return query;
  const kept = tokenize(query).filter((token) => !drop.has(token));
  return kept.length === 0 ? query : kept.join(' ');
}

function titleScore(track: Track, intent: QueryIntent): number {
  const wanted = intent.title ?? intent.lyricFragment ?? intent.normalized;
  if (!wanted) return 0;

  const direct = Math.max(
    similarity(wanted, track.baseTitle),
    similarity(wanted, track.title) * 0.98,
    // A short query that is a clean prefix of a long title still counts.
    coverage(wanted, track.baseTitle) * 0.92,
  );

  // Only worth trying when the artist is not already split out of the query.
  if (intent.artist) return direct;

  const trimmed = withoutArtistWords(wanted, track.artist);
  if (trimmed === wanted) return direct;

  return Math.max(
    direct,
    similarity(trimmed, track.baseTitle),
    coverage(trimmed, track.baseTitle) * 0.92,
  );
}

function artistScore(track: Track, intent: QueryIntent): number {
  if (intent.artist) {
    let best = similarity(intent.artist, track.artist);
    for (const artist of track.artists) {
      const s = similarity(intent.artist, artist.name);
      if (s > best) best = s;
    }
    return best;
  }
  // No explicit artist clause. We can still reward a candidate whose artist
  // the user clearly typed ("queen bohemian rapsody"), but only on NEAR-TOTAL
  // containment. A partial hit is noise: "The Northern Lights Quintet" shares
  // "lights" with "blinding lights", and treating that as artist evidence used
  // to switch the whole signal on and then penalise the correct answer for
  // having a name the query never mentioned.
  let best = tokenContainment(track.artist, intent.raw);
  for (const artist of track.artists) {
    const s = tokenContainment(artist.name, intent.raw);
    if (s > best) best = s;
  }
  return best >= ARTIST_MENTION_FLOOR ? best : 0;
}

function tokenScore(track: Track, intent: QueryIntent): number {
  const haystack = [track.artist, track.title, track.album?.name ?? '']
    .filter(Boolean)
    .join(' ');
  const needle = intent.lyricFragment
    ? `${intent.artist ?? ''} ${intent.title ?? ''}`.trim() || intent.normalized
    : intent.normalized;
  return tokenContainment(needle, haystack);
}

function providerRankScore(track: Track): number {
  let best = 0;
  for (const source of track.sources) {
    const decayed = 1 / (1 + source.rank * 0.35);
    if (decayed > best) best = decayed;
  }
  return best;
}

function popularityScore(track: Track): number | null {
  let best: number | null = null;
  for (const source of track.sources) {
    if (source.popularity === undefined) continue;
    if (best === null || source.popularity > best) best = source.popularity;
  }
  return best;
}

function agreementScore(track: Track, providersQueried: number): number {
  const distinct = new Set(track.sources.map((s) => s.provider)).size;
  if (distinct <= 1) return 0.3;
  const denominator = Math.max(1, providersQueried - 1);
  return clamp01(0.3 + 0.7 * ((distinct - 1) / denominator));
}

/**
 * Is this the recording the user meant, or a karaoke rip of it?
 *
 * Karaoke and tribute uploads are the single biggest source of wrong answers in
 * open music catalogues, so they are heavily penalised unless explicitly asked
 * for. Remasters are treated as canonical, because for most catalogue-era songs
 * the remaster *is* the version people mean.
 */
function versionScore(track: Track, hints: readonly VersionTag[]): number {
  const tags = new Set(track.versionTags);

  if (hints.length === 0) {
    if (tags.has('karaoke') || tags.has('tribute')) return 0;
    if (tags.has('cover')) return 0.12;
    if (tags.has('instrumental')) return 0.25;
    if (tags.has('sped-up') || tags.has('slowed')) return 0.2;
    if (tags.has('demo')) return 0.3;
    if (tags.has('live') || tags.has('remix')) return 0.35;
    if (tags.has('acoustic') || tags.has('unplugged') || tags.has('orchestral')) {
      return 0.45;
    }
    if (tags.has('extended') || tags.has('radio-edit') || tags.has('edit')) return 0.8;
    if (tags.has('remaster')) return 0.94;
    return 1;
  }

  let matched = 0;
  for (const hint of hints) if (tags.has(hint)) matched += 1;
  const coverageRatio = matched / hints.length;

  // Extra derivative tags the user did NOT ask for still cost something.
  let unrequested = 0;
  for (const tag of tags) {
    if (DERIVATIVE_TAGS.has(tag) && !hints.includes(tag)) unrequested += 1;
  }

  return clamp01(0.3 + 0.7 * coverageRatio - unrequested * 0.15);
}

function aiBonus(track: Track, hypotheses: readonly AiHypothesis[]): number {
  let best = 0;
  for (const h of hypotheses) {
    const titleSim = h.title ? similarity(h.title, track.baseTitle) : 0;
    const artistSim = h.artist ? similarity(h.artist, track.artist) : 0;

    let match: number;
    if (h.title && h.artist) match = titleSim * 0.62 + artistSim * 0.38;
    else if (h.title) match = titleSim;
    else match = artistSim * 0.7;

    // Only corroboration counts; a weak resemblance is not evidence.
    if (match < 0.72) continue;
    const value = match * Math.max(0.35, h.confidence);
    if (value > best) best = value;
  }
  return best * 0.12;
}

function yearBonus(track: Track, intent: QueryIntent): number {
  if (!intent.year || !track.releaseYear) return 0;
  const delta = Math.abs(track.releaseYear - intent.year);
  if (delta <= 1) return 0.05;
  if (delta <= 3) return 0.02;
  if (delta >= 8) return -0.06;
  return 0;
}

/* ───────────────────────────────  reasons  ────────────────────────────── */

function buildReasons(
  track: Track,
  breakdown: ScoreBreakdown,
  lyric: number,
  ai: number,
): string[] {
  const reasons: string[] = [];
  if (breakdown.title >= 0.97) reasons.push('exact title');
  else if (breakdown.title >= 0.85) reasons.push('close title');

  if (breakdown.artist >= 0.9) reasons.push('artist match');
  if (lyric >= 0.75) reasons.push('lyrics confirmed');
  else if (lyric > 0) reasons.push('lyrics partial');

  const providers = new Set(track.sources.map((s) => s.provider));
  if (providers.size >= 2) reasons.push(`${providers.size} catalogues agree`);

  if (track.versionTags.length === 0) reasons.push('studio version');
  else reasons.push(track.versionTags.join('/'));

  if (ai > 0) reasons.push('semantic match');
  if (breakdown.popularity >= 0.8) reasons.push('high popularity');

  return reasons.slice(0, 4);
}

/* ────────────────────────────────  ranking  ───────────────────────────── */

interface RawScores {
  track: Track;
  title: number;
  artist: number;
  tokens: number;
  providerRank: number;
  popularity: number | null;
  version: number;
  agreement: number;
  lyric: number;
  ai: number;
  year: number;
  coverAct: boolean;
}

export function rankCandidates(
  tracks: readonly Track[],
  context: ScoringContext,
): SearchCandidate[] {
  const { intent, hypotheses, lyricMatches, providersQueried } = context;
  if (tracks.length === 0) return [];

  /* ---- pass 1: raw sub-scores ---- */
  const raw: RawScores[] = tracks.map((track) => ({
    track,
    title: clamp01(titleScore(track, intent)),
    artist: clamp01(artistScore(track, intent)),
    tokens: clamp01(tokenScore(track, intent)),
    providerRank: clamp01(providerRankScore(track)),
    popularity: popularityScore(track),
    version: clamp01(versionScore(track, intent.versionHints)),
    agreement: clamp01(agreementScore(track, providersQueried)),
    lyric: clamp01(lyricMatches.get(track.id) ?? 0),
    ai: aiBonus(track, hypotheses),
    year: yearBonus(track, intent),
    // Only a penalty when the user did not ask for a cover.
    coverAct:
      looksLikeCoverAct(track.artist) &&
      !intent.versionHints.includes('cover') &&
      !intent.versionHints.includes('karaoke'),
  }));

  /* ---- pass 2: decide which signals actually carry information ---- */
  const active: Record<SignalKey, boolean> = {
    title: true,
    artist: raw.some((r) => r.artist >= ARTIST_MENTION_FLOOR),
    tokens: true,
    providerRank: true,
    popularity: raw.some((r) => r.popularity !== null),
    version: true,
    agreement: providersQueried > 1,
  };

  /* An explicit version request re-shapes the weights: "bohemian rhapsody
     live" must not be won by the studio single purely on popularity. */
  const askedForVersion = intent.versionHints.length > 0;
  const effective: Record<SignalKey, number> = { ...WEIGHTS };
  if (askedForVersion) {
    effective.version = 0.26;
    effective.popularity = 0.12;
  }

  let weightSum = 0;
  for (const key of Object.keys(effective) as SignalKey[]) {
    if (active[key]) weightSum += effective[key];
  }
  if (weightSum <= 0) weightSum = 1;

  const w = (key: SignalKey): number => (active[key] ? effective[key] / weightSum : 0);

  /* ---- pass 3: combine ---- */
  const candidates: SearchCandidate[] = raw.map((r) => {
    const popularity = r.popularity ?? POPULARITY_PRIOR;

    const weighted =
      r.title * w('title') +
      r.artist * w('artist') +
      r.tokens * w('tokens') +
      r.providerRank * w('providerRank') +
      popularity * w('popularity') +
      r.version * w('version') +
      r.agreement * w('agreement');

    const evidence = weighted + r.lyric * 0.2 + r.ai + r.year;
    const total = clamp01(
      evidence * categoricalMultiplier(r.track, intent.versionHints, r.coverAct),
    );

    const breakdown: ScoreBreakdown = {
      title: r.title,
      artist: r.artist,
      tokens: r.tokens,
      providerRank: r.providerRank,
      popularity,
      version: r.version,
      agreement: r.agreement,
      lyric: r.lyric,
      ai: r.ai,
      total,
    };

    return {
      track: r.track,
      score: total,
      breakdown,
      reasons: buildReasons(r.track, breakdown, r.lyric, r.ai),
    };
  });

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Deterministic tiebreak so repeated searches are stable.
    if (b.breakdown.agreement !== a.breakdown.agreement) {
      return b.breakdown.agreement - a.breakdown.agreement;
    }
    return a.track.id.localeCompare(b.track.id);
  });

  return candidates;
}

/**
 * Turn the ranked list into a confidence number.
 *
 * Score alone is not confidence: a 0.9 top score with a 0.89 runner-up means we
 * are *not* confident, we just have two equally good answers. Margin is
 * therefore a first-class term, and it is what drives the DID YOU MEAN screen.
 */
export interface ConfidenceOptions {
  /**
   * The query was a remembered lyric and nothing independent corroborated the
   * winner. The pipeline can still show a best guess, but it must never start
   * playing one: catalogues match lyric text by coincidence all the time.
   */
  uncorroboratedLyric?: boolean;
}

export function computeConfidence(
  candidates: readonly SearchCandidate[],
  options: ConfidenceOptions = {},
): SearchConfidence {
  const top = candidates[0]?.score ?? 0;
  const second = candidates[1]?.score ?? 0;
  const margin = Math.max(0, top - second);

  // Full marks for margin once the gap reaches 0.14.
  const marginFactor = Math.min(1, margin / 0.14);
  const value = clamp01(top * (0.72 + 0.28 * marginFactor));

  const level =
    value >= 0.9 ? 'certain' : value >= 0.78 ? 'high' : value >= 0.55 ? 'medium' : 'low';

  return {
    value: options.uncorroboratedLyric ? Math.min(value, 0.72) : value,
    level: options.uncorroboratedLyric && level !== 'low' ? 'medium' : level,
    margin,
    autoSelect:
      !options.uncorroboratedLyric && value >= 0.8 && margin >= 0.06 && top >= 0.62,
  };
}
