'use client';

/**
 * Search orchestration for the client.
 *
 *  - Streams NDJSON from /api/search so trace lines appear as they happen.
 *  - Cancels the previous request when a new one starts (AbortController), so a
 *    fast typist never sees stale results overwrite fresh ones.
 *  - Caches completed results per query for the session, making repeat searches
 *    and back-navigation instant.
 *  - Applies the opt-in local personalisation pass after the result lands.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { personalize } from '@/lib/search/personalize';
import { appError } from '@/lib/errors';
import type {
  AppError,
  HistoryEntry,
  SearchResult,
  SearchStreamEvent,
  TraceEvent,
} from '@/types';

export type SearchStatus = 'idle' | 'searching' | 'done' | 'error';

export interface SearchState {
  status: SearchStatus;
  query: string;
  trace: TraceEvent[];
  result: SearchResult | null;
  error: AppError | null;
}

const INITIAL: SearchState = {
  status: 'idle',
  query: '',
  trace: [],
  result: null,
  error: null,
};

/** Session-lifetime result cache. Cheap, and makes re-searching feel instant. */
const resultCache = new Map<string, SearchResult>();
const MAX_CACHE = 40;

function cacheKey(query: string): string {
  return query.trim().toLowerCase();
}

export function useSearch(
  history: readonly HistoryEntry[],
  personalizeEnabled: boolean,
): SearchState & {
  run: (query: string) => Promise<SearchResult | null>;
  cancel: () => void;
  reset: () => void;
} {
  const [state, setState] = useState<SearchState>(INITIAL);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  // Keep the latest values without making `run` change identity every render.
  const personalizeRef = useRef({ history, personalizeEnabled });
  personalizeRef.current = { history, personalizeEnabled };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const reset = useCallback(() => {
    cancel();
    setState(INITIAL);
  }, [cancel]);

  const finalize = useCallback((result: SearchResult): SearchResult => {
    const { history: local, personalizeEnabled: enabled } = personalizeRef.current;
    const tuned = personalize(result.candidates, local, enabled, result.confidence);
    return {
      ...result,
      candidates: tuned.candidates,
      best: tuned.candidates[0] ?? null,
      confidence: tuned.confidence,
      trace: tuned.applied
        ? [
            ...result.trace,
            {
              stage: 'LOCAL PREFERENCES',
              status: 'ok' as const,
              detail: 'applied on-device history nudge',
            },
          ]
        : result.trace,
    };
  }, []);

  const run = useCallback(
    async (rawQuery: string): Promise<SearchResult | null> => {
      const query = rawQuery.trim();
      if (query.length === 0) return null;

      cancel();

      const cached = resultCache.get(cacheKey(query));
      if (cached) {
        const tuned = finalize(cached);
        setState({
          status: 'done',
          query,
          trace: [
            { stage: 'CACHE', status: 'ok', detail: 'served from session cache', ms: 0 },
            ...tuned.trace,
          ],
          result: tuned,
          error: null,
        });
        return tuned;
      }

      const controller = new AbortController();
      controllerRef.current = controller;
      setState({ status: 'searching', query, trace: [], result: null, error: null });

      try {
        const response = await fetch('/api/search?stream=1', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: query }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          const payload = (await response.json().catch(() => null)) as
            | { error?: AppError }
            | null;
          const failure = payload?.error ?? appError('E_PROVIDER_DOWN');
          if (mountedRef.current && controllerRef.current === controller) {
            setState((previous) => ({ ...previous, status: 'error', error: failure }));
          }
          return null;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalResult: SearchResult | null = null;

        const handle = (line: string): void => {
          if (line.trim().length === 0) return;
          let event: SearchStreamEvent;
          try {
            event = JSON.parse(line) as SearchStreamEvent;
          } catch {
            return;
          }

          if (event.type === 'stage') {
            if (!mountedRef.current || controllerRef.current !== controller) return;
            setState((previous) =>
              previous.query === query
                ? { ...previous, trace: [...previous.trace, event.event] }
                : previous,
            );
          } else if (event.type === 'result') {
            finalResult = event.result;
          } else {
            if (!mountedRef.current || controllerRef.current !== controller) return;
            setState((previous) => ({ ...previous, status: 'error', error: event.error }));
          }
        };

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let newline = buffer.indexOf('\n');
          while (newline !== -1) {
            handle(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf('\n');
          }
        }
        if (buffer.length > 0) handle(buffer);

        if (!mountedRef.current || controllerRef.current !== controller) return null;

        if (!finalResult) {
          setState((previous) => ({
            ...previous,
            status: previous.error ? 'error' : 'error',
            error: previous.error ?? appError('E_PROVIDER_DOWN'),
          }));
          return null;
        }

        const settled: SearchResult = finalResult;
        if (resultCache.size >= MAX_CACHE) {
          const oldest = resultCache.keys().next();
          if (!oldest.done) resultCache.delete(oldest.value);
        }
        resultCache.set(cacheKey(query), settled);

        const tuned = finalize(settled);
        setState({
          status: 'done',
          query,
          trace: tuned.trace,
          result: tuned,
          error:
            tuned.candidates.length === 0
              ? appError('E_NO_RESULTS', {
                  message: `Nothing in the catalogues matched "${query}".`,
                })
              : null,
        });
        return tuned;
      } catch (cause) {
        // An abort is a normal consequence of typing quickly, not an error.
        if (cause instanceof DOMException && cause.name === 'AbortError') return null;
        if (!mountedRef.current || controllerRef.current !== controller) return null;
        setState((previous) => ({
          ...previous,
          status: 'error',
          error: appError('E_NETWORK'),
        }));
        return null;
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null;
      }
    },
    [cancel, finalize],
  );

  return { ...state, run, cancel, reset };
}
