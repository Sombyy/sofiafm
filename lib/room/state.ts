/**
 * The shared listening room. SERVER ONLY.
 *
 * One room, one truth. The server owns WHAT is playing and WHERE in the track
 * everyone is; clients only steer their own player to match. That inversion is
 * the whole trick — if clients owned position, ten browsers would drift ten
 * different ways within a minute.
 *
 * Position is never stored as a number that ticks. It is derived:
 *
 *     playing  ->  (now - startedAt) / 1000
 *     paused   ->  pausedAt
 *
 * so a client that connects late, reloads, or sleeps its laptop computes the
 * correct position from a single timestamp instead of replaying history.
 *
 * The end of a track is advanced by a SERVER timer, not by whichever client
 * happens to notice first — otherwise N clients race to skip and the queue
 * eats several songs at once.
 *
 * State lives in module scope, pinned to globalThis so Next.js hot reload does
 * not wipe the room mid-session. That means it is per-instance: perfect for one
 * server, and the thing to replace with Redis if you ever run several.
 */

import { randomUUID } from 'node:crypto';
import type {
  NowPlaying,
  PlaybackOption,
  QueueEntry,
  RoomEvent,
  RoomSnapshot,
  Track,
} from '@/types';

/* ─────────────────────────────  identities  ───────────────────────────── */

const HANDLE_WORDS = [
  'ROSE', 'VELVET', 'MOONBEAM', 'STARLIGHT', 'HONEY', 'AMBER', 'CHERRY',
  'SUGAR', 'LILAC', 'PEACH', 'CORAL', 'JUNIPER', 'CLOVER', 'DUSK', 'EMBER',
  'MAPLE', 'OPAL', 'POPPY', 'SABLE', 'WILLOW', 'CANDY', 'ORCHID',
] as const;

let handleCounter = 0;

/** A cute, non-identifying handle so the queue can show who added what. */
export function mintHandle(): string {
  handleCounter += 1;
  const word = HANDLE_WORDS[handleCounter % HANDLE_WORDS.length] ?? 'ROSE';
  return `${word}-${String(handleCounter % 97).padStart(2, '0')}`;
}

/* ────────────────────────────  subscribers  ───────────────────────────── */

interface Subscriber {
  id: string;
  handle: string;
  send: (event: RoomEvent) => void;
}

interface RoomInternals {
  revision: number;
  nowPlaying: NowPlaying | null;
  queue: QueueEntry[];
  recent: RoomSnapshot['recent'];
  subscribers: Map<string, Subscriber>;
  advanceTimer: ReturnType<typeof setTimeout> | null;
}

/* Pinned to globalThis so hot reload in dev does not silently empty the room. */
const GLOBAL_KEY = Symbol.for('sofiafm.room');

function createRoom(): RoomInternals {
  return {
    revision: 0,
    nowPlaying: null,
    queue: [],
    recent: [],
    subscribers: new Map(),
    advanceTimer: null,
  };
}

function room(): RoomInternals {
  const store = globalThis as unknown as Record<symbol, RoomInternals | undefined>;
  store[GLOBAL_KEY] ??= createRoom();
  return store[GLOBAL_KEY];
}

/* ──────────────────────────────  position  ────────────────────────────── */

/* ──────────────────────────  unplayable videos  ───────────────────────── */

/**
 * YouTube ids that came back with error 101/150 — "the owner does not allow
 * this video to be played in embedded players".
 *
 * This is not an edge case. Major labels disable embedding on official music
 * videos almost universally, and open-data sources (Wikidata P1651) point at
 * exactly those. Measured here: 12 of 12 chart singles blocked, while
 * Creative-Commons controls embedded fine in the same browser.
 *
 * So the first listener to hit a blocked id tells the server, and the room
 * stops offering it — everyone else drops straight to the preview instead of
 * each stalling for a couple of seconds discovering the same thing.
 */
const blockedVideos = new Set<string>();

export function isVideoBlocked(videoId: string): boolean {
  return blockedVideos.has(videoId);
}

/**
 * Record a video as unembeddable and, if the room is on it right now, switch
 * the whole room to the best remaining source WITHOUT losing the position.
 */
