/**
 * The single place outbound HTTP happens.
 *
 * Adds: a hard timeout, caller-abort chaining, a descriptive User-Agent (some
 * of the free APIs we use require one), JSON parsing, and mapping of upstream
 * failures onto our own error catalogue so raw upstream text never escapes.
 */

import { ProviderError, codeForStatus } from './errors';

export const USER_AGENT =
  'TTY.FM/1.0 (music search terminal; +https://github.com/tty-fm)';

export interface FetchJsonOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
  /** Label used only in internal error messages, never shown to users. */
  label?: string;
}

/** Compose an external abort signal with our own timeout. */
function withTimeout(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException('Timeout', 'TimeoutError'));
  }, timeoutMs);

  const onAbort = (): void => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener('abort', onAbort, { once: true });
  }

  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}

export async function fetchJson<T>(
  url: string,
  options: FetchJsonOptions = {},
): Promise<T> {
  const {
    timeoutMs = 6000,
    signal,
    headers = {},
    method = 'GET',
    body,
    label = 'provider',
  } = options;

  const { signal: composed, done } = withTimeout(timeoutMs, signal);

  try {
    const response = await fetch(url, {
      method,
      body,
      signal: composed,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...headers,
      },
      // Provider responses are cached by our own TtlCache, not by fetch.
      cache: 'no-store',
    });

    if (!response.ok) {
      /*
       * Read the body before throwing it away. Providers explain themselves
       * there — an exhausted YouTube quota arrives as a 403 or 429 whose body
       * carries `reason: "quotaExceeded"` — and discarding it left callers
       * unable to tell "come back tomorrow" apart from "this service is down".
       */
      let body: unknown;
      try {
        body = JSON.parse(await response.text()) as unknown;
      } catch {
        body = undefined;
      }
      throw new ProviderError(
        codeForStatus(response.status),
        `${label} responded ${response.status}`,
        { status: response.status, body },
      );
    }

    const text = await response.text();
    if (text.length === 0) return {} as T;

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ProviderError('E_PROVIDER_DOWN', `${label} returned non-JSON`);
    }
  } catch (cause) {
    if (cause instanceof ProviderError) throw cause;
    if (cause instanceof DOMException && cause.name === 'TimeoutError') {
      throw new ProviderError('E_PROVIDER_DOWN', `${label} timed out`);
    }
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw new ProviderError('E_ABORTED', `${label} aborted`);
    }
    throw new ProviderError('E_NETWORK', `${label} unreachable`);
  } finally {
    done();
  }
}

/**
 * iTunes replies with `text/javascript` and Deezer occasionally wraps errors in
 * a 200, so a couple of providers need the raw text.
 */
export async function fetchText(
  url: string,
  options: FetchJsonOptions = {},
): Promise<string> {
  const { timeoutMs = 6000, signal, headers = {}, label = 'provider' } = options;
  const { signal: composed, done } = withTimeout(timeoutMs, signal);
  try {
    const response = await fetch(url, {
      signal: composed,
      headers: { 'User-Agent': USER_AGENT, ...headers },
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new ProviderError(
        codeForStatus(response.status),
        `${label} responded ${response.status}`,
      );
    }
    return await response.text();
  } catch (cause) {
    if (cause instanceof ProviderError) throw cause;
    if (cause instanceof DOMException && cause.name === 'TimeoutError') {
      throw new ProviderError('E_PROVIDER_DOWN', `${label} timed out`);
    }
    throw new ProviderError('E_NETWORK', `${label} unreachable`);
  } finally {
    done();
  }
}

/** Build a query string, dropping undefined/empty values. */
export function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const s = String(value);
    if (s.length === 0) continue;
    sp.set(key, s);
  }
  return sp.toString();
}

/**
 * Run tasks in parallel and never let one rejection sink the batch — the
 * pipeline degrades provider-by-provider instead of failing whole.
 */
export async function settleAll<T>(
  tasks: ReadonlyArray<Promise<T>>,
): Promise<Array<{ ok: true; value: T } | { ok: false; error: unknown }>> {
  const settled = await Promise.allSettled(tasks);
  return settled.map((r) =>
    r.status === 'fulfilled'
      ? ({ ok: true, value: r.value } as const)
      : ({ ok: false, error: r.reason } as const),
  );
}
