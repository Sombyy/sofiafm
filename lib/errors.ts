/**
 * The error catalogue.
 *
 * Every failure the user can see is one of these. They render as
 * `ERROR 0x0042` panels, and the message text is written for a human — it never
 * contains a stack trace, an upstream response body, a URL with a key in it, or
 * anything else that would leak how the backend is wired.
 */

import type { AppError, ErrorCode } from '@/types';

/** Stable hex identifiers, deliberately echoing familiar status codes. */
export const ERROR_HEX: Record<ErrorCode, number> = {
  E_UNKNOWN: 0x0000,
  E_ABORTED: 0x0009,
  E_NETWORK: 0x0011,
  E_BAD_KEY: 0x0401,
  E_PREMIUM_REQUIRED: 0x0402,
  E_AUTH_REQUIRED: 0x0403,
  E_NO_RESULTS: 0x0404,
  E_RATE_LIMIT: 0x0429,
  E_PROVIDER_DOWN: 0x0042,
  E_QUOTA: 0x0507,
  E_UNSUPPORTED: 0x0501,
  E_PLAYBACK: 0x0666,
};

export function errorHex(code: ErrorCode): string {
  return `0x${ERROR_HEX[code].toString(16).toUpperCase().padStart(4, '0')}`;
}

const CATALOGUE: Record<ErrorCode, Omit<AppError, 'code'>> = {
  E_UNKNOWN: {
    title: 'UNEXPECTED FAULT',
    message: 'Something went wrong that the terminal did not anticipate.',
    retryable: true,
  },
  E_ABORTED: {
    title: 'REQUEST CANCELLED',
    message: 'The previous search was superseded before it finished.',
    retryable: false,
  },
  E_NETWORK: {
    title: 'NETWORK UNREACHABLE',
    message: 'The connection dropped before a response arrived.',
    hint: 'Check your connection, then retry.',
    retryable: true,
  },
  E_BAD_KEY: {
    title: 'CREDENTIALS REJECTED',
    message: 'A configured music service refused the request.',
    hint: 'An API key looks invalid or expired. Check .env.local.',
    retryable: false,
  },
  E_PREMIUM_REQUIRED: {
    title: 'SPOTIFY PREMIUM REQUIRED',
    message:
      'Spotify only permits in-browser playback for Premium accounts. Your account is connected, but it cannot stream through the Web Playback SDK.',
    hint: 'Switch SOURCE to YOUTUBE or PREVIEW, or open the track in Spotify.',
    retryable: false,
  },
  E_AUTH_REQUIRED: {
    title: 'SPOTIFY NOT CONNECTED',
    message: 'Playing full tracks from Spotify requires you to sign in first.',
    hint: 'Press [S] for settings, then CONNECT SPOTIFY.',
    retryable: false,
  },
  E_NO_RESULTS: {
    title: 'NO MATCHES FOUND',
    message: 'The catalogues returned nothing recognisable for that query.',
    hint: 'Try adding the artist, or fewer words.',
    retryable: true,
  },
  E_RATE_LIMIT: {
    title: 'RATE LIMITED',
    message: 'Too many searches in a short window.',
    hint: 'Wait a few seconds and try again.',
    retryable: true,
  },
  E_PROVIDER_DOWN: {
    title: 'MUSIC SOURCE UNAVAILABLE',
    message: 'A provider could not be reached and was skipped.',
    hint: 'Results may be less complete than usual.',
    retryable: true,
  },
  E_QUOTA: {
    title: 'YOUTUBE QUOTA EXHAUSTED',
    message:
      'The YouTube Data API daily quota is spent. Search still works; full-length YouTube playback is unavailable until the quota resets.',
    hint: 'Quota resets at midnight Pacific Time. Previews still play.',
    retryable: false,
  },
  E_UNSUPPORTED: {
    title: 'UNSUPPORTED ENVIRONMENT',
    message: 'This browser is missing a feature the player needs.',
    hint: 'Try a current version of Chrome, Firefox, Edge or Safari.',
    retryable: false,
  },
  E_PLAYBACK: {
    title: 'PLAYBACK FAILED',
    message: 'The selected source refused to play this track.',
    hint: 'Press [X] to try the next available source.',
    retryable: true,
  },
};

/** Build a user-safe error object. `overrides` may refine copy, never leak. */
export function appError(code: ErrorCode, overrides?: Partial<AppError>): AppError {
  return { code, ...CATALOGUE[code], ...overrides };
}

/** Map an arbitrary thrown value onto the catalogue without leaking details. */
export function toAppError(cause: unknown, fallback: ErrorCode = 'E_UNKNOWN'): AppError {
  if (cause instanceof DOMException && cause.name === 'AbortError') {
    return appError('E_ABORTED');
  }
  if (cause instanceof Error) {
    if (cause.name === 'AbortError' || cause.name === 'TimeoutError') {
      return appError('E_ABORTED');
    }
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(cause.message)) {
      return appError('E_NETWORK');
    }
  }
  return appError(fallback);
}

/** Thrown inside provider adapters; carries a catalogue code, nothing else. */
export class ProviderError extends Error {
  readonly code: ErrorCode;
  /** Upstream HTTP status, when the failure came from a response. */
  readonly status?: number;
  /**
   * The upstream error body, when there was one.
   *
   * Providers put the actionable detail HERE rather than in the status line:
   * YouTube answers 403 both for "the daily quota is gone" and for "this key
   * may not call this API", and only the body distinguishes them. Discarding it
   * is how an exhausted quota came to be reported as an unreachable service.
   */
  readonly body?: unknown;

  constructor(
    code: ErrorCode,
    internalMessage: string,
    meta?: { status?: number; body?: unknown },
  ) {
    super(internalMessage);
    this.name = 'ProviderError';
    this.code = code;
    this.status = meta?.status;
    this.body = meta?.body;
  }
}

/** Translate an upstream HTTP status into a catalogue code. */
export function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'E_BAD_KEY';
  if (status === 403) return 'E_QUOTA';
  if (status === 429) return 'E_RATE_LIMIT';
  if (status >= 500) return 'E_PROVIDER_DOWN';
  return 'E_PROVIDER_DOWN';
}
