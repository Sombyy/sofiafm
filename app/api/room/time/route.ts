/**
 * GET /api/room/time — NTP-lite.
 *
 * Synchronised playback is only as good as the clock agreement behind it. A
 * browser's `Date.now()` can sit seconds away from the server's, which would
 * put every listener at a different point in the song even though they all
 * received the same `startedAt`.
 *
 * The client samples this a handful of times and keeps the reading with the
 * lowest round trip:
 *
 *     offset = serverNow - (t0 + t1) / 2
 *
 * From then on the client treats `Date.now() + offset` as server time, and the
 * room's position math becomes exact to within a few tens of milliseconds.
 */

import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  return NextResponse.json(
    { serverNow: Date.now() },
    { headers: { 'Cache-Control': 'no-store, no-transform' } },
  );
}
