import { getViteConfig } from 'astro/config';

/**
 * The `web` Vitest project: Astro's Vite config (Vue, Tailwind, workspace sources), so tests can
 * import .astro and .vue files. jsdom is created per call inside runAxeOnHtml and the dist audit;
 * there is no global DOM environment.
 */
export default getViteConfig({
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
});
