/**
 * Which source this browser should use for the room's current track, and — just
 * as importantly — WHY a requested source was not used.
 *
 * This lived inline in useSyncedPlayer and silently discarded the listener's
 * choice: picking SPOTIFY when the account was free, or not connected, or when
 * the track had no Spotify match, produced no Spotify playback and no
 * explanation. The screen simply kept saying PREVIEW. Pulling the decision out
 * here makes it pure, testable, and able to report its own reasoning.
 *
 * Two invariants hold for every chain this returns:
 *
 *   1. The room's own option is always present, so a failure of a personal
 *      source lands the listener back on exactly what everyone else hears.
 *   2. Spotify is never an automatic fallback. Its SDK is Premium-only, so
 *      dropping into it uninvited would replace audio with silence.
 */

import type { PlaybackOption, SourcePreference } from '@/types';

/** Why a listener who asked for Spotify is not getting it. */
export type SpotifySkipReason =
  | 'not-configured'
  | 'not-connected'
  | 'not-premium'
  | 'no-match';

export interface SpotifyAvailability {
  configured: boolean;
  connected: boolean;
  premium: boolean;
}

export interface SourceChain {
  /** Sources to try, best first. Never empty when a room option exists. */
  chain: PlaybackOption[];
  /** Set only when SPOTIFY was chosen and could not be honoured. */
  spotifySkipped: SpotifySkipReason | null;
}

const SPOTIFY_SKIP_MESSAGE: Record<SpotifySkipReason, string> = {
  'not-configured': 'Spotify is not configured on this deployment.',
  'not-connected': 'Connect your Spotify account to play through Spotify.',
  'not-premium':
    'Spotify only streams in the browser for Premium accounts, so this is playing from another source.',
  'no-match': 'Spotify has no match for this track, so this is playing from another source.',
};

export function spotifySkipMessage(reason: SpotifySkipReason): string {
  return SPOTIFY_SKIP_MESSAGE[reason];
}

function sameOption(a: PlaybackOption, b: PlaybackOption): boolean {
  return a.kind === b.kind && a.id === b.id;
}

export function buildSourceChain(
  playback: readonly PlaybackOption[],
  roomOption: PlaybackOption | null,
  preference: SourcePreference,
  spotify: SpotifyAvailability,
): SourceChain {
  const chain: PlaybackOption[] = [];
  const push = (option: PlaybackOption | null | undefined): void => {
    if (!option) return;
    if (chain.some((existing) => sameOption(existing, option))) return;
    chain.push(option);
  };

  let spotifySkipped: SpotifySkipReason | null = null;

  if (preference === 'spotify') {
    const personal = playback.find((option) => option.kind === 'spotify') ?? null;
    if (!spotify.configured) spotifySkipped = 'not-configured';
    else if (!spotify.connected) spotifySkipped = 'not-connected';
    else if (!spotify.premium) spotifySkipped = 'not-premium';
    else if (!personal) spotifySkipped = 'no-match';
    else push(personal);
  } else if (preference === 'youtube' || preference === 'preview') {
    // These were being ignored too. Honour them by promoting a matching source
    // ahead of the room's pick; the room's pick stays in the chain below.
    push(playback.find((option) => option.kind === preference));
  } else if (preference === 'auto' && roomOption && !roomOption.full) {
    /*
     * AUTO used to refuse Spotify outright, to keep free listeners out of
     * silence. But when the room has fallen back to a 30-second preview and
     * THIS listener has Premium, refusing Spotify means choosing 0:30 of a song
     * over all of it. Premium is verified before we get here, so the silence
     * that rule was guarding against cannot happen.
     *
     * This only ever displaces a preview. A full YouTube room pick is left
     * alone, because it already plays the whole song for everyone.
     */
    if (spotify.configured && spotify.connected && spotify.premium) {
      push(playback.find((option) => option.kind === 'spotify' && option.full));
    }
  }

  push(roomOption);

  for (const candidate of playback) {
    // Never fall into Spotify by accident — without Premium it is silence.
    if (candidate.kind === 'spotify') continue;
    push(candidate);
  }

  return { chain, spotifySkipped };
}
