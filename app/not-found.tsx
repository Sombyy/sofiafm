import Link from 'next/link';

export default function NotFound(): React.JSX.Element {
  return (
    <main className="crt-scanlines crt-vignette flex min-h-dvh items-center justify-center px-4">
      <div
        className="w-full max-w-lg border p-5"
        style={{ borderColor: 'var(--error)', background: 'var(--bg-raise)' }}
      >
        <p className="m-0 t-error glow-soft">ERROR 0x0404</p>
        <p className="m-0 mt-2 text-lg">NO SUCH PATH</p>
        <p className="m-0 mt-2 text-sm t-dim">
          That address is not part of this terminal.
        </p>
        <Link href="/" className="tbtn tbtn--primary mt-4 inline-flex text-sm">
          <span className="kbd">ENTER</span> RETURN TO PROMPT
        </Link>
      </div>
    </main>
  );
}
