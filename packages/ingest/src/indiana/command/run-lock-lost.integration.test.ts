/**
 * M1-16 (from the M2-18 review): `ingest indiana` when its run lock is lost mid-run. Each step checks
 * the lock's signal at its item boundaries: the step in flight stops at its next item, finishes its
 * `ingest_runs` row `failed` with INGEST_RUN_LOCK_LOST and the counts reached so far, the error
 * propagates, and no later step starts. A fake Open States client; nothing touches the network.
 */
import { bills, ingestRuns, legislators, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { INGEST_ERROR_CODES, IngestRunLockLostError } from '../../common/errors.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
  observeLockConnection,
  runLockHolderPids,
  terminateRunLockHolder,
} from '../../common/testing/run-lock-loss.js';
import type { OpenStatesClient } from '../client/open-states-client.js';
import type { OpenStatesBillsQuery } from '../client/urls.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import {
  createFakeOpenStates,
  type FakeOpenStatesOptions,
} from '../test-support/fake-open-states.js';
import { type HarnessRunOptions, runHarnessedIngest } from '../test-support/ingest-harness.js';
import { recordedBills, recordedRosterSlice } from '../test-support/recorded-fixtures.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';

const NOW = '2026-09-27T22:00:00.000Z';
const BILLS_SCOPE = 'indiana:bills:2026';
/** 60 legislators: two people pages of 50 and 10, so the people step can stop between them. */
const TWO_PAGE_ROSTER = recordedRosterSlice(60);
const SMALL_ROSTER_MINIMUM = 10;
const FIRST_BILLS_PAGE = recordedBills('session-1');

function sessionPages(query: OpenStatesBillsQuery) {
  return query.kind === 'session' ? [FIRST_BILLS_PAGE, recordedBills('session-2')] : [[] as const];
}

/**
 * Calls `onPage(n)` before handing the step its n-th response, counted across every call (the
 * jurisdiction is 1): the step has finished every item of the earlier responses by then.
 */
function interceptPages(
  client: OpenStatesClient,
  onPage: (pageNumber: number) => Promise<void>,
): OpenStatesClient {
  let served = 0;
  const next = async (): Promise<void> => {
    served += 1;
    await onPage(served);
  };
  return {
    getJurisdiction: async () => {
      const jurisdiction = await client.getJurisdiction();
      await next();
      return jurisdiction;
    },
    listPeople: async function* (query) {
      for await (const page of client.listPeople(query)) {
        await next();
        yield page;
      }
    },
    listBills: async function* (query) {
      for await (const page of client.listBills(query)) {
        await next();
        yield page;
      }
    },
  };
}

