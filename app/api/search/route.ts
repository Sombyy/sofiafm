/**
 * POST/GET /api/search
 *
 * The only search entry point. All provider secrets live behind it — the
 * browser never talks to iTunes, Deezer, Spotify, YouTube or the AI provider
 * directly, which is both a security requirement (keys) and a practical one
 * (none of those APIs send CORS headers).
 *
 * Two response modes:
 *   ?stream=1 (default)  NDJSON — one JSON object per line, flushed as each
 *                        pipeline stage completes. Powers the live trace log.
 *   ?stream=0            A single JSON SearchResult. Used by the command line,
 *                        by tests, and as the fallback when streaming is
 *                        unavailable.
 */

import { NextResponse, type NextRequest } from 'next/server';
import { RateLimiter } from '@/lib/cache';
import { getConfig } from '@/lib/env';
import { appError, toAppError } from '@/lib/errors';
import { runSearch } from '@/lib/search/pipeline';
import type { SearchStreamEvent } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_QUERY_LENGTH = 300;

let limiter: RateLimiter | undefined;
function getLimiter(): RateLimiter {
  limiter ??= new RateLimiter(getConfig().rateLimitPerMin);
  return limiter;
}

/** Best-effort client identity for rate limiting. Not used for anything else. */
function clientKey(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() ?? 'unknown';
  return request.headers.get('x-real-ip') ?? 'local';
}

function readQuery(request: NextRequest, body: unknown): string {
  if (typeof body === 'object' && body !== null && 'q' in body) {
    const value = (body as { q?: unknown }).q;
    if (typeof value === 'string') return value;
  }
  return request.nextUrl.searchParams.get('q') ?? '';
}

async function handle(request: NextRequest, body: unknown): Promise<Response> {
  const raw = readQuery(request, body).trim();

  if (raw.length === 0) {
    return NextResponse.json(
      { error: appError('E_NO_RESULTS', { message: 'Type something to search for.' }) },
      { status: 400 },
    );
  }

  const query = raw.slice(0, MAX_QUERY_LENGTH);

  const gate = getLimiter().check(clientKey(request));
  if (!gate.allowed) {
    return NextResponse.json(
      { error: appError('E_RATE_LIMIT') },
      {
        status: 429,
        headers: { 'Retry-After': String(gate.retryAfterSec) },
      },
    );
  }

  const wantsStream = request.nextUrl.searchParams.get('stream') !== '0';

  /* ── non-streaming ─────────────────────────────────────────────────── */
  if (!wantsStream) {
    try {
      const result = await runSearch(query, { signal: request.signal });
      return NextResponse.json(result, {
        headers: { 'Cache-Control': 'no-store' },
      });
    } catch (cause) {
      const error = toAppError(cause, 'E_PROVIDER_DOWN');
      return NextResponse.json(
        { error },
        { status: error.code === 'E_ABORTED' ? 499 : 502 },
      );
    }
  }

  /* ── streaming NDJSON ──────────────────────────────────────────────── */
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: SearchStreamEvent): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };

      try {
        const result = await runSearch(query, {
          signal: request.signal,
          onStage: (event) => send({ type: 'stage', event }),
        });
        send({ type: 'result', result });
      } catch (cause) {
        send({ type: 'error', error: toAppError(cause, 'E_PROVIDER_DOWN') });
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed by the client disconnecting */
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      // Stops nginx and friends buffering the whole response.
      'X-Accel-Buffering': 'no',
    },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  return handle(request, undefined);
}

export async function POST(request: NextRequest): Promise<Response> {
  const body = await request.json().catch(() => undefined);
  return handle(request, body);
}
