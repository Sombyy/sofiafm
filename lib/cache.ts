/**
 * A tiny TTL + LRU cache with in-flight request coalescing.
 *
 * Two jobs:
 *  1. Stop us re-asking a provider something we asked 30 seconds ago.
 *  2. Stop N simultaneous identical requests becoming N upstream calls —
 *     the second caller awaits the first caller's promise.
 *
 * Process-local by design. On serverless this warms per-instance, which is
 * exactly the behaviour we want without dragging in Redis.
 */

interface Entry<V> {
  value: V;
  expiresAt: number;
}

export class TtlCache<V> {
  readonly #store = new Map<string, Entry<V>>();
  readonly #inflight = new Map<string, Promise<V>>();
  readonly #maxEntries: number;
  readonly #defaultTtlMs: number;

  #hits = 0;
  #misses = 0;

  constructor(defaultTtlMs: number, maxEntries = 500) {
    this.#defaultTtlMs = defaultTtlMs;
    this.#maxEntries = maxEntries;
  }

  get(key: string): V | undefined {
    const hit = this.#store.get(key);
    if (!hit) {
      this.#misses += 1;
      return undefined;
    }
    if (hit.expiresAt <= Date.now()) {
      this.#store.delete(key);
      this.#misses += 1;
      return undefined;
    }
    // Refresh recency for the LRU eviction order.
    this.#store.delete(key);
    this.#store.set(key, hit);
    this.#hits += 1;
    return hit.value;
  }

  set(key: string, value: V, ttlMs?: number): void {
    if (this.#store.size >= this.#maxEntries) {
      const oldest = this.#store.keys().next();
      if (!oldest.done) this.#store.delete(oldest.value);
    }
    this.#store.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs ?? this.#defaultTtlMs),
    });
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  /**
   * Cache-aside with coalescing. Concurrent callers for the same key share one
   * upstream call; a rejection is never cached.
   */
  async wrap(key: string, produce: () => Promise<V>, ttlMs?: number): Promise<V> {
    const cachedValue = this.get(key);
    if (cachedValue !== undefined) return cachedValue;

    const pending = this.#inflight.get(key);
    if (pending) return pending;

    const task = produce()
      .then((value) => {
        this.set(key, value, ttlMs);
        return value;
      })
      .finally(() => {
        this.#inflight.delete(key);
      });

    this.#inflight.set(key, task);
    return task;
  }

  clear(): void {
    this.#store.clear();
    this.#inflight.clear();
  }

  get stats(): { size: number; hits: number; misses: number } {
    return { size: this.#store.size, hits: this.#hits, misses: this.#misses };
  }
}

/**
 * Fixed-window per-key rate limiter. Guards our own route handlers so one
 * client cannot burn the shared YouTube quota for everybody.
 */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>();
  readonly #limit: number;
  readonly #windowMs: number;

  constructor(limit: number, windowMs = 60_000) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  check(key: string): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const now = Date.now();
    const entry = this.#hits.get(key);

    if (!entry || entry.resetAt <= now) {
      this.#hits.set(key, { count: 1, resetAt: now + this.#windowMs });
      if (this.#hits.size > 5_000) this.#sweep(now);
      return { allowed: true, remaining: this.#limit - 1, retryAfterSec: 0 };
    }

    entry.count += 1;
    const remaining = Math.max(0, this.#limit - entry.count);
    return {
      allowed: entry.count <= this.#limit,
      remaining,
      retryAfterSec: Math.ceil((entry.resetAt - now) / 1000),
    };
  }

  #sweep(now: number): void {
    for (const [key, entry] of this.#hits) {
      if (entry.resetAt <= now) this.#hits.delete(key);
    }
  }
}

/* Shared instances. Module scope keeps them alive across requests. */
export const providerCache = new TtlCache<unknown>(10 * 60_000, 800);
/** Resolutions are stable, so they get a long TTL to protect the YT quota. */
export const resolveCache = new TtlCache<unknown>(24 * 60 * 60_000, 2_000);
export const aiCache = new TtlCache<unknown>(60 * 60_000, 300);
