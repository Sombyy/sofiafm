'use client';

/**
 * The DID YOU MEAN? selector.
 *
 * Shown whenever confidence or the margin over the runner-up is too low to
 * choose for the user. Implemented as a real ARIA listbox with roving focus, so
 * arrow keys, Enter, number keys, mouse and touch all reach the same behaviour.
 */

import { useEffect, useRef } from 'react';
import { bar, clockMs, pct, selectorFor } from '@/lib/ascii';
import type { PlaybackKind, SearchCandidate } from '@/types';

const SOURCE_BADGE: Record<PlaybackKind, string> = {
  youtube: 'YT',
  spotify: 'SP',
  preview: 'CLIP',
};

function ScoreMeter({ score }: { score: number }): React.JSX.Element {
  return (
    <span className="tabular-nums shrink-0" aria-hidden="true">
      <span className="t-rule">{bar(score, 8, { filled: '█', empty: '░' })}</span>
      <span className={score >= 0.8 ? 't-primary' : score >= 0.55 ? 't-warn' : 't-dim'}>
        {' '}
        {pct(score)}
      </span>
    </span>
  );
}

export interface AsciiResultListProps {
  candidates: readonly SearchCandidate[];
  activeIndex: number;
  onActiveChange: (index: number) => void;
  onSelect: (index: number) => void;
  onEnqueue?: (index: number) => void;
  /** Hides the per-row score meters when we are confident. */
  showScores?: boolean;
}

export function AsciiResultList({
  candidates,
  activeIndex,
  onActiveChange,
  onSelect,
  onEnqueue,
  showScores = true,
}: AsciiResultListProps): React.JSX.Element {
  const listRef = useRef<HTMLUListElement>(null);

  // Keep the highlighted row in view when the arrow keys move it.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  if (candidates.length === 0) {
    return (
      <p className="t-dim m-0">
        No candidates to choose from. Try a different or shorter query.
      </p>
    );
  }

  return (
    <ul
      ref={listRef}
      className="m-0 list-none p-0 scroll-y"
      style={{ maxHeight: '26rem' }}
      role="listbox"
      aria-label="Possible matches"
      aria-activedescendant={`candidate-${activeIndex}`}
      tabIndex={-1}
    >
      {candidates.map((candidate, index) => {
        const track = candidate.track;
        const kinds = Array.from(new Set(track.playback.map((option) => option.kind)));
        const isActive = index === activeIndex;

        return (
          <li key={`${track.id}-${index}`} className="m-0">
            <div
              id={`candidate-${index}`}
              role="option"
              aria-selected={isActive}
              data-active={isActive}
              className="row-select cursor-pointer"
              onMouseEnter={() => onActiveChange(index)}
              onClick={() => onSelect(index)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(index);
                }
              }}
              tabIndex={isActive ? 0 : -1}
            >
              <div className="flex items-baseline gap-2">
                <span
                  className={`shrink-0 tabular-nums ${isActive ? 't-primary' : 't-dim'}`}
                  aria-hidden="true"
                >
                  {selectorFor(index)}
                </span>
                <span className="shrink-0 t-primary" aria-hidden="true">
                  {isActive ? '▸' : ' '}
                </span>

                <span className="grow min-w-0 clip">
                  <span className="t-accent">{track.artist.toUpperCase()}</span>
                  <span className="t-rule"> — </span>
                  <span style={{ color: 'var(--fg)' }}>{track.title.toUpperCase()}</span>
                </span>

                <span className="t-dim shrink-0 tabular-nums hidden sm:inline">
                  {clockMs(track.durationMs)}
                </span>
                {showScores ? <ScoreMeter score={candidate.score} /> : null}
              </div>

              <div className="mt-0.5 flex items-baseline gap-2 pl-8 text-xs">
                <span className="t-dim clip grow min-w-0">
                  {candidate.reasons.join(' · ')}
                  {track.album ? ` · ${track.album.name}` : ''}
                  {track.releaseYear ? ` · ${track.releaseYear}` : ''}
                </span>

                <span className="shrink-0 flex items-center gap-1">
                  {kinds.length === 0 ? (
                    <span className="t-dimmer">LINK ONLY</span>
                  ) : (
                    kinds.map((kind) => (
                      <span key={kind} className="kbd" style={{ fontSize: '0.72em' }}>
                        {SOURCE_BADGE[kind]}
                      </span>
                    ))
                  )}
                  {onEnqueue ? (
                    <button
                      type="button"
                      className="tbtn text-xs"
                      onClick={(event) => {
                        event.stopPropagation();
                        onEnqueue(index);
                      }}
                      aria-label={`Add ${track.artist} — ${track.title} to the queue`}
                    >
                      +Q
                    </button>
                  ) : null}
                </span>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
