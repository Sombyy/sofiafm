/**
 * GET  /api/ratings           every track's summary
 * GET  /api/ratings?id=<id>   one track's summary
 * POST /api/ratings           record a rating
 *
 * Ratings are kept in data/ratings.json. Every submission is appended rather
 * than overwriting the last one, so a track's score is the room's average over
 * time and nobody's opinion silently replaces anyone else's.
 */

import { randomUUID } from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { RateLimiter } from '@/lib/cache';
import { appError } from '@/lib/errors';
import {
  clampScore,
  formatWait,
  nextRatingAllowedAt,
  overallFromCriteria,
  sanitizeCriteria,
  summarise,
  type RatingSummary,
  type TrackRating,
} from '@/lib/ratings';
import { openTable } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Ratings are cheap but they are writes; keep a lid on them. */
const limiter = new RateLimiter(40, 60_000);

/** Plenty of history, and a hard stop on unbounded file growth. */
const MAX_ROWS = 20_000;

/**
 * Identifies a rater across visits, for the once-a-day rule.
 *
 * Deliberately opaque and meaningless — it is a random id, tied to nothing
 * about the person, and it exists only so the same browser cannot score one
 * track repeatedly. Not httpOnly: nothing is protected by holding it, and the
 * client shows "you rated this" from the same value.
 */
const RATER_COOKIE = 'sofiafm_rater';
const RATER_MAX_AGE = 60 * 60 * 24 * 365;

function isRating(value: unknown): value is TrackRating {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<TrackRating>;
  return (
    typeof r.trackId === 'string' &&
    typeof r.overall === 'number' &&
    typeof r.at === 'number' &&
    typeof r.criteria === 'object' &&
    r.criteria !== null
  );
}

const ratings = openTable<TrackRating>('ratings', isRating);

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed.length > max ? null : trimmed;
}

function clientKey(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'local'
  );
}

/**
 * The rater id for this request, minting one if the browser has none.
 *
 * Returns the id plus whether it is new, because a new id has to be written
 * back onto the response — and a cookie set on a rejected request would hand
 * out a fresh identity to anyone who wanted to dodge the cooldown.
 */
async function raterId(): Promise<{ id: string; fresh: boolean }> {
  const jar = await cookies();
  const existing = jar.get(RATER_COOKIE)?.value;
  if (existing && existing.length <= 100) return { id: existing, fresh: false };
  return { id: randomUUID(), fresh: true };
}

function withRaterCookie(response: NextResponse, id: string): NextResponse {
  response.cookies.set(RATER_COOKIE, id, {
    httpOnly: false,
    sameSite: 'lax',
    path: '/',
    maxAge: RATER_MAX_AGE,
    secure: process.env.NODE_ENV === 'production',
  });
  return response;
}

function summariesFor(rows: readonly TrackRating[]): RatingSummary[] {
  const byTrack = new Map<string, TrackRating[]>();
  for (const row of rows) {
    const bucket = byTrack.get(row.trackId);
    if (bucket) bucket.push(row);
    else byTrack.set(row.trackId, [row]);
  }
  const out: RatingSummary[] = [];
  for (const group of byTrack.values()) {
    const summary = summarise(group);
    if (summary) out.push(summary);
  }
  return out.sort((a, b) => b.lastRatedAt - a.lastRatedAt);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const id = request.nextUrl.searchParams.get('id');
  const rows = await ratings.all();

  if (id) {
    const mine = rows.filter((row) => row.trackId === id);
    const { id: rater } = await raterId();
    const yours = mine
      .filter((row) => row.rater === rater)
      .sort((a, b) => b.at - a.at)[0];
    const allowedAt = nextRatingAllowedAt(rows, id, rater);

    return NextResponse.json(
      {
        summary: summarise(mine),
        yours: yours ? { overall: yours.overall, at: yours.at } : null,
        allowedAt,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return NextResponse.json(
    { summaries: summariesFor(rows).slice(0, 200) },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!limiter.check(clientKey(request)).allowed) {
    return NextResponse.json({ error: appError('E_RATE_LIMIT') }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  const trackId = text(body.trackId, 400);
  const title = text(body.title, 300) ?? 'UNKNOWN';
  const artist = text(body.artist, 300) ?? 'UNKNOWN';
  const by = text(body.by, 40) ?? 'SOMEONE';

  if (!trackId) {
    return NextResponse.json(
      { error: appError('E_UNKNOWN', { message: 'That rating was missing its track.' }) },
      { status: 400 },
    );
  }

  /*
   * One rating per person per track per day.
   *
   * Checked before anything is written, and the identity comes from the cookie
   * rather than the request body — a client-supplied id would be worth exactly
   * nothing, since whoever wanted to re-rate could simply send a different one.
   */
  const { id: rater, fresh } = await raterId();
  const all = await ratings.all();
  const allowedAt = nextRatingAllowedAt(all, trackId, rater);
  if (allowedAt !== null) {
    const refusal = NextResponse.json(
      {
        error: appError('E_RATE_LIMIT', {
          title: 'ALREADY RATED',
          message: `You have already rated this song today. You can rate it again ${formatWait(allowedAt)}.`,
        }),
        allowedAt,
        summary: summarise(all.filter((r) => r.trackId === trackId)),
      },
      { status: 429 },
    );
    // No fresh cookie here: handing out a new identity on the rejection would
    // be handing out a way around the rule.
    return fresh ? refusal : withRaterCookie(refusal, rater);
  }

  const criteria = sanitizeCriteria(body.criteria);
  /*
   * Criteria win when they are present. Being asked to score five aspects and
   * then score the whole thing separately is the kind of form nobody finishes,
   * so the overall is derived from the parts whenever the parts exist, and only
   * taken directly when they do not.
   */
  const overall = overallFromCriteria(criteria) ?? clampScore(body.overall);

  if (overall === null) {
    return NextResponse.json(
      {
        error: appError('E_UNKNOWN', {
          message: 'A rating needs either an overall score or at least one criterion.',
        }),
      },
      { status: 400 },
    );
  }

  const row: TrackRating = {
    trackId,
    title,
    artist,
    overall,
    criteria,
    at: Date.now(),
    by,
    rater,
  };

  await ratings.append(row, MAX_ROWS);

  const mine = (await ratings.all()).filter((r) => r.trackId === trackId);
  return withRaterCookie(
    NextResponse.json({
      summary: summarise(mine),
      yours: { overall: row.overall, at: row.at },
      allowedAt: row.at + 24 * 60 * 60 * 1000,
    }),
    rater,
  );
}
