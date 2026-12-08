/**
 * M1-09 R1 / R2 through `ingest indiana` (M1-13 design §11): the run-level advisory lock and the
 * `indiana:` family sweep it makes safe. A fake Open States client; nothing touches the network.
 */
import { ingestRuns, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { withTryAdvisoryLock } from '../../common/advisory-lock.js';
import { IngestAlreadyRunningError } from '../../common/errors.js';
import { ABANDONED_RUN_ERROR } from '../../common/ingest-run-store.js';
import type { OpenStatesBillsQuery } from '../client/urls.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import { recordedBills, recordedRosterSlice } from '../test-support/recorded-fixtures.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';

const NOW = '2026-09-27T22:00:00.000Z';
const SMALL_ROSTER = recordedRosterSlice(20);

function sessionPages(query: OpenStatesBillsQuery) {
  return query.kind === 'session' || query.kind === 'updated-since'
    ? [recordedBills('session-1'), recordedBills('session-2')]
    : [[]];
}

describe('ingest indiana: the run-level lock (M1-09 R1, R2)', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  function lockedRun(flags: Readonly<Record<string, unknown>>) {
    return runHarnessedIngest(database.db, {
      now: NOW,
      flags,
      minimumRosterSize: 10,
      pool: database.pool,
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: sessionPages,
          currentPeople: SMALL_ROSTER,
          knownPeople: [],
        }).client,
    });
  }

  it('a second run fails fast while the lock is held, and writes no ingest_runs row', async () => {
    const failure = await withTryAdvisoryLock(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY, () =>
      lockedRun({ full: true }).catch((error: unknown) => error),
    );
    expect(failure).toBeInstanceOf(IngestAlreadyRunningError);
    expect(failure).toMatchObject({ lockKey: INDIANA_INGEST_ADVISORY_LOCK_KEY });
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
  });

  it('a dry run takes no lock, like ingest federal', async () => {
    const { report } = await withTryAdvisoryLock(
      database.pool,
      INDIANA_INGEST_ADVISORY_LOCK_KEY,
      () => lockedRun({ full: true, dryRun: true }),
    );
    expect(report.dryRun).toBe(true);
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
  });

  it('under the lock, every running Indiana row of any session is abandoned before the steps start; other sources are not', async () => {
    await database.db.insert(ingestRuns).values([
      { source: 'openstates', scope: 'indiana:bills:2025', status: 'running' },
      { source: 'openstates', scope: 'indiana:bills:2026', status: 'running' },
      { source: 'openstates', scope: 'indiana:people', status: 'running' },
      { source: 'congress_gov', scope: 'federal:bills:119', status: 'running' },
    ]);
    const { report } = await lockedRun({ full: true });
    expect(report.exitCode).toBe(0);
    const rows = await database.db.select().from(ingestRuns).orderBy(asc(ingestRuns.startedAt));
    const stale = rows.filter((row) => row.error === ABANDONED_RUN_ERROR);
    expect(stale.map((row) => row.scope).toSorted()).toEqual([
      'indiana:bills:2025',
      'indiana:bills:2026',
      'indiana:people',
    ]);
    for (const row of stale) {
      expect(row.status).toBe('failed');
    }
    expect(rows.find((row) => row.scope === 'federal:bills:119')?.status).toBe('running');
    // The run's own rows succeeded, and the lock was released: a second run proceeds.
    expect(rows.filter((row) => row.status === 'succeeded').length).toBeGreaterThan(0);
    expect((await lockedRun({})).report.exitCode).toBe(0);
  });
});
