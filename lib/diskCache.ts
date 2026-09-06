/**
 * A tiny JSON file cache for resolved playback sources. SERVER ONLY.
 *
 * WHY THIS EXISTS: every YouTube `search.list` costs 100 units of a 10,000/day
 * quota — roughly 100 songs before the entire room silently drops to 30-second
 * previews until midnight Pacific. Holding resolutions only in memory meant a
 * server restart threw them all away and re-spent quota on songs we had already
 * looked up. During one afternoon of development that alone exhausted the day's
 * allowance.
 *
 * So resolutions are mirrored to disk. It is deliberately crude — one JSON file,
 * written lazily, never blocking a request — because the alternative is a
 * database for what is really just a lookup table of songId -> videoId.
 *
 * Anything that fails is swallowed: a cache is an optimisation, and a broken one
 * must never take playback down with it.
 */

import fs from 'node:fs';
import path from 'node:path';

const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'resolutions.json');

/** Stop the file growing without bound. */
const MAX_ENTRIES = 5_000;
/** Flush at most this often, so a burst of lookups costs one write. */
const FLUSH_DEBOUNCE_MS = 2_000;

interface Entry<V> {
  value: V;
  expiresAt: number;
}

type Store = Record<string, Entry<unknown>>;

let store: Store | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;

function load(): Store {
  if (store) return store;
  try {
    const raw = fs.readFileSync(CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Store;
    // Drop anything already stale so the file self-trims on boot.
    const now = Date.now();
    store = Object.fromEntries(
      Object.entries(parsed).filter(([, entry]) => entry?.expiresAt > now),
    );
  } catch {
    store = {};
  }
  return store;
}

function scheduleFlush(): void {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!dirty || !store) return;
    dirty = false;
    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      const entries = Object.entries(store);
      const trimmed =
        entries.length > MAX_ENTRIES
          ? Object.fromEntries(entries.slice(entries.length - MAX_ENTRIES))
          : store;
      // Write-then-rename so a crash mid-write cannot leave corrupt JSON.
      const tmp = `${CACHE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(trimmed));
      fs.renameSync(tmp, CACHE_FILE);
    } catch {
      /* disk unavailable or read-only — carry on in memory */
    }
  }, FLUSH_DEBOUNCE_MS);
  // Never hold the process open just to flush a cache.
  flushTimer.unref?.();
}

export function diskGet<V>(key: string): V | undefined {
  const entry = load()[key];
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    delete load()[key];
    scheduleFlush();
    return undefined;
  }
  return entry.value as V;
}

export function diskSet<V>(key: string, value: V, ttlMs: number): void {
  load()[key] = { value, expiresAt: Date.now() + ttlMs };
  scheduleFlush();
}

/** How many live resolutions are on disk — surfaced in the status report. */
export function diskCacheSize(): number {
  try {
    return Object.keys(load()).length;
  } catch {
    return 0;
  }
}
