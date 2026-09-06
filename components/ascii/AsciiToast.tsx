'use client';

/** Transient status messages, announced politely to assistive tech. */

import { useCallback, useEffect, useRef, useState } from 'react';

export type ToastTone = 'info' | 'ok' | 'warn' | 'error';

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

const TONE_CLASS: Record<ToastTone, string> = {
  info: 't-info',
  ok: 't-primary',
  warn: 't-warn',
  error: 't-error',
};

const TONE_PREFIX: Record<ToastTone, string> = {
  info: '::',
  ok: 'OK',
  warn: '!!',
  error: 'XX',
};

let toastId = 0;

export function useToasts(): {
  toasts: Toast[];
  push: (message: string, tone?: ToastTone) => void;
  dismiss: (id: number) => void;
} {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, number>());

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) window.clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  const dismiss = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (message: string, tone: ToastTone = 'info') => {
      toastId += 1;
      const id = toastId;
      setToasts((previous) => [...previous.slice(-3), { id, message, tone }]);
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), tone === 'error' ? 6500 : 3800),
      );
    },
    [dismiss],
  );

  return { toasts, push, dismiss };
}

export function AsciiToastStack({
  toasts,
  onDismiss,
}: {
  toasts: readonly Toast[];
  onDismiss: (id: number) => void;
}): React.JSX.Element {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-12 z-50 mx-auto flex w-full max-w-md flex-col gap-1 px-3"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="panel-in pointer-events-auto flex items-start gap-2 border px-2 py-1.5 text-xs"
          style={{ borderColor: 'var(--rule)', background: 'var(--bg-raise)' }}
        >
          <span className={`${TONE_CLASS[toast.tone]} shrink-0`} aria-hidden="true">
            [{TONE_PREFIX[toast.tone]}]
          </span>
          <span className="grow">{toast.message}</span>
          <button
            type="button"
            className="tbtn shrink-0 text-xs"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss message"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
