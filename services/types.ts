/**
 * Provider contracts.
 *
 * The pipeline only ever talks to these interfaces, so a provider can be added,
 * swapped or removed without the ranker or the UI knowing. Adding e.g. Apple
 * MusicKit later means writing one file that satisfies `MusicProvider` and
 * registering it — nothing downstream changes.
 */

import type {
  AiHypothesis,
  PlaybackOption,
  ProviderId,
  Track,
} from '@/types';

export interface ProviderCallOptions {
  limit?: number;
  signal?: AbortSignal;
}

/** Anything that can answer "which tracks match this text?". */
export interface MusicProvider {
  readonly id: ProviderId;
  readonly label: string;
  /** false when the required credentials are absent; the pipeline skips it. */
  isConfigured(): boolean;
  /** Ordered best-first by the provider's own relevance model. */
  search(query: string, options?: ProviderCallOptions): Promise<Track[]>;
}

/**
 * Anything that can turn a known track into something the browser can play.
 * Kept separate from MusicProvider because the two are independently useful:
 * iTunes searches but resolves only previews; YouTube resolves full audio but
 * is too quota-expensive to search on every keystroke.
 */
export interface PlaybackResolver {
  readonly id: ProviderId;
  isConfigured(): boolean;
  resolve(track: Track, options?: ProviderCallOptions): Promise<PlaybackOption | null>;
}

/** Lyrics lookup, used to *verify* fragment queries rather than to guess. */
export interface LyricsProvider {
  readonly id: string;
  isConfigured(): boolean;
  /** Plain lyrics for a known artist/title pair, or null. */
  lyricsFor(
    artist: string,
    title: string,
    options?: ProviderCallOptions,
  ): Promise<string | null>;
}

/**
 * Optional semantic layer. Its output is treated strictly as *extra search
 * queries and ranking hints* — never as an answer — so a hallucinated song
 * cannot reach the user: it has to be corroborated by a real catalogue hit.
 */
export interface SemanticProvider {
  readonly id: string;
  isConfigured(): boolean;
  interpret(query: string, options?: ProviderCallOptions): Promise<AiHypothesis[]>;
}
