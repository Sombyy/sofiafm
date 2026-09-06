/**
 * Stage 2 of the pipeline: work out what the user actually meant.
 *
 * This runs before any network call and is entirely deterministic. Its job is
 * to turn free text into a `QueryIntent` — which parts are artist, title, lyric,
 * year, version — and to emit the concrete query strings the providers should
 * be asked. Doing this well means the optional AI stage is a bonus rather than
 * a dependency.
 *
 *   "that weeknd song that goes like i said ooh"
 *     -> artist: "weeknd", lyricFragment: "like i said ooh", kind: "lyric"
 *     -> queries: ["weeknd like i said ooh", "like i said ooh", "weeknd"]
 */

import {
  contentTokens,
  detectVersionTags,
  splitArtistTitle,
  tidy,
} from '@/lib/text/normalize';
import type { QueryIntent, QueryKind, VersionTag } from '@/types';

/* ─────────────────────────────  filler removal  ───────────────────────── */

/** Conversational scaffolding that carries no matching signal. */
const LEADING_FILLER: readonly RegExp[] = [
  /^\s*(?:please\s+)?(?:can\s+you\s+|could\s+you\s+|pls\s+|plz\s+)?(?:go\s+)?(?:play|put\s+on|find|search\s+for|look\s+up|get\s+me|i\s+want\s+to\s+hear|i\s+wanna\s+hear|lemme\s+hear|let\s+me\s+hear)\s+/i,
  /^\s*(?:what(?:'|’)?s|what\s+is|whats)\s+(?:that|the)\s+(?:song|track|tune)\s*(?:called)?\s*/i,
  /^\s*(?:i\s+think\s+)?(?:it(?:'|’)?s|its)\s+(?:called\s+)?/i,
  /^\s*(?:the\s+)?(?:song|track|tune)\s+(?:called\s+)?/i,
];

const INLINE_FILLER: readonly RegExp[] = [
  /\byou\s+know\s+the\s+one\b/gi,
  /\byou\s+know\b/gi,
  /\bor\s+something\b/gi,
  /\bi\s+think\b/gi,
  /\bsomething\s+like\s+that\b/gi,
  /\bkinda\s+like\b/gi,
  /\bsort\s+of\b/gi,
  /\bwhatever\s+its\s+called\b/gi,
  /\bthe\s+(?:song|track|tune)\s+(?:is|was)\b/gi,
];

/** Phrases after which the rest of the sentence is a remembered lyric. */
const LYRIC_MARKERS: readonly RegExp[] = [
  /\b(?:that|which|it)?\s*goes\s+(?:like|something\s+like)?\s*/i,
  /\bthe\s+(?:one|song|part)\s+(?:that|which)\s+goes\s*/i,
  /\blyrics?\s+(?:are|is|go|goes)?\s*/i,
  /\bwhere\s+(?:he|she|they|the\s+guy|the\s+singer)\s+(?:says?|sings?)\s*/i,
  /\b(?:he|she|they)\s+(?:says?|sings?)\s*/i,
  /\bstarts?\s+with\s*/i,
  /\bthe\s+line\s*/i,
  /\bsomething\s+about\s*/i,
];

/** "that <artist> song" — an extremely common way to phrase a vague query. */
const ARTIST_POSSESSIVE =
  /\bthat\s+([a-z0-9][a-z0-9'’\s.&-]{1,28}?)\s+(?:song|track|tune|one)\b/i;
const BY_ARTIST = /\bby\s+([a-z0-9][a-z0-9'’\s.&-]{1,40})$/i;
const WITH_ARTIST = /\bwith\s+([a-z0-9][a-z0-9'’\s.&-]{1,40})$/i;
const FROM_CONTEXT = /\bfrom\s+([a-z0-9][a-z0-9'’\s.&:-]{1,40}?)(?:\s+with\b|$)/i;

const GENRES: readonly string[] = [
  'rock', 'pop', 'jazz', 'rap', 'hip hop', 'hiphop', 'edm', 'country', 'metal',
  'indie', 'classical', 'rnb', 'r and b', 'soul', 'funk', 'disco', 'reggae',
  'punk', 'techno', 'house', 'lofi', 'kpop', 'k pop', 'blues', 'grunge',
  'ambient', 'drum and bass', 'garage', 'emo', 'folk', 'trap',
];

const NATURAL_MARKERS =
  /\b(?:that|the\s+one|kinda|sorta|something|remember|vibe|vibes|from\s+the|in\s+the\s+movie|tiktok|meme|advert|commercial|soundtrack)\b/i;

/* ────────────────────────────────  parsing  ───────────────────────────── */

function stripFiller(input: string): string {
  let out = input;
  for (const re of LEADING_FILLER) out = out.replace(re, ' ');
  for (const re of INLINE_FILLER) out = out.replace(re, ' ');
  return tidy(out.replace(/\s{2,}/g, ' '));
}

function extractYear(input: string): { year?: number; rest: string } {
  const match = /\b(?:from\s+|in\s+|circa\s+|around\s+)?((?:19|20)\d{2})\b/.exec(input);
  if (!match?.[1]) return { rest: input };
  const year = Number.parseInt(match[1], 10);
  if (year < 1900 || year > new Date().getFullYear() + 1) return { rest: input };
  return { year, rest: tidy(input.replace(match[0], ' ')) };
}

function extractLyricFragment(input: string): { fragment?: string; rest: string } {
  for (const marker of LYRIC_MARKERS) {
    const match = marker.exec(input);
    if (!match) continue;
    const after = input.slice(match.index + match[0].length).trim();
    // Needs to be substantial enough to be worth verifying against real lyrics.
    if (contentTokens(after).length < 2 || after.length < 6) continue;
    return {
      fragment: tidy(after.replace(/^["'“]|["'”]$/g, '')),
      rest: tidy(input.slice(0, match.index)),
    };
  }
  return { rest: input };
}

function extractGenres(input: string): string[] {
  const lower = ` ${input.toLowerCase()} `;
  return GENRES.filter((g) => lower.includes(` ${g} `));
}

function dedupe(values: ReadonlyArray<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value) continue;
    const trimmed = tidy(value);
    if (trimmed.length < 2) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Parse a raw query into structured intent.
 *
 * Ordering matters: lyric extraction runs before artist extraction so that a
 * lyric containing the word "by" is not mistaken for an artist clause.
 */
export function detectIntent(rawQuery: string): QueryIntent {
  const raw = tidy(rawQuery);
  const normalized = stripFiller(raw);

  const versionHints: VersionTag[] = detectVersionTags(raw);
  const genreHints = extractGenres(raw);

  const yearStep = extractYear(normalized);
  const lyricStep = extractLyricFragment(yearStep.rest);
  let working = lyricStep.rest;

  let artist: string | undefined;
  let title: string | undefined;
  let contextHint: string | undefined;

  // "that weeknd song ..." — the possessive form names the artist.
  const possessive = ARTIST_POSSESSIVE.exec(working);
  if (possessive?.[1]) {
    artist = tidy(possessive[1]);
    working = tidy(working.replace(possessive[0], ' '));
  }

  // "... from stranger things with kate bush"
  const fromMatch = FROM_CONTEXT.exec(working);
  if (fromMatch?.[1]) {
    contextHint = tidy(fromMatch[1]);
  }
  if (!artist) {
    const withMatch = WITH_ARTIST.exec(working);
    if (withMatch?.[1]) {
      artist = tidy(withMatch[1]);
      working = tidy(working.replace(withMatch[0], ' '));
    }
  }

  // "<title> by <artist>"
  if (!artist) {
    const byMatch = BY_ARTIST.exec(working);
    if (byMatch?.[1]) {
      artist = tidy(byMatch[1]);
      const head = tidy(working.slice(0, byMatch.index));
      if (contentTokens(head).length > 0) title = head;
      working = head;
    }
  }

  // "<artist> - <title>" / "<title> by <artist>" on the remaining text.
  if (!artist && !title) {
    const split = splitArtistTitle(working);
    if (split) {
      artist = split.artist;
      title = split.title;
    }
  }

  // "bohemian rhapsody live" -> title "bohemian rhapsody", hint ['live'].
  // Leaving the version word inside the title would depress its similarity
  // against every real track, including the live one the user asked for.
  const VERSION_WORDS = new RegExp(
    '\\b(?:live|remix|acoustic|instrumental|karaoke|cover|demo|radio\\s?edit|extended|remaster(?:ed)?|sped\\s?up|slowed|nightcore|unplugged|orchestral|tribute|version|edit)\\b',
    'gi',
  );

  if (!title && !lyricStep.fragment) {
    const remainder = tidy(working.replace(/\b(?:song|track|tune|one)\b/gi, ' '));
    if (contentTokens(remainder).length > 0) title = remainder;
  }

  if (title && versionHints.length > 0) {
    const stripped = tidy(title.replace(VERSION_WORDS, ' '));
    if (contentTokens(stripped).length > 0) title = stripped;
  }

  const isNaturalLanguage =
    Boolean(lyricStep.fragment) ||
    Boolean(contextHint) ||
    (contentTokens(raw).length >= 5 && NATURAL_MARKERS.test(raw));

  let kind: QueryKind = 'unknown';
  if (lyricStep.fragment) kind = 'lyric';
  else if (isNaturalLanguage) kind = 'natural';
  else if (artist && title) kind = 'artist-title';
  else if (artist) kind = 'artist';
  else if (title) kind = 'title';

  /* Build the provider query list, best-first. Multiple phrasings are cheap
     (they hit the same cache) and dramatically improve recall on vague input. */
  const searchQueries = dedupe([
    artist && title ? `${artist} ${title}` : undefined,
    artist && lyricStep.fragment ? `${artist} ${lyricStep.fragment}` : undefined,
    title,
    lyricStep.fragment,
    normalized !== raw ? normalized : undefined,
    contextHint && artist ? `${artist} ${contextHint}` : undefined,
    artist,
    raw,
  ]).slice(0, 5);

  return {
    raw,
    normalized,
    kind,
    title,
    artist,
    year: yearStep.year,
    versionHints,
    lyricFragment: lyricStep.fragment,
    genreHints,
    isNaturalLanguage,
    searchQueries: searchQueries.length > 0 ? searchQueries : [raw],
  };
}

/**
 * Should we spend an AI call on this? Precise queries do not need one, and
 * skipping them keeps the common path fast and free.
 */
export function needsSemanticHelp(intent: QueryIntent): boolean {
  if (intent.isNaturalLanguage) return true;
  if (intent.kind === 'lyric' || intent.kind === 'natural') return true;
  if (intent.kind === 'unknown') return true;
  // Long queries that produced no confident artist/title split.
  return contentTokens(intent.raw).length >= 6 && !intent.artist;
}
