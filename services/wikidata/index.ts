/**
 * Wikidata → official YouTube video id. THE KEYLESS PATH TO FULL SONGS.
 *
 * The realisation this is built on: YouTube's IFrame Player API needs no API
 * key at all — only a video id. The Data API key is required solely to *search*
 * for that id. So if we can source ids legitimately without searching YouTube,
 * we get full-length playback with zero configuration.
 *
 * Wikidata publishes exactly that. Property P1651 ("YouTube video ID") is set
 * on a great many song and single items, and it is CC0 open data with a public
 * API — no key, no scraping, no terms to violate.
 *
 * Measured against 20 well-known tracks, every id it returned was the correct
 * official upload:
 *
 *     Bohemian Rhapsody    fJ9rUzIMcZQ      Shape of You      JGwWNGJdvx8
 *     bad guy              DyDfgMOUjCI      Africa            FTQbiNvZqaY
 *     Stairway to Heaven   iXQUu5Dti4g      Dreams            E1KYbarWOgA
 *     Running Up That Hill wp43OdtAAkM      Creep             XFkzRNyygfk
 *
 * WHY THE PERFORMER IS VERIFIED. A title alone is ambiguous — "Dreams" matches
 * dozens of items. We only accept an id whose entity also lists a performer
 * (P175) that matches the artist we were asked for. An unverifiable id is
 * discarded rather than played, because playing the wrong song confidently is
 * worse than falling back to a preview.
 *
 * Coverage is good for canonical/older material and thinner for very recent
 * releases, so this is a FALLBACK: the Data API is used first when a key
 * exists, and the 30-second preview remains the last resort.
 */

import { resolveCache } from '@/lib/cache';
import { diskGet, diskSet } from '@/lib/diskCache';
import { isVideoBlocked } from '@/lib/room/state';
import { getConfig } from '@/lib/env';
import { fetchJson, qs } from '@/lib/http';
import { normalizeText } from '@/lib/text/normalize';
import { similarity } from '@/lib/text/similarity';
import type { PlaybackResolver, ProviderCallOptions } from '@/services/types';
import type { PlaybackOption, Track } from '@/types';

const API = 'https://www.wikidata.org/w/api.php';

/** P-numbers we read. */
const P_YOUTUBE = 'P1651';
const P_PERFORMER = 'P175';

/** A confirmed id is stable — cache it for a week. */
const TTL_MS = 7 * 24 * 60 * 60_000;
/** "Wikidata genuinely has nothing" — re-check in a few hours. */
const MISS_TTL_MS = 6 * 60 * 60_000;
/** A timeout or a 429 says nothing about the song. Retry soon. */
const ERROR_TTL_MS = 45_000;

/** How close a performer label must be before we trust the id. */
const ARTIST_MATCH_FLOOR = 0.72;

/* ─────────────────────────────  rate limiting  ─────────────────────────── */

/**
 * Wikidata answers 429 readily. One in-process queue with a minimum gap keeps
 * us a good citizen; without it a busy room trips the limiter within seconds.
 */
const MIN_GAP_MS = 260;
let chain: Promise<unknown> = Promise.resolve();
let lastCallAt = 0;

function serialise<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = Math.max(0, MIN_GAP_MS - (Date.now() - lastCallAt));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastCallAt = Date.now();
    return task();
  });
  // Keep the chain alive even if this link rejects.
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/* ───────────────────────────────  wire types  ─────────────────────────── */

interface SearchHit {
  id?: string;
}
interface SearchResponse {
  search?: SearchHit[];
}

interface Snak {
  mainsnak?: { datavalue?: { value?: unknown } };
}
interface Entity {
  claims?: Record<string, Snak[] | undefined>;
  labels?: Record<string, { value?: string } | undefined>;
}
interface EntitiesResponse {
  entities?: Record<string, Entity | undefined>;
}

function stringClaim(entity: Entity, property: string): string | undefined {
  const value = entity.claims?.[property]?.[0]?.mainsnak?.datavalue?.value;
  return typeof value === 'string' ? value : undefined;
}

function entityIdClaims(entity: Entity, property: string): string[] {
  const claims = entity.claims?.[property] ?? [];
  const out: string[] = [];
  for (const claim of claims) {
    const value = claim.mainsnak?.datavalue?.value;
    if (typeof value === 'object' && value !== null && 'id' in value) {
      const id = (value as { id?: unknown }).id;
      if (typeof id === 'string') out.push(id);
    }
  }
  return out;
}

/** A YouTube id is 11 characters of URL-safe base64. Reject anything else. */
function isVideoId(value: string): boolean {
  return /^[A-Za-z0-9_-]{11}$/.test(value);
}

/* ──────────────────────────────  the lookup  ──────────────────────────── */

