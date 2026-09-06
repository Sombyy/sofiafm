/**
 * The Track factory.
 *
 * Every provider funnels its raw rows through `makeTrack`, which does the title
 * parsing, artist splitting and canonical-key derivation once, in one place.
 * That guarantees two providers describing the same song land on the same id
 * and can therefore be merged.
 */

import { canonicalKey, parseTitle, splitArtists, tidy } from '@/lib/text/normalize';
import type { Album, PlaybackOption, SourceRef, Track } from '@/types';

export interface MakeTrackInput {
  title: string;
  artist: string;
  album?: Album;
  artwork?: string;
  durationMs?: number;
  releaseYear?: number;
  explicit?: boolean;
  isrc?: string;
  source: SourceRef;
  playback?: PlaybackOption[];
}

export function makeTrack(input: MakeTrackInput): Track {
  const parsed = parseTitle(input.title);
  const artists = splitArtists(input.artist).map((name) => ({ name }));
  const primary = artists[0]?.name ?? tidy(input.artist);

  if (parsed.featured) {
    for (const name of splitArtists(parsed.featured)) {
      if (!artists.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
        artists.push({ name });
      }
    }
  }

  return {
    id: canonicalKey(primary, parsed.baseTitle, parsed.versionTags),
    title: tidy(parsed.cleanTitle),
    baseTitle: tidy(parsed.baseTitle),
    versionTags: parsed.versionTags,
    artist: primary,
    artists,
    album: input.album,
    artwork: input.artwork ?? input.album?.artwork,
    durationMs: input.durationMs,
    releaseYear: input.releaseYear ?? input.album?.releaseYear,
    explicit: input.explicit,
    isrc: input.isrc,
    sources: [input.source],
    playback: input.playback ?? [],
  };
}

/** ISO date or year string -> a four-digit year, when one is present. */
export function yearFrom(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /(\d{4})/.exec(value);
  if (!match?.[1]) return undefined;
  const year = Number.parseInt(match[1], 10);
  return year >= 1880 && year <= 2100 ? year : undefined;
}

/*
 * Previews are interchangeable so two is plenty, but YouTube options are a
 * fallback CHAIN — if the first is blocked in someone's region we want the
 * second and third to still be there.
 */
const MAX_OPTIONS_PER_KIND = 4;

/** Of two labels for the same recording, the one a human would rather read. */
function pickCleanerLabel(a: Track, b: Track): Track {
  if (a.versionTags.length !== b.versionTags.length) {
    return a.versionTags.length < b.versionTags.length ? a : b;
  }
  return a.title.length <= b.title.length ? a : b;
}

/**
 * Merge a duplicate of the same song discovered by another provider.
 * The richer record wins field by field; sources and playback options union.
 */
export function mergeTracks(base: Track, incoming: Track): Track {
  const sources = [...base.sources];
  for (const source of incoming.sources) {
    if (!sources.some((s) => s.provider === source.provider && s.id === source.id)) {
      sources.push(source);
    }
  }

  /*
   * Union the playback options, but cap each kind. A track merged from a dozen
   * catalogue rows otherwise collects a dozen interchangeable 30s preview URLs,
   * which bloats the payload and makes "try the next source" cycle through
   * near-identical entries.
   */
  const playback = [...base.playback];
  const perKind = new Map<PlaybackOption['kind'], number>();
  for (const option of playback) {
    perKind.set(option.kind, (perKind.get(option.kind) ?? 0) + 1);
  }
  for (const option of incoming.playback) {
    if (playback.some((p) => p.kind === option.kind && p.id === option.id)) continue;
    if ((perKind.get(option.kind) ?? 0) >= MAX_OPTIONS_PER_KIND) continue;
    playback.push(option);
    perKind.set(option.kind, (perKind.get(option.kind) ?? 0) + 1);
  }

  const artists = [...base.artists];
  for (const artist of incoming.artists) {
    if (!artists.some((a) => a.name.toLowerCase() === artist.name.toLowerCase())) {
      artists.push(artist);
    }
  }

  /*
   * Two records that merged are the same recording by definition, so the only
   * question is which LABEL to show. Prefer the cleanest: fewest version
   * qualifiers, then shortest. That is what turns a merged
   * {"Bohemian Rhapsody", "Bohemian Rhapsody - 2011 Remaster"} pair back into
   * plain "Bohemian Rhapsody" for the user.
   */
  const cleaner = pickCleanerLabel(base, incoming);

  return {
    ...base,
    title: cleaner.title,
    baseTitle: cleaner.baseTitle,
    versionTags: cleaner.versionTags,
    artists,
    album: base.album ?? incoming.album,
    artwork: base.artwork ?? incoming.artwork,
    durationMs: base.durationMs ?? incoming.durationMs,
    releaseYear: base.releaseYear ?? incoming.releaseYear,
    explicit: base.explicit ?? incoming.explicit,
    isrc: base.isrc ?? incoming.isrc,
    sources,
    playback,
  };
}

/** Upscale a provider artwork URL where the CDN supports a size token. */
export function upscaleArtwork(url: string | undefined): string | undefined {
  if (!url) return undefined;
  // Apple serves /100x100bb.jpg style paths.
  return url.replace(/\/(\d{2,4})x(\d{2,4})(bb|-?\w*)?\.(jpg|png)/i, '/512x512bb.$4');
}
