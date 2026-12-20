/**
 * M2-19: every web integration file that runs a real Astro build is in WEB_BUILD_SUITES (so it runs
 * in the one-file-at-a-time `web-build` project), and every listed file uses its own throwaway
 * database instead of the shared, locked test database.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WEB_BUILD_SUITES } from './web-build-suites.js';

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SEARCHED_DIRECTORIES = ['src', 'scripts'] as const;
const INTEGRATION_TEST_SUFFIX = '.integration.test.ts';
/** The Astro CLI, or the release script that runs it. */
const RUNS_A_BUILD = /astro\.mjs|runReleaseSite\(|buildSiteWithAstro/;
const SHARED_DATABASE_HELPER = /\buseTestDatabase\b/;
const FRESH_DATABASE_HELPER = /\buseFreshTestDatabase\(\)/;

async function listIntegrationFiles(): Promise<readonly string[]> {
  const nested = await Promise.all(
    SEARCHED_DIRECTORIES.map(async (directory) => {
      const entries = await readdir(join(WEB_PACKAGE_ROOT, directory), {
        recursive: true,
        withFileTypes: true,
      });
      return entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(INTEGRATION_TEST_SUFFIX))
        .map((entry) =>
          relative(WEB_PACKAGE_ROOT, join(entry.parentPath, entry.name)).split('\\').join('/'),
        );
    }),
  );
  return nested.flat().sort();
}

const readSource = (path: string): Promise<string> =>
  readFile(join(WEB_PACKAGE_ROOT, path), 'utf8');

describe('the web-build project lists exactly the build suites (M2-19)', async () => {
  const integrationFiles = await listIntegrationFiles();
  const sources = new Map(
    await Promise.all(
      integrationFiles.map(async (path) => [path, await readSource(path)] as const),
    ),
  );

  it('lists every integration file that runs an Astro build, and nothing else', () => {
    const building = integrationFiles.filter((path) => RUNS_A_BUILD.test(sources.get(path) ?? ''));
    expect(building.length).toBeGreaterThan(0);
    expect([...WEB_BUILD_SUITES].sort()).toEqual(building);
  });

  it.each(WEB_BUILD_SUITES)('%s uses its own database and never the shared lock', (path) => {
    const source = sources.get(path);
    expect(source, `${path} is listed but missing`).toBeDefined();
    expect(source).toMatch(FRESH_DATABASE_HELPER);
    expect(source).not.toMatch(SHARED_DATABASE_HELPER);
  });
});
