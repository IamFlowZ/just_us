import { fileURLToPath } from 'node:url';
import { getViteConfig } from 'astro/config';

/** This package, so Astro finds astro.config.ts and src/pages when Vitest runs from the repo root. */
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * The `web` Vitest project: Astro's Vite config (Vue, Tailwind, workspace sources), so tests can
 * import .astro and .vue files. jsdom is created per call inside runAxeOnHtml and the dist audit;
 * there is no global DOM environment.
 */
export default getViteConfig(
  {
    root: WEB_PACKAGE_ROOT,
    resolve: {
      conditions: ['development'],
    },
    test: {
      name: 'web',
      environment: 'node',
      include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
      passWithNoTests: true,
      // Same budgets as the root config: integration files queue on the test-database lock.
      testTimeout: 60_000,
      hookTimeout: 120_000,
    },
  },
  { root: WEB_PACKAGE_ROOT },
);
