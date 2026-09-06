'use client';

/**
 * Top-level error boundary. Shows a stable, non-leaking panel: the message from
 * an unexpected exception is never rendered, only the digest Next.js provides
 * for correlating with server logs.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}): React.JSX.Element {
  return (
    <main className="crt-scanlines flex min-h-dvh items-center justify-center px-4">
      <div
        className="w-full max-w-lg border p-5"
        style={{ borderColor: 'var(--error)', background: 'var(--bg-raise)' }}
        role="alert"
      >
        <p className="m-0 t-error glow-soft">ERROR 0x0000</p>
        <p className="m-0 mt-2 text-lg">UNEXPECTED FAULT</p>
        <p className="m-0 mt-2 text-sm t-dim">
          The terminal hit something it did not anticipate. Your queue and settings are
          untouched.
        </p>
        {error.digest ? (
          <p className="m-0 mt-2 text-xs t-dimmer">REF {error.digest}</p>
        ) : null}
        <button type="button" className="tbtn tbtn--primary mt-4 text-sm" onClick={reset}>
          <span className="kbd">R</span> RESTART TERMINAL
        </button>
      </div>
    </main>
  );
}
