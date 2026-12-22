/**
 * M1-16 tester attacks on `ingest indiana` losing its run lock: a loss after the last item of a
 * step (the row must not claim success), a loss just before the people load and its deactivation
 * pass (nobody half-deactivated), secrets kept out of rows, errors and logs, a clean rerun that
 * converges on an uninterrupted run, and a quota stop mid-people (failed row, correct counts).
 * Fake Open States client; nothing touches the network.
 */
import {
  billActions,
  bills,
  ingestRuns,
  legislators,
  seedAll,
  sponsorships,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { truncateAllTables, useTestDatabase } from '@just-us/db/testing';
import { createLogger, HttpDailyBudgetExhaustedError } from '@just-us/shared';
import { asc, eq } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';
import { IngestRunLockLostError } from '../../common/errors.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
} from '../../common/testing/run-lock-loss.js';
import type { OpenStatesClient } from '../client/open-states-client.js';
import type { OpenStatesBillsQuery } from '../client/urls.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { type HarnessRunOptions, runHarnessedIngest } from '../test-support/ingest-harness.js';
import { recordedBills, recordedRosterSlice } from '../test-support/recorded-fixtures.js';
import { INDIANA_INGEST_ADVISORY_LOCK_KEY } from './run-indiana-ingest.js';

const NOW = '2026-09-27T22:00:00.000Z';
const LATER = '2026-09-27T23:00:00.000Z';
const BILLS_SCOPE = 'indiana:bills:2026';
const FULL_ROSTER = recordedRosterSlice(60);
const SHRUNK_ROSTER = recordedRosterSlice(50);
const SMALL_ROSTER_MINIMUM = 10;
const SECRET_SHAPES = /postgres(ql)?:\/\/|password|api[_-]?key/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST_TABLES: readonly PgTable[] = [
  legislators,
  terms,
  bills,
  sponsorships,
  billActions,
  votes,
  votePositions,
];

function sessionPages(query: OpenStatesBillsQuery) {
  return query.kind === 'session'
    ? [recordedBills('session-1'), recordedBills('session-2')]
    : [[] as const];
}

/** Runs `afterPeople` / `afterBills` once the client's generator has served its last page. */
function withTails(
  client: OpenStatesClient,
  hooks: { readonly afterPeople?: () => void; readonly afterBills?: () => void },
): OpenStatesClient {
  return {
    getJurisdiction: client.getJurisdiction,
    listPeople: async function* (query) {
      yield* client.listPeople(query);
      if (query.kind === 'current') {
        hooks.afterPeople?.();
      }
    },
    listBills: async function* (query) {
      yield* client.listBills(query);
      if (query.kind === 'session') {
        hooks.afterBills?.();
      }
    },
  };
}

function stableRow(row: object): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(row)
        .filter(
          ([column, value]) =>
            column !== 'createdAt' &&
            column !== 'updatedAt' &&
            !(typeof value === 'string' && UUID.test(value)),
        )
        .toSorted(([left], [right]) => (left < right ? -1 : 1)),
    ),
  );
}

