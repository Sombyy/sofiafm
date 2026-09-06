/**
 * How long the room holds a track.
 *
 * This exists because of a bug that made the whole app feel broken: when
 * YouTube could not be resolved, the room fell back to a 30-second preview and
 * timed ITSELF to 30 seconds. The server's advance timer then skipped the track
 * for everyone — including listeners whose own Spotify player was playing the
 * real, full-length song. Full playback was being cut off at 0:30 by a preview
 * that only some people were hearing.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { durationFor } from '@/lib/room/state';
import type { PlaybackOption, Track } from '@/types';

const spotifyFull: PlaybackOption = {
  kind: 'spotify',
  id: 'spotify:track:0pQlok86sqT8AxMNfZO9TH',
  url: 'https://open.spotify.com/track/0pQlok86sqT8AxMNfZO9TH',
  full: true,
  requiresAuth: true,
  requiresPremium: true,
  label: 'SPOTIFY (PREMIUM)',
  durationMs: 170_026,
};

const youtubeFull: PlaybackOption = {
  kind: 'youtube',
  id: 'dQw4w9WgXcQ',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  full: true,
  requiresAuth: false,
  requiresPremium: false,
  label: 'YOUTUBE',
  durationMs: 169_000,
};

const preview: PlaybackOption = {
  kind: 'preview',
  id: 'https://audio.example/preview.m4a',
  url: 'https://audio.example/preview.m4a',
  full: false,
  requiresAuth: false,
  requiresPremium: false,
  label: 'APPLE 30s PREVIEW',
  durationMs: 30_000,
};

function trackWith(playback: PlaybackOption[], durationMs?: number): Track {
  return {
    id: 'ethan luce::free life',
    title: 'Free Life',
    baseTitle: 'Free Life',
    versionTags: [],
    artist: 'Ethan Luce',
    artists: [{ name: 'Ethan Luce' }],
    durationMs,
    sources: [],
    playback,
  };
}

describe('durationFor', () => {
  it('runs the whole song when the room picked a preview but a full source exists', () => {
    const track = trackWith([spotifyFull, preview], 170_027);
    assert.equal(durationFor(track, preview), 170.027);
  });

  it('still holds only 30s when the preview really is all there is', () => {
    const track = trackWith([preview], 170_027);
    assert.equal(durationFor(track, preview), 30);
  });

  it('uses the full option’s own duration when the room picked one', () => {
    const track = trackWith([youtubeFull, preview], 170_027);
    assert.equal(durationFor(track, youtubeFull), 169);
  });

  it('falls back to 30s for a preview when the track length is unknown', () => {
    const track = trackWith([spotifyFull, preview], undefined);
    assert.equal(durationFor(track, preview), 30);
  });

  it('never returns a duration that would cut a full source short', () => {
    const track = trackWith([spotifyFull, preview], 170_027);
    const held = durationFor(track, preview);
    assert.ok(
      held >= spotifyFull.durationMs! / 1000,
      `room held ${held}s, cutting a ${spotifyFull.durationMs! / 1000}s track short`,
    );
  });
});
