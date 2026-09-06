'use client';

/**
 * Overlay shell for the help, queue and settings panels.
 *
 * A real modal: role="dialog" + aria-modal, focus trapped inside, Escape
 * closes, background scroll locked, and focus returned to whatever opened it.
 */

import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { useFocusTrap } from '@/hooks/useKeyboard';
import { Frame } from './Frame';

export interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Constrain the panel width; defaults to a comfortable reading measure. */
  width?: string;
}

export function Modal({
  open,
  title,
  onClose,
  children,
  width = '46rem',
}: ModalProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, open);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-3 sm:p-6"
      style={{ background: 'color-mix(in srgb, var(--bg) 88%, transparent)' }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="panel-in w-full"
        style={{ maxWidth: width, marginTop: '2vh' }}
      >
        <Frame
          label={title}
          variant="accent"
          as="div"
          meta={
            <button
              type="button"
              className="tbtn text-xs"
              onClick={onClose}
              aria-label={`Close ${title}`}
            >
              <span className="kbd">ESC</span>
              CLOSE
            </button>
          }
        >
          {children}
        </Frame>
      </div>
    </div>
  );
}
