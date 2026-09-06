/**
 * LRCLIB — https://lrclib.net/docs
 *
 * Free, keyless, community lyrics database. It asks for a descriptive
 * User-Agent, which lib/http supplies.
 *
 * IMPORTANT — what this is for. LRCLIB's search matches *metadata*, not lyric
 * text, so it cannot answer "which song contains this line?" directly. We use
 * it the other way round, as a VERIFIER:
 *
 *   1. The catalogues propose candidate songs for the query.
 *   2. For the top few candidates we fetch their real lyrics.
 *   3. We check whether the user's remembered fragment actually appears.
 *
 * A candidate whose real lyrics contain the fragment gets a large ranking
 * bonus. This is why "the song that goes im blinded by the lights" can resolve
 * confidently without anything hallucinating an answer: the confirmation comes
 * from the actual lyric text.
 */

import { providerCache } from '@/lib/cache';
import { getConfig } from '@/lib/env';
import { fetchJson, qs } from '@/lib/http';
import { normalizeText } from '@/lib/text/normalize';
import { diceCoefficient } from '@/lib/text/similarity';
import type { LyricsProvider, ProviderCallOptions } from '@/services/types';

const SEARCH_URL = 'https://lrclib.net/api/search';

interface LrclibRow {
  id?: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export const lrclibProvider: LyricsProvider = {
  id: 'lrclib',

  isConfigured(): boolean {
    return true;
  },

  async lyricsFor(
    artist: string,
    title: string,
    options: ProviderCallOptions = {},
  ): Promise<string | null> {
    const a = artist.trim();
    const t = title.trim();
    if (t.length === 0) return null;

    const key = `lrclib:${normalizeText(a)}:${normalizeText(t)}`;
    const rows = (await providerCache.wrap(
      key,
      async () => {
        const url = `${SEARCH_URL}?${qs({ track_name: t, artist_name: a })}`;
        try {
          return await fetchJson<LrclibRow[]>(url, {
            timeoutMs: Math.min(getConfig().providerTimeoutMs, 4000),
            signal: options.signal,
            label: 'lrclib',
          });
        } catch {
          // Lyrics are an enhancement, never a hard dependency.
          return [];
        }
      },
      24 * 60 * 60_000,
    )) as LrclibRow[];

    if (!Array.isArray(rows) || rows.length === 0) return null;

    // Prefer a row whose own metadata genuinely matches what we asked for.
    let best: { text: string; score: number } | null = null;
    for (const row of rows) {
      const text = row.plainLyrics ?? stripTimestamps(row.syncedLyrics);
      if (!text || text.trim().length === 0) continue;
      const score =
        diceCoefficient(normalizeText(row.trackName ?? ''), normalizeText(t)) * 0.6 +
        diceCoefficient(normalizeText(row.artistName ?? ''), normalizeText(a)) * 0.4;
      if (!best || score > best.score) best = { text, score };
    }

    return best && best.score > 0.45 ? best.text : null;
  },
};

/** "[00:12.34] line" -> "line". */
function stripTimestamps(synced: string | null | undefined): string | null {
  if (!synced) return null;
  return synced.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]\s*/g, '');
}

/**
 * Does `fragment` genuinely appear in `lyrics`?
 *
 * Returns 0..1. Exact normalised substring is 1.0; we then fall back to a
 * sliding-window bigram comparison so half-remembered lines
 * ("im blinded by the lights" vs "I'm blinded by the lights") still confirm.
 */
export function lyricFragmentMatch(fragment: string, lyrics: string): number {
  const needle = normalizeText(fragment);
  if (needle.length < 6) return 0;
  const haystack = normalizeText(lyrics);
  if (haystack.length === 0) return 0;

  if (haystack.includes(needle)) return 1;

  // Try progressively shorter prefixes — people misremember the tail most.
  const words = needle.split(' ');
  for (let take = words.length; take >= 4; take -= 1) {
    const slice = words.slice(0, take).join(' ');
    if (slice.length >= 10 && haystack.includes(slice)) {
      return 0.75 + 0.25 * (take / words.length);
    }
  }

  // Fuzzy sweep: compare the fragment against equal-length windows.
  const windowSize = needle.length;
  if (haystack.length < windowSize) return 0;
  const step = Math.max(4, Math.floor(windowSize / 4));
  let best = 0;
  for (let i = 0; i + windowSize <= haystack.length; i += step) {
    const score = diceCoefficient(needle, haystack.slice(i, i + windowSize));
    if (score > best) best = score;
    if (best > 0.92) break;
  }
  return best > 0.72 ? best * 0.85 : 0;
}
