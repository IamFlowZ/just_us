import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { WEB_BUILD_SUITES } from './packages/web/src/testing/web-build-suites.js';

/** The web projects' base: Astro's Vite config (packages/web/vitest.config.ts). */
const WEB_BASE_CONFIG = './packages/web/vitest.config.ts';
/** The web projects' root; their include and exclude patterns are relative to it. */
const WEB_PACKAGE_DIRECTORY = fileURLToPath(new URL('./packages/web', import.meta.url));
const WEB_TEST_FILES = ['src/**/*.test.ts', 'scripts/**/*.test.ts'] as const;
/**
 * The build suites set their own per-build timeouts (up to 240 s) where they build; these defaults
 * cover the rest of each file (seeding, serving, a build in beforeAll that sets none).
 */
const WEB_BUILD_TEST_TIMEOUT_MILLIS = 300_000;
const WEB_BUILD_HOOK_TIMEOUT_MILLIS = 300_000;

/**
 * Two kinds of tests, distinguished by filename:
 *   *.test.ts             unit tests, no I/O, always run
 *   *.integration.test.ts need Postgres (TEST_DATABASE_URL); fail fast when it is unreachable
 * Workspace packages resolve to their TypeScript sources through the `development` export condition,
 * so no build step is needed before running tests.
 *
 * Three projects; `just test` runs them all (no arguments: node first, then web and web-build as two
 * concurrent processes; see the justfile):
 *   node       every package but the web site; files in parallel.
 *   web        packages/web (compiles .astro and .vue imports through Astro's Vite config) except the
 *              build suites; files in parallel.
 *   web-build  only WEB_BUILD_SUITES, the files that run real `astro build`s, one file at a time
 *              (`fileParallelism: false`): Postgres on the 2-CPU Colima VM cannot serve several builds
 *              at once. Each file has its own throwaway database (useFreshTestDatabase), so none
 *              holds or waits on the shared test-database lock (M2-19). In one vitest process a
 *              single-worker project only starts after the parallel ones finish, which is why
 *              `just test` gives it its own process.
 * `--project web` runs the fast web tests only; `--project 'web*'` runs every web test.
 */
export default defineConfig({
  resolve: {
    conditions: ['development'],
  },
  test: {
    passWithNoTests: true,
    // Generous because integration files serialize on a per-database advisory lock and several
    // worktrees may run suites against one Postgres at once.
    testTimeout: 60_000,
    // Must exceed TEST_DATABASE_LOCK_TIMEOUT_MILLIS + TEST_MIGRATION_LOCK_TIMEOUT_MILLIS + the
    // connection timeout (113 s) plus the migration itself, so a stuck lock wait fails with the
    // error that names the lock (packages/db/src/testing/test-database.ts). Raise them together.
    hookTimeout: 120_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['packages/*/src/**/*.test.ts', 'tools/**/*.test.ts'],
          exclude: ['packages/web/**', '**/node_modules/**'],
        },
      },
      {
        extends: WEB_BASE_CONFIG,
        test: {
          name: 'web',
          root: WEB_PACKAGE_DIRECTORY,
          include: [...WEB_TEST_FILES],
          exclude: [...WEB_BUILD_SUITES, '**/node_modules/**'],
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
      {
        extends: WEB_BASE_CONFIG,
        test: {
          name: 'web-build',
          root: WEB_PACKAGE_DIRECTORY,
          include: [...WEB_BUILD_SUITES],
          fileParallelism: false,
          testTimeout: WEB_BUILD_TEST_TIMEOUT_MILLIS,
          hookTimeout: WEB_BUILD_HOOK_TIMEOUT_MILLIS,
        },
      },
    ],
  },
});
