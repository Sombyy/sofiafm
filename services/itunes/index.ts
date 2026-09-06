/**
 * iTunes Search API — https://performance-partners.apple.com/search-api
 *
 * Why this is the default provider:
 *  - No API key, no signup, no OAuth.
 *  - Enormous, well-curated catalogue with clean canonical metadata.
 *  - Publishes an official 30-second `previewUrl` that Apple intends to be
 *    played. We stream that URL directly in an <audio> element. We never
 *    download, cache, re-host or extract it.
 *
 * Constraints Apple imposes:
 *  - Undocumented soft limit of roughly 20 calls/minute per IP, so every query
 *    goes through our TtlCache.
 *  - No CORS headers, hence the server-side proxy — the browser never calls it.
 */

import { getConfig } from '@/lib/env';
import { providerCache } from '@/lib/cache';
import { fetchJson, qs } from '@/lib/http';
import { normalizeText } from '@/lib/text/normalize';
import type { MusicProvider, ProviderCallOptions } from '@/services/types';
import { makeTrack, upscaleArtwork, yearFrom } from '@/services/track';
import type { PlaybackOption, Track } from '@/types';

const ENDPOINT = 'https://itunes.apple.com/search';

interface ItunesRow {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  artistId?: number;
  collectionId?: number;
  collectionName?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
  previewUrl?: string;
  trackViewUrl?: string;
  releaseDate?: string;
  trackExplicitness?: string;
  primaryGenreName?: string;
  kind?: string;
}

interface ItunesResponse {
  resultCount?: number;
  results?: ItunesRow[];
}

function toTrack(row: ItunesRow, rank: number): Track | null {
  if (!row.trackName || !row.artistName || row.trackId === undefined) return null;
  if (row.kind && row.kind !== 'song') return null;

  const artwork = upscaleArtwork(row.artworkUrl100);
  const url =
    row.trackViewUrl ??
    `https://music.apple.com/search?term=${encodeURIComponent(
      `${row.artistName} ${row.trackName}`,
    )}`;

  const playback: PlaybackOption[] = [];
  if (row.previewUrl) {
    playback.push({
      kind: 'preview',
      id: row.previewUrl,
      url: row.previewUrl,
      full: false,
      requiresAuth: false,
      requiresPremium: false,
      label: 'APPLE 30s PREVIEW',
      durationMs: 30_000,
    });
  }

  return makeTrack({
    title: row.trackName,
    artist: row.artistName,
    album: row.collectionName
      ? {
          id: row.collectionId ? String(row.collectionId) : undefined,
          name: row.collectionName,
          artwork,
          releaseYear: yearFrom(row.releaseDate),
        }
      : undefined,
    artwork,
    durationMs: row.trackTimeMillis,
    releaseYear: yearFrom(row.releaseDate),
    explicit: row.trackExplicitness === 'explicit',
    source: {
      provider: 'itunes',
      id: String(row.trackId),
      url,
      rank,
      previewUrl: row.previewUrl,
    },
    playback,
  });
}

export const itunesProvider: MusicProvider = {
  id: 'itunes',
  label: 'ITUNES',

  isConfigured(): boolean {
    return true;
  },

  async search(query: string, options: ProviderCallOptions = {}): Promise<Track[]> {
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 50);
    const term = normalizeText(query);
    if (term.length === 0) return [];

    const url = `${ENDPOINT}?${qs({
      term,
      media: 'music',
      entity: 'song',
      limit,
      // A broad country gives the widest catalogue; explicit results included
      // so the canonical version of a track is not filtered out.
      country: 'US',
      explicit: 'Yes',
    })}`;

    const key = `itunes:${term}:${limit}`;
    const rows = await providerCache.wrap(
      key,
      async () => {
        const data = await fetchJson<ItunesResponse>(url, {
          timeoutMs: getConfig().providerTimeoutMs,
          signal: options.signal,
          label: 'itunes',
        });
        return data.results ?? [];
      },
      getConfig().searchCacheTtlMs,
    );

    const out: Track[] = [];
    (rows as ItunesRow[]).forEach((row, index) => {
      const track = toTrack(row, index);
      if (track) out.push(track);
    });
    return out;
  },
};
