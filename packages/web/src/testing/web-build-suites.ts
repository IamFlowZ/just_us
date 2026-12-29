/**
 * The integration files that run real `astro build`s (20–60 s each, several per file). They run in
 * the `web-build` Vitest project, one file at a time, each on its own throwaway database
 * (`useFreshTestDatabase`), never in the parallel `web` project and never behind the shared
 * test-database lock (M2-19). Paths are relative to packages/web. `web-build-suites.test.ts` fails
 * when a file that runs a build is missing here.
 */
export const WEB_BUILD_SUITES = [
  'scripts/release-site.integration.test.ts',
  'scripts/web-attacks.acceptance.integration.test.ts',
  'src/acceptance/legislator-build.acceptance.integration.test.ts',
  'src/bill-page.acceptance.integration.test.ts',
  'src/build.integration.test.ts',
  'src/lookup-route.adversarial.integration.test.ts',
  'src/lookup-route.integration.test.ts',
  'src/share-assets.acceptance.integration.test.ts',
  'src/subscribe-route.integration.test.ts',
  'src/votes-build.adversarial.integration.test.ts',
  'src/votes-build.integration.test.ts',
] as const;

/** One of `WEB_BUILD_SUITES`. */
export type WebBuildSuite = (typeof WEB_BUILD_SUITES)[number];