describe('ingest indiana lock loss: adversarial', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  function run(
    roster: ReturnType<typeof recordedRosterSlice>,
    hooks: Parameters<typeof withTails>[1],
    extra: Partial<HarnessRunOptions> = {},
    failAtRequest?: { readonly number: number; readonly error: Error },
  ) {
    return runHarnessedIngest(database.db, {
      now: NOW,
      flags: { full: true, session: '2026' },
      minimumRosterSize: SMALL_ROSTER_MINIMUM,
      openStates: (meter) =>
        withTails(
          createFakeOpenStates(meter, {
            bills: sessionPages,
            currentPeople: roster,
            knownPeople: [],
            ...(failAtRequest === undefined ? {} : { failAtRequest }),
          }).client,
          hooks,
        ),
      ...extra,
    });
  }

  function runRows() {
    return database.db
      .select({
        scope: ingestRuns.scope,
        status: ingestRuns.status,
        error: ingestRuns.error,
        counts: ingestRuns.counts,
        watermark: ingestRuns.watermark,
      })
      .from(ingestRuns)
      .orderBy(asc(ingestRuns.startedAt));
  }

  async function digests(): Promise<readonly (readonly string[])[]> {
    return Promise.all(
      DIGEST_TABLES.map(async (table) => {
        const rows: readonly object[] = await database.db.select().from(table);
        return rows.map(stableRow).toSorted();
      }),
    );
  }

  it('lock lost after the last bill: the bills row is failed with no watermark, never succeeded', async () => {
    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    const failure = await run(
      FULL_ROSTER,
      { afterBills: lock.lose },
      { lockLost: lock.signal },
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const bills = (await runRows()).find((row) => row.scope === BILLS_SCOPE);
    expect(bills?.status).toBe('failed');
    expect(bills?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    expect(bills?.watermark).toBeNull();
  });

  it('lock lost after the last person, before the load: nobody loaded, nobody deactivated, row failed', async () => {
    // A first run loads 60 legislators; the second sees a complete roster of 50 and would
    // deactivate the other ten, but loses the lock before its load.
    await run(FULL_ROSTER, {});
    const activeBefore = await database.db
      .select({ sourceId: legislators.sourceId, isActive: legislators.isActive })
      .from(legislators);
    expect(activeBefore.every((row) => row.isActive)).toBe(true);
    const termsBefore = (await digests())[1];

    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    const failure = await run(
      SHRUNK_ROSTER,
      { afterPeople: lock.lose },
      { lockLost: lock.signal, now: LATER },
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const activeAfter = await database.db
      .select({ sourceId: legislators.sourceId, isActive: legislators.isActive })
      .from(legislators);
    expect(activeAfter.every((row) => row.isActive)).toBe(true);
    expect((await digests())[1]).toEqual(termsBefore);
    const people = (await runRows()).filter((row) => row.scope === INDIANA_INGEST_SCOPES.people);
    expect(people.at(-1)?.status).toBe('failed');
    expect(people.at(-1)?.counts).toMatchObject({ deactivated: 0, inserted: 0 });

    // The clean rerun deactivates exactly the ten missing people, as an uninterrupted run would.
    await run(SHRUNK_ROSTER, {}, { now: '2026-09-27T23:30:00.000Z' });
    const inactive = await database.db
      .select({ sourceId: legislators.sourceId })
      .from(legislators)
      .where(eq(legislators.isActive, false));
    expect(inactive).toHaveLength(FULL_ROSTER.length - SHRUNK_ROSTER.length);
  });

  it('rows, thrown error and logs never carry a connection string, password or key', async () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'debug',
      destination: { write: (line: string) => lines.push(line) },
    });
    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    const failure = await run(
      FULL_ROSTER,
      { afterBills: lock.lose },
      { lockLost: lock.signal, logger },
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    expect(String((failure as Error).message)).not.toMatch(SECRET_SHAPES);
    expect((failure as IngestRunLockLostError).code).toBe('INGEST_RUN_LOCK_LOST');
    for (const row of await runRows()) {
      expect(row.error ?? '').not.toMatch(SECRET_SHAPES);
    }
    expect(lines.join('\n')).not.toMatch(SECRET_SHAPES);
    expect(lines.join('\n')).not.toContain(process.env['TEST_DATABASE_URL'] ?? '\u0000never');
  });

  it('a clean rerun after a lock-lost failure converges to the uninterrupted run (row digests)', async () => {
    const lock = createFakeRunLock(INDIANA_INGEST_ADVISORY_LOCK_KEY);
    const failure = await run(
      FULL_ROSTER,
      { afterBills: lock.lose },
      { lockLost: lock.signal },
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    await run(FULL_ROSTER, {}, { now: LATER });
    const converged = await digests();
    // Not vacuous: legislators, bills and votes were all loaded.
    expect(converged[0]?.length).toBeGreaterThan(0);
    expect(converged[2]?.length).toBeGreaterThan(0);
    const successful = (await runRows()).filter((row) => row.status === 'succeeded');
    expect(successful.some((row) => row.scope === BILLS_SCOPE && row.watermark !== null)).toBe(
      true,
    );

    await truncateAllTables(database.db);
    await seedAll(database.db);
    await run(FULL_ROSTER, {}, { now: LATER });
    expect(await digests()).toEqual(converged);
  });

  it('a quota stop mid-people: the people row is failed with the counts reached, exit 75, no bills run', async () => {
    // Request 1 jurisdiction, 2 people page 1 (50), 3 people page 2: refused.
    const { report } = await run(
      FULL_ROSTER,
      {},
      {},
      {
        number: 3,
        error: new HttpDailyBudgetExhaustedError({
          host: 'v3.openstates.org',
          limit: 250,
          used: 250,
          resetsAt: '2026-09-28T00:00:00.000Z',
        }),
      },
    );
    expect(report.exitCode).toBe(75);
    expect(report.people.status).toBe('stopped');
    const rows = await runRows();
    const people = rows.find((row) => row.scope === INDIANA_INGEST_SCOPES.people);
    expect(people?.status).toBe('failed');
    expect(people?.watermark).toBeNull();
    expect(people?.error).toMatch(/^OPENSTATES_QUOTA_STOP: client-daily-budget/);
    expect(people?.counts).toMatchObject({ fetched: 50, inserted: 0, deactivated: 0 });
    expect(rows.some((row) => row.scope === BILLS_SCOPE)).toBe(false);
    expect(await database.db.select({ id: legislators.id }).from(legislators)).toEqual([]);
  });
});