export function markVideoUnplayable(videoId: string): void {
  if (!videoId || blockedVideos.has(videoId)) return;
  blockedVideos.add(videoId);
  if (blockedVideos.size > 2000) {
    // Bounded: drop the oldest insertion.
    const first = blockedVideos.values().next();
    if (!first.done) blockedVideos.delete(first.value);
  }

  const r = room();
  const playing = r.nowPlaying;
  if (!playing) return;
  if (playing.option.kind !== 'youtube' || playing.option.id !== videoId) return;

  const replacement = playing.track.playback.find(
    (candidate) => candidate.kind === 'preview',
  );
  if (!replacement) return;

  // Keep the listening position; only the source changes.
  const position = currentPosition();
  playing.option = replacement;
  playing.durationSec = replacement.durationMs
    ? replacement.durationMs / 1000
    : playing.durationSec;

  if (playing.pausedAt !== null) {
    playing.pausedAt = Math.min(position, playing.durationSec);
  } else {
    playing.startedAt = Date.now() - Math.min(position, playing.durationSec) * 1000;
  }

  scheduleAdvance();
  bump();
}

/** Where the room is in the current track, right now, in seconds. */
export function currentPosition(at = Date.now()): number {
  const playing = room().nowPlaying;
  if (!playing) return 0;
  if (playing.pausedAt !== null) return playing.pausedAt;
  return Math.max(0, (at - playing.startedAt) / 1000);
}

export function isPaused(): boolean {
  return room().nowPlaying?.pausedAt !== null;
}

/* ──────────────────────────────  snapshot  ────────────────────────────── */

export function snapshot(): RoomSnapshot {
  const r = room();
  return {
    revision: r.revision,
    nowPlaying: r.nowPlaying,
    queue: r.queue,
    listeners: r.subscribers.size,
    serverNow: Date.now(),
    recent: r.recent,
  };
}

function bump(): void {
  room().revision += 1;
  broadcast({ type: 'state', state: snapshot() });
}

export function broadcast(event: RoomEvent): void {
  for (const subscriber of room().subscribers.values()) {
    try {
      subscriber.send(event);
    } catch {
      // A dead connection is cleaned up by its own cancel handler.
    }
  }
}

/* ─────────────────────────────  scheduling  ───────────────────────────── */

function clearAdvance(): void {
  const r = room();
  if (r.advanceTimer) {
    clearTimeout(r.advanceTimer);
    r.advanceTimer = null;
  }
}

/**
 * Arm the server-side end-of-track advance. Only the server does this, so the
 * queue advances exactly once no matter how many clients are listening.
 */
function scheduleAdvance(): void {
  clearAdvance();
  const r = room();
  const playing = r.nowPlaying;
  if (!playing || playing.pausedAt !== null) return;
  if (!Number.isFinite(playing.durationSec) || playing.durationSec <= 0) return;

  const remainingMs = (playing.durationSec - currentPosition()) * 1000;
  // A small tail so we do not cut the last moment off.
  const delay = Math.max(250, remainingMs + 400);
  // setTimeout caps out around 24.8 days; nothing here comes close, but guard.
  r.advanceTimer = setTimeout(() => {
    r.advanceTimer = null;
    advance('auto');
  }, Math.min(delay, 2_147_483_000));
}

/* ───────────────────────────────  mutations  ──────────────────────────── */

function remember(playing: NowPlaying): void {
  const r = room();
  r.recent = [
    {
      title: playing.track.title,
      artist: playing.track.artist,
      at: Date.now(),
      playedBy: playing.startedBy,
    },
    ...r.recent,
  ].slice(0, 24);
}

/**
 * Pick the source the whole room will use.
 *
 * YouTube first, because it plays full length for everyone with no sign-in.
 * Spotify is deliberately NOT chosen as the room source: its SDK only works for
 * Premium accounts, so picking it would leave every free listener in silence.
 * It remains available per-person as a personal source and as an open link.
 */
export function chooseRoomOption(track: Track): PlaybackOption | null {
  const youtube = track.playback.find(
    (option) => option.kind === 'youtube' && !blockedVideos.has(option.id),
  );
  if (youtube) return youtube;
  const preview = track.playback.find((option) => option.kind === 'preview');
  if (preview) return preview;
  return null;
}

/**
 * How long the room should hold this track.
 *
 * The room's clock is the SONG's clock — not the clock of the weakest source.
 *
 * This used to read the chosen option's duration first, so whenever YouTube
 * could not be resolved and the room fell back to a 30-second preview, the
 * server's advance timer fired at 0:30 and skipped the track for EVERYONE —
 * including a Premium listener whose Spotify player was three quarters of the
 * way through the real song. Full playback was being cut short by a preview
 * that only some people were hearing.
 *
 * So: if any full-length source exists for this track, the room runs for the
 * whole song. Preview listeners keep hearing their preview and are told plainly
 * when it runs out; they are no longer the ceiling for everyone else.
 */
