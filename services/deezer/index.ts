/**
 * Deezer public API — https://developers.deezer.com/api
 *
 * Second keyless catalogue. Its value is not just extra coverage: because it is
 * an *independent* index, agreement between Deezer and iTunes is a genuinely
 * strong signal that a candidate is the canonical recording. The ranker uses
 * that as its `agreement` term.
 *
 * Deezer also publishes an official 30-second `preview` MP3 which we stream
 * directly. Nothing is downloaded or re-hosted.
 *
 * Quirks handled here:
 *  - Errors arrive as HTTP 200 with an `{ error: {...} }` body.
 *  - `rank` is an arbitrary popularity integer (roughly 0..1,000,000).
 *  - No CORS headers, so this only ever runs server-side.
 */

import { getConfig } from '@/lib/env';
import { providerCache } from '@/lib/cache';
import { ProviderError } from '@/lib/errors';
import { fetchJson, qs } from '@/lib/http';
import { normalizeText } from '@/lib/text/normalize';
import type { MusicProvider, ProviderCallOptions } from '@/services/types';
import { makeTrack } from '@/services/track';
import type { PlaybackOption, Track } from '@/types';

const ENDPOINT = 'https://api.deezer.com/search';

interface DeezerArtist {
  id?: number;
  name?: string;
  link?: string;
}

interface DeezerAlbum {
  id?: number;
  title?: string;
  cover_medium?: string;
  cover_big?: string;
  cover_xl?: string;
}

interface DeezerRow {
  id?: number;
  title?: string;
  title_short?: string;
  link?: string;
  duration?: number;
  rank?: number;
  explicit_lyrics?: boolean;
  preview?: string;
  artist?: DeezerArtist;
  album?: DeezerAlbum;
  type?: string;
}

interface DeezerResponse {
  data?: DeezerRow[];
  error?: { type?: string; message?: string; code?: number };
}

/**
 * Deezer's `rank` into 0..1.
 *
 * Measured against the live API, the interesting band is roughly 300k-1.0M:
 * a canonical hit sits near 985k while same-titled covers land at 495k-660k.
 * Mapping that window and then applying an exponent turns a narrow numeric
 * spread into a decisive ranking signal (985k -> 0.96, 495k -> 0.10).
 */
function normalizeRank(rank: number | undefined): number | undefined {
  if (rank === undefined || !Number.isFinite(rank)) return undefined;
  const windowed = Math.max(0, Math.min(1, (rank - 300_000) / 700_000));
  return windowed ** 1.8;
}

function toTrack(row: DeezerRow, rank: number): Track | null {
  const title = row.title ?? row.title_short;
  const artist = row.artist?.name;
  if (!title || !artist || row.id === undefined) return null;

  const artwork = row.album?.cover_xl ?? row.album?.cover_big ?? row.album?.cover_medium;

  const playback: PlaybackOption[] = [];
  if (row.preview) {
    playback.push({
      kind: 'preview',
      id: row.preview,
      url: row.preview,
      full: false,
      requiresAuth: false,
      requiresPremium: false,
      label: 'DEEZER 30s PREVIEW',
      durationMs: 30_000,
    });
  }

  return makeTrack({
    title,
    artist,
    album: row.album?.title
      ? {
          id: row.album.id ? String(row.album.id) : undefined,
          name: row.album.title,
          artwork,
        }
      : undefined,
    artwork,
    durationMs: row.duration ? row.duration * 1000 : undefined,
    explicit: row.explicit_lyrics,
    source: {
      provider: 'deezer',
      id: String(row.id),
      url: row.link ?? `https://www.deezer.com/track/${row.id}`,
      rank,
      popularity: normalizeRank(row.rank),
      previewUrl: row.preview,
    },
    playback,
  });
}

export const deezerProvider: MusicProvider = {
  id: 'deezer',
  label: 'DEEZER',

  isConfigured(): boolean {
    return true;
  },

  async search(query: string, options: ProviderCallOptions = {}): Promise<Track[]> {
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 50);
    const term = normalizeText(query);
    if (term.length === 0) return [];

    const url = `${ENDPOINT}?${qs({ q: term, limit, order: 'RANKING' })}`;
    const key = `deezer:${term}:${limit}`;

    const rows = await providerCache.wrap(
      key,
      async () => {
        const data = await fetchJson<DeezerResponse>(url, {
          timeoutMs: getConfig().providerTimeoutMs,
          signal: options.signal,
          label: 'deezer',
        });
        if (data.error) {
          const quotaish = /quota|limit/i.test(data.error.message ?? '');
          throw new ProviderError(
            quotaish ? 'E_RATE_LIMIT' : 'E_PROVIDER_DOWN',
            `deezer error ${data.error.code ?? '?'}`,
          );
        }
        return data.data ?? [];
      },
      getConfig().searchCacheTtlMs,
    );

    const out: Track[] = [];
    (rows as DeezerRow[]).forEach((row, index) => {
      const track = toTrack(row, index);
      if (track) out.push(track);
    });
    return out;
  },
};
