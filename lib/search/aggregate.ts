/**
 * Candidate aggregation and de-duplication.
 *
 * Providers return overlapping views of the same songs. Naive de-duplication on
 * exact strings fails constantly ("Blinding Lights" vs "Blinding Lights - Radio
 * Edit" vs "Blinding lights"), so we key on the canonical (artist, base title)
 * pair produced by the Track factory and then do a second fuzzy pass to catch
 * near-misses that survived normalisation.
 *
 * Merging is what makes cross-provider agreement measurable, and it is also how
 * one row ends up offering a YouTube option *and* a Spotify option *and* a
 * preview.
 */

import { similarity } from '@/lib/text/similarity';
import { mergeTracks } from '@/services/track';
import type { Track } from '@/types';

/** Above this, two differently-keyed tracks are considered the same recording. */
const FUZZY_MERGE_THRESHOLD = 0.94;

export function aggregate(groups: ReadonlyArray<readonly Track[]>): Track[] {
  const byKey = new Map<string, Track>();

  for (const group of groups) {
    for (const track of group) {
      const existing = byKey.get(track.id);
      byKey.set(track.id, existing ? mergeTracks(existing, track) : track);
    }
  }

  /* Second pass: merge keys that differ only cosmetically. Comparison is
     restricted to tracks sharing a first-token bucket, which keeps this at
     roughly O(n) for realistic result sets instead of O(n^2) over everything. */
  const buckets = new Map<string, Track[]>();
  for (const track of byKey.values()) {
    const bucketKey = track.id.split('::')[1]?.slice(0, 4) ?? '';
    const bucket = buckets.get(bucketKey);
    if (bucket) bucket.push(track);
    else buckets.set(bucketKey, [track]);
  }

  const merged: Track[] = [];
  for (const bucket of buckets.values()) {
    const kept: Track[] = [];
    for (const track of bucket) {
      let absorbed = false;
      for (let i = 0; i < kept.length; i += 1) {
        const other = kept[i];
        if (!other) continue;
        if (!sameRecording(track, other)) continue;
        kept[i] = mergeTracks(other, track);
        absorbed = true;
        break;
      }
      if (!absorbed) kept.push(track);
    }
    merged.push(...kept);
  }

  return merged;
}

/**
 * Same song, or a different one? Version tags are decisive: a live version must
 * never be folded into the studio version, because the user may have asked for
 * exactly one of them.
 */
function sameRecording(a: Track, b: Track): boolean {
  const aTags = [...a.versionTags].sort().join(',');
  const bTags = [...b.versionTags].sort().join(',');
  if (aTags !== bTags) return false;

  const artistSim = similarity(a.artist, b.artist);
  if (artistSim < 0.86) return false;

  const titleSim = similarity(a.baseTitle, b.baseTitle);
  if (titleSim < FUZZY_MERGE_THRESHOLD) return false;

  // Durations that disagree by more than 12s are different recordings.
  if (a.durationMs && b.durationMs) {
    if (Math.abs(a.durationMs - b.durationMs) > 12_000) return false;
  }
  return true;
}

/**
 * Drop obvious junk before ranking. Cheap guards only — anything requiring
 * judgement belongs in the scorer, where it can be weighed rather than vetoed.
 */
export function prefilter(tracks: readonly Track[]): Track[] {
  return tracks.filter((track) => {
    if (track.baseTitle.trim().length === 0) return false;
    if (track.artist.trim().length === 0) return false;
    // Sub-25s entries are almost always interludes, skits or stingers.
    if (track.durationMs !== undefined && track.durationMs < 25_000) return false;
    return true;
  });
}
