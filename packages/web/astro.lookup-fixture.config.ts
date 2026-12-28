/**
 * Test-only build: the production config, with `@/server/lookup/lookup-services` replaced by
 * src/testing/fixture-lookup-services.ts (recorded Census answers by scenario) and
 * `@/server/subscribe/subscribe-services` by src/testing/fixture-subscribe-services.ts (an outbox file
 * instead of Postmark). Used only through src/testing/built-fixture-server.ts; the production build contains none of this (that test and
 * build.integration.test.ts grep dist/server for it).
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mergeConfig } from 'astro/config';
import type { Plugin } from 'vite';
import productionConfig from './astro.config';

const FIXTURE_LOOKUP_SERVICES = fileURLToPath(
  new URL('./src/testing/fixture-lookup-services.ts', import.meta.url),
);

const FIXTURE_SUBSCRIBE_SERVICES = fileURLToPath(
  new URL('./src/testing/fixture-subscribe-services.ts', import.meta.url),
);

/** Test-support modules locate their recorded fixtures relative to their own source file. */
const TEST_SUPPORT_MODULE = /\/packages\/[^/]+\/src\/testing\/[^/]+\.ts$/;
const IMPORT_META_URL = /\bimport\.meta\.url\b/g;

/**
 * Bundling moves a module into dist/server/chunks but keeps `import.meta.url`, so
 * `new URL('../census/fixtures/', import.meta.url)` in @just-us/geo/testing would point under dist.
 * In test-support modules only, pin it to the module's source file URL at build time.
 */
function testSupportKeepsSourceUrls(): Plugin {
  return {
    name: 'just-us:test-support-keeps-source-urls',
    enforce: 'pre',
    transform(code, id) {
      const path = id.split('?')[0] ?? id;
      if (!TEST_SUPPORT_MODULE.test(path) || !code.includes('import.meta.url')) {
        return undefined;
      }
      return {
        code: code.replace(IMPORT_META_URL, JSON.stringify(pathToFileURL(path).href)),
        map: null,
      };
    },
  };
}

export default mergeConfig(productionConfig, {
  vite: {
    plugins: [testSupportKeepsSourceUrls()],
    resolve: {
      alias: [
        { find: /^@\/server\/lookup\/lookup-services$/, replacement: FIXTURE_LOOKUP_SERVICES },
        {
          find: /^@\/server\/subscribe\/subscribe-services$/,
          replacement: FIXTURE_SUBSCRIBE_SERVICES,
        },
      ],
    },
  },
});