describe('ingest indiana when the run lock is lost (M1-16)', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  /** A full run whose fake client calls `onPage` before each response. */
  function run(
    onPage: (pageNumber: number) => Promise<void>,
    extra: Partial<HarnessRunOptions>,
    fake: FakeOpenStatesOptions = {},
  ) {
    return runHarnessedIngest(database.db, {
      now: NOW,
      flags: { full: true, session: '2026' },
      minimumRosterSize: SMALL_ROSTER_MINIMUM,
      openStates: (meter) =>
        interceptPages(
          createFakeOpenStates(meter, {
            bills: sessionPages,
            currentPeople: TWO_PAGE_ROSTER,
            knownPeople: [],
            ...fake,
          }).client,
          onPage,
        ),
      ...extra,
    });
  }

  /** The unlocked core with a fake run lock lost just before the `losingPage`-th response. */
  async function runLosingLockAt(
    losingPage: number,
    fake: FakeOpenStatesOptions = {},
  ): Promise<unknown> {
    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    return run(
      async (pageNumber) => {
        if (pageNumber === losingPage) {
          lock.lose();
        }
      },
      { lockLost: lock.signal },
      fake,
    ).catch((error: unknown) => error);
  }

  function runRows() {
    return database.db
      .select({
        scope: ingestRuns.scope,
        status: ingestRuns.status,
        error: ingestRuns.error,
        counts: ingestRuns.counts,
        finishedAt: ingestRuns.finishedAt,
      })
      .from(ingestRuns)
      .orderBy(asc(ingestRuns.startedAt));
  }

  function expectLockLostRow(row: { readonly status: string; readonly error: string | null }) {
    expect(row.status).toBe('failed');
    expect(row.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    // The message names the lock key only: never a connection string or credentials.
    expect(row.error).not.toMatch(/postgres(ql)?:\/\/|password/i);
  }

  it('sessions: stops before the session-list transaction; no later step starts', async () => {
    const failure = await runLosingLockAt(1);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect((failure as IngestRunLockLostError).code).toBe(INGEST_ERROR_CODES.INGEST_RUN_LOCK_LOST);
    const rows = await runRows();
    expect(rows.map((row) => row.scope)).toEqual([INDIANA_INGEST_SCOPES.sessions]);
    const [sessions] = rows;
    if (sessions === undefined) {
      throw new Error('the sessions row is missing');
    }
    expectLockLostRow(sessions);
    expect(sessions.finishedAt).not.toBeNull();
    expect(sessions.counts).toMatchObject({ apiRequests: 1, inserted: 0 });
  });

  it('people: stops at the next legislator, keeps the fetched count, loads and deactivates nobody', async () => {
    // 1 jurisdiction, 2 people page 1 (50), 3 people page 2: lost before its first person.
    const failure = await runLosingLockAt(3);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const rows = await runRows();
    expect(rows.map((row) => [row.scope, row.status])).toEqual([
      [INDIANA_INGEST_SCOPES.sessions, 'succeeded'],
      [INDIANA_INGEST_SCOPES.people, 'failed'],
    ]);
    const people = rows[1];
    if (people === undefined) {
      throw new Error('the people row is missing');
    }
    expectLockLostRow(people);
    expect(people.counts).toMatchObject({ fetched: 50, inserted: 0, deactivated: 0 });
    expect(await database.db.select({ id: legislators.id }).from(legislators)).toEqual([]);
  });

  it('people: a mid-roster stop records failedByKind summing to failed (M1-08 S2)', async () => {
    const failure = await runLosingLockAt(3, {
      invalidCurrentPeople: [
        { index: 50, openstatesId: 'ocd-person/broken', updatedAt: null, issues: [] },
      ],
    });
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const people = (await runRows()).find((row) => row.scope === INDIANA_INGEST_SCOPES.people);
    expect(people?.status).toBe('failed');
    expect(people?.counts).toMatchObject({
      fetched: 51,
      failed: 1,
      failedByKind: { 'record-schema': 1 },
    });
  });

  it('bills: stops at the next bill, keeps the first page loaded and counted, writes no watermark', async () => {
    // 1 jurisdiction, 2 people (60, one page per 50: pages 2 and 3), 4 bills page 1, 5 bills page 2.
    const failure = await runLosingLockAt(5);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const rows = await runRows();
    expect(rows.map((row) => [row.scope, row.status])).toEqual([
      [INDIANA_INGEST_SCOPES.sessions, 'succeeded'],
      [INDIANA_INGEST_SCOPES.people, 'succeeded'],
      [BILLS_SCOPE, 'failed'],
    ]);
    const billsRow = rows[2];
    if (billsRow === undefined) {
      throw new Error('the bills row is missing');
    }
    expectLockLostRow(billsRow);
    expect(billsRow.counts).toMatchObject({ fetched: FIRST_BILLS_PAGE.length });
    const loaded = await database.db.select({ sourceId: bills.sourceId }).from(bills);
    expect(loaded.map((row) => row.sourceId).toSorted()).toEqual(
      [...new Set(FIRST_BILLS_PAGE.map((bill) => bill.id))].toSorted(),
    );
    // No watermark from a run that lost its lock.
    const [watermarked] = await database.db
      .select({ watermark: ingestRuns.watermark })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, BILLS_SCOPE));
    expect(watermarked?.watermark).toBeNull();
  });

  it('under the real lock: a terminated lock backend fails the bills row and the run, and frees the lock', async () => {
    const observed = observeLockConnection(database.pool);
    const failure = await run(
      async (pageNumber) => {
        if (pageNumber === 5) {
          expect(
            await terminateRunLockHolder(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY),
          ).toBe(1);
          await observed.connectionLost;
        }
      },
      { pool: observed.pool },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const rows = await runRows();
    expect(rows.map((row) => [row.scope, row.status])).toEqual([
      [INDIANA_INGEST_SCOPES.sessions, 'succeeded'],
      [INDIANA_INGEST_SCOPES.people, 'succeeded'],
      [BILLS_SCOPE, 'failed'],
    ]);
    const billsRow = rows[2];
    if (billsRow === undefined) {
      throw new Error('the bills row is missing');
    }
    expectLockLostRow(billsRow);
    expect(billsRow.counts).toMatchObject({ fetched: FIRST_BILLS_PAGE.length });
    expect(await runLockHolderPids(database.pool, INDIANA_INGEST_ADVISORY_LOCK_KEY)).toEqual([]);
  });
});
