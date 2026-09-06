/**
 * GET /api/status
 *
 * Capability report for the status bar and settings panel. Deliberately says
 * what the user *can do*, never which secret is missing or malformed — the
 * detail strings are safe to render anywhere.
 */

import { NextResponse } from 'next/server';
import { buildSystemStatus } from '@/lib/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  return NextResponse.json(buildSystemStatus(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
