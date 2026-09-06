/**
 * GET  /api/history   what has been searched and played, newest first
 * POST /api/history   append an entry
 *
 * History is kept in data/history.json. It records automatically and there is
 * no delete: it is a log of what the room listened to, not a browser feature
 * with a privacy switch — which is why it lives in a file on the server rather
 * than in each visitor's localStorage.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { RateLimiter } from '@/lib/cache';
import { appError } from '@/lib/errors';
import { openTable } from '@/lib/store';
import type { HistoryEntry } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const limiter = new RateLimiter(120, 60_000);

/** Keep a long tail without letting the file grow forever. */
const MAX_ROWS = 5_000;

/** How many entries the UI is ever shown. */
const PAGE = 60;

function isEntry(value: unknown): value is HistoryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Partial<HistoryEntry>;
  return typeof e.query === 'string' && typeof e.at === 'number';
}

const history = openTable<HistoryEntry>('history', isEntry);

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

export async function GET(): Promise<NextResponse> {
  const rows = await history.all();
  // Newest first, and only ever a page of it.
  const recent = [...rows].sort((a, b) => b.at - a.at).slice(0, PAGE);
  return NextResponse.json(
    { history: recent },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!limiter.check(clientKey(request)).allowed) {
    return NextResponse.json({ error: appError('E_RATE_LIMIT') }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const query = text(body.query, 300);
  if (!query) {
    return NextResponse.json(
      { error: appError('E_UNKNOWN', { message: 'That entry had no query.' }) },
      { status: 400 },
    );
  }

  const entry: HistoryEntry = {
    query,
    at: Date.now(),
    ...(text(body.pickedTrackId, 400) ? { pickedTrackId: text(body.pickedTrackId, 400) as string } : {}),
    ...(text(body.pickedLabel, 300) ? { pickedLabel: text(body.pickedLabel, 300) as string } : {}),
  };

  await history.append(entry, MAX_ROWS);
  return NextResponse.json({ ok: true });
}
