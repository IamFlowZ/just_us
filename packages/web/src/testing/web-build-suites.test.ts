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

/** The root Vitest config, imported at run time (outside this package's TypeScript project). */
const ROOT_VITEST_CONFIG = new URL('../../../../vitest.config.ts', import.meta.url).href;
const WEB_BUILD_PROJECT_NAME = 'web-build';

/** The parts of an inline project entry this test reads. */
interface InlineProjectEntry {
  readonly test?: {
    readonly name?: unknown;
    readonly include?: unknown;
    readonly fileParallelism?: unknown;
    readonly maxWorkers?: unknown;
  };
}

async function findRootProject(name: string): Promise<InlineProjectEntry | undefined> {
  const loaded: unknown = await import(/* @vite-ignore */ ROOT_VITEST_CONFIG);
  const config = (
    loaded as { readonly default?: { readonly test?: { readonly projects?: unknown } } }
  ).default;
  const projects = config?.test?.projects;
  if (!Array.isArray(projects)) {
    throw new Error('the root vitest.config.ts declares no test.projects array');
  }
  return projects.find(
    (entry: unknown): entry is InlineProjectEntry =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as InlineProjectEntry).test?.name === name,
  );
}

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SEARCHED_DIRECTORIES = ['src', 'scripts'] as const;
const INTEGRATION_TEST_SUFFIX = '.integration.test.ts';
/** The Astro CLI, the release script that runs it, or the fixture build the route suites share. */
const RUNS_A_BUILD = /astro\.mjs|runReleaseSite\(|buildSiteWithAstro|buildFixtureSite\(/;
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

describe('the web-build project stays single-worker (M2-19)', () => {
  it('runs only the build suites, one file at a time', async () => {
    const project = await findRootProject(WEB_BUILD_PROJECT_NAME);
    expect(project, 'root vitest.config.ts has no web-build project').toBeDefined();
    expect(project?.test?.fileParallelism).toBe(false);
    // maxWorkers above 1 would let two builds run at once even without file parallelism.
    expect(project?.test?.maxWorkers ?? 1).toBe(1);
    expect(project?.test?.include).toEqual([...WEB_BUILD_SUITES]);
  });
});
