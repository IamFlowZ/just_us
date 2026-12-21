/**
 * AC4, in the test tier: re-running an ingest is a no-op. Federal (members and votes, House and
 * Senate, over replayed Congress.gov, House Clerk, senate.gov and congress-legislators fixtures) and
 * Indiana (the bulk zip fixture over the replayed Open States client) each run twice: every table
 * digest but `ingest_runs`'s is identical, and the second runs insert, update, remove and restore
 * nothing.
 */
import { ingestRuns, seedAll } from '@just-us/db';
import { createHttpClient, type FetchFunction, instantClock } from '@just-us/shared';
import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFederalDependencies } from '../federal/create-federal-dependencies.js';
import { runFederalIngest } from '../federal/run-federal-ingest.js';
import { senateVotesStep } from '../federal/senate/senate-votes-federal-step.js';
import { conditionalFetch, replayFixtures } from '../federal/senate/testing/test-http.js';
import { DELEGATION_BIOGUIDE_IDS } from '../federal/testing/federal-database.js';
import {
  createReplayFetch,
  FROZEN_CLOCK,
  TEST_API_KEY,
} from '../federal/testing/federal-fixtures.js';
import { captureLogger, federalOptions } from '../federal/testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import { runHarnessedIngest } from '../indiana/test-support/ingest-harness.js';
import { BULK_TRIMMED_ARCHIVE_PATH } from '../indiana/test-support/recorded-fixtures.js';
import { readRunCounts } from './sections/ingest-runs.js';
import { readTableCounts } from './sections/table-counts.js';

const database = useIsolatedTestDatabase();
const SENATE_HOSTS: ReadonlySet<string> = new Set(['www.senate.gov', 'unitedstates.github.io']);

/** Every table's counts and digest, `ingest_runs` aside (each run adds rows there by design). */
async function dataFingerprint() {
  return (await readTableCounts(database.db)).filter((table) => table.table !== 'ingest_runs');
}

/** The ids of the ingest_runs rows so far (runs on a frozen clock share a started_at). */
async function runIds(): Promise<ReadonlySet<string>> {
  return new Set(
    (await database.db.select({ id: ingestRuns.id }).from(ingestRuns)).map((row) => row.id),
  );
}

/**
 * M2-18 U1: the loaders' SQL re-check never disagreed with the mappers in any run so far (the key
 * is written only when non-zero).
 */
async function expectNoLatestActionCorrections(): Promise<void> {
  const rows = await database.db
    .select({ scope: ingestRuns.scope, counts: ingestRuns.counts })
    .from(ingestRuns);
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.counts ?? {}, row.scope).not.toHaveProperty('latestActionsCorrected');
  }
}

/** The counts of every ingest_runs row not in `before`. */
async function runCountsSince(before: ReadonlySet<string>) {
  const rows = await database.db
    .select({
      id: ingestRuns.id,
      scope: ingestRuns.scope,
      status: ingestRuns.status,
      counts: ingestRuns.counts,
    })
    .from(ingestRuns)
    .orderBy(asc(ingestRuns.scope));
  return rows
    .filter((row) => !before.has(row.id))
    .map((row) => ({ scope: row.scope, status: row.status, counts: readRunCounts(row.counts) }));
}

function federalRun() {
  const federal = createReplayFetch();
  const senate = conditionalFetch(replayFixtures());
  const fetch: FetchFunction = (url, init) =>
    SENATE_HOSTS.has(url.hostname) ? senate(url, init) : federal.fetch(url, init);
  const http = createHttpClient({ fetch, clock: instantClock(), random: () => 0 });
  const dependencies = createFederalDependencies({
    db: database.db,
    http,
    apiKey: TEST_API_KEY,
    clock: FROZEN_CLOCK,
    logger: captureLogger().logger,
    dryRun: false,
  });
  return (only: 'members' | 'votes') =>
    runFederalIngest(
      { dependencies, database: database.db, pool: database.pool, http, senateVotesStep },
      federalOptions({ only }),
    );
}

describe('a federal re-run is a no-op (members, House and Senate votes)', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('leaves every digest unchanged and writes no insert, update, removal or restoration', async () => {
    const first = federalRun();
    expect((await first('members')).exitCode).toBe(0);
    const firstVotes = await first('votes');
    expect(firstVotes.exitCode).toBe(0);
    expect(firstVotes.steps.map((step) => step.scope)).toEqual([
      'federal:votes:119-1',
      'federal:votes:119-2',
      'federal:identifiers',
      'senate:votes:119-2',
      'senate:votes:119-1',
    ]);
    const before = await dataFingerprint();
    const runsBefore = await runIds();
    expect(before.find((table) => table.table === 'legislators')?.total).toBe(
      DELEGATION_BIOGUIDE_IDS.length,
    );

    const second = federalRun();
    expect((await second('members')).exitCode).toBe(0);
    expect((await second('votes')).exitCode).toBe(0);

    expect(await dataFingerprint()).toEqual(before);
    const rerun = await runCountsSince(runsBefore);
    expect(rerun.map((run) => run.scope)).toEqual([
      'federal:identifiers',
      'federal:members:119',
      'federal:votes:119-1',
      'federal:votes:119-2',
      'senate:votes:119-1',
      'senate:votes:119-2',
    ]);
    for (const run of rerun) {
      expect(run.status, run.scope).toBe('succeeded');
      expect(
        {
          inserted: run.counts.inserted,
          updated: run.counts.updated,
          removed: run.counts.removed,
          restored: run.counts.restored,
          failed: run.counts.failed,
          failedByKind: run.counts.failedByKind,
        },
        run.scope,
      ).toEqual({ inserted: 0, updated: 0, removed: 0, restored: 0, failed: 0, failedByKind: {} });
    }
    await expectNoLatestActionCorrections();
  });
});

describe('an Indiana re-run of the same bulk archive is a no-op', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('leaves every digest unchanged and writes no insert, update, removal or restoration', async () => {
    const first = await runHarnessedIngest(database.db, {
      now: '2026-09-28T12:00:00.000Z',
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(first.report.exitCode).toBe(0);
    expect(first.report.bills.counts.inserted).toBeGreaterThan(0);
    const before = await dataFingerprint();
    const runsBefore = await runIds();

    const second = await runHarnessedIngest(database.db, {
      now: '2026-09-28T13:00:00.000Z',
      flags: { fromBulk: BULK_TRIMMED_ARCHIVE_PATH },
    });
    expect(second.report.exitCode).toBe(0);
    expect(await dataFingerprint()).toEqual(before);
    for (const run of await runCountsSince(runsBefore)) {
      expect(run.status, run.scope).toBe('succeeded');
      expect(
        {
          inserted: run.counts.inserted,
          updated: run.counts.updated,
          removed: run.counts.removed,
          restored: run.counts.restored,
        },
        run.scope,
      ).toEqual({ inserted: 0, updated: 0, removed: 0, restored: 0 });
    }
    await expectNoLatestActionCorrections();
  });
});
