/**
 * YouTube Data API v3 — https://developers.google.com/youtube/v3
 *
 * WHAT WE DO: call the official `search.list` / `videos.list` endpoints with an
 * API key, then hand the resulting video id to the official IFrame Player API.
 *
 * WHAT WE DO NOT DO: scrape youtube.com, call `get_video_info`, use ytdl-style
 * stream extraction, proxy audio, strip ads, or hide the player. YouTube's
 * Terms require the embedded player to be visible and at least 200x200px, so
 * the UI renders it inside a real, on-screen "VIDEO FEED" panel.
 *
 * QUOTA IS THE REAL CONSTRAINT: `search.list` costs 100 units against a default
 * 10,000/day allowance — about 100 searches per day for the whole deployment.
 * Consequences, all implemented below:
 *   - YouTube is NOT part of the default candidate fan-out. It is called to
 *     *resolve* a track the user actually landed on. (Opt in with
 *     YOUTUBE_IN_PIPELINE=true if your project has headroom.)
 *   - Resolutions are cached for 24h.
 *   - `videos.list` costs only 1 unit, so we spend it to confirm embeddability
 *     and duration — which is what stops us picking an hour-long loop upload.
 */

import { getConfig, hasYouTube } from '@/lib/env';
import { providerCache, resolveCache } from '@/lib/cache';
import { diskGet, diskSet } from '@/lib/diskCache';
import { ProviderError } from '@/lib/errors';
import { fetchJson, qs } from '@/lib/http';
import { markYouTubeQuotaExhausted, youtubeQuotaState } from '@/lib/quota';
import { normalizeText, splitArtistTitle } from '@/lib/text/normalize';
import { similarity } from '@/lib/text/similarity';
import type {
  MusicProvider,
  PlaybackResolver,
  ProviderCallOptions,
} from '@/services/types';
import { makeTrack } from '@/services/track';
import type { PlaybackOption, Track } from '@/types';

const SEARCH_URL = 'https://www.googleapis.com/youtube/v3/search';
const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';

/** YouTube's "Music" category. Cuts out podcasts, reactions and gameplay. */
const MUSIC_CATEGORY = '10';

interface YtThumb {
  url?: string;
  width?: number;
}
interface YtSnippet {
  title?: string;
  channelTitle?: string;
  channelId?: string;
  publishedAt?: string;
  thumbnails?: Record<string, YtThumb | undefined>;
}
interface YtSearchItem {
  id?: { videoId?: string };
  snippet?: YtSnippet;
}
interface YtSearchResponse {
  items?: YtSearchItem[];
  error?: { code?: number; message?: string; errors?: Array<{ reason?: string }> };
}
interface YtVideoItem {
  id?: string;
  snippet?: YtSnippet;
  contentDetails?: {
    duration?: string;
    regionRestriction?: { blocked?: string[]; allowed?: string[] };
  };
  status?: { embeddable?: boolean; privacyStatus?: string; uploadStatus?: string };
  statistics?: { viewCount?: string };
}
interface YtVideosResponse {
  items?: YtVideoItem[];
  error?: { code?: number; errors?: Array<{ reason?: string }> };
}

/** "PT3M20S" -> 200000 ms. */
export function parseIsoDuration(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const m = /^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(iso);
  if (!m) return undefined;
  const days = Number(m[1] ?? 0);
  const hours = Number(m[2] ?? 0);
  const minutes = Number(m[3] ?? 0);
  const seconds = Number(m[4] ?? 0);
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
  return Number.isFinite(total) ? Math.round(total * 1000) : undefined;
}

function bestThumb(snippet: YtSnippet | undefined): string | undefined {
  const t = snippet?.thumbnails;
  if (!t) return undefined;
  return (
    t.maxres?.url ?? t.standard?.url ?? t.high?.url ?? t.medium?.url ?? t.default?.url
  );
}

interface YtErrorBody {
  error?: { errors?: { reason?: string }[]; code?: number };
}

/**
 * Arm the daily-quota breaker when YouTube's own body says the allowance is
 * gone — and only then.
 *
 * The status is not enough on its own. YouTube answers 403 both for an
 * exhausted quota and for a key that is barred from the API, and treating a
 * barred key as "come back tomorrow" would hide a misconfiguration for a whole
 * day behind a reassuring message.
 */
function noteQuotaFromError(error: ProviderError): void {
  const body = error.body as YtErrorBody | undefined;
  const reasons = (body?.error?.errors ?? []).map((entry) => entry.reason ?? '').join(' ');
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(reasons)) {
    markYouTubeQuotaExhausted();
  }
}

