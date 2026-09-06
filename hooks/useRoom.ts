'use client';

/**
 * The client half of the shared room.
 *
 * Holds one SSE connection, keeps a running estimate of the offset between this
 * browser's clock and the server's, and exposes the room position as a value
 * derived from that offset rather than a local timer. A tab that was asleep for
 * ten minutes therefore rejoins at exactly the right moment instead of resuming
 * wherever it left off.
 *
 * Actions are plain POSTs. We deliberately do NOT optimistically mutate local
 * room state: the server echoes a snapshot within milliseconds, and guessing
 * would let two people who pressed pause simultaneously see different rooms.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RoomEvent, RoomReaction, RoomSnapshot, Track } from '@/types';

const TIME_SAMPLES = 5;
const RESYNC_INTERVAL_MS = 5 * 60_000;
const POSITION_TICK_MS = 250;

export interface RoomActions {
  play: (track: Track) => Promise<boolean>;
  enqueue: (track: Track) => Promise<boolean>;
  pause: () => void;
  resume: () => void;
  seek: (position: number) => void;
  next: () => void;
  previous: () => void;
  remove: (uid: string) => void;
  clear: () => void;
  react: (glyph: string) => void;
}

export interface RoomView {
  connected: boolean;
  you: string;
  snapshot: RoomSnapshot | null;
  /** Live room position in seconds, derived from the server clock. */
  position: number;
  listeners: number;
  /** Recent reactions from everyone, for the floating hearts. */
  reactions: RoomReaction[];
  /** Milliseconds to add to Date.now() to get server time. */
  clockOffset: number;
  /** Reads the position without waiting for a re-render. */
  getPosition: () => number;
  actions: RoomActions;
  lastError: string | null;
}

/** One round trip; returns the offset estimate and how long it took. */
async function sampleClock(): Promise<{ offset: number; rtt: number } | null> {
  const t0 = Date.now();
  try {
    const response = await fetch('/api/room/time', { cache: 'no-store' });
    if (!response.ok) return null;
    const { serverNow } = (await response.json()) as { serverNow: number };
    const t1 = Date.now();
    return { offset: serverNow - (t0 + t1) / 2, rtt: t1 - t0 };
  } catch {
    return null;
  }
}

export function useRoom(): RoomView {
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [you, setYou] = useState('');
  const [position, setPosition] = useState(0);
  const [reactions, setReactions] = useState<RoomReaction[]>([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);

  const offsetRef = useRef(0);
  const snapshotRef = useRef<RoomSnapshot | null>(null);
  const youRef = useRef('');

  /* ── clock synchronisation ─────────────────────────────────────────── */
  useEffect(() => {
    let cancelled = false;

    const resync = async (): Promise<void> => {
      let best: { offset: number; rtt: number } | null = null;
      for (let i = 0; i < TIME_SAMPLES; i += 1) {
        const sample = await sampleClock();
        if (cancelled) return;
        // Lowest round trip is the least distorted reading.
        if (sample && (!best || sample.rtt < best.rtt)) best = sample;
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      if (cancelled || !best) return;
      offsetRef.current = best.offset;
      setClockOffset(best.offset);
    };

    void resync();
    const timer = setInterval(() => void resync(), RESYNC_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  /* ── the event stream ──────────────────────────────────────────────── */
  useEffect(() => {
    const source = new EventSource('/api/room/stream');

    source.onopen = (): void => {
      setConnected(true);
      setLastError(null);
    };

    source.onerror = (): void => {
      // EventSource reconnects on its own; just reflect the state.
      setConnected(false);
    };

    source.onmessage = (message): void => {
      let event: RoomEvent;
      try {
        event = JSON.parse(message.data as string) as RoomEvent;
      } catch {
        return;
      }

      if (event.type === 'hello') {
        youRef.current = event.you;
        setYou(event.you);
        snapshotRef.current = event.state;
        setSnapshot(event.state);
        setConnected(true);
        return;
      }

      if (event.type === 'state') {
        // Ignore a snapshot that lost a race with a newer one.
        const current = snapshotRef.current;
        if (current && event.state.revision < current.revision) return;
        snapshotRef.current = event.state;
        setSnapshot(event.state);
        return;
      }

      if (event.type === 'reaction') {
        setReactions((previous) => [...previous.slice(-24), event.reaction]);
        return;
      }

      if (event.type === 'ping') {
        // Cheap drift correction between full resyncs.
        const estimate = event.serverNow - Date.now();
        if (Math.abs(estimate - offsetRef.current) > 2000) {
          offsetRef.current = estimate;
          setClockOffset(estimate);
        }
      }
    };

    return () => source.close();
  }, []);

  /* ── derived room position ─────────────────────────────────────────── */
  const getPosition = useCallback((): number => {
    const playing = snapshotRef.current?.nowPlaying;
    if (!playing) return 0;
    if (playing.pausedAt !== null) return playing.pausedAt;
    const serverNow = Date.now() + offsetRef.current;
    const seconds = (serverNow - playing.startedAt) / 1000;
    if (!Number.isFinite(seconds)) return 0;
    return Math.max(0, playing.durationSec > 0 ? Math.min(seconds, playing.durationSec) : seconds);
  }, []);

  useEffect(() => {
    const tick = (): void => setPosition(getPosition());
    tick();
    const timer = setInterval(tick, POSITION_TICK_MS);
    return () => clearInterval(timer);
  }, [getPosition]);

  /* ── actions ───────────────────────────────────────────────────────── */
  const send = useCallback(
    async (payload: Record<string, unknown>): Promise<boolean> => {
      try {
        const response = await fetch('/api/room/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, by: youRef.current }),
        });
        const data = (await response.json().catch(() => null)) as
          | { ok?: boolean; state?: RoomSnapshot; error?: { message?: string } }
          | null;

        if (data?.error?.message) {
          setLastError(data.error.message);
          return false;
        }
        // Apply the echoed snapshot immediately; SSE will confirm it.
        if (data?.state) {
          snapshotRef.current = data.state;
          setSnapshot(data.state);
        }
        setLastError(null);
        return Boolean(data?.ok);
      } catch {
        setLastError('The room could not be reached.');
        return false;
      }
    },
    [],
  );

  /* Memoised as one object: consumers put these in dependency arrays, and a
     fresh identity every render would re-arm every effect that uses them. */
  const actions = useMemo<RoomActions>(
    () => ({
      play: (track: Track) => send({ type: 'play', track }),
      enqueue: (track: Track) => send({ type: 'enqueue', track }),
      pause: () => void send({ type: 'pause' }),
      resume: () => void send({ type: 'resume' }),
      seek: (p: number) => void send({ type: 'seek', position: p }),
      next: () => void send({ type: 'next' }),
      previous: () => void send({ type: 'previous' }),
      remove: (uid: string) => void send({ type: 'remove', uid }),
      clear: () => void send({ type: 'clear' }),
      react: (glyph: string) => void send({ type: 'react', glyph }),
    }),
    [send],
  );

  return {
    connected,
    you,
    snapshot,
    position,
    listeners: snapshot?.listeners ?? 0,
    reactions,
    clockOffset,
    getPosition,
    actions,
    lastError,
  };
}
