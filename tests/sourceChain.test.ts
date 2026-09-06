/**
 * Unit tests for source selection.
 *
 * These exist because of a real bug: choosing SPOTIFY as the preferred source
 * did nothing at all and said nothing at all. The chain silently dropped the
 * Spotify option whenever the account was free, disconnected, or the track had
 * no Spotify match, and the UI carried on displaying PREVIEW as if the setting
 * had never been touched.
 *
 *   npm test
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildSourceChain } from '@/lib/player/sourceChain';
import type { PlaybackOption } from '@/types';

const spotifyOption: PlaybackOption = {
  kind: 'spotify',
  id: 'spotify:track:0pQlok86sqT8AxMNfZO9TH',
  url: 'https://open.spotify.com/track/0pQlok86sqT8AxMNfZO9TH',
  full: true,
  requiresAuth: true,
  requiresPremium: true,
  label: 'SPOTIFY (PREMIUM)',
};

const youtubeOption: PlaybackOption = {
  kind: 'youtube',
  id: 'dQw4w9WgXcQ',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  full: true,
  requiresAuth: false,
  requiresPremium: false,
  label: 'YOUTUBE',
};

const previewOption: PlaybackOption = {
  kind: 'preview',
  id: 'https://audio.example/preview.m4a',
  url: 'https://audio.example/preview.m4a',
  full: false,
  requiresAuth: false,
  requiresPremium: false,
  label: 'APPLE 30s PREVIEW',
};

const PREMIUM = { configured: true, connected: true, premium: true };

describe('buildSourceChain', () => {
  it('puts Spotify first for a connected Premium listener who asked for it', () => {
    const { chain, spotifySkipped } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'spotify',
      PREMIUM,
    );
    assert.equal(spotifySkipped, null);
    assert.equal(chain[0]?.kind, 'spotify');
  });

  it('always keeps the room option in the chain, so a failure lands in sync', () => {
    const { chain } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'spotify',
      PREMIUM,
    );
    assert.ok(chain.some((o) => o.kind === 'preview' && o.id === previewOption.id));
  });

  /* ── the bug: silent no-ops ──────────────────────────────────────────── */

  it('reports WHY Spotify was skipped for a free account', () => {
    const { chain, spotifySkipped } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'spotify',
      { configured: true, connected: true, premium: false },
    );
    assert.equal(spotifySkipped, 'not-premium');
    assert.ok(!chain.some((o) => o.kind === 'spotify'));
  });

  it('reports WHY Spotify was skipped when nobody is signed in', () => {
    const { spotifySkipped } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'spotify',
      { configured: true, connected: false, premium: false },
    );
    assert.equal(spotifySkipped, 'not-connected');
  });

  it('reports WHY Spotify was skipped when the track has no Spotify match', () => {
    const { spotifySkipped } = buildSourceChain(
      [youtubeOption, previewOption],
      youtubeOption,
      'spotify',
      PREMIUM,
    );
    assert.equal(spotifySkipped, 'no-match');
  });

  it('stays quiet when Spotify was not the preference', () => {
    const { spotifySkipped } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'auto',
      { configured: true, connected: true, premium: false },
    );
    assert.equal(spotifySkipped, null);
  });

  /* ── the other two preferences were ignored just as silently ─────────── */

  it('honours a YOUTUBE preference over the room pick', () => {
    const { chain } = buildSourceChain(
      [youtubeOption, previewOption],
      previewOption,
      'youtube',
      PREMIUM,
    );
    assert.equal(chain[0]?.kind, 'youtube');
    assert.equal(chain[1]?.kind, 'preview');
  });

  it('honours a PREVIEW preference over the room pick', () => {
    const { chain } = buildSourceChain(
      [youtubeOption, previewOption],
      youtubeOption,
      'preview',
      PREMIUM,
    );
    assert.equal(chain[0]?.kind, 'preview');
  });

  /* ── AUTO must not choose 0:30 of a song over all of it ──────────────── */

  it('uses Spotify in AUTO when the room fell back to a preview and this listener has Premium', () => {
    const { chain } = buildSourceChain(
      [spotifyOption, previewOption],
      previewOption,
      'auto',
      PREMIUM,
    );
    assert.equal(chain[0]?.kind, 'spotify');
    // The room's own pick must stay reachable, so a failure lands in sync.
    assert.ok(chain.some((o) => o.id === previewOption.id));
  });

  it('leaves a full YouTube room pick alone in AUTO — it already plays in full for everyone', () => {
    const { chain } = buildSourceChain(
      [spotifyOption, youtubeOption, previewOption],
      youtubeOption,
      'auto',
      PREMIUM,
    );
    assert.equal(chain[0]?.kind, 'youtube');
    assert.ok(!chain.some((o) => o.kind === 'spotify'));
  });

  it('does not reach for Spotify in AUTO without Premium', () => {
    for (const availability of [
      { configured: true, connected: true, premium: false },
      { configured: true, connected: false, premium: false },
      { configured: false, connected: false, premium: false },
    ]) {
      const { chain } = buildSourceChain(
        [spotifyOption, previewOption],
        previewOption,
        'auto',
        availability,
      );
      assert.ok(!chain.some((o) => o.kind === 'spotify'));
      assert.equal(chain[0]?.kind, 'preview');
    }
  });

  /* ── chain hygiene ───────────────────────────────────────────────────── */

  it('never offers Spotify as an automatic fallback', () => {
    const { chain } = buildSourceChain(
      [spotifyOption, youtubeOption, previewOption],
      youtubeOption,
      'auto',
      PREMIUM,
    );
    assert.ok(!chain.some((o) => o.kind === 'spotify'));
  });

  it('does not duplicate the room option', () => {
    const { chain } = buildSourceChain(
      [youtubeOption, previewOption],
      youtubeOption,
      'auto',
      PREMIUM,
    );
    assert.equal(chain.filter((o) => o.id === youtubeOption.id).length, 1);
  });

  it('returns an empty chain when the room is silent', () => {
    const { chain } = buildSourceChain([], null, 'auto', PREMIUM);
    assert.deepEqual(chain, []);
  });
});
