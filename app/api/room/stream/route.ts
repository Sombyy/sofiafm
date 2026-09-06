/**
 * GET /api/room/stream — Server-Sent Events.
 *
 * The push half of the room. Every client holds one of these open and receives
 * a full snapshot whenever anything changes, plus a heartbeat so the connection
 * survives proxies and so late-joining clients keep a fresh server clock.
 *
 * SSE rather than WebSockets on purpose: the traffic is entirely server→client
 * (actions go over ordinary POSTs), it needs no extra dependency or custom
 * server, it reconnects by itself, and it survives the Next.js dev server.
 *
 * DETECTING DEPARTURES is the fiddly part, and the listener count depends on
 * getting it right. `controller.enqueue()` does NOT throw when the socket has
 * gone — it just buffers — so a write failure is useless as a liveness signal.
 * Three mechanisms are wired up instead, and whichever fires first wins:
 *
 *   1. `request.signal` abort   — the normal path for fetch/EventSource clients
 *   2. the stream's `cancel()`  — fired when the consumer tears the stream down
 *   3. `controller.desiredSize === null` — the stream is already dead
 */

import type { NextRequest } from 'next/server';
import { snapshot, subscribe } from '@/lib/room/state';
import type { RoomEvent } from '@/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const HEARTBEAT_MS = 15_000;

export function GET(request: NextRequest): Response {
  const encoder = new TextEncoder();

  /* Declared out here so `cancel()` can reach the teardown that `start()` builds. */
  let teardown: () => void = () => undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const write = (event: RoomEvent): void => {
        if (closed) return;
        // A null desiredSize means the stream has already been closed or
        // errored; keeping the subscription would inflate the listener count.
        if (controller.desiredSize === null) {
          teardown();
          return;
        }
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          teardown();
        }
      };

      const subscription = subscribe(write);

      // Tell this client who it is, and hand it the room in one shot.
      write({ type: 'hello', you: subscription.handle, state: snapshot() });

      const heartbeat = setInterval(() => {
        write({ type: 'ping', serverNow: Date.now() });
      }, HEARTBEAT_MS);

      teardown = (): void => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        subscription.close();
        try {
          controller.close();
        } catch {
          /* already closed by the client going away */
        }
      };

      request.signal.addEventListener('abort', () => teardown(), { once: true });
    },

    cancel() {
      teardown();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