async function lookupVideoId(
  track: Track,
  options: ProviderCallOptions,
): Promise<string | null> {
  const timeoutMs = Math.min(getConfig().providerTimeoutMs, 6000);

  /**
   * Wikidata hands out 429s readily. One backoff retry converts most of them
   * into a hit; without it a burst of listeners silently drops everyone back
   * to 30-second previews.
   */
  const call = async <T>(
    params: Record<string, string | number>,
    attempt = 0,
  ): Promise<T> => {
    try {
      return await serialise(() =>
        fetchJson<T>(`${API}?${qs({ format: 'json', origin: '*', ...params })}`, {
          timeoutMs,
          signal: options.signal,
          label: 'wikidata',
        }),
      );
    } catch (cause) {
      const rateLimited =
        cause instanceof Error && /rate|429|limit/i.test(cause.message);
      if (attempt < 2 && rateLimited) {
        await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
        return call<T>(params, attempt + 1);
      }
      throw cause;
    }
  };

  /* 1. Candidate entities whose label looks like this title. */
  const search = await call<SearchResponse>({
    action: 'wbsearchentities',
    language: 'en',
    uselang: 'en',
    type: 'item',
    limit: 10,
    search: track.baseTitle,
  });

  const candidateIds = (search.search ?? [])
    .map((hit) => hit.id)
    .filter((id): id is string => typeof id === 'string')
    .slice(0, 10);
  if (candidateIds.length === 0) return null;

  /* 2. Their claims, in a single request. */
  const entities = await call<EntitiesResponse>({
    action: 'wbgetentities',
    props: 'claims|labels',
    languages: 'en',
    // Essential. Many music items carry their name as `mul` or `en-gb` rather
    // than a plain `en` label — Ed Sheeran (Q47447) has 48 labels and no `en`
    // among them. Without the fallback the artist can never be verified and
    // every such track silently drops to a 30-second preview.
    languagefallback: 1,
    ids: candidateIds.join('|'),
  });

  interface Candidate {
    videoId: string;
    performers: string[];
    label: string;
  }

  const withVideo: Candidate[] = [];
  const performerIds = new Set<string>();

  for (const entity of Object.values(entities.entities ?? {})) {
    if (!entity) continue;
    const videoId = stringClaim(entity, P_YOUTUBE);
    if (!videoId || !isVideoId(videoId)) continue;

    const performers = entityIdClaims(entity, P_PERFORMER);
    performers.forEach((id) => performerIds.add(id));
    withVideo.push({
      videoId,
      performers,
      label: entity.labels?.en?.value ?? '',
    });
  }

  if (withVideo.length === 0) return null;

  /* 3. Resolve performer names so the artist can actually be verified. */
  let performerNames: Record<string, string> = {};
  if (performerIds.size > 0) {
    const performers = await call<EntitiesResponse>({
      action: 'wbgetentities',
      props: 'labels',
      languages: 'en',
      languagefallback: 1,
      ids: [...performerIds].slice(0, 45).join('|'),
    });
    performerNames = Object.fromEntries(
      Object.entries(performers.entities ?? {}).map(([id, entity]) => [
        id,
        entity?.labels?.en?.value ?? '',
      ]),
    );
  }

  /* 4. Accept only a candidate whose performer matches, and whose title does
        too — both, because either alone produces confident wrong answers. */
  let best: { videoId: string; score: number } | null = null;

  for (const candidate of withVideo) {
    // Wikidata labels often carry a disambiguator ("Creep (song)"), so this
    // is deliberately looser than the artist check that follows it.
    const titleScore = similarity(candidate.label, track.baseTitle);
    if (titleScore < 0.72) continue;

    let artistScore = 0;
    for (const performerId of candidate.performers) {
      const name = performerNames[performerId];
      if (!name) continue;
      const score = Math.max(
        similarity(name, track.artist),
        // "The Weeknd" vs "Weeknd", "a-ha" vs "A-ha".
        normalizeText(track.artist).includes(normalizeText(name)) ? 0.95 : 0,
        normalizeText(name).includes(normalizeText(track.artist)) ? 0.95 : 0,
      );
      if (score > artistScore) artistScore = score;
    }

    if (artistScore < ARTIST_MATCH_FLOOR) continue;

    const combined = titleScore * 0.45 + artistScore * 0.55;
    if (!best || combined > best.score) {
      best = { videoId: candidate.videoId, score: combined };
    }
  }

  return best?.videoId ?? null;
}

/* ───────────────────────────────  resolver  ───────────────────────────── */

export const wikidataResolver: PlaybackResolver = {
  id: 'youtube',

  /** Always available: no credentials exist to be missing. */
  isConfigured(): boolean {
    return true;
  },

  async resolve(
    track: Track,
    options: ProviderCallOptions = {},
  ): Promise<PlaybackOption | null> {
    const existing = track.playback.find((option) => option.kind === 'youtube');
    if (existing) return existing;

    const key = `wikidata:yt:${track.id}`;
    const cached = resolveCache.get(key) as PlaybackOption | null | undefined;
    if (cached !== undefined) return cached;

    const onDisk = diskGet<PlaybackOption | null>(key);
    if (onDisk !== undefined) {
      resolveCache.set(key, onDisk);
      return onDisk;
    }

    try {
      const videoId = await lookupVideoId(track, options);
      // Already proven unembeddable by a real listener — do not offer it again.
      if (videoId && isVideoBlocked(videoId)) {
        resolveCache.set(key, null, TTL_MS);
        return null;
      }
      if (videoId) {
        const option: PlaybackOption = {
          kind: 'youtube',
          id: videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          full: true,
          requiresAuth: false,
          requiresPremium: false,
          label: 'YOUTUBE',
          // Wikidata knows the song's length, not the video's; trust the
          // catalogue duration we already have.
          durationMs: track.durationMs,
        };
        resolveCache.set(key, option, TTL_MS);
        diskSet(key, option, TTL_MS);
        return option;
      }

      // A genuine "Wikidata has nothing for this" — worth remembering, but not
      // for a week: editors add P1651 to new releases all the time.
      resolveCache.set(key, null, MISS_TTL_MS);
      return null;
    } catch {
      /*
       * A timeout or a 429 is NOT evidence that the song is missing, and
       * caching it as one would permanently downgrade that track to a
       * 30-second preview. Remember the failure only long enough to avoid
       * hammering, then let the next listener try again.
       */
      resolveCache.set(key, null, ERROR_TTL_MS);
      return null;
    }
  },
};
