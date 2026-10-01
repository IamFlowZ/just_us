import {
  billActions,
  bills,
  billVersions,
  ingestRuns,
  legislatorIdentifiers,
  legislators,
  sponsorships,
  summaries,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withTryAdvisoryLock } from '../common/advisory-lock.js';
import { IngestAlreadyRunningError } from '../common/errors.js';
import { EMPTY_FEDERAL_RUN_COUNTS } from '../common/item-results.js';
import { billUrl } from './congress-gov/congress-gov-urls.js';
import {
  EXIT_CODES,
  FEDERAL_INGEST_ADVISORY_LOCK_KEY,
  type FederalIngestEnvironment,
  runFederalIngest,
} from './run-federal-ingest.js';
import {
  notWiredSenateVotesStep,
  SENATE_VOTES_NOT_WIRED_MESSAGE,
  type SenateVotesStep,
} from './senate-step.js';
import { seedReferenceData, snapshotTable } from './testing/federal-database.js';
import { createFederalHarness, federalOptions } from './testing/federal-harness.js';
import { useIsolatedTestDatabase } from './testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();
const ALL_TABLES = [
  legislators,
  legislatorIdentifiers,
  terms,
  bills,
  sponsorships,
  billActions,
  billVersions,
  summaries,
  votes,
  votePositions,
  ingestRuns,
] as const;

function environment(
  harness: ReturnType<typeof createFederalHarness>,
  senateVotesStep: SenateVotesStep = notWiredSenateVotesStep,
): FederalIngestEnvironment {
  return {
    dependencies: harness.deps,
    database: database.db,
    pool: database.pool,
    http: harness.replay.http,
    senateVotesStep,
  };
}

describe('runFederalIngest (AC6)', () => {
  it('runs members → votes → bills, writes one ingest_runs row per scope, and exits 3 when one bill fails', async () => {
    await seedReferenceData(database.db);
    const faults = new Map([[billUrl({ congress: 119, type: 'hjres', number: 210 }).href, 500]]);
    const harness = createFederalHarness(database.db, { faults });
    const report = await runFederalIngest(
      environment(harness),
      federalOptions({ hydrationBudget: 2 }),
    );
    expect(report.steps.map((step) => [step.scope, step.status])).toEqual([
      ['federal:members:119', 'succeeded'],
      ['federal:votes:119-1', 'succeeded'],
      ['federal:votes:119-2', 'succeeded'],
      ['federal:bills:119', 'succeeded'],
    ]);
    expect(report.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
    const billsStep = report.steps[3];
    expect(billsStep?.counts).toMatchObject({ hydrated: 1, failed: 1 });
    const runs = await database.db.select().from(ingestRuns);
    expect(runs.map((run) => run.scope).toSorted()).toEqual([
      'federal:bills:119',
      'federal:members:119',
      'federal:votes:119-1',
      'federal:votes:119-2',
    ]);
    expect(
      runs.every(
        (run) => run.status === 'succeeded' && run.watermark !== null && run.finishedAt !== null,
      ),
    ).toBe(true);
    const billsRun = runs.find((run) => run.scope === 'federal:bills:119');
    expect(billsRun?.counts).toMatchObject({ failed: 1, hydrated: 1, restored: 0, removed: 0 });
    expect(harness.logs().some((line) => line['msg'] === SENATE_VOTES_NOT_WIRED_MESSAGE)).toBe(
      true,
    );
    const [hr3424] = await database.db
      .select({ detailFetchedAt: bills.detailFetchedAt })
      .from(bills)
      .where(eq(bills.sourceId, '119-hr-3424'));
    expect(hr3424?.detailFetchedAt).not.toBeNull();
  });

  it('refuses a concurrent run before writing anything', async () => {
    await seedReferenceData(database.db);
    const failure = await withTryAdvisoryLock(database.pool, FEDERAL_INGEST_ADVISORY_LOCK_KEY, () =>
      runFederalIngest(
        environment(createFederalHarness(database.db)),
        federalOptions({ only: 'members' }),
      ).catch((error: unknown) => error),
    );
    expect(failure).toBeInstanceOf(IngestAlreadyRunningError);
    expect(await database.db.select().from(ingestRuns)).toEqual([]);
  });

  it('marks runs a killed process left running as failed/abandoned', async () => {
    await seedReferenceData(database.db);
    await database.db
      .insert(ingestRuns)
      .values({ source: 'congress_gov', scope: 'federal:bills:119', status: 'running' });
    await runFederalIngest(
      environment(createFederalHarness(database.db)),
      federalOptions({ only: 'members' }),
    );
    const [abandoned] = await database.db
      .select()
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'federal:bills:119'));
    expect(abandoned).toMatchObject({ status: 'failed', error: 'abandoned' });
  });

  it('writes nothing in a dry run: every table is identical and no ingest_runs row is added', async () => {
    await seedReferenceData(database.db);
    await runFederalIngest(
      environment(createFederalHarness(database.db)),
      federalOptions({ only: 'members' }),
    );
    const before = await Promise.all(ALL_TABLES.map((table) => snapshotTable(database.db, table)));
    const harness = createFederalHarness(database.db, { dryRun: true });
    const report = await runFederalIngest(
      environment(harness),
      federalOptions({ dryRun: true, hydrationBudget: 1 }),
    );
    expect(await Promise.all(ALL_TABLES.map((table) => snapshotTable(database.db, table)))).toEqual(
      before,
    );
    expect(report.steps.map((step) => step.status)).toEqual([
      'succeeded',
      'succeeded',
      'succeeded',
      'succeeded',
    ]);
    expect(report.steps[0]?.counts).toMatchObject({ unchanged: 11 });
    expect(report.steps[3]?.counts.inserted).toBeGreaterThan(0);
  });

  it('folds the Senate step’s reports into the exit code, and a throwing Senate step fails the run', async () => {
    await seedReferenceData(database.db);
    const failedSenate: SenateVotesStep = () =>
      Promise.resolve({
        reports: [
          {
            scope: 'senate:votes:119-2',
            status: 'failed',
            since: undefined,
            counts: EMPTY_FEDERAL_RUN_COUNTS,
            watermark: null,
            error: null,
          },
        ],
      });
    const withFailed = await runFederalIngest(
      environment(createFederalHarness(database.db), failedSenate),
      federalOptions({ only: 'votes' }),
    );
    expect(withFailed.steps.map((step) => step.scope)).toEqual([
      'federal:votes:119-1',
      'federal:votes:119-2',
      'senate:votes:119-2',
    ]);
    expect(withFailed.exitCode).toBe(EXIT_CODES.stepFailed);
    const throwing: SenateVotesStep = () => Promise.reject(new Error('no lis identifiers'));
    const withThrow = await runFederalIngest(
      environment(createFederalHarness(database.db), throwing),
      federalOptions({ only: 'votes' }),
    );
    expect(withThrow.steps.at(-1)).toMatchObject({
      scope: 'senate:votes',
      status: 'failed',
      error: { message: 'no lis identifiers' },
    });
    expect(withThrow.exitCode).toBe(EXIT_CODES.stepFailed);
  });
});
