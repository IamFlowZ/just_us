/**
 * M1-16 acceptance: the Indiana run lock across OS processes (M1-13's test ran both runs in one
 * process). Two real `ingest indiana` CLI processes against this file's test database, every HTTP
 * request answered from the recorded Open States fixtures by a `--import` preload (nothing leaves the
 * machine). The first is held inside its run lock by a fetch gate; the second, started only once
 * pg_locks shows the first holding the lock, must exit 1 with IngestAlreadyRunningError's code and
 * message on stderr and write nothing; the first then finishes with exit 0 and succeeded run rows.
 *
 * The recorded jurisdiction ends at the 2026 session (recorded 2026-09-27; 2027 did not exist yet),
 * so the runs use `--session 2026` with the three recorded `--bill` identifiers (a full scan would
 * need session pages that were never recorded): jurisdiction, four roster pages, the identifiers
 * page and the one referenced former member, all recorded that day. The CLI paces Open States at 10
 * requests a minute, so the first run takes about 40 s.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type IngestRun, ingestRuns, seedAll } from '@just-us/db';
import { asc } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { INGEST_ERROR_CODES } from '../common/errors.js';
import { runLockHolderPids } from '../common/testing/run-lock-loss.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from '../indiana/command/run-indiana-ingest.js';
import { EXIT_CODES, INDIANA_INGEST_SCOPES } from '../indiana/constants.js';
import {
  CLIENT_FIXTURES_DIRECTORY,
  RECORDED_BILL_IDENTIFIERS,
} from '../indiana/test-support/recorded-fixtures.js';
import { REPLAY_PRELOAD_ENV } from '../indiana/test-support/replay-preload-env.js';

const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const CLI_PATH = fileURLToPath(new URL('../cli.ts', import.meta.url));
const PRELOAD_PATH = fileURLToPath(
  new URL('../indiana/test-support/replay-fetch-preload.ts', import.meta.url),
);
const INGEST_ARGUMENTS = [
  'indiana',
  '--session',
  '2026',
  ...RECORDED_BILL_IDENTIFIERS.flatMap((identifier) => ['--bill', identifier]),
] as const;
/** Never a real key; the replay preload never sends anything anywhere. */
const FAKE_API_KEY = 'fake-key-never-sent-anywhere';
const LOCK_WAIT_POLL_MILLIS = 100;
/** tsx compiles the CLI's import graph on start; on a busy machine that takes several seconds. */
const LOCK_WAIT_LIMIT_MILLIS = 60_000;
/** The sessions row follows the lock by one stale-row sweep; generous for a loaded machine. */
const ROW_WAIT_LIMIT_MILLIS = 10_000;
/** 7 recorded requests at 10 a minute (one every 6 s, burst 1), plus process start and the loads. */
const TEST_TIMEOUT_MILLIS = 240_000;

const database = useIsolatedTestDatabase();
const children: ChildProcess[] = [];
let gateDirectory: string | undefined;

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }
  if (gateDirectory !== undefined) {
    await rm(gateDirectory, { recursive: true, force: true });
    gateDirectory = undefined;
  }
});

interface Finished {
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
}

interface Started {
  readonly finished: Promise<Finished>;
}

/** Spawns the real CLI with only the variables it needs (no .env, no owner database URL). */
function startIngest(gatePath: string | undefined): Started {
  const child = spawn(
    process.execPath,
    [
      '--conditions=development',
      '--import',
      'tsx',
      '--import',
      PRELOAD_PATH,
      CLI_PATH,
      ...INGEST_ARGUMENTS,
    ],
    {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        DATABASE_URL: database.connectionString,
        OPENSTATES_API_KEY: FAKE_API_KEY,
        LOG_LEVEL: 'warn',
        [REPLAY_PRELOAD_ENV.directory]: CLIENT_FIXTURES_DIRECTORY,
        ...(gatePath === undefined ? {} : { [REPLAY_PRELOAD_ENV.gate]: gatePath }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  children.push(child);
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString('utf8')));
  const finished = new Promise<Finished>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (exitCode) =>
      resolve({ exitCode, stderr: stderr.join(''), stdout: stdout.join('') }),
    );
  });
  return { finished };
}

