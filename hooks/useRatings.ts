'use client';

/**
 * Ratings for whatever is playing.
 *
 * The summary is fetched per track and cached in memory for the session, so
 * flipping between songs does not re-ask the server for something it already
 * answered. A submission replaces the cached entry with the server's own
 * recomputed summary rather than guessing the new average locally — the room's
 * average includes other people's ratings, which this browser cannot see.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from './useLatest';
import type { CriteriaScores, RatingSummary } from '@/lib/ratings';

export interface YourRating {
  overall: number;
  at: number;
}

interface RatingReply {
  summary?: RatingSummary | null;
  yours?: YourRating | null;
  allowedAt?: number | null;
  error?: { message?: string };
}

export interface RatingsApi {
  /** Summary for the current track, or null if nobody has rated it. */
  summary: RatingSummary | null;
  /** What YOU gave it, if you have. */
  yours: YourRating | null;
  /** When you may rate it again; null when you may right now. */
  allowedAt: number | null;
  /** True while the first fetch for this track is in flight. */
  loading: boolean;
  /** True while a submission is in flight. */
  saving: boolean;
  error: string | null;
  submit: (input: { overall?: number; criteria?: CriteriaScores }) => Promise<boolean>;
}

interface CacheEntry {
  summary: RatingSummary | null;
  yours: YourRating | null;
  allowedAt: number | null;
}

export function useRatings(
  trackId: string | null,
  meta: { title: string; artist: string; by: string },
): RatingsApi {
  const [summary, setSummary] = useState<RatingSummary | null>(null);
  const [yours, setYours] = useState<YourRating | null>(null);
  const [allowedAt, setAllowedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cache = useRef(new Map<string, CacheEntry>());
  const metaRef = useLatest(meta);

  useEffect(() => {
    const apply = (entry: CacheEntry): void => {
      setSummary(entry.summary);
      setYours(entry.yours);
      // A cached cooldown can expire while the tab is open, so it is re-checked
      // against the clock rather than trusted as a flag.
      setAllowedAt(entry.allowedAt && entry.allowedAt > Date.now() ? entry.allowedAt : null);
    };

    if (!trackId) {
      apply({ summary: null, yours: null, allowedAt: null });
      return undefined;
    }

    const cached = cache.current.get(trackId);
    if (cached) {
      apply(cached);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    void fetch(`/api/ratings?id=${encodeURIComponent(trackId)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: RatingReply | null) => {
        if (cancelled) return;
        const entry: CacheEntry = {
          summary: data?.summary ?? null,
          yours: data?.yours ?? null,
          allowedAt: data?.allowedAt ?? null,
        };
        cache.current.set(trackId, entry);
        apply(entry);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [trackId]);

  const submit = useCallback(
    async ({
      overall,
      criteria,
    }: {
      overall?: number;
      criteria?: CriteriaScores;
    }): Promise<boolean> => {
      if (!trackId) return false;
      setSaving(true);
      setError(null);
      try {
        const response = await fetch('/api/ratings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            trackId,
            title: metaRef.current.title,
            artist: metaRef.current.artist,
            by: metaRef.current.by,
            overall,
            criteria,
          }),
        });

        const data = (await response.json().catch(() => null)) as RatingReply | null;

        if (!response.ok) {
          setError(data?.error?.message ?? 'That rating could not be saved.');
          /*
           * A refusal still carries the truth. When the server says "already
           * rated today" it also sends back when the cooldown lifts, so the
           * controls can disable themselves instead of inviting another
           * attempt that will be refused just the same.
           */
          if (typeof data?.allowedAt === 'number') {
            setAllowedAt(data.allowedAt);
            const existing = cache.current.get(trackId);
            cache.current.set(trackId, {
              summary: data.summary ?? existing?.summary ?? null,
              yours: existing?.yours ?? null,
              allowedAt: data.allowedAt,
            });
          }
          if (data?.summary) setSummary(data.summary);
          return false;
        }

        const entry: CacheEntry = {
          summary: data?.summary ?? null,
          yours: data?.yours ?? null,
          allowedAt: data?.allowedAt ?? null,
        };
        cache.current.set(trackId, entry);
        setSummary(entry.summary);
        setYours(entry.yours);
        setAllowedAt(entry.allowedAt);
        return true;
      } catch {
        setError('Could not reach the server to save that rating.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [metaRef, trackId],
  );

  return { summary, yours, allowedAt, loading, saving, error, submit };
}
