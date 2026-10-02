/**
 * M1-08 AC7 (tester): the public surface as a later milestone's process would load it. M5 imports
 * `@just-us/ingest` into a scheduler: loading must work with an empty environment (no DATABASE_URL, no
 * keys), run nothing, print nothing and leave the exit code alone, also when the importing script is
 * itself called `cli.ts` (the CLI's direct-run guard keys on that file name).
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const INDEX_PATH = fileURLToPath(new URL('./index.ts', import.meta.url));
const TIMEOUT_MS = 60_000;
/** Nothing but the path: no .env values, no keys, no database. */
const EMPTY_ENVIRONMENT: NodeJS.ProcessEnv = { PATH: process.env['PATH'] ?? '' };

const EXPECTED_EXPORTS = [
  'FEDERAL_EXIT_CODES',
  'INDIANA_EXIT_CODES',
  'INGEST_ERROR_CODES',
  'IngestAlreadyRunningError',
  'MOTION_KINDS',
  'NoTrackedMembersError',
  'QA_CHECK_IDS',
  'QA_EXIT_CODES',
  'QA_REPORT_SCHEMA_VERSION',
  'SourceDataError',
  'SourceUnavailableError',
  'collectQaReport',
  'evaluateQaChecks',
  'renderQaReport',
  'runFederalCommand',
  'runIndianaCommand',
  'runQaCommand',
];

async function runScript(source: string, fileName: string) {
  const directory = await mkdtemp(join(tmpdir(), 'just-us-index-'));
  try {
    const script = join(directory, fileName);
    await writeFile(script, source);
    return await execFileAsync('node', ['--conditions=development', '--import', 'tsx', script], {
      cwd: REPO_ROOT,
      env: EMPTY_ENVIRONMENT,
      timeout: TIMEOUT_MS,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('importing @just-us/ingest', () => {
  const program = `
    import(${JSON.stringify(INDEX_PATH)}).then((surface) => {
      process.stdout.write(
        JSON.stringify({ names: Object.keys(surface).sort(), exitCode: process.exitCode ?? 0 }),
      );
    });
  `;

  it(
    'works with an empty environment, runs nothing and prints nothing but our own line',
    async () => {
      const { stdout, stderr } = await runScript(program, 'scheduler.mts');
      expect(stderr).toBe('');
      expect(JSON.parse(stdout)).toEqual({ names: [...EXPECTED_EXPORTS].sort(), exitCode: 0 });
    },
    TIMEOUT_MS,
  );

  it(
    'does the same when the importing script is itself named cli.ts',
    async () => {
      const { stdout, stderr } = await runScript(program, 'cli.ts');
      expect(stderr).toBe('');
      expect(JSON.parse(stdout)).toEqual({ names: [...EXPECTED_EXPORTS].sort(), exitCode: 0 });
    },
    TIMEOUT_MS,
  );
});