/** Waits until a backend in this test database holds the Indiana run lock; returns its pids. */
async function waitForRunLock(first: Started): Promise<readonly number[]> {
  let exited: Finished | undefined;
  void first.finished.then((result) => {
    exited = result;
  });
  for (let waited = 0; waited < LOCK_WAIT_LIMIT_MILLIS; waited += LOCK_WAIT_POLL_MILLIS) {
    const holders = await runLockHolderPids(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY);
    if (holders.length > 0) {
      return holders;
    }
    if (exited !== undefined) {
      throw new Error(
        `the first ingest exited (${exited.exitCode}) before taking the lock:\n${exited.stderr}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_POLL_MILLIS));
  }
  throw new Error(`the first ingest did not take the run lock within ${LOCK_WAIT_LIMIT_MILLIS} ms`);
}

/** The columns of `ingest_runs` this test compares. */
type RunRow = Pick<IngestRun, 'scope' | 'status' | 'error'>;

/** Polls until the first run's sessions row is `running`; returns every row at that moment. */
async function waitForRunningSessionsRow(): Promise<readonly RunRow[]> {
  for (let waited = 0; waited < ROW_WAIT_LIMIT_MILLIS; waited += LOCK_WAIT_POLL_MILLIS) {
    const rows = await runRows();
    if (
      rows.some((row) => row.scope === INDIANA_INGEST_SCOPES.sessions && row.status === 'running')
    ) {
      return rows;
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_POLL_MILLIS));
  }
  throw new Error(
    `the first ingest wrote no running sessions row within ${ROW_WAIT_LIMIT_MILLIS} ms of taking the lock`,
  );
}

function runRows(): Promise<readonly RunRow[]> {
  return database.db
    .select({ scope: ingestRuns.scope, status: ingestRuns.status, error: ingestRuns.error })
    .from(ingestRuns)
    .orderBy(asc(ingestRuns.startedAt));
}

describe('two ingest indiana processes at once (M1-16)', () => {
  it(
    'the second exits 1 with IngestAlreadyRunningError and writes nothing; the first finishes with exit 0',
    async () => {
      await seedAll(database.db);
      gateDirectory = await mkdtemp(join(tmpdir(), 'just-us-m1-16-gate-'));
      const gatePath = join(gateDirectory, 'open');

      const first = startIngest(gatePath);
      const holders = await waitForRunLock(first);
      expect(holders).toHaveLength(1);
      // The first is inside the lock; it writes its sessions row (after abandoning stale rows) and
      // then parks on its first request. Wait for that row: pg_locks shows the lock before it exists.
      const rowsWhileHeld = await waitForRunningSessionsRow();
      expect(rowsWhileHeld).toEqual([
        { scope: INDIANA_INGEST_SCOPES.sessions, status: 'running', error: null },
      ]);

      const second = await startIngest(undefined).finished;
      expect(second.exitCode).toBe(EXIT_CODES.failure);
      expect(second.stderr).toContain(
        `${INGEST_ERROR_CODES.INGEST_ALREADY_RUNNING}: Another ingest run holds advisory lock ${INDIANA_INGEST_ADVISORY_LOCK_KEY}`,
      );
      expect(second.stderr).not.toContain(FAKE_API_KEY);
      expect(await runRows()).toEqual(rowsWhileHeld);
      // The first still holds the lock: the second's failure did not disturb it.
      expect(await runLockHolderPids(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY)).toEqual(
        holders,
      );

      await writeFile(gatePath, '');
      const firstResult = await first.finished;
      expect(firstResult.exitCode, firstResult.stderr).toBe(EXIT_CODES.success);
      expect(firstResult.stderr).not.toContain(FAKE_API_KEY);
      expect(await runRows()).toEqual([
        { scope: INDIANA_INGEST_SCOPES.sessions, status: 'succeeded', error: null },
        { scope: INDIANA_INGEST_SCOPES.people, status: 'succeeded', error: null },
        { scope: 'indiana:bills:2026', status: 'succeeded', error: null },
      ]);
      expect(await runLockHolderPids(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY)).toEqual([]);
    },
    TEST_TIMEOUT_MILLIS,
  );
});
