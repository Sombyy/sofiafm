'use client';

/**
 * SSR-safe localStorage state.
 *
 * The first client render must match the server's HTML or React will complain,
 * so we always render `initial` first and adopt the stored value in an effect.
 * Reads and writes are wrapped because storage throws outright in Safari's
 * private mode and whenever a user has blocked site data.
 */

import { useCallback, useEffect, useState } from 'react';
import { useLatest } from './useLatest';

function read<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function useLocalStorage<T>(
  key: string,
  initial: T,
  /** Optional guard so corrupt or outdated stored data cannot break the app. */
  validate?: (value: unknown) => value is T,
): [T, (value: T | ((previous: T) => T)) => void, { hydrated: boolean }] {
  const [value, setValue] = useState<T>(initial);
  const [hydrated, setHydrated] = useState(false);
  const keyRef = useLatest(key);

  /*
   * Hydration, and it has to happen after mount. The server renders `initial`
   * because it cannot see localStorage; reading the stored value during render
   * would make the first client render disagree with the HTML it is hydrating,
   * which React resolves by discarding the DOM. `hydrated` exists so callers
   * can wait for the real value rather than flash the default.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const stored = read<unknown>(key, initial);
    if (validate) {
      if (validate(stored)) setValue(stored);
    } else if (stored !== undefined && stored !== null) {
      setValue(stored as T);
    }
    setHydrated(true);
    // `validate` is expected to be a stable module-level predicate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const update = useCallback((next: T | ((previous: T) => T)) => {
    setValue((previous) => {
      const resolved =
        typeof next === 'function' ? (next as (p: T) => T)(previous) : next;
      try {
        window.localStorage.setItem(keyRef.current, JSON.stringify(resolved));
      } catch {
        /* storage unavailable — keep working in memory only */
      }
      return resolved;
    });
  }, [keyRef]);

  return [value, update, { hydrated }];
}

/** Remove a key entirely (used by "forget my history"). */
export function clearStored(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