/** Turn a quota/permission failure into the right catalogue code. */
function classifyYtError(reasons: string[] | undefined, status: number): never {
  const joined = (reasons ?? []).join(' ');
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded/i.test(joined)) {
    // Remember it, so the rest of the day is not spent re-discovering it on
    // every search and reporting the outcome as "no match found".
    markYouTubeQuotaExhausted();
    throw new ProviderError('E_QUOTA', 'youtube quota exhausted');
  }
  if (/keyInvalid|badRequest|forbidden/i.test(joined) || status === 400) {
    throw new ProviderError('E_BAD_KEY', 'youtube key rejected');
  }
  throw new ProviderError('E_PROVIDER_DOWN', `youtube ${status}`);
}

async function searchVideos(
  query: string,
  limit: number,
  options: ProviderCallOptions,
): Promise<YtSearchItem[]> {
  const { youtube, providerTimeoutMs, searchCacheTtlMs } = getConfig();
  if (!youtube.apiKey) return [];
  // Asking again before the reset just buys a slower 429.
  if (youtubeQuotaState().exhausted) return [];

  const key = `yt:search:${normalizeText(query)}:${limit}`;
  return providerCache.wrap(
    key,
    async () => {
      const url = `${SEARCH_URL}?${qs({
        part: 'snippet',
        type: 'video',
        q: query,
        maxResults: limit,
        videoCategoryId: MUSIC_CATEGORY,
        // Only surface videos we are actually permitted to embed and play.
        videoEmbeddable: 'true',
        videoSyndicated: 'true',
        safeSearch: 'none',
        key: youtube.apiKey,
      })}`;

      try {
        const data = await fetchJson<YtSearchResponse>(url, {
          timeoutMs: providerTimeoutMs,
          signal: options.signal,
          label: 'youtube',
        });
        if (data.error) {
          classifyYtError(
            data.error.errors?.map((e) => e.reason ?? ''),
            data.error.code ?? 500,
          );
        }
        return data.items ?? [];
      } catch (cause) {
        if (cause instanceof ProviderError) {
          noteQuotaFromError(cause);
          throw cause;
        }
        throw new ProviderError('E_PROVIDER_DOWN', 'youtube unreachable');
      }
    },
    // Search results churn slowly; a long TTL directly protects the quota.
    Math.max(searchCacheTtlMs, 60 * 60_000),
  ) as Promise<YtSearchItem[]>;
}

/** 1 quota unit. Confirms embeddability, exact duration and view count. */
async function hydrateVideos(
  ids: string[],
  options: ProviderCallOptions,
): Promise<Map<string, YtVideoItem>> {
  const { youtube, providerTimeoutMs } = getConfig();
  const out = new Map<string, YtVideoItem>();
  if (!youtube.apiKey || ids.length === 0) return out;

  const key = `yt:videos:${ids.slice().sort().join(',')}`;
  const items = (await resolveCache.wrap(key, async () => {
    const url = `${VIDEOS_URL}?${qs({
      part: 'snippet,contentDetails,status,statistics',
      id: ids.slice(0, 50).join(','),
      key: youtube.apiKey,
    })}`;
    const data = await fetchJson<YtVideosResponse>(url, {
      timeoutMs: providerTimeoutMs,
      signal: options.signal,
      label: 'youtube',
    });
    if (data.error) {
      classifyYtError(data.error.errors?.map((e) => e.reason ?? ''), data.error.code ?? 500);
    }
    return data.items ?? [];
  })) as YtVideoItem[];

  for (const item of items) if (item.id) out.set(item.id, item);
  return out;
}

/**
 * How much to trust the channel a video came from.
 *
 * "Artist - Topic" is decisive. Those are YouTube's auto-generated uploads of
 * the label's own audio, and they are reliably embeddable — which the official
 * music video very often is NOT. Rights holders routinely block music videos
 * from playing inside embeds even though the Data API still reports
 * `embeddable: true`, because that flag only reflects the uploader's setting,
 * not the rights policy applied at playback. Chasing Topic uploads is the
 * difference between a full song and a dead player.
 */
function channelBonus(channelTitle: string, artist: string): number {
  const c = normalizeText(channelTitle);
  const a = normalizeText(artist);
  let bonus = 0;
  if (c.endsWith(' topic')) bonus += 0.75; // label audio — the thing we want
  else if (/vevo$/.test(c)) bonus += 0.18;
  else if (/official/.test(c)) bonus += 0.06;
  if (a.length > 0 && c.includes(a)) bonus += 0.3;
  else bonus += similarity(c.replace(/ (topic|vevo|official)$/g, ''), a) * 0.2;
  return Math.min(1, bonus);
}

/** Titles that indicate a plain audio upload — the embeddable kind. */
const AUDIO_UPLOAD = /\b(official audio|\(audio\)|\[audio\]|full audio|audio only)\b/i;

/**
 * Titles that indicate the official music VIDEO. Measured against the live
 * player, these are the ones that come back with error 150 in an embed.
 */
