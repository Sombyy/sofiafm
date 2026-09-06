/**
 * POST /api/room/action — the write half of the room.
 *
 * Anyone in the room may drive it: play, queue, pause, seek, skip, react. Every
 * accepted action mutates server state and fans a fresh snapshot out to every
 * listener over SSE, so the room converges immediately rather than each browser
 * deciding for itself.
 *
 * Two guards matter here:
 *  - Playback sources are resolved SERVER-SIDE (`attachPlayback`) so that the
 *    whole room agrees on one source and one duration. A client cannot nominate
 *    an arbitrary URL for everyone else to play.
 *  - The incoming track is re-read field by field and bounded, because it
 *    arrives from a browser and ends up on everybody's screen.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { normalizeReaction, REACTION_MAX_LENGTH } from '@/lib/ascii';
import { RateLimiter } from '@/lib/cache';
import { getConfig } from '@/lib/env';
import { appError, toAppError } from '@/lib/errors';
import { attachPlayback } from '@/lib/search/pipeline';
import { isEmbeddable } from '@/services/youtube';
import {
  advance,
  chooseRoomOption,
  clearQueue,
  enqueue,
  pause,
  playNow,
  previous,
  react,
  markVideoUnplayable,
  removeFromQueue,
  resume,
  seek,
  snapshot,
} from '@/lib/room/state';
import type { PlaybackOption, Track } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

let limiter: RateLimiter | undefined;
function getLimiter(): RateLimiter {
  // Generous: a room is chatty by nature, and reactions are one action each.
  limiter ??= new RateLimiter(Math.max(120, getConfig().rateLimitPerMin * 3));
  return limiter;
}

function clientKey(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() ?? 'unknown';
  return request.headers.get('x-real-ip') ?? 'local';
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, max);
}

/** Rebuild a Track from untrusted JSON, keeping only fields we understand. */
function readTrack(raw: unknown): Track | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const t = raw as Partial<Track>;

  const artist = text(t.artist, 200);
  const baseTitle = text(t.baseTitle, 200);
  if (!artist || !baseTitle) return null;

  const playback: PlaybackOption[] = Array.isArray(t.playback)
    ? t.playback
        .filter(
          (p): p is PlaybackOption =>
            typeof p === 'object' &&
            p !== null &&
            typeof (p as PlaybackOption).kind === 'string' &&
            typeof (p as PlaybackOption).id === 'string' &&
            typeof (p as PlaybackOption).url === 'string' &&
            // Only sources we know how to play, never an arbitrary URL.
            ['youtube', 'spotify', 'preview'].includes((p as PlaybackOption).kind),
        )
        .slice(0, 8)
    : [];

  return {
    id: text(t.id, 200) ?? `${artist}::${baseTitle}`,
    title: text(t.title, 200) ?? baseTitle,
    baseTitle,
    versionTags: Array.isArray(t.versionTags) ? t.versionTags.slice(0, 8) : [],
    artist,
    artists: Array.isArray(t.artists) ? t.artists.slice(0, 12) : [{ name: artist }],
    album: t.album,
    artwork: typeof t.artwork === 'string' ? t.artwork.slice(0, 500) : undefined,
    durationMs: typeof t.durationMs === 'number' ? t.durationMs : undefined,
    releaseYear: typeof t.releaseYear === 'number' ? t.releaseYear : undefined,
    explicit: t.explicit,
    isrc: typeof t.isrc === 'string' ? t.isrc : undefined,
    sources: Array.isArray(t.sources) ? t.sources.slice(0, 8) : [],
    playback,
  };
}

/*
 * Reactions are a fixed palette; clients cannot inject arbitrary text into a
 * room every listener is looking at. The palette lives in lib/ascii so this
 * allowlist and the buttons that send them can never drift apart.
 */

export async function POST(request: NextRequest): Promise<NextResponse> {
  const gate = getLimiter().check(clientKey(request));
  if (!gate.allowed) {
    return NextResponse.json({ error: appError('E_RATE_LIMIT') }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json(
      { error: appError('E_UNKNOWN', { message: 'That request could not be read.' }) },
      { status: 400 },
    );
  }

  const type = text(body.type, 24);
  const by = text(body.by, 32) ?? 'SOMEONE';

  try {
    switch (type) {
      case 'play':
      case 'enqueue': {
        const track = readTrack(body.track);
        if (!track) {
          return NextResponse.json(
            { error: appError('E_UNKNOWN', { message: 'That track could not be read.' }) },
            { status: 400 },
          );
        }

        /*
         * Resolve full-length playback for ANY track that lacks it — not just
         * one with no source at all.
         *
         * The search pipeline only resolves YouTube for the top match, to keep
         * quota spend proportional to what people actually play. Everything
         * below it arrives carrying nothing but 30-second previews. The old
         * check here asked "is there any playable source?", and a preview
         * answered yes, so picking result #2 from DID YOU MEAN silently gave a
         * 30-second clip forever. That is the common case for obscure or
         * specific searches, where confidence is low and the chooser is exactly
         * where the listener ends up.
         */
        const hasFullSource = track.playback.some(
          (option) => option.full && option.kind === 'youtube',
        );
        if (!hasFullSource) {
          await attachPlayback(track, request.signal).catch(() => undefined);
        }
        if (!chooseRoomOption(track)) {
          return NextResponse.json(
            {
              error: appError('E_PLAYBACK', {
                message: 'No source the whole room can play was available for that track.',
                hint: 'Add a YOUTUBE_API_KEY to unlock full-length playback.',
              }),
            },
            { status: 200 },
          );
        }

        if (type === 'play') playNow(track, by);
        else enqueue(track, by);
        break;
      }

      case 'pause':
        pause();
        break;
      case 'resume':
        resume();
        break;
      case 'next':
        advance(by);
        break;
      case 'previous':
        previous();
        break;

      case 'seek': {
        const position = typeof body.position === 'number' ? body.position : null;
        if (position === null || !Number.isFinite(position)) {
          return NextResponse.json(
            { error: appError('E_UNKNOWN', { message: 'Invalid seek position.' }) },
            { status: 400 },
          );
        }
        seek(position);
        break;
      }

      case 'remove': {
        const uid = text(body.uid, 64);
        if (uid) removeFromQueue(uid);
        break;
      }

      case 'clear':
        clearQueue();
        break;

      case 'report-unplayable': {
        /*
         * One listener failing to play a video is NOT proof the video is bad.
         * Extensions, privacy modes and automated browsers all refuse playback
         * for local reasons — measured: videos YouTube reports as embeddable,
         * public and worldwide still failed inside one such browser while a
         * control played fine.
         *
         * So the reporter always falls back locally (their client already did),
         * but the ROOM is only demoted when YouTube itself confirms the video
         * is unusable. Without a key we cannot check, so we leave the room
         * alone rather than punishing everyone for one browser.
         */
        const videoId = text(body.videoId, 16);
        if (videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId)) {
          const verdict = await isEmbeddable(videoId, request.signal);
          if (verdict === false) markVideoUnplayable(videoId);
        }
        break;
      }

      case 'react': {
        react(normalizeReaction(text(body.glyph, REACTION_MAX_LENGTH)), by);
        break;
      }

      default:
        return NextResponse.json(
          { error: appError('E_UNKNOWN', { message: 'Unrecognised action.' }) },
          { status: 400 },
        );
    }

    return NextResponse.json(
      { ok: true, state: snapshot() },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (cause) {
    return NextResponse.json({ error: toAppError(cause) }, { status: 500 });
  }
}
