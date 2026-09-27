import { defineConfig } from 'vitest/config';

/**
 * Two kinds of tests, distinguished by filename:
 *   *.test.ts             unit tests, no I/O, always run
 *   *.integration.test.ts need Postgres (TEST_DATABASE_URL); fail fast when it is unreachable
 * Workspace packages resolve to their TypeScript sources through the `development` export condition,
 * so no build step is needed before running tests.
 */
export default defineConfig({
  resolve: {
    conditions: ['development'],
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts', 'tools/**/*.test.ts'],
    passWithNoTests: true,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
