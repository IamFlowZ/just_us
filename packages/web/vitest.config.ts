import { fileURLToPath } from 'node:url';
import { getViteConfig } from 'astro/config';

/** This package, so Astro finds astro.config.ts and src/pages when Vitest runs from the repo root. */
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * The base of the `web` and `web-build` Vitest projects (declared in the root vitest.config.ts):
 * Astro's Vite config (Vue, Tailwind, workspace sources), so tests can import .astro and .vue files.
 * jsdom is created per call inside runAxeOnHtml and the dist audit; there is no global DOM
 * environment. No `include` here: Vitest concatenates arrays when a project extends this file, so
 * each project names its own files.
 */
export default getViteConfig(
  {
    root: WEB_PACKAGE_ROOT,
    resolve: {
      conditions: ['development'],
    },
    test: {
      environment: 'node',
      passWithNoTests: true,
    },
  },
  { root: WEB_PACKAGE_ROOT },
);