const MUSIC_VIDEO = /\b(official (music )?video|official video remastered|music video|\(video\))\b/i;

/** Uploads that are never the track the user asked for. */
const YT_BLOCKLIST =
  /\b(reaction|react|review|tutorial|lesson|how to play|karaoke|instrumental|cover by|behind the scenes|interview|making of|full album|mix\s*-?\s*\d+\s*hours?|1\s*hour|10\s*hours?|compilation|playlist|type beat|slowed|nightcore|8d audio)\b/i;

function scoreVideo(
  item: YtVideoItem | YtSearchItem,
  video: YtVideoItem | undefined,
  track: { artist: string; baseTitle: string; durationMs?: number },
): number {
  const snippet = ('snippet' in item ? item.snippet : undefined) ?? video?.snippet;
  const rawTitle = snippet?.title ?? '';
  if (rawTitle.length === 0) return 0;
  if (YT_BLOCKLIST.test(rawTitle)) return 0;

  const parsed = splitArtistTitle(rawTitle);
  const titlePart = parsed?.title ?? rawTitle;

  let score = similarity(titlePart, track.baseTitle) * 0.5;
  // Fall back to the whole title when the artist/title split was unreliable.
  score = Math.max(score, similarity(rawTitle, `${track.artist} ${track.baseTitle}`) * 0.5);
  score += channelBonus(snippet?.channelTitle ?? '', track.artist) * 0.5;

  // Duration agreement is the single best defence against loops and mashups.
  const videoMs = parseIsoDuration(video?.contentDetails?.duration);
  if (videoMs && track.durationMs) {
    const delta = Math.abs(videoMs - track.durationMs);
    if (delta <= 3000) score += 0.28;
    else if (delta <= 10_000) score += 0.16;
    else if (delta <= 30_000) score += 0.04;
    else if (delta > 120_000) score -= 0.35;
  } else if (videoMs && videoMs > 15 * 60_000) {
    score -= 0.3;
  }

  // An audio upload is far more likely to survive being embedded.
  if (AUDIO_UPLOAD.test(rawTitle)) score += 0.22;

  // The official music video is the classic embed failure. Only prefer it when
  // there is genuinely nothing else, so it sinks below any audio alternative.
  if (MUSIC_VIDEO.test(rawTitle)) score -= 0.35;

  // Region-locked uploads fail for some listeners and the room must not depend
  // on one. A short "allowed" list is the same problem stated the other way.
  const restriction = video?.contentDetails?.regionRestriction;
  if (restriction?.blocked && restriction.blocked.length > 0) score -= 0.18;
  if (restriction?.allowed && restriction.allowed.length > 0 && restriction.allowed.length < 100) {
    score -= 0.25;
  }

  const views = Number(video?.statistics?.viewCount ?? '0');
  if (Number.isFinite(views) && views > 0) {
    score += Math.min(0.12, Math.log10(views + 1) / 80);
  }

  return score;
}

function videoPlaybackOption(
  videoId: string,
  durationMs: number | undefined,
): PlaybackOption {
  return {
    kind: 'youtube',
    id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    full: true,
    requiresAuth: false,
    requiresPremium: false,
    label: 'YOUTUBE',
    durationMs,
  };
}

/**
 * Ask YouTube whether a video really is embeddable. Costs 1 quota unit.
 *
 * Needed because a client reporting "this would not play for me" is NOT proof
 * that the video is bad. Browsers refuse playback for all sorts of local
 * reasons — an extension, a strict privacy mode, an automated context. Verified
 * here: four videos that YouTube reports as embeddable=true, public and
 * unrestricted worldwide still returned error 150 inside one automated browser,
 * while a non-music control played fine in the same session.
 *
 * Returns null when we cannot tell (no key, network trouble), so the caller can
 * decide conservatively.
 */
export async function isEmbeddable(
  videoId: string,
  signal?: AbortSignal,
): Promise<boolean | null> {
  const { youtube, providerTimeoutMs } = getConfig();
  if (!youtube.apiKey) return null;

  try {
    const url = `${VIDEOS_URL}?${qs({
      part: 'status',
      id: videoId,
      key: youtube.apiKey,
    })}`;
    const data = await fetchJson<YtVideosResponse>(url, {
      timeoutMs: providerTimeoutMs,
      signal,
      label: 'youtube',
    });
    if (data.error) return null;

    const item = data.items?.[0];
    // No such video at all — that IS a reason to stop offering it.
    if (!item) return false;
    if (item.status?.embeddable === false) return false;
    if (item.status?.privacyStatus && item.status.privacyStatus !== 'public') return false;
    return true;
  } catch {
    return null;
  }
}