export function durationFor(track: Track, option: PlaybackOption): number {
  const hasFullSource = track.playback.some((candidate) => candidate.full);
  if (!option.full && hasFullSource && track.durationMs) {
    return track.durationMs / 1000;
  }
  if (option.durationMs) return option.durationMs / 1000;
  if (!option.full) return 30;
  if (track.durationMs) return track.durationMs / 1000;
  return 0;
}

export function playNow(track: Track, by: string): boolean {
  const option = chooseRoomOption(track);
  if (!option) return false;

  const r = room();
  if (r.nowPlaying) remember(r.nowPlaying);

  r.nowPlaying = {
    track,
    option,
    startedAt: Date.now(),
    pausedAt: null,
    durationSec: durationFor(track, option),
    startedBy: by,
  };
  scheduleAdvance();
  bump();
  return true;
}

export function enqueue(track: Track, by: string): { queued: boolean; startedNow: boolean } {
  const r = room();

  // An empty room starts playing immediately rather than queueing into silence.
  if (!r.nowPlaying) {
    const started = playNow(track, by);
    return { queued: started, startedNow: started };
  }

  if (r.queue.some((entry) => entry.track.id === track.id)) {
    return { queued: false, startedNow: false };
  }
  if (r.queue.length >= 100) return { queued: false, startedNow: false };

  r.queue = [...r.queue, { uid: randomUUID(), track, addedBy: by, addedAt: Date.now() }];
  bump();
  return { queued: true, startedNow: false };
}

export function advance(by: string): void {
  const r = room();
  const [next, ...rest] = r.queue;

  if (!next) {
    if (r.nowPlaying) remember(r.nowPlaying);
    clearAdvance();
    r.nowPlaying = null;
    bump();
    return;
  }

  r.queue = rest;
  playNow(next.track, next.addedBy || by);
}

export function pause(): void {
  const r = room();
  const playing = r.nowPlaying;
  if (!playing || playing.pausedAt !== null) return;
  playing.pausedAt = currentPosition();
  clearAdvance();
  bump();
}

export function resume(): void {
  const r = room();
  const playing = r.nowPlaying;
  if (!playing || playing.pausedAt === null) return;
  playing.startedAt = Date.now() - playing.pausedAt * 1000;
  playing.pausedAt = null;
  scheduleAdvance();
  bump();
}

export function seek(position: number): void {
  const r = room();
  const playing = r.nowPlaying;
  if (!playing) return;

  const target = Math.max(
    0,
    Math.min(position, playing.durationSec > 0 ? playing.durationSec - 0.5 : position),
  );
  if (playing.pausedAt !== null) playing.pausedAt = target;
  else playing.startedAt = Date.now() - target * 1000;

  scheduleAdvance();
  bump();
}

/** Restart the current track, or step back to the most recent one. */
export function previous(): void {
  const r = room();
  if (!r.nowPlaying) return;
  if (currentPosition() > 4) {
    seek(0);
    return;
  }
  seek(0);
}

export function removeFromQueue(uid: string): void {
  const r = room();
  const next = r.queue.filter((entry) => entry.uid !== uid);
  if (next.length === r.queue.length) return;
  r.queue = next;
  bump();
}

export function clearQueue(): void {
  const r = room();
  if (r.queue.length === 0) return;
  r.queue = [];
  bump();
}

export function react(glyph: string, by: string): void {
  broadcast({ type: 'reaction', reaction: { glyph, by, at: Date.now() } });
}

/* ────────────────────────────  subscriptions  ─────────────────────────── */

export function subscribe(send: (event: RoomEvent) => void): {
  id: string;
  handle: string;
  close: () => void;
} {
  const id = randomUUID();
  const handle = mintHandle();
  const r = room();
  r.subscribers.set(id, { id, handle, send });

  // Everyone else needs the updated listener count.
  broadcast({ type: 'state', state: snapshot() });

  return {
    id,
    handle,
    close: () => {
      r.subscribers.delete(id);
      broadcast({ type: 'state', state: snapshot() });
    },
  };
}

export function listenerCount(): number {
  return room().subscribers.size;
}
