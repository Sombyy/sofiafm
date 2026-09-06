/**
 * TTY.FM — shared domain model.
 *
 * Everything the search pipeline emits and the player consumes is described
 * here. Provider adapters map their own wire formats into these shapes so that
 * nothing downstream needs to know which API a result came from.
 */

/* ─────────────────────────────  providers  ────────────────────────────── */

/** A metadata source that can answer "what songs match this text?". */
export type ProviderId = 'itunes' | 'deezer' | 'spotify' | 'youtube';

export const PROVIDER_LABEL: Record<ProviderId, string> = {
  itunes: 'ITUNES',
  deezer: 'DEEZER',
  spotify: 'SPOTIFY',
  youtube: 'YOUTUBE',
};

/** A mechanism that can actually produce sound in the browser. */
export type PlaybackKind = 'youtube' | 'spotify' | 'preview';

/* ───────────────────────────────  music  ──────────────────────────────── */

export interface Artist {
  id?: string;
  name: string;
}

export interface Album {
  id?: string;
  name: string;
  artwork?: string;
  releaseYear?: number;
}

/** Tags parsed out of a title such as "(Live)" or "- 2011 Remaster". */
export type VersionTag =
  | 'live'
  | 'remix'
  | 'acoustic'
  | 'instrumental'
  | 'karaoke'
  | 'cover'
  | 'demo'
  | 'radio-edit'
  | 'extended'
  | 'remaster'
  | 'sped-up'
  | 'slowed'
  | 'unplugged'
  | 'orchestral'
  | 'tribute'
  | 'edit';

/** One provider's view of a track, kept so we can show provenance. */
export interface SourceRef {
  provider: ProviderId;
  id: string;
  url: string;
  /** 0-based position within that provider's own relevance ordering. */
  rank: number;
  /** Provider popularity mapped to 0..1, when the API exposes one. */
  popularity?: number;
  /** Official 30-second preview stream, when the provider publishes one. */
  previewUrl?: string;
}

/** A concrete way to play this track, with its real-world caveats attached. */
export interface PlaybackOption {
  kind: PlaybackKind;
  /** YouTube video id, Spotify track URI, or a direct preview URL. */
  id: string;
  /** Human-openable page for this option. */
  url: string;
  /** false = 30-second official preview only. */
  full: boolean;
  requiresAuth: boolean;
  requiresPremium: boolean;
  label: string;
  durationMs?: number;
}

export interface Track {
  /** Stable canonical id derived from normalised artist + base title. */
  id: string;
  title: string;
  /** Title with version parentheticals and noise removed. */
  baseTitle: string;
  versionTags: VersionTag[];
  /** Primary artist, display-cased. */
  artist: string;
  artists: Artist[];
  album?: Album;
  artwork?: string;
  durationMs?: number;
  releaseYear?: number;
  explicit?: boolean;
  isrc?: string;
  sources: SourceRef[];
  playback: PlaybackOption[];
}

/* ───────────────────────────────  search  ─────────────────────────────── */

export type QueryKind =
  | 'title'
  | 'artist-title'
  | 'artist'
  | 'album'
  | 'lyric'
  | 'natural'
  | 'unknown';

/** Structured reading of what the user probably meant. */
export interface QueryIntent {
  raw: string;
  normalized: string;
  kind: QueryKind;
  title?: string;
  artist?: string;
  album?: string;
  featured?: string;
  year?: number;
  versionHints: VersionTag[];
  /** A remembered lyric, when the phrasing suggests one. */
  lyricFragment?: string;
  genreHints: string[];
  isNaturalLanguage: boolean;
  /** Concrete strings to hand to the provider APIs, best-first. */
  searchQueries: string[];
}

export interface AiHypothesis {
  title?: string;
  artist?: string;
  album?: string;
  /** The model's own 0..1 self-reported confidence. */
  confidence: number;
  reasoning?: string;
}

export interface ScoreBreakdown {
  title: number;
  artist: number;
  tokens: number;
  providerRank: number;
  popularity: number;
  version: number;
  agreement: number;
  lyric: number;
  ai: number;
  total: number;
}

export interface SearchCandidate {
  track: Track;
  score: number;
  breakdown: ScoreBreakdown;
  /** Short human-readable justifications, rendered in the UI. */
  reasons: string[];
}

export type ConfidenceLevel = 'certain' | 'high' | 'medium' | 'low';

export interface SearchConfidence {
  /** 0..1 */
  value: number;
  level: ConfidenceLevel;
  /** Gap between the top two candidates — the ambiguity detector. */
  margin: number;
  /** true = safe to jump straight to playback. */
  autoSelect: boolean;
}

export type TraceStatus = 'ok' | 'skip' | 'warn' | 'fail' | 'run';

/** One line of the live search log. Timings are measured, never faked. */
export interface TraceEvent {
  stage: string;
  status: TraceStatus;
  detail?: string;
  ms?: number;
}

export interface SearchResult {
  query: string;
  intent: QueryIntent;
  candidates: SearchCandidate[];
  best: SearchCandidate | null;
  confidence: SearchConfidence;
  trace: TraceEvent[];
  ai: AiHypothesis[];
  tookMs: number;
}

/* ─────────────────────────  streaming wire format  ────────────────────── */

export type SearchStreamEvent =
  | { type: 'stage'; event: TraceEvent }
  | { type: 'result'; result: SearchResult }
  | { type: 'error'; error: AppError };

/* ──────────────────────────────  playback  ────────────────────────────── */

