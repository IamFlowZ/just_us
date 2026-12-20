/**
 * Independent build-level attacks on the vote pages (M2-08): stored data that does not parse aborts
 * the build before any page is written, with the error code visible in Astro's log. (The page count
 * against a SQL count lives in votes-build.integration.test.ts, which already builds the scenario.)
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { seedAll } from '@just-us/db';
import { useFreshTestDatabase } from '@just-us/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { WebLoginRoleCredentials } from '../scripts/web-login-role.js';
import { insertReadModelScenario, SCENARIO_VOTE_KEYS } from './testing/read-model-scenario.js';
import {
  createTestWebLoginRole,
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from './testing/web-login-role-for-tests.js';

const execFileAsync = promisify(execFile);
const WEB_PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASTRO_CLI = join(
  dirname(fileURLToPath(import.meta.resolve('astro/package.json'))),
  'bin',
  'astro.mjs',
);
const BUILD_TIMEOUT_MILLIS = 180_000;
const BUILDS_DIRECTORY = join(WEB_PACKAGE_ROOT, '.integration-builds');
/** Per process: roles are cluster-wide, so another worktree's run never drops this one. */
const ATTACK_ROLE: WebLoginRoleCredentials = perProcessTestWebLoginRole(
  'justus_web_m2_08_attack',
  'integration-only-password-08c3',
);

interface BuildResult {
  readonly exitCode: number;
  readonly output: string;
}

async function runBuild(outDirectory: string, webDatabaseUrl: string): Promise<BuildResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [ASTRO_CLI, 'build', '--outDir', outDirectory],
      {
        cwd: WEB_PACKAGE_ROOT,
        timeout: BUILD_TIMEOUT_MILLIS,
        env: {
          PATH: process.env['PATH'] ?? '',
          HOME: process.env['HOME'] ?? '',
          ASTRO_TELEMETRY_DISABLED: '1',
          WEB_DATABASE_URL: webDatabaseUrl,
        },
      },
    );
    return { exitCode: 0, output: `${stdout}\n${stderr}` };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      output: `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`,
    };
  }
}

async function htmlFilesUnder(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { recursive: true }).catch(() => [] as string[]);
  return entries.filter((entry) => entry.endsWith('.html'));
}

describe('vote pages: build-level attacks (M2-08)', () => {
  // Its own throwaway database, no shared lock: this suite runs real builds (M2-19).
  const testDatabase = useFreshTestDatabase();
  let webDatabaseUrl = '';
  const scratch: string[] = [];

  async function scratchDirectory(): Promise<string> {
    await mkdir(BUILDS_DIRECTORY, { recursive: true });
    const directory = await mkdtemp(join(BUILDS_DIRECTORY, 'vote-attack-'));
    scratch.push(directory);
    return directory;
  }

  beforeAll(async () => {
    webDatabaseUrl = await createTestWebLoginRole(
      testDatabase.pool,
      testDatabase.connectionString,
      ATTACK_ROLE,
    );
  }, BUILD_TIMEOUT_MILLIS);

  // useFreshTestDatabase truncates before every test, so each test seeds its own copy of the scenario.
  beforeEach(async () => {
    await seedAll(testDatabase.db);
    await insertReadModelScenario(testDatabase.db);
  });

  afterAll(async () => {
    for (const directory of scratch) {
      await rm(directory, { recursive: true, force: true });
    }
    await dropTestWebLoginRole(testDatabase.pool, ATTACK_ROLE);
  });

  it(
    'aborts before writing any page when a stored vote document list does not parse, naming the code',
    async () => {
      await testDatabase.pool.query(
        `update votes set documents = '{"not":"a list"}'::jsonb where source_id = $1`,
        [SCENARIO_VOTE_KEYS.senateVote.sourceId],
      );
      const outDirectory = await scratchDirectory();
      const result = await runBuild(outDirectory, webDatabaseUrl);
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('WEB_STORED_DATA_INVALID');
      expect(await htmlFilesUnder(join(outDirectory, 'client'))).toEqual([]);
      expect(await htmlFilesUnder(outDirectory)).toEqual([]);
    },
    BUILD_TIMEOUT_MILLIS,
  );
});
