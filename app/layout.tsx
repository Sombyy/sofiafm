import type { Metadata, Viewport } from 'next';
import { LocalhostGuard } from '@/components/LocalhostGuard';
import './globals.css';

export const metadata: Metadata = {
  title: 'SofiaFM ♥ Listen Together',
  description:
    'A shared ASCII radio. Whatever anyone puts on plays for everybody at the same second. Type a song, an artist, a misspelling or a half-remembered lyric — SofiaFM works out what you meant and plays it for the whole room.',
  applicationName: 'SofiaFM',
  authors: [{ name: 'SofiaFM' }],
  keywords: [
    'music search', 'ascii', 'terminal', 'listen together', 'synced listening',
    'youtube', 'spotify', 'player',
  ],
  robots: { index: true, follow: true },
  openGraph: {
    title: 'SofiaFM ♥ Listen Together',
    description:
      'One room, one song, everybody at once. Type what you half remember and it plays for the whole room.',
    type: 'website',
  },
};

export const viewport: Viewport = {
  themeColor: '#0b0509',
  width: 'device-width',
  initialScale: 1,
  // Never block zoom — pinch-zoom is an accessibility necessity.
  maximumScale: 5,
  colorScheme: 'dark light',
  /*
    Let the page reach under the notch and the home indicator. Without this the
    safe-area-inset-* values are all zero and the padding that keeps content
    clear of them does nothing on the phones that need it.
  */
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    <html lang="en" data-theme="rose">
      <head>
        {/*
          JetBrains Mono is a progressive enhancement, loaded with a plain
          <link> rather than next/font so that a build machine with no network
          access still succeeds. If it never arrives, the system monospace stack
          in globals.css takes over — every glyph we draw with (box-drawing,
          block elements, braille) exists in those fonts too.
        */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* App Router has no _document; this rule targets the Pages Router. */}
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&display=swap"
        />
        {/* Warm up the media hosts we are most likely to hit. */}
        <link rel="dns-prefetch" href="https://www.youtube-nocookie.com" />
        <link rel="dns-prefetch" href="https://sdk.scdn.co" />
        <link
          rel="icon"
          href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%230b0509'/%3E%3Ctext x='16' y='24' font-size='22' fill='%23ff5f9e' text-anchor='middle'%3E%E2%99%A5%3C/text%3E%3C/svg%3E"
        />
      </head>
      <body>
        <LocalhostGuard />
        {children}
      </body>
    </html>
  );
}
