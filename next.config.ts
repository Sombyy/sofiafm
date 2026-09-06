import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  /*
   * `next build` and `next dev` both default to `.next`. If a build runs while
   * a dev server is live they overwrite each other's chunks and the dev server
   * dies with "Cannot find module './873.js'". `npm run build` sets this to
   * `.next-build` so the two can never collide.
   */
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    // Album artwork is served straight from the providers' own CDNs.
    remotePatterns: [
      { protocol: 'https', hostname: '**.mzstatic.com' },
      { protocol: 'https', hostname: '**.dzcdn.net' },
      { protocol: 'https', hostname: '**.scdn.co' },
      { protocol: 'https', hostname: 'i.ytimg.com' },
    ],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'geolocation=(), microphone=(), camera=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
