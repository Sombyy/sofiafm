'use client';

/**
 * The frame primitive — the single visual idea the whole UI is built from.
 *
 * The top and bottom edges are REAL box-drawing characters: a long pre-built
 * run of "─" inside an `overflow:hidden` flex child, so it tiles to any width
 * without wrapping and without JavaScript measuring anything. The corners are
 * literal "┌ ┐ └ ┘" glyphs. Only the left/right edges are 1px CSS borders,
 * because a stack of "│" cannot stretch vertically — at 1px they are visually
 * identical to the glyph anyway.
 *
 * Accessibility: every box character is aria-hidden and the frame exposes its
 * label through a real accessible name, so a screen reader hears
 * "NOW PLAYING, region" rather than a wall of line-drawing noise.
 */

import type { ReactNode } from 'react';
import { H_RULE } from '@/lib/ascii';

export type FrameVariant = 'default' | 'accent' | 'error';

export interface FrameProps {
  label?: string;
  /** Small right-aligned annotation rendered inside the top rule. */
  meta?: ReactNode;
  variant?: FrameVariant;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Rendered as <section> by default; use "div" inside another landmark. */
  as?: 'section' | 'div' | 'aside';
  id?: string;
}

const VARIANT_CLASS: Record<FrameVariant, string> = {
  default: '',
  accent: 'frame--accent',
  error: 'frame--error',
};

export function Frame({
  label,
  meta,
  variant = 'default',
  children,
  className = '',
  bodyClassName = '',
  as: Tag = 'section',
  id,
}: FrameProps): React.JSX.Element {
  return (
    <Tag
      id={id}
      className={`frame ${VARIANT_CLASS[variant]} ${className}`}
      aria-label={label}
    >
      <div className="frame-rule" aria-hidden="true">
        <span>┌──</span>
        {label ? (
          <>
            <span>[</span>
            <span className="frame-label glow-soft">{label}</span>
            <span>]</span>
          </>
        ) : null}
        <span className="frame-rule__fill">{H_RULE}</span>
        {meta ? (
          <>
            <span className="frame-label" style={{ color: 'var(--dim)' }}>
              {meta}
            </span>
            <span>──</span>
          </>
        ) : null}
        <span>┐</span>
      </div>

      <div className={`frame-body ${bodyClassName}`}>{children}</div>

      <div className="frame-rule" aria-hidden="true">
        <span>└</span>
        <span className="frame-rule__fill">{H_RULE}</span>
        <span>┘</span>
      </div>
    </Tag>
  );
}

/** A horizontal separator inside a frame body. */
export function Rule({
  label,
  className = '',
}: {
  label?: string;
  className?: string;
}): React.JSX.Element {
  return (
    <div className={`frame-rule ${className}`} aria-hidden="true">
      <span>├─</span>
      {label ? (
        <>
          <span>[</span>
          <span className="frame-label">{label}</span>
          <span>]</span>
        </>
      ) : null}
      <span className="frame-rule__fill">{H_RULE}</span>
      <span>┤</span>
    </div>
  );
}

/** `[KEY] action` hint pair. */
export function KeyHint({
  keyLabel,
  action,
  onClick,
}: {
  keyLabel: string;
  action: string;
  onClick?: () => void;
}): React.JSX.Element {
  const content = (
    <>
      <span className="kbd">{keyLabel}</span>
      <span className="t-dim">{action}</span>
    </>
  );

  if (onClick) {
    return (
      <button type="button" className="tbtn" onClick={onClick}>
        {content}
      </button>
    );
  }
  return <span className="inline-flex items-center gap-1.5">{content}</span>;
}

/** `LABEL ... value` row, the workhorse of the info panels. */
export function Field({
  label,
  children,
  className = '',
}: {
  label: string;
  children: ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <div className={`flex gap-2 items-baseline ${className}`}>
      <span className="label shrink-0">{label}</span>
      <span className="t-rule grow overflow-hidden whitespace-nowrap" aria-hidden="true">
        {H_RULE}
      </span>
      <span className="shrink-0">{children}</span>
    </div>
  );
}
