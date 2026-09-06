'use client';

/**
 * The ASCII error panel.
 *
 * Everything shown here comes from the curated catalogue in lib/errors.ts, so
 * no upstream message, stack trace, URL or key fragment can ever reach the
 * screen — only text we wrote for humans, plus a stable hex code.
 */

import { errorHex } from '@/lib/errors';
import type { AppError } from '@/types';
import { Frame } from './Frame';

export interface AsciiErrorProps {
  error: AppError;
  onRetry?: () => void;
  onDismiss?: () => void;
  /** Extra action, e.g. "CONNECT SPOTIFY" on an auth error. */
  action?: { label: string; keyLabel: string; run: () => void };
  compact?: boolean;
}

export function AsciiError({
  error,
  onRetry,
  onDismiss,
  action,
  compact = false,
}: AsciiErrorProps): React.JSX.Element {
  return (
    <Frame
      label={`ERROR ${errorHex(error.code)}`}
      variant="error"
      as="div"
      className={compact ? 'text-xs' : ''}
    >
      <div className="flex flex-col gap-2" role="alert">
        <p className="m-0 t-error glow-soft">{error.title}</p>
        <p className="m-0 t-dim text-sm">{error.message}</p>
        {error.hint ? (
          <p className="m-0 t-dimmer text-xs">
            <span aria-hidden="true">↳ </span>
            {error.hint}
          </p>
        ) : null}

        <div className="mt-1 flex flex-wrap gap-2">
          {action ? (
            <button type="button" className="tbtn tbtn--primary text-xs" onClick={action.run}>
              <span className="kbd">{action.keyLabel}</span>
              {action.label}
            </button>
          ) : null}
          {onRetry && error.retryable ? (
            <button type="button" className="tbtn text-xs" onClick={onRetry}>
              <span className="kbd">R</span>
              RETRY
            </button>
          ) : null}
          {onDismiss ? (
            <button type="button" className="tbtn text-xs" onClick={onDismiss}>
              <span className="kbd">ESC</span>
              CLOSE
            </button>
          ) : null}
        </div>
      </div>
    </Frame>
  );
}
