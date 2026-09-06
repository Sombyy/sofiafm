#!/usr/bin/env node
/**
 * Production build, into its own directory.
 *
 * `next build` and `next dev` both default to `.next`. Running a build while a
 * dev server is live makes them overwrite each other's chunks, and the dev
 * server then dies with:
 *
 *     Cannot find module './873.js'
 *     Require stack: .next/server/webpack-runtime.js
 *
 * …which looks like a code fault and is not one. Pointing the build at
 * `.next-build` makes the collision structurally impossible, so you can build
 * and typecheck at any time without touching a running server.
 *
 * next.config.ts reads NEXT_DIST_DIR, which is set here rather than inline in
 * package.json because `VAR=value cmd` is not valid syntax in PowerShell.
 *
 * ON A BUILD SERVER, NONE OF THAT APPLIES. There is no dev server to collide
 * with, and the host looks for its output in the default `.next` — Vercel runs
 * `npm run build` and then cannot find a build, so the deploy fails on a
 * problem that only exists to make local life easier. So the redirect is
 * skipped whenever this is running in CI.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// Resolve Next's own CLI entry and run it with this Node binary. No shell, so
// nothing needs escaping and it behaves identically on Windows and POSIX.
const require = createRequire(import.meta.url);
const nextCli = require.resolve('next/dist/bin/next');

const onBuildServer = Boolean(
  process.env.CI ?? process.env.VERCEL ?? process.env.NETLIFY ?? process.env.RENDER,
);

const env = onBuildServer
  ? process.env
  : { ...process.env, NEXT_DIST_DIR: '.next-build' };

if (onBuildServer) {
  console.log('CI detected — building into the default .next');
}

const child = spawn(process.execPath, [nextCli, 'build'], {
  stdio: 'inherit',
  env,
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
