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
    // Generous because integration files serialize on a per-database advisory lock and several
    // worktrees may run suites against one Postgres at once.
    testTimeout: 60_000,
    // Must exceed TEST_DATABASE_LOCK_TIMEOUT_MILLIS + TEST_MIGRATION_LOCK_TIMEOUT_MILLIS + the
    // connection timeout (113 s) plus the migration itself, so a stuck lock wait fails with the
    // error that names the lock (packages/db/src/testing/test-database.ts). Raise them together.
    hookTimeout: 120_000,
  },
});
