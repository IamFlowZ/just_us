/**
 * A real release end to end (M2-10 §8.1 AC1): runReleaseSite with the real `astro build` into a
 * site root, against the test database through a read-only login role, over the read-model
 * scenario, so the release holds a page of every type page-types.ts lists (the sanity rule grows
 * with it).
 */
import { mkdir, mkdtemp, readdir, readFile, readlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, ingestRuns, seedAll } from '@just-us/db';
import { useFreshTestDatabase } from '@just-us/db/testing';
import { type Clock, createLogger } from '@just-us/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertReadModelScenario } from '../src/testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
} from '../src/testing/web-login-role-for-tests.js';
import { buildSiteWithAstro, runReleaseSite } from './release-site.js';
import { readDataVersion } from './site-release/data-version.js';
import { createNodeReleaseFilesystem } from './site-release/release-filesystem.js';
import { parseReleaseManifest } from './site-release/release-manifest.js';

const BUILD_TIMEOUT_MILLIS = 240_000;
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Inside the package (git-ignored): server chunks resolve third-party imports from node_modules above. */
const INTEGRATION_BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
const SHA = 'd'.repeat(40);
const ORIGIN = 'https://staging.example.org';

describe('runReleaseSite with the real build', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  let siteRoot = '';
  let webDatabaseUrl = '';
  let nowMillis = Date.parse('2026-12-19T15:00:00.000Z');
  const clock: Clock = { now: () => nowMillis, sleep: async () => undefined };
  const lines: string[] = [];
  const previousWebDatabaseUrl = process.env['WEB_DATABASE_URL'];

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(testDatabase.pool, testDatabase.connectionString);
    // buildSiteWithAstro passes WEB_DATABASE_URL from this process to the build.
    process.env['WEB_DATABASE_URL'] = webDatabaseUrl;
    await mkdir(INTEGRATION_BUILDS_DIRECTORY, { recursive: true });
    siteRoot = await mkdtemp(join(INTEGRATION_BUILDS_DIRECTORY, 'site-'));
  });

  afterAll(async () => {
    if (previousWebDatabaseUrl === undefined) {
      delete process.env['WEB_DATABASE_URL'];
    } else {
      process.env['WEB_DATABASE_URL'] = previousWebDatabaseUrl;
    }
    delete process.env['DIGEST_SIGNUP_OPEN'];
    await rm(siteRoot, { recursive: true, force: true });
    await dropTestWebLoginRole(testDatabase.pool);
  });

  async function release(): Promise<number> {
    const reader = createDatabase({ connectionString: webDatabaseUrl, maxConnections: 1 });
    try {
      return await runReleaseSite(
        { siteRoot, force: false, keep: 5, gitRevision: SHA, siteOrigin: ORIGIN },
        {
          clock,
          readDataVersion: () => readDataVersion(reader.db),
          buildSite: buildSiteWithAstro,
          filesystem: createNodeReleaseFilesystem(),
          logger: createLogger({ destination: { write: (line: string) => lines.push(line) } }),
        },
      );
    } finally {
      await reader.close();
    }
  }

  const lastLog = (): Record<string, unknown> =>
    JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;

  it(
    'builds, swaps, skips when unchanged, and rebuilds after a counted ingest run',
    async () => {
      // useFreshTestDatabase truncates before each test, so the scenario is seeded here. The sanity rule
      // needs one page of every type: legislator, bill and vote pages come from the scenario.
      await seedAll(testDatabase.db);
      await insertReadModelScenario(testDatabase.db);
      expect(await release(), JSON.stringify(lastLog())).toBe(0);
      const first = await readlink(join(siteRoot, 'current'));
      expect(first).toBe('releases/20261219T150000Z-ddddddd');
      const manifest = parseReleaseManifest(
        'first',
        await readFile(join(siteRoot, first, 'release.json'), 'utf8'),
      );
      expect(manifest).toMatchObject({ gitRevision: SHA, siteOrigin: ORIGIN, dataVersion: 0 });
      expect(await readFile(join(siteRoot, first, 'client', 'index.html'), 'utf8')).toMatch(
        /^<!DOCTYPE html>/,
      );
      await readFile(join(siteRoot, first, 'client', '404.html'), 'utf8');
      // allowedDomains is serialized into the server build from SITE_ORIGIN.
      const entry = await readFile(join(siteRoot, first, 'server', 'entry.mjs'), 'utf8');
      const chunks = await readdir(join(siteRoot, first, 'server'), { recursive: true });
      const serverText = [entry];
      for (const chunk of chunks.filter((path) => path.endsWith('.mjs'))) {
        serverText.push(await readFile(join(siteRoot, first, 'server', chunk), 'utf8'));
      }
      expect(serverText.join('\n')).toContain('staging.example.org');
      expect(lastLog()).toMatchObject({ decision: 'build', reason: 'no-current-release' });

      nowMillis += 60 * 60 * 1000;
      expect(await release()).toBe(0);
      expect(lastLog()).toMatchObject({ decision: 'skip', reason: 'unchanged' });
      expect(await readlink(join(siteRoot, 'current'))).toBe(first);

      await testDatabase.db.insert(ingestRuns).values({
        source: 'openstates',
        scope: 'indiana:bills:2026',
        status: 'succeeded',
        finishedAt: new Date(nowMillis),
        counts: { inserted: 3 },
      });
      nowMillis += 60 * 1000;
      // The build reads the digest sign-up switch from this process, as it does in the jobs container (M4-01).
      process.env['DIGEST_SIGNUP_OPEN'] = 'true';
      expect(await release()).toBe(0);
      expect(lastLog()).toMatchObject({ decision: 'build', reason: 'data-changed' });
      const second = await readlink(join(siteRoot, 'current'));
      const methodologyOf = (directory: string): Promise<string> =>
        readFile(join(siteRoot, directory, 'client', 'methodology', 'index.html'), 'utf8');
      expect(await methodologyOf(first)).toContain('planned but is not available yet');
      expect(await methodologyOf(second)).toContain('What happens to your email address');
      expect(second).toBe('releases/20261219T160100Z-ddddddd');
      expect(
        parseReleaseManifest(
          'second',
          await readFile(join(siteRoot, second, 'release.json'), 'utf8'),
        ).dataVersion,
      ).toBe(1);
      // The previous release stays on disk for rollback.
      await readFile(join(siteRoot, first, 'release.json'), 'utf8');
    },
    BUILD_TIMEOUT_MILLIS * 2,
  );
});
