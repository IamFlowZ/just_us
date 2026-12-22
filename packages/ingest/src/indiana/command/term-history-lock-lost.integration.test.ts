/**
 * M1-16 (from the M2-17 review): `ingest indiana-term-history` used to keep fetching and writing after
 * its run lock was lost, and finish its row `succeeded`. The run now checks the lock's signal before
 * every file fetch and every legislator's write: it stops, finishes the row `failed` with
 * INGEST_RUN_LOCK_LOST and the counts reached so far, and throws. Recorded openstates/people fixtures,
 * replayed by URL; nothing touches the network.
 */
import { ingestRuns, seedAll, terms } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { type FetchFunction, KNOWN_HOSTS, replayFetch } from '@just-us/shared';
import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { IngestRunLockLostError } from '../../common/errors.js';
import { createDryRunIngestRunStore, createIngestRunStore } from '../../common/ingest-run-store.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
  observeLockConnection,
  runLockHolderPids,
  terminateRunLockHolder,
} from '../../common/testing/run-lock-loss.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import { SILENT_LOGGER } from '../test-support/ingest-harness.js';
import {
  createReplayingPeopleRepo,
  PEOPLE_REPO_FIXTURE_COMMIT,
  PEOPLE_REPO_FIXTURES_DIRECTORY,
} from '../test-support/people-repo-fixtures.js';
import { seedTermHistoryPeople } from '../test-support/term-history-seed.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';
import {
  runIndianaTermHistory,
  runLockedIndianaTermHistory,
  type TermHistoryDependencies,
} from './run-term-history.js';

const NOW = Date.parse('2026-12-21T15:00:00.000Z');
const LOSING_FILE_FETCH = 3;

/** Replays the fixtures, calling `onFileFetch(n)` while serving the n-th person file. */
function replayingFetch(onFileFetch: (fileNumber: number) => Promise<void>): FetchFunction {
  const replay = replayFetch({ directory: PEOPLE_REPO_FIXTURES_DIRECTORY });
  let files = 0;
  return async (url, init) => {
    if (url.hostname === KNOWN_HOSTS.gitHubRaw) {
      files += 1;
      await onFileFetch(files);
    }
    return replay(url, init);
  };
}

describe('ingest indiana-term-history when the run lock is lost (M1-16)', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
    await seedTermHistoryPeople(database.db);
  });

  function dependencies(fetch: FetchFunction): TermHistoryDependencies {
    return {
      db: database.db,
      peopleRepo: createReplayingPeopleRepo(fetch),
      logger: SILENT_LOGGER,
      runStore: createIngestRunStore(database.db, { now: () => NOW }),
    };
  }

  function termRows() {
    return database.db
      .select({
        id: terms.id,
        startOn: terms.startOn,
        endOn: terms.endOn,
        removedAt: terms.removedAt,
      })
      .from(terms)
      .orderBy(asc(terms.id));
  }

  async function onlyRunRow() {
    const rows = await database.db
      .select({
        scope: ingestRuns.scope,
        status: ingestRuns.status,
        error: ingestRuns.error,
        counts: ingestRuns.counts,
      })
      .from(ingestRuns);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) {
      throw new Error('no run row');
    }
    expect(row.scope).toBe(INDIANA_INGEST_SCOPES.termHistory);
    expect(row.status).toBe('failed');
    expect(row.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    return row;
  }

  it('stops before the next file fetch and writes nothing', async () => {
    const before = await termRows();
    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    let filesRequested = 0;
    const failure = await runIndianaTermHistory(
      dependencies(
        replayingFetch(async (fileNumber) => {
          filesRequested = fileNumber;
          if (fileNumber === LOSING_FILE_FETCH) {
            lock.lose();
          }
        }),
      ),
      { commit: PEOPLE_REPO_FIXTURE_COMMIT, dryRun: false, lockLost: lock.signal },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect(filesRequested).toBe(LOSING_FILE_FETCH);
    const row = await onlyRunRow();
    expect(row.counts).toMatchObject({ fetched: LOSING_FILE_FETCH, inserted: 0, updated: 0 });
    expect(await termRows()).toEqual(before);
  });

  it('stops before the first legislator write when the lock is lost on the last file', async () => {
    const before = await termRows();
    // A dry run (no row, no write) says how many files there are and that writes are planned.
    const plan = await runIndianaTermHistory(
      {
        ...dependencies(replayingFetch(async () => undefined)),
        runStore: createDryRunIngestRunStore(database.db),
      },
      { commit: PEOPLE_REPO_FIXTURE_COMMIT, dryRun: true },
    );
    expect(plan.counts.fetched).toBeGreaterThan(LOSING_FILE_FETCH);
    expect(plan.changes.length).toBeGreaterThan(0);

    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    const failure = await runIndianaTermHistory(
      dependencies(
        replayingFetch(async (fileNumber) => {
          if (fileNumber === plan.counts.fetched) {
            lock.lose();
          }
        }),
      ),
      { commit: PEOPLE_REPO_FIXTURE_COMMIT, dryRun: false, lockLost: lock.signal },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const row = await onlyRunRow();
    expect(row.counts).toMatchObject({
      fetched: plan.counts.fetched,
      inserted: 0,
      updated: 0,
      removed: 0,
      restored: 0,
    });
    expect(await termRows()).toEqual(before);
  });

  it('under the real lock: a terminated lock backend fails the row instead of finishing succeeded', async () => {
    const before = await termRows();
    const observed = observeLockConnection(database.pool);
    const failure = await runLockedIndianaTermHistory(
      observed.pool,
      dependencies(
        replayingFetch(async (fileNumber) => {
          if (fileNumber === LOSING_FILE_FETCH) {
            expect(
              await terminateRunLockHolder(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY),
            ).toBe(1);
            await observed.connectionLost;
          }
        }),
      ),
      { commit: PEOPLE_REPO_FIXTURE_COMMIT, dryRun: false },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const row = await onlyRunRow();
    expect(row.counts).toMatchObject({ fetched: LOSING_FILE_FETCH, inserted: 0 });
    expect(await termRows()).toEqual(before);
    expect(await runLockHolderPids(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY)).toEqual([]);
  });
});
