/**
 * Spotify Web API — catalogue search + playback option construction.
 *
 * PLATFORM REALITY, stated plainly because the UI must not over-promise:
 *
 *  - `preview_url` is DEPRECATED. Apps registered after ~Nov 2024 receive
 *    `null` for it. We therefore never rely on Spotify for audio previews; if a
 *    value does come back we use it as a bonus, nothing more.
 *
 *  - Full-track playback in a browser is possible ONLY through the Web Playback
 *    SDK, which requires (a) a user OAuth token with the `streaming` scope and
 *    (b) a Spotify PREMIUM account. There is no legitimate way around either.
 *
 *  - So every Spotify track always gets an *embed* playback option too. The
 *    official iframe plays a 30s preview for anonymous listeners and the full
 *    track for a logged-in Premium listener — Spotify's own behaviour, which we
 *    surface rather than circumvent.
 */

import { getConfig, hasSpotifyApp } from '@/lib/env';
import { providerCache } from '@/lib/cache';
import { fetchJson, qs } from '@/lib/http';
import { tidy } from '@/lib/text/normalize';
import type {
  MusicProvider,
  PlaybackResolver,
  ProviderCallOptions,
} from '@/services/types';
import { makeTrack, yearFrom } from '@/services/track';
import type { PlaybackOption, Track } from '@/types';
import { getAppToken } from './auth';

const SEARCH_URL = 'https://api.spotify.com/v1/search';

/** Hard ceiling Spotify enforces on search `limit`. Above it: 400, not a clamp. */
const SPOTIFY_SEARCH_MAX = 10;

interface SpotifyImage {
  url?: string;
  width?: number;
  height?: number;
}

interface SpotifyArtistRef {
  id?: string;
  name?: string;
}

interface SpotifyAlbumRef {
  id?: string;
  name?: string;
  images?: SpotifyImage[];
  release_date?: string;
}

interface SpotifyTrackRow {
  id?: string;
  name?: string;
  uri?: string;
  duration_ms?: number;
  popularity?: number;
  explicit?: boolean;
  preview_url?: string | null;
  artists?: SpotifyArtistRef[];
  album?: SpotifyAlbumRef;
  external_urls?: { spotify?: string };
  external_ids?: { isrc?: string };
  is_playable?: boolean;
}

interface SpotifySearchResponse {
  tracks?: { items?: SpotifyTrackRow[] };
}

function pickArtwork(images: SpotifyImage[] | undefined): string | undefined {
  if (!images || images.length === 0) return undefined;
  const sorted = [...images].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  return sorted[0]?.url;
}

/** The official embed player URL for a track. */
export function spotifyEmbedUrl(trackId: string): string {
  return `https://open.spotify.com/embed/track/${trackId}?utm_source=generator&theme=0`;
}

function toTrack(row: SpotifyTrackRow, rank: number): Track | null {
  if (!row.id || !row.name || !row.artists || row.artists.length === 0) return null;

  const artistNames = row.artists
    .map((a) => a.name)
    .filter((n): n is string => Boolean(n));
  if (artistNames.length === 0) return null;

  const artwork = pickArtwork(row.album?.images);
  const openUrl = row.external_urls?.spotify ?? `https://open.spotify.com/track/${row.id}`;

  const playback: PlaybackOption[] = [
    {
      kind: 'spotify',
      id: row.uri ?? `spotify:track:${row.id}`,
      url: openUrl,
      full: true,
      requiresAuth: true,
      requiresPremium: true,
      label: 'SPOTIFY (PREMIUM)',
      durationMs: row.duration_ms,
    },
  ];

  // `preview_url` is deprecated for newer apps; treat any value as a bonus.
  if (row.preview_url) {
    playback.push({
      kind: 'preview',
      id: row.preview_url,
      url: row.preview_url,
      full: false,
      requiresAuth: false,
      requiresPremium: false,
      label: 'SPOTIFY 30s PREVIEW',
      durationMs: 30_000,
    });
  }

  return makeTrack({
    title: row.name,
    artist: artistNames.join(', '),
    album: row.album?.name
      ? {
          id: row.album.id,
          name: row.album.name,
          artwork,
          releaseYear: yearFrom(row.album.release_date),
        }
      : undefined,
    artwork,
    durationMs: row.duration_ms,
    releaseYear: yearFrom(row.album?.release_date),
    explicit: row.explicit,
    isrc: row.external_ids?.isrc,
    source: {
      provider: 'spotify',
      id: row.id,
      url: openUrl,
      rank,
      popularity:
        row.popularity === undefined
          ? undefined
          : Math.max(0, Math.min(1, row.popularity / 100)),
      previewUrl: row.preview_url ?? undefined,
    },
    playback,
  });
}

export const spotifyProvider: MusicProvider = {
  id: 'spotify',
  label: 'SPOTIFY',

  isConfigured(): boolean {
    return hasSpotifyApp();
  },

  async search(query: string, options: ProviderCallOptions = {}): Promise<Track[]> {
    if (!hasSpotifyApp()) return [];
    /*
     * Spotify's search caps `limit` at 10 for an app on the standard
     * client-credentials quota, and answers 400 "Invalid limit" for anything
     * above it — not a clamped result, an outright refusal. Asking for the
     * documented maximum of 50 therefore failed EVERY search, silently costing
     * the ranker a whole catalogue. Probed empirically: 10 passes, 20 does not.
     */
    const limit = Math.min(Math.max(options.limit ?? SPOTIFY_SEARCH_MAX, 1), SPOTIFY_SEARCH_MAX);
    const term = tidy(query);
    if (term.length === 0) return [];

    const key = `spotify:${term.toLowerCase()}:${limit}`;
    const rows = await providerCache.wrap(
      key,
      async () => {
        const token = await getAppToken();
        const url = `${SEARCH_URL}?${qs({ q: term, type: 'track', limit, market: 'US' })}`;
        const data = await fetchJson<SpotifySearchResponse>(url, {
          timeoutMs: getConfig().providerTimeoutMs,
          signal: options.signal,
          headers: { Authorization: `Bearer ${token}` },
          label: 'spotify',
        });
        return data.tracks?.items ?? [];
      },
      getConfig().searchCacheTtlMs,
    );

    const out: Track[] = [];
    (rows as SpotifyTrackRow[]).forEach((row, index) => {
      const track = toTrack(row, index);
      if (track) out.push(track);
    });
    return out;
  },
};

/**
 * Attach a Spotify playback option to a track we found elsewhere, by looking it
 * up with a field-scoped query. Used when a track came from iTunes/Deezer only.
 */
export const spotifyResolver: PlaybackResolver = {
  id: 'spotify',

  isConfigured(): boolean {
    return hasSpotifyApp();
  },

  async resolve(
    track: Track,
    options: ProviderCallOptions = {},
  ): Promise<PlaybackOption | null> {
    const existing = track.playback.find((p) => p.kind === 'spotify');
    if (existing) return existing;
    if (!hasSpotifyApp()) return null;

    // Field filters make this far more precise than a bag-of-words query.
    const scoped = `track:${track.baseTitle} artist:${track.artist}`;
    const results = await spotifyProvider.search(scoped, { ...options, limit: 5 });
    const match = results[0];
    return match?.playback.find((p) => p.kind === 'spotify') ?? null;
  },
};
