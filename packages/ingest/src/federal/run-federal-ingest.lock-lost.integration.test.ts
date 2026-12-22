/**
 * M1-16 (from the M2-18 review): `ingest federal` when its run lock is lost mid-run. Every item goes
 * through processItem, which checks the lock's signal first: the step in flight fails at its next
 * item with INGEST_RUN_LOCK_LOST and keeps its counts, no later step starts, and the run throws.
 * Replayed Congress.gov fixtures; nothing touches the network.
 */
import { bills, districts, ingestRuns, legislators, terms } from '@just-us/db';
import { eq, isNotNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { IngestRunLockLostError } from '../common/errors.js';
import {
  createFakeRunLock,
  LOCK_LOST_RUN_ERROR_PREFIX,
  observeLockConnection,
  runLockHolderPids,
  terminateRunLockHolder,
} from '../common/testing/run-lock-loss.js';
import { FEDERAL_INGEST_ADVISORY_LOCK_KEY, runFederalIngest } from './run-federal-ingest.js';
import { runBillsStep } from './steps/bills-step.js';
import { runMembersStep } from './steps/members-step.js';
import type { FederalDependencies } from './steps/step-runner.js';
import { loadRecordedMembers, seedReferenceData } from './testing/federal-database.js';
import {
  createFederalHarness,
  federalOptions,
  noSenateVotesStep,
} from './testing/federal-harness.js';
import { useIsolatedTestDatabase } from './testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();
const LOSING_MEMBER_FETCH = 2;
/** The recorded delegation: 9 House members and 2 senators. */
const DELEGATION_SIZE = 11;

/** The dependencies with `onGetMember(n)` / `onGetBill(n)` awaited before the n-th detail fetch. */
function intercepting(
  deps: FederalDependencies,
  hooks: {
    readonly onGetMember?: (fetchNumber: number) => Promise<void>;
    readonly onGetBill?: (fetchNumber: number) => Promise<void>;
  },
): FederalDependencies {
  let members = 0;
  let billDetails = 0;
  return {
    ...deps,
    congressGov: {
      ...deps.congressGov,
      getMember: async (bioguideId) => {
        members += 1;
        await hooks.onGetMember?.(members);
        return deps.congressGov.getMember(bioguideId);
      },
      getBill: async (key) => {
        billDetails += 1;
        await hooks.onGetBill?.(billDetails);
        return deps.congressGov.getBill(key);
      },
    },
  };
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
    .from(ingestRuns);
}

describe('ingest federal when the run lock is lost (M1-16)', () => {
  it('under the real lock: a terminated lock backend fails the members row at the next member; votes and bills never start', async () => {
    await seedReferenceData(database.db);
    const harness = createFederalHarness(database.db);
    const observed = observeLockConnection(database.pool);
    const deps = intercepting(harness.deps, {
      onGetMember: async (fetchNumber) => {
        if (fetchNumber === LOSING_MEMBER_FETCH) {
          expect(
            await terminateRunLockHolder(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY),
          ).toBe(1);
          await observed.connectionLost;
        }
      },
    });
    const failure = await runFederalIngest(
      {
        dependencies: deps,
        database: database.db,
        pool: observed.pool,
        http: harness.replay.http,
        senateVotesStep: noSenateVotesStep,
      },
      federalOptions({ hydrationBudget: 2 }),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IngestRunLockLostError);
    const rows = await runRows();
    expect(rows.map((row) => [row.scope, row.status])).toEqual([['federal:members:119', 'failed']]);
    const [members] = rows;
    expect(members?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    expect(members?.watermark).toBeNull();
    // The member whose fetch was in flight finished; the next one never started.
    expect(members?.counts).toMatchObject({ fetched: LOSING_MEMBER_FETCH, failed: 0 });
    expect(await runLockHolderPids(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY)).toEqual([]);
  });

  it('members step: a lock lost after the last member deactivates nobody and ends no term', async () => {
    await seedReferenceData(database.db);
    const [former] = await database.db
      .insert(legislators)
      .values({
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'P000615',
        slug: 'greg-pence',
        displayName: 'Greg Pence',
        isActive: true,
      })
      .returning({ id: legislators.id });
    const [district] = await database.db
      .select({ id: districts.id })
      .from(districts)
      .where(eq(districts.code, 'IN-CD-06'));
    await database.db.insert(terms).values({
      legislatorId: former?.id ?? '',
      districtId: district?.id ?? '',
      chamber: 'house',
      startOn: '2023-01-03',
      sourceRef: 'congress:118',
    });
    const lock = createFakeRunLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY);
    const harness = createFederalHarness(database.db);
    const deps: FederalDependencies = {
      ...intercepting(harness.deps, {
        onGetMember: async (fetchNumber) => {
          if (fetchNumber === DELEGATION_SIZE) {
            lock.lose();
          }
        },
      }),
      lockLost: lock.signal,
    };
    const report = await runMembersStep(deps, federalOptions({ only: 'members' }));

    expect(report.status).toBe('failed');
    expect(report.counts).toMatchObject({ fetched: DELEGATION_SIZE, deactivated: 0 });
    const [row] = await runRows();
    expect(row?.status).toBe('failed');
    expect(row?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    const [stillActive] = await database.db
      .select({ isActive: legislators.isActive })
      .from(legislators)
      .where(eq(legislators.sourceId, 'P000615'));
    expect(stillActive?.isActive).toBe(true);
    const [term] = await database.db
      .select({ endOn: terms.endOn })
      .from(terms)
      .where(eq(terms.legislatorId, former?.id ?? ''));
    expect(term?.endOn).toBeNull();
  });

  it('bills step: a lock lost during the first hydration stops the pool and fails the row, counts kept', async () => {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, ['B001307', 'B001299']);
    const lock = createFakeRunLock(FEDERAL_INGEST_ADVISORY_LOCK_KEY);
    const harness = createFederalHarness(database.db);
    const deps: FederalDependencies = {
      ...intercepting(harness.deps, {
        onGetBill: async (fetchNumber) => {
          if (fetchNumber === 1) {
            lock.lose();
          }
        },
      }),
      lockLost: lock.signal,
    };
    const report = await runBillsStep(deps, federalOptions({ only: 'bills', hydrationBudget: 2 }));

    expect(report.status).toBe('failed');
    expect(report.error).toMatchObject({ code: 'INGEST_RUN_LOCK_LOST' });
    const [row] = await runRows();
    expect(row?.status).toBe('failed');
    expect(row?.error?.startsWith(LOCK_LOST_RUN_ERROR_PREFIX)).toBe(true);
    // One bill hydrated (its fetch was in flight); the second never started.
    expect(row?.counts).toMatchObject({ hydrated: 1 });
    const hydrated = await database.db
      .select({ sourceId: bills.sourceId })
      .from(bills)
      .where(isNotNull(bills.detailFetchedAt));
    expect(hydrated).toHaveLength(1);
  });
});
