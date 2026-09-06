'use client';

/**
 * The left column: the portrait, and the rating that belongs to it.
 *
 * This owns the transition between the two. Pressing DETAIL plays the four
 * opening frames in order and only then reveals the dials, placed into the
 * console the last frame draws; closing plays the same frames backwards and
 * hands the picture back to its idle breathing loop.
 *
 * The animation is here rather than inside AsciiRating because it is the thing
 * the two share — the rating cannot draw the portrait, and the portrait must
 * not know what a rating is.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { DETAIL_FRAMES, DETAIL_PANEL_BOX } from '@/lib/ascii/detailFrames';
import type { CriteriaScores, RatingSummary } from '@/lib/ratings';
import { AsciiPortrait } from './AsciiPortrait';
import { AsciiRating } from './AsciiRating';
import { AsciiRatingDials } from './AsciiRatingDials';

/** How long each frame of the open/close sequence holds. */
const FRAME_MS = 90;

/** Above this the column splits and the art is a real, interactive panel. */
const SPLIT_QUERY = '(min-width: 1100px)';

type Phase = 'idle' | 'opening' | 'open' | 'closing';

export interface AsciiSideStageProps {
  playing: boolean;
  /** Null when the room is quiet — then there is nothing to rate. */
  ratable: boolean;
  summary: RatingSummary | null;
  yours: { overall: number; at: number } | null;
  allowedAt: number | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  onSubmit: (input: { overall?: number; criteria?: CriteriaScores }) => Promise<boolean>;
}

export function AsciiSideStage({
  playing,
  ratable,
  summary,
  yours,
  allowedAt,
  loading,
  saving,
  error,
  onSubmit,
}: AsciiSideStageProps): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle');
  const [frameIndex, setFrameIndex] = useState(0);
  const [scores, setScores] = useState<CriteriaScores>({});
  const [reduced, setReduced] = useState(false);
  /*
   * Below the split the art is a backdrop: fixed, dimmed to 16% and
   * `pointer-events: none`. Dials dropped onto it inherit all three — they were
   * invisible, and a tap aimed at one landed on a rating pip behind it. So on a
   * phone the panel goes in the box instead of on the picture.
   */
  const [split, setSplit] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const wide = window.matchMedia(SPLIT_QUERY);
    const apply = (): void => {
      setReduced(motion.matches);
      setSplit(wide.matches);
    };
    apply();
    motion.addEventListener('change', apply);
    wide.addEventListener('change', apply);
    return () => {
      motion.removeEventListener('change', apply);
      wide.removeEventListener('change', apply);
    };
  }, []);

  const clearTimer = (): void => {
    if (timer.current !== null) {
      window.clearInterval(timer.current);
      timer.current = null;
    }
  };

  useEffect(() => clearTimer, []);

  /* ── the sequence ───────────────────────────────────────────────────── */

  /*
   * Reduced motion gets the destination, not the journey — resolved during
   * render, so a phase that is only ever a staging post never reaches the
   * screen at all. In an effect it would commit one frame of the animation
   * before jumping, which is precisely the flash the setting exists to avoid.
   */
  if (reduced && (phase === 'opening' || phase === 'closing')) {
    const opening = phase === 'opening';
    setFrameIndex(opening ? DETAIL_FRAMES.length - 1 : 0);
    setPhase(opening ? 'open' : 'idle');
  }

  useEffect(() => {
    if (phase !== 'opening' && phase !== 'closing') return undefined;

    const forward = phase === 'opening';
    timer.current = window.setInterval(() => {
      setFrameIndex((current) => {
        const next = forward ? current + 1 : current - 1;
        if (next >= DETAIL_FRAMES.length - 1) {
          clearTimer();
          setPhase('open');
          return DETAIL_FRAMES.length - 1;
        }
        if (next <= 0) {
          clearTimer();
          setPhase('idle');
          return 0;
        }
        return next;
      });
    }, FRAME_MS);

    return clearTimer;
  }, [phase]);

  /*
   * A song change while the panel is up would leave it rating the wrong track.
   * The interval does not need clearing here: dropping to `idle` re-runs the
   * effect above, whose cleanup does exactly that.
   */
  if (!ratable && phase !== 'idle') {
    setPhase('idle');
    setFrameIndex(0);
  }

  const toggle = useCallback(
    (next: boolean) => {
      clearTimer();
      if (next) {
        setScores({});
        setFrameIndex(0);
        setPhase('opening');
      } else {
        setPhase('closing');
      }
    },
    [],
  );

  const save = useCallback(async (): Promise<void> => {
    const ok = await onSubmit({ criteria: scores });
    if (ok) toggle(false);
  }, [onSubmit, scores, toggle]);

  /*
   * During the sequence the portrait shows OUR frame; at rest it goes back to
   * its own loop. `null` is the handover signal, so the two never both drive it.
   */
  const overrideFrame =
    phase === 'idle' ? null : (DETAIL_FRAMES[frameIndex] ?? null);

  const dials = (
    <AsciiRatingDials
      scores={scores}
      onChange={setScores}
      onSave={() => void save()}
      saving={saving}
    />
  );

  return (
    <div className="side">
      <div className="side__art">
        <AsciiPortrait playing={playing} overrideFrame={overrideFrame} />

        {/* Dropped into the console the last frame draws. */}
        {phase === 'open' && split ? (
          <div
            className="side__console"
            style={{
              insetInlineStart: `${DETAIL_PANEL_BOX.left * 100}%`,
              insetBlockStart: `${DETAIL_PANEL_BOX.top * 100}%`,
              inlineSize: `${DETAIL_PANEL_BOX.width * 100}%`,
              blockSize: `${DETAIL_PANEL_BOX.height * 100}%`,
            }}
          >
            {dials}
          </div>
        ) : null}
      </div>

      {ratable ? (
        <section className="rating-box" aria-label="Rate this song">
          <div className="rating-box__title">
            <span className="label">RATE THIS SONG</span>
            <span className="t-dimmer text-[10px]">ONCE A DAY ♥</span>
          </div>
          <AsciiRating
            summary={summary}
            yours={yours}
            allowedAt={allowedAt}
            loading={loading}
            saving={saving}
            error={error}
            detailOpen={phase !== 'idle'}
            onToggleDetail={toggle}
            onSubmit={onSubmit}
          />

          {phase === 'open' && !split ? (
            <div className="rating-box__dials">{dials}</div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