export const youtubeProvider: MusicProvider = {
  id: 'youtube',
  label: 'YOUTUBE',

  isConfigured(): boolean {
    return hasYouTube();
  },

  async search(query: string, options: ProviderCallOptions = {}): Promise<Track[]> {
    if (!hasYouTube()) return [];
    const limit = Math.min(Math.max(options.limit ?? 8, 1), 15);

    const items = await searchVideos(query, limit, options);
    const ids = items
      .map((i) => i.id?.videoId)
      .filter((id): id is string => Boolean(id));
    const hydrated = await hydrateVideos(ids, options);

    const out: Track[] = [];
    items.forEach((item, index) => {
      const videoId = item.id?.videoId;
      const snippet = item.snippet;
      if (!videoId || !snippet?.title) return;

      const video = hydrated.get(videoId);
      if (video?.status?.embeddable === false) return;

      const parsed = splitArtistTitle(snippet.title);
      const channel = (snippet.channelTitle ?? '').replace(/\s*-\s*Topic$/i, '');
      const artist = parsed?.artist ?? channel;
      const title = parsed?.title ?? snippet.title;
      if (!artist || !title) return;

      const durationMs = parseIsoDuration(video?.contentDetails?.duration);
      const views = Number(video?.statistics?.viewCount ?? '0');

      out.push(
        makeTrack({
          title,
          artist,
          artwork: bestThumb(snippet),
          durationMs,
          source: {
            provider: 'youtube',
            id: videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            rank: index,
            popularity: Number.isFinite(views)
              ? Math.min(1, Math.log10(views + 1) / 9)
              : undefined,
          },
          playback: [videoPlaybackOption(videoId, durationMs)],
        }),
      );
    });
    return out;
  },
};

/**
 * Find a playable YouTube video for a track we already identified. This is the
 * only place that spends search quota in the default configuration.
 */
export const youtubeResolver: PlaybackResolver = {
  id: 'youtube',

  isConfigured(): boolean {
    return hasYouTube();
  },

  async resolve(
    track: Track,
    options: ProviderCallOptions = {},
  ): Promise<PlaybackOption | null> {
    const existing = track.playback.find((p) => p.kind === 'youtube');
    if (existing) return existing;
    if (!hasYouTube()) return null;

    const cacheKey = `yt:resolve:${track.id}`;
    const cached = resolveCache.get(cacheKey) as PlaybackOption | null | undefined;
    if (cached !== undefined) return cached;

    // Disk survives restarts. Without this, every dev restart re-spends 100
    // quota units per song we had already resolved.
    const onDisk = diskGet<PlaybackOption | null>(cacheKey);
    if (onDisk !== undefined) {
      resolveCache.set(cacheKey, onDisk);
      return onDisk;
    }

    const query = `${track.artist} ${track.baseTitle}`.trim();
    /*
     * 25, not 6. search.list costs the same 100 quota units whatever
     * maxResults says, and the "Artist - Topic" uploads we most want are
     * routinely ranked 9th to 16th by YouTube's own relevance — invisible in a
     * top-6 window. Widening is free and is what lets the ranker find them.
     */
    const items = await searchVideos(query, 25, options);
    const ids = items.map((i) => i.id?.videoId).filter((id): id is string => Boolean(id));
    if (ids.length === 0) {
      resolveCache.set(cacheKey, null);
      return null;
    }

    const hydrated = await hydrateVideos(ids, options);

    const ranked: Array<{ id: string; score: number; durationMs?: number }> = [];
    for (const item of items) {
      const videoId = item.id?.videoId;
      if (!videoId) continue;
      const video = hydrated.get(videoId);
      if (video?.status?.embeddable === false) continue;
      if (video?.status?.privacyStatus && video.status.privacyStatus !== 'public') continue;

      const score = scoreVideo(item, video, track);
      if (score <= 0) continue;
      ranked.push({
        id: videoId,
        score,
        durationMs: parseIsoDuration(video?.contentDetails?.duration),
      });
    }
    ranked.sort((a, b) => b.score - a.score);

    const option = ranked[0] ? videoPlaybackOption(ranked[0].id, ranked[0].durationMs) : null;
    resolveCache.set(cacheKey, option);
    // 7 days: a song's best upload does not change hour to hour.
    diskSet(cacheKey, option, 7 * 24 * 60 * 60_000);
    // Keep the runners-up so a listener whose region or browser refuses the top
    // pick can slide to the next YouTube upload instead of a 30-second preview.
    resolveCache.set(
      `${cacheKey}:alts`,
      ranked.slice(1, 4).map((r) => videoPlaybackOption(r.id, r.durationMs)),
    );
    return option;
  },
};

/** The runners-up from the last resolve, best first. */
export function alternateYouTubeOptions(track: Track): PlaybackOption[] {
  const alts = resolveCache.get(`yt:resolve:${track.id}:alts`) as
    | PlaybackOption[]
    | undefined;
  return alts ?? [];
}
