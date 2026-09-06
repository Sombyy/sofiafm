/**
 * ESLint flat config.
 *
 * Next.js 16 removed the `next lint` command, and ESLint 9 no longer reads
 * `.eslintrc.json` by default — so linting now runs through the ESLint CLI
 * against this file. Same rules as before: `eslint-config-next` bundles both
 * core-web-vitals and the TypeScript set, and default-exports them as a flat
 * array.
 */

import next from 'eslint-config-next';

const config = [
  {
    // Build output and dependencies are not ours to lint.
    ignores: [
      '.next/**',
      '.next-build/**',
      '.cache/**',
      'node_modules/**',
      'data/**',
      'next-env.d.ts',
    ],
  },
  ...next,
];

export default config;
