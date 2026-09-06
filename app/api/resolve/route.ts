/**
 * POST /api/resolve
 *
 * Attach playback sources to a track the user picked from the DID YOU MEAN
 * list. Kept separate from /api/search on purpose: resolving costs 100 units of
 * YouTube quota, so we only spend it on a track somebody actually chose, and
 * the result is cached for 24 hours.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { RateLimiter } from '@/lib/cache';
import { getConfig } from '@/lib/env';
import { appError, toAppError } from '@/lib/errors';
import { attachPlayback } from '@/lib/search/pipeline';
import type { PlaybackOption, Track } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let limiter: RateLimiter | undefined;
function getLimiter(): RateLimiter {
  limiter ??= new RateLimiter(Math.max(20, getConfig().rateLimitPerMin));
  return limiter;
}

function clientKey(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() ?? 'unknown';
  return request.headers.get('x-real-ip') ?? 'local';
}

/** Accept only the fields we need, and bound every one of them. */
function readTrack(body: unknown): Track | null {
  if (typeof body !== 'object' || body === null) return null;
  const raw = (body as { track?: unknown }).track;
  if (typeof raw !== 'object' || raw === null) return null;

  const t = raw as Partial<Track>;
  if (typeof t.artist !== 'string' || typeof t.baseTitle !== 'string') return null;
  if (t.artist.trim().length === 0 || t.baseTitle.trim().length === 0) return null;

  const playback: PlaybackOption[] = Array.isArray(t.playback)
    ? t.playback.filter(
        (p): p is PlaybackOption =>
          typeof p === 'object' &&
          p !== null &&
          typeof (p as PlaybackOption).kind === 'string' &&
          typeof (p as PlaybackOption).id === 'string',
      )
    : [];

  return {
    id: typeof t.id === 'string' ? t.id.slice(0, 200) : `${t.artist}::${t.baseTitle}`,
    title: (typeof t.title === 'string' ? t.title : t.baseTitle).slice(0, 200),
    baseTitle: t.baseTitle.slice(0, 200),
    versionTags: Array.isArray(t.versionTags) ? t.versionTags.slice(0, 8) : [],
    artist: t.artist.slice(0, 200),
    artists: Array.isArray(t.artists) ? t.artists.slice(0, 12) : [{ name: t.artist }],
    album: t.album,
    artwork: typeof t.artwork === 'string' ? t.artwork : undefined,
    durationMs: typeof t.durationMs === 'number' ? t.durationMs : undefined,
    releaseYear: typeof t.releaseYear === 'number' ? t.releaseYear : undefined,
    explicit: t.explicit,
    isrc: typeof t.isrc === 'string' ? t.isrc : undefined,
    sources: Array.isArray(t.sources) ? t.sources.slice(0, 8) : [],
    playback,
  };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const gate = getLimiter().check(clientKey(request));
  if (!gate.allowed) {
    return NextResponse.json({ error: appError('E_RATE_LIMIT') }, { status: 429 });
  }

  const body = await request.json().catch(() => undefined);
  const track = readTrack(body);
  if (!track) {
    return NextResponse.json(
      { error: appError('E_UNKNOWN', { message: 'That track could not be read.' }) },
      { status: 400 },
    );
  }

  try {
    const attached = await attachPlayback(track, request.signal);
    return NextResponse.json(
      { playback: track.playback, attached },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (cause) {
    const error = toAppError(cause, 'E_PROVIDER_DOWN');
    return NextResponse.json({ error }, { status: error.code === 'E_QUOTA' ? 200 : 502 });
  }
}
