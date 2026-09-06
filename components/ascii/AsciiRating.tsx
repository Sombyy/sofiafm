'use client';

/**
 * Rating a song.
 *
 * TWO SPEEDS, deliberately. Most people will not fill in five sliders for every
 * track, so the resting state is a single row of ten hearts — one tap, done.
 * The detailed sliders are a temporary panel behind "DETAIL": they open, get
 * used, and close again, so the player is never permanently wearing a form.
 *
 * When the sliders are used the overall is DERIVED from them and never asked
 * for separately. Being made to score five aspects and then the whole thing is
 * the kind of form nobody finishes.
 */

import { useEffect, useState } from 'react';
import {
  formatAgo,
  formatWait,
  scoreHearts,
  RATING_CRITERIA,
  RATING_MAX,
  type CriteriaScores,
  type RatingSummary,
} from '@/lib/ratings';

export interface AsciiRatingProps {
  summary: RatingSummary | null;
  /** What you gave it, if you already have. */
  yours: { overall: number; at: number } | null;
  /** When you may rate again; null when you may now. */
  allowedAt: number | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  /** Controlled by the stage, which owns the opening animation. */
  detailOpen: boolean;
  onToggleDetail: (next: boolean) => void;
  onSubmit: (input: { overall?: number; criteria?: CriteriaScores }) => Promise<boolean>;
}

export function AsciiRating({
  summary,
  yours,
  allowedAt,
  loading,
  saving,
  error,
  detailOpen,
  onToggleDetail,
  onSubmit,
}: AsciiRatingProps): React.JSX.Element {
  const [hovered, setHovered] = useState<number | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  useEffect(() => {
    if (!justSaved) return undefined;
    const timer = setTimeout(() => setJustSaved(false), 2400);
    return () => clearTimeout(timer);
  }, [justSaved]);

  // Escape closes the panel, as it does everywhere else in this interface.
  useEffect(() => {
    if (!detailOpen) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onToggleDetail(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailOpen, onToggleDetail]);

  const [expiredAt, setExpiredAt] = useState<number | null>(null);
  useEffect(() => {
    if (allowedAt === null) return undefined;
    // Fires immediately when the deadline has already passed.
    const timer = window.setTimeout(
      () => setExpiredAt(allowedAt),
      Math.max(0, allowedAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [allowedAt]);

  const quickRate = async (value: number): Promise<void> => {
    const ok = await onSubmit({ overall: value });
    if (ok) setJustSaved(true);
  };

  const shown = hovered ?? null;
  /*
   * At rest the pips show what the song already scores, so the row means
   * something before it is touched — and on a phone that is the only state it
   * ever has, since there is no hover to preview with.
   */
  const baseline = summary ? Math.round(summary.overall) : 0;
  /*
   * One rating per person per day. The controls go inert rather than
   * disappearing: a row that vanishes looks broken, whereas a dim one that says
   * when it comes back explains itself.
   *
   * The deadline is watched with a timer instead of being compared against
   * `Date.now()` while rendering. Reading the clock during render makes the
   * output depend on when React happened to render, which is both impure and,
   * in practice, wrong: nothing re-renders this row at the moment a cooldown
   * expires, so it used to stay locked until some unrelated update knocked it
   * awake. Now it unlocks itself on the second it is allowed to.
   */
  const locked = allowedAt !== null && expiredAt !== allowedAt;

  return (
    <div className="rating">
      {/* ── what the room already thinks ─────────────────────────────── */}
      <div className="rating__summary">
        {loading ? (
          <span className="t-dimmer text-xs">READING SCORES…</span>
        ) : summary ? (
          <>
            <span className="rating__score t-primary">{summary.overall.toFixed(1)}</span>
            <span className="t-dimmer text-xs">/{RATING_MAX}</span>
            <span className="rating__hearts t-primary" aria-hidden="true">
              {scoreHearts(summary.overall)}
            </span>
            <span className="rating__meta t-dimmer">
              {summary.count} {summary.count === 1 ? 'rating' : 'ratings'} ·{' '}
              {formatAgo(summary.lastRatedAt)}
            </span>
          </>
        ) : (
          <span className="t-dimmer text-xs">NOT RATED YET</span>
        )}
      </div>

      {/* ── one tap ──────────────────────────────────────────────────── */}
      <div
        className="rating__quick"
        onMouseLeave={() => setHovered(null)}
        role="group"
        aria-label="Rate this song out of ten"
      >
        {Array.from({ length: RATING_MAX }, (_, index) => {
          const value = index + 1;
          const lit = value <= (shown ?? baseline);
          const previewing = shown !== null;
          return (
            <button
              key={value}
              type="button"
              className={`rating__pip${lit ? ' rating__pip--lit' : ''}${
                previewing ? ' rating__pip--preview' : ''
              }`}
              disabled={saving || locked}
              onMouseEnter={() => setHovered(value)}
              onFocus={() => setHovered(value)}
              onBlur={() => setHovered(null)}
              onClick={() => void quickRate(value)}
              aria-label={`${value} out of ${RATING_MAX}`}
            >
              <span aria-hidden="true">{lit ? '♥' : '♡'}</span>
            </button>
          );
        })}

        <span className="rating__quickvalue t-dim" aria-hidden="true">
          {shown !== null && !locked
            ? `${shown}/${RATING_MAX}`
            : justSaved
              ? 'THANK YOU ♥'
              : ''}
        </span>

        <button
          type="button"
          className="tbtn tbtn--primary rating__detail"
          onClick={() => onToggleDetail(!detailOpen)}
          aria-expanded={detailOpen}
          disabled={locked}
        >
          {detailOpen ? '× CLOSE' : '▤ DETAIL'}
        </button>
      </div>

      {yours ? (
        <p className="m-0 rating__yours" role="status">
          <span aria-hidden="true">♥ </span>
          You gave it <span className="t-primary">{yours.overall.toFixed(1)}</span>{' '}
          {formatAgo(yours.at)}
          {locked && allowedAt !== null ? (
            <span className="t-dimmer"> · again {formatWait(allowedAt)}</span>
          ) : null}
        </p>
      ) : locked && allowedAt !== null ? (
        <p className="m-0 rating__yours t-dimmer" role="status">
          Already rated today · again {formatWait(allowedAt)}
        </p>
      ) : null}

      {error ? (
        <p className="m-0 text-[11px] t-error" role="status">
          {error}
        </p>
      ) : null}

      {/* ── what it scored on each part, once anyone has said ─────────── */}
      {summary && Object.keys(summary.criteria).length > 0 && !detailOpen ? (
        <div className="rating__breakdown">
          {RATING_CRITERIA.filter((c) => summary.criteria[c.id] !== undefined).map((c) => (
            <span key={c.id} className="rating__part">
              <span className="rating__partlabel">{c.label}</span>
              <span className="rating__partvalue tabular-nums">
                {(summary.criteria[c.id] ?? 0).toFixed(1)}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
