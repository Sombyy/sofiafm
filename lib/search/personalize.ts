/**
 * Optional, client-only, opt-in re-ranking from local history.
 *
 * This runs in the browser against localStorage. The server never receives the
 * history and never learns what anyone has played — which is the whole reason
 * it lives here rather than in the pipeline.
 *
 * The nudge is deliberately small (max +0.05). Its job is to break ties in
 * favour of a version you have chosen before, not to override the evidence.
 */

import { similarity } from '@/lib/text/similarity';
import type { HistoryEntry, SearchCandidate, SearchConfidence } from '@/types';
import { computeConfidence } from './score';

const MAX_BOOST = 0.05;

export function personalize(
  candidates: readonly SearchCandidate[],
  history: readonly HistoryEntry[],
  enabled: boolean,
  /** The server's verdict, so a deliberate cap is never undone locally. */
  original?: SearchConfidence,
): { candidates: SearchCandidate[]; confidence: SearchConfidence; applied: boolean } {
  const settle = (list: readonly SearchCandidate[]): SearchConfidence => {
    const next = computeConfidence(list);
    return original && !original.autoSelect ? { ...next, autoSelect: false } : next;
  };
  const base = [...candidates];

  if (!enabled || history.length === 0 || base.length < 2) {
    return { candidates: base, confidence: settle(base), applied: false };
  }

  const picked = new Map<string, number>();
  history.forEach((entry, index) => {
    if (!entry.pickedTrackId) return;
    // Recent picks count for more; the 12th-most-recent barely registers.
    const recency = Math.max(0, 1 - index / 12);
    picked.set(entry.pickedTrackId, Math.max(picked.get(entry.pickedTrackId) ?? 0, recency));
  });

  if (picked.size === 0) {
    return { candidates: base, confidence: settle(base), applied: false };
  }

  let applied = false;
  const adjusted = base.map((candidate) => {
    let strength = picked.get(candidate.track.id) ?? 0;

    // A near-miss on the id (different provider spelling) still counts a little.
    if (strength === 0) {
      for (const [id, recency] of picked) {
        if (similarity(id, candidate.track.id) > 0.95) {
          strength = recency * 0.6;
          break;
        }
      }
    }
    if (strength === 0) return candidate;

    applied = true;
    const boost = MAX_BOOST * strength;
    return {
      ...candidate,
      score: Math.min(1, candidate.score + boost),
      reasons: [...candidate.reasons.slice(0, 3), 'played before'],
    };
  });

  adjusted.sort((a, b) => b.score - a.score);
  return { candidates: adjusted, confidence: settle(adjusted), applied };
}