export type PlaybackStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error';

export interface PlaybackState {
  status: PlaybackStatus;
  track: Track | null;
  option: PlaybackOption | null;
  /** Seconds. */
  position: number;
  duration: number;
  /** 0..1 */
  volume: number;
  muted: boolean;
  /** Set when the active engine failed; rendered as an ASCII error dialog. */
  error: AppError | null;
}

export interface QueueItem {
  uid: string;
  track: Track;
  addedAt: number;
}

/** Contract every playback engine implements. */
export interface PlaybackAdapter {
  readonly kind: PlaybackKind;
  /**
   * `startAtSec` exists because listeners join a room mid-song. Starting at 0
   * and seeking afterwards is audible; every engine here can begin at an offset.
   */
  load(option: PlaybackOption, autoplay: boolean, startAtSec?: number): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  /** Seconds, or null if the engine cannot report yet. */
  getPosition(): number | null;
  getDuration(): number | null;
  /** Live frequency magnitudes 0..1 when available, else null. */
  getSpectrum(): Uint8Array | null;
  destroy(): void;
}

/* ────────────────────────────────  errors  ────────────────────────────── */

export type ErrorCode =
  | 'E_NETWORK'
  | 'E_PROVIDER_DOWN'
  | 'E_NO_RESULTS'
  | 'E_RATE_LIMIT'
  | 'E_QUOTA'
  | 'E_BAD_KEY'
  | 'E_AUTH_REQUIRED'
  | 'E_PREMIUM_REQUIRED'
  | 'E_PLAYBACK'
  | 'E_UNSUPPORTED'
  | 'E_ABORTED'
  | 'E_UNKNOWN';

/** Errors surface as `ERROR 0x00NN` panels. Never leak internals into these. */
export interface AppError {
  code: ErrorCode;
  /** Short uppercase headline. */
  title: string;
  /** One or two safe sentences for the user. */
  message: string;
  /** Optional remediation hint, e.g. "add YOUTUBE_API_KEY". */
  hint?: string;
  retryable: boolean;
}

/* ───────────────────────────  system status  ──────────────────────────── */

export interface SubsystemStatus {
  id: string;
  label: string;
  online: boolean;
  detail: string;
}

export interface SystemStatus {
  subsystems: SubsystemStatus[];
  /** Capability summary used to decide what the UI may promise. */
  capabilities: {
    search: boolean;
    fullPlayback: boolean;
    previews: boolean;
    spotifyPlayback: boolean;
    semantic: boolean;
    lyrics: boolean;
  };
}

/* ─────────────────────────────  settings  ─────────────────────────────── */

export type ThemeId = 'rose' | 'phosphor' | 'amber' | 'ice' | 'paper';
export type SourcePreference = 'auto' | 'youtube' | 'spotify' | 'preview';

export interface Settings {
  theme: ThemeId;
  scanlines: boolean;
  glow: boolean;
  noise: boolean;
  crtFlicker: boolean;
  /** Opt-in: history is only stored when true. */
  rememberHistory: boolean;
  /** Opt-in: lets past picks nudge ranking. Requires rememberHistory. */
  personalizeRanking: boolean;
  sourcePreference: SourcePreference;
  autoplayBestMatch: boolean;
  showVideo: boolean;
}

export interface HistoryEntry {
  query: string;
  at: number;
  pickedTrackId?: string;
  pickedLabel?: string;
}

/* ────────────────────────  the shared listening room  ─────────────────── */

/**
 * SofiaFM is a single synchronised room: whatever is playing is playing for
 * everybody, at the same position, at the same moment.
 *
 * The server is the only source of truth for WHAT is playing and WHERE in the
 * track we are. Clients never decide those; they receive a snapshot and steer
 * their own player to match. Volume, theme and video visibility stay local,
 * because those are personal and sharing them would be obnoxious.
 */
export interface NowPlaying {
  track: Track;
  /** The one source everybody in the room uses, so durations agree. */
  option: PlaybackOption;
  /** Epoch ms at which playback position 0 occurred. */
  startedAt: number;
  /** Frozen position in seconds while paused; null while playing. */
  pausedAt: number | null;
  durationSec: number;
  startedBy: string;
}

export interface QueueEntry {
  uid: string;
  track: Track;
  addedBy: string;
  addedAt: number;
}

export interface RoomSnapshot {
  /** Monotonic revision; clients ignore snapshots older than the one they hold. */
  revision: number;
  nowPlaying: NowPlaying | null;
  queue: QueueEntry[];
  listeners: number;
  /** Server clock at send time, for offset estimation. */
  serverNow: number;
  recent: Array<{ title: string; artist: string; at: number; playedBy: string }>;
}

/** A floating "someone reacted" event. Ephemeral — never part of the snapshot. */
export interface RoomReaction {
  glyph: string;
  by: string;
  at: number;
}

export type RoomEvent =
  | { type: 'state'; state: RoomSnapshot }
  | { type: 'reaction'; reaction: RoomReaction }
  | { type: 'ping'; serverNow: number }
  | { type: 'hello'; you: string; state: RoomSnapshot };

export type RoomAction =
  | { type: 'play'; track: Track }
  | { type: 'enqueue'; track: Track }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'seek'; position: number }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'remove'; uid: string }
  | { type: 'clear' }
  | { type: 'react'; glyph: string };

/** How far out of step a client may drift before it re-seeks. */
export const SYNC_TOLERANCE_SEC = 1.75;

