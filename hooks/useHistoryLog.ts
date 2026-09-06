'use client';

/**
 * The listening log.
 *
 * Recording is automatic and there is no delete. This is not a browser
 * convenience with a privacy switch any more — it is a record of what the room
 * listened to, kept on the server in `data/history.json`, which is why it lives
 * behind an API rather than in each visitor's localStorage.
 *
 * Writes are fire-and-forget: a failed log line must never interrupt a search
 * or stop a song going on. The local copy updates optimistically so the RECENT
 * panel reacts immediately, and the next fetch reconciles it with the file.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { HistoryEntry } from '@/types';

export interface HistoryLog {
  history: HistoryEntry[];
  record: (entry: Omit<HistoryEntry, 'at'>) => void;
}

export function useHistoryLog(): HistoryLog {
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  /** Guards against a slow GET landing after an optimistic append. */
  const pending = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/history')
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { history?: HistoryEntry[] } | null) => {
        if (cancelled || pending.current > 0) return;
        if (Array.isArray(data?.history)) setHistory(data.history);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const record = useCallback((entry: Omit<HistoryEntry, 'at'>) => {
    const full: HistoryEntry = { ...entry, at: Date.now() };

    setHistory((previous) => {
      // Collapse repeats of the same query so the panel stays readable.
      const withoutDuplicate = previous.filter(
        (item) => item.query.toLowerCase() !== full.query.toLowerCase(),
      );
      return [full, ...withoutDuplicate].slice(0, 60);
    });

    pending.current += 1;
    void fetch('/api/history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(full),
    })
      .catch(() => undefined)
      .finally(() => {
        pending.current -= 1;
      });
  }, []);

  return { history, record };
}
