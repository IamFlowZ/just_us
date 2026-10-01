/**
 * Acceptance tests for `runFederalIngest`'s Senate seam and exit-code contract (category 3, and AC6),
 * independent of the implementer's own tests: an injected Senate step that throws must produce a
 * failed `senate:votes` report and exit code 1 without aborting the other steps in the same run, and
 * the exit code otherwise follows the documented 0 / 1 / 3 matrix.
 */
import { ingestRuns, legislators } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import { memberUrl, stateMembersUrl } from './congress-gov/congress-gov-urls.js';
import {
  EXIT_CODES,
  type FederalIngestEnvironment,
  runFederalIngest,
} from './run-federal-ingest.js';
import type { SenateVotesStep } from './senate-step.js';
import { seedReferenceData } from './testing/federal-database.js';
import { createFederalHarness, federalOptions } from './testing/federal-harness.js';
import { useIsolatedTestDatabase } from './testing/isolated-test-database.js';

const database = useIsolatedTestDatabase();

function environment(
  harness: ReturnType<typeof createFederalHarness>,
  senateVotesStep: SenateVotesStep,
): FederalIngestEnvironment {
  return {
    dependencies: harness.deps,
    database: database.db,
    pool: database.pool,
    http: harness.replay.http,
    senateVotesStep,
  };
}

const THROWING_SENATE_STEP: SenateVotesStep = () =>
  Promise.reject(new Error('senate.gov crosswalk is unavailable'));

describe('runFederalIngest: an injected Senate step that throws', () => {
  it('produces a failed senate:votes report and exit code 1, without aborting the members or bills steps', async () => {
    await seedReferenceData(database.db);
    const harness = createFederalHarness(database.db);
    const report = await runFederalIngest(
      environment(harness, THROWING_SENATE_STEP),
      federalOptions({ hydrationBudget: 0 }),
    );

    const senateReport = report.steps.find((step) => step.scope === 'senate:votes');
    expect(senateReport).toMatchObject({
      status: 'failed',
      error: { message: 'senate.gov crosswalk is unavailable' },
    });
    expect(report.exitCode).toBe(EXIT_CODES.stepFailed);

    // The rest of the run still completed: members, both House-vote sessions, and bills all report.
    const otherScopes = report.steps
      .filter((step) => step.scope !== 'senate:votes')
      .map((step) => step.scope);
    expect(otherScopes.toSorted()).toEqual(
      [
        'federal:bills:119',
        'federal:members:119',
        'federal:votes:119-1',
        'federal:votes:119-2',
      ].toSorted(),
    );
    expect(
      report.steps
        .filter((step) => step.scope !== 'senate:votes')
        .every((step) => step.status === 'succeeded'),
    ).toBe(true);

    // The failed Senate report is not itself a database row (M1-08 owns writing it); the federal
    // steps' own rows are unaffected.
    const rows = await database.db.select({ scope: ingestRuns.scope }).from(ingestRuns);
    expect(rows.map((row) => row.scope)).not.toContain('senate:votes');
    expect(rows.map((row) => row.scope).toSorted()).toEqual(
      [
        'federal:bills:119',
        'federal:members:119',
        'federal:votes:119-1',
        'federal:votes:119-2',
      ].toSorted(),
    );
  });

  it('never lets the Senate step’s throw escape runFederalIngest itself', async () => {
    await seedReferenceData(database.db);
    const harness = createFederalHarness(database.db);
    await expect(
      runFederalIngest(
        environment(harness, THROWING_SENATE_STEP),
        federalOptions({ only: 'votes' }),
      ),
    ).resolves.toMatchObject({ exitCode: EXIT_CODES.stepFailed });
  });
});

describe('runFederalIngest: the exit-code matrix (0 / 1 / 3)', () => {
  const NOT_WIRED: SenateVotesStep = () => Promise.resolve({ reports: [] });

  it('exits 0 when every step succeeds with no failed items', async () => {
    await seedReferenceData(database.db);
    const harness = createFederalHarness(database.db);
    const report = await runFederalIngest(
      environment(harness, NOT_WIRED),
      federalOptions({ only: 'members' }),
    );
    expect(report.steps).toEqual([
      expect.objectContaining({ scope: 'federal:members:119', status: 'succeeded' }),
    ]);
    expect(report.steps[0]?.counts.failed).toBe(0);
    expect(report.exitCode).toBe(EXIT_CODES.ok);
  });

  it('exits 3 when every step succeeds but at least one item failed', async () => {
    await seedReferenceData(database.db);
    const faults = new Map([[memberUrl('C001072').href, 500]]);
    const harness = createFederalHarness(database.db, { faults });
    const report = await runFederalIngest(
      environment(harness, NOT_WIRED),
      federalOptions({ only: 'members' }),
    );
    expect(report.steps[0]).toMatchObject({ status: 'succeeded' });
    expect(report.steps[0]?.counts.failed).toBe(1);
    expect(report.exitCode).toBe(EXIT_CODES.completedWithItemFailures);
  });

  it('exits 1 when a step itself fails (the delegation list cannot be read), regardless of item counts', async () => {
    await seedReferenceData(database.db);
    const faults = new Map([
      // Members lists the whole delegation in one request; failing it fails the step outright.
      [stateMembersUrl(119, 'IN', { offset: 0, limit: 250 }).href, 400],
    ]);
    const harness = createFederalHarness(database.db, { faults });
    const report = await runFederalIngest(
      environment(harness, NOT_WIRED),
      federalOptions({ only: 'members' }),
    );
    expect(report.steps[0]).toMatchObject({ status: 'failed' });
    expect(report.exitCode).toBe(EXIT_CODES.stepFailed);
    const active = await database.db.select({ isActive: legislators.isActive }).from(legislators);
    expect(active).toEqual([]); // a step failure before any write leaves the table untouched
  });
});
