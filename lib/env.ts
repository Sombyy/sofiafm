/**
 * Server-side environment access and capability detection.
 *
 * SERVER ONLY. Nothing here may be imported from a client component — the
 * secrets would end up in the browser bundle. The one value the browser is
 * allowed to see is the Spotify Client ID, which is a public identifier by
 * design and is exposed separately via NEXT_PUBLIC_SPOTIFY_CLIENT_ID.
 */

import { youtubeQuotaState } from '@/lib/quota';
import type { SystemStatus } from '@/types';

function str(name: string): string | undefined {
  const v = process.env[name];
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t.length === 0 ? undefined : t;
}

function bool(name: string, fallback: boolean): boolean {
  const v = str(name)?.toLowerCase();
  if (v === undefined) return fallback;
  return v === 'true' || v === '1' || v === 'yes' || v === 'on';
}

function int(name: string, fallback: number): number {
  const v = str(name);
  if (v === undefined) return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export interface ServerConfig {
  youtube: { apiKey?: string; inPipeline: boolean };
  spotify: { clientId?: string; clientSecret?: string; redirectUri: string };
  ai:
    | { provider: 'anthropic'; apiKey: string; model: string }
    | { provider: 'openai-compatible'; apiKey: string; baseUrl: string; model: string }
    | { provider: 'none' };
  searchCacheTtlMs: number;
  providerTimeoutMs: number;
  rateLimitPerMin: number;
}

let cached: ServerConfig | undefined;

export function getConfig(): ServerConfig {
  if (cached) return cached;

  const aiProvider = (str('AI_PROVIDER') ?? 'anthropic').toLowerCase();
  const anthropicKey = str('ANTHROPIC_API_KEY');
  const openaiKey = str('OPENAI_API_KEY');

  let ai: ServerConfig['ai'] = { provider: 'none' };
  if (aiProvider === 'anthropic' && anthropicKey) {
    ai = {
      provider: 'anthropic',
      apiKey: anthropicKey,
      model: str('ANTHROPIC_MODEL') ?? 'claude-sonnet-5',
    };
  } else if (aiProvider === 'openai-compatible' && openaiKey) {
    ai = {
      provider: 'openai-compatible',
      apiKey: openaiKey,
      baseUrl: str('OPENAI_BASE_URL') ?? 'https://api.openai.com/v1',
      model: str('OPENAI_MODEL') ?? 'gpt-4o-mini',
    };
  }

  cached = {
    youtube: {
      apiKey: str('YOUTUBE_API_KEY'),
      inPipeline: bool('YOUTUBE_IN_PIPELINE', false),
    },
    spotify: {
      clientId: str('SPOTIFY_CLIENT_ID') ?? str('NEXT_PUBLIC_SPOTIFY_CLIENT_ID'),
      clientSecret: str('SPOTIFY_CLIENT_SECRET'),
      redirectUri:
        str('NEXT_PUBLIC_SPOTIFY_REDIRECT_URI') ?? 'http://127.0.0.1:3000/callback',
    },
    ai,
    searchCacheTtlMs: int('SEARCH_CACHE_TTL', 600) * 1000,
    providerTimeoutMs: int('PROVIDER_TIMEOUT_MS', 6000),
    rateLimitPerMin: int('RATE_LIMIT_PER_MIN', 45),
  };
  return cached;
}

export function hasSpotifyApp(): boolean {
  const { spotify } = getConfig();
  return Boolean(spotify.clientId && spotify.clientSecret);
}

export function hasYouTube(): boolean {
  return Boolean(getConfig().youtube.apiKey);
}

export function hasAi(): boolean {
  return getConfig().ai.provider !== 'none';
}

/**
 * The capability report the UI renders in its status bar. Deliberately
 * describes *what the user gets*, never which secret is missing.
 */
/** "00:00 PT" as a local wall-clock time the reader can act on. */
function pacificResetLabel(resetsAt: number | null): string {
  if (!resetsAt) return 'at midnight PT';
  const local = new Date(resetsAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${local} your time`;
}

export function buildSystemStatus(): SystemStatus {
  const cfg = getConfig();
  const yt = hasYouTube();
  const quota = youtubeQuotaState();
  const sp = hasSpotifyApp();
  const ai = hasAi();
  const spotifyClientForBrowser = Boolean(
    process.env.NEXT_PUBLIC_SPOTIFY_CLIENT_ID?.trim(),
  );

  return {
    subsystems: [
      {
        id: 'itunes',
        label: 'ITUNES',
        online: true,
        detail: 'catalogue + 30s previews',
      },
      {
        id: 'deezer',
        label: 'DEEZER',
        online: true,
        detail: 'catalogue + 30s previews',
      },
      {
        id: 'lyrics',
        label: 'LYRICS',
        online: true,
        detail: 'lrclib fragment verification',
      },
      {
        id: 'youtube',
        label: 'YOUTUBE',
        // A key that exists but has spent its daily allowance is NOT online.
        // Reporting it as online was why a room full of 30-second previews had
        // no visible cause.
        online: yt && !quota.exhausted,
        detail: !yt
          ? 'no API key — full songs need one'
          : quota.exhausted
            ? `daily search quota spent — resets ${pacificResetLabel(quota.resetsAt)}`
            : cfg.youtube.inPipeline
              ? 'full playback + pipeline search'
              : 'full playback (resolve-on-demand)',
      },
      {
        id: 'opendata',
        label: 'WIKIDATA',
        online: true,
        // Honest: it finds the right video, but labels block embedding on most
        // official music videos, so it only wins on the ones they allow.
        detail: yt ? 'fallback video ids' : 'free video ids (best effort)',
      },
      {
        id: 'spotify',
        label: 'SPOTIFY',
        online: sp,
        detail: sp
          ? spotifyClientForBrowser
            ? 'metadata + premium playback'
            : 'metadata only (no public client id)'
          : 'no credentials — links only',
      },
      {
        id: 'semantic',
        label: 'SEMANTIC',
        online: ai,
        detail: ai
          ? `${cfg.ai.provider === 'anthropic' ? 'anthropic' : 'openai-compatible'} intent model`
          : 'heuristic parser only',
      },
    ],
    capabilities: {
      search: true,
      /*
       * Reliable full-length playback needs the YouTube Data API key.
       *
       * Wikidata gives us correct official video ids for free, but measured
       * against 12 chart singles every one returned YouTube error 150 —
       * "owner does not allow embedded playback" — while Creative-Commons
       * controls embedded fine in the same browser. Labels disable embedding
       * on official music videos. The Data API avoids this by filtering on
       * videoEmbeddable=true, which surfaces the "Artist - Topic" audio
       * uploads that labels DO permit.
       */
      fullPlayback: yt,
      previews: true,
      spotifyPlayback: sp && spotifyClientForBrowser,
      semantic: ai,
      lyrics: true,
    },
  };
}
