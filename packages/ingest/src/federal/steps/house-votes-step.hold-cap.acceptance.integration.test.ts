/**
 * M1-08 AC9 / P1 (tester): the 7-day hold cap on the House votes scope, through the real step over the
 * recorded Congress.gov list and member votes. A roll call whose member votes AND Clerk fallback both
 * fail is a failed item that holds the scope's watermark at the roll call's own start date, for at
 * most 7 days measured from the run's clock: exactly 7 days still holds, 1 ms later the hold expires
 * and is counted. The failure itself is never hidden.
 */
import { describe, expect, it } from 'vitest';
import { houseVoteMembersUrl } from '../congress-gov/congress-gov-urls.js';
import { clerkRollCallUrl } from '../house-clerk/house-clerk-urls.js';
import {
  DELEGATION_BIOGUIDE_IDS,
  loadRecordedMembers,
  seedReferenceData,
} from '../testing/federal-database.js';
import { frozenClockAt } from '../testing/federal-fixtures.js';
import { createFederalHarness, federalOptions } from '../testing/federal-harness.js';
import { useIsolatedTestDatabase } from '../testing/isolated-test-database.js';
import { runHouseVotesStep } from './house-votes-step.js';

const database = useIsolatedTestDatabase();
const DAY_MS = 86_400_000;
const SESSION_2_SCOPE = 'federal:votes:119-2';
/**
 * Roll call 100 of session 2 (H.R. 5103): recorded start date 2026-03-25 15:22 EDT. It is older than
 * the other recorded roll calls, so holding the watermark there visibly pulls it back from the
 * newest roll call that loaded (306, 2026-09-15 22:21 EDT).
 */
const FAILING_ROLL = 100;
const HOLD = new Date('2026-03-25T15:22:00-04:00');
const NEWEST_LOADED = new Date('2026-09-15T22:21:00-04:00');

async function runWithFailingRoll(clockAt: Date) {
  const harness = createFederalHarness(database.db, {
    clock: frozenClockAt(clockAt.toISOString()),
    faults: new Map([
      [houseVoteMembersUrl(119, 2, FAILING_ROLL).href, 500],
      [clerkRollCallUrl(2026, FAILING_ROLL).href, 500],
    ]),
  });
  const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
  const report = reports.find((candidate) => candidate.scope === SESSION_2_SCOPE);
  if (report === undefined) {
    throw new Error(`no report for ${SESSION_2_SCOPE}`);
  }
  return { report, logs: harness.logs() };
}

describe('House votes: the hold cap at its boundary', () => {
  async function arrange(): Promise<void> {
    await seedReferenceData(database.db);
    await loadRecordedMembers(database.db, DELEGATION_BIOGUIDE_IDS);
  }

  it('holds the watermark at the roll call’s start date for exactly 7 days', async () => {
    await arrange();
    const { report } = await runWithFailingRoll(new Date(HOLD.getTime() + 7 * DAY_MS));
    expect(report.status).toBe('succeeded');
    expect(report.counts.failed).toBe(1);
    expect(report.counts).not.toHaveProperty('holdsExpired');
    expect(report.watermark).toEqual(HOLD);
  }, 60_000);

  it('expires 1 ms later: counted, logged, the failure still reported, the watermark released', async () => {
    await arrange();
    const { report, logs } = await runWithFailingRoll(new Date(HOLD.getTime() + 7 * DAY_MS + 1));
    expect(report.status).toBe('succeeded');
    expect(report.counts).toMatchObject({ failed: 1, holdsExpired: 1 });
    expect(report.counts.failedByKind).toBeDefined();
    expect(report.watermark).toEqual(NEWEST_LOADED);
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: 'watermark hold expired',
        scope: SESSION_2_SCOPE,
        holds: [{ key: `119-2-${FAILING_ROLL}`, at: HOLD.toISOString() }],
      }),
    );
  }, 60_000);

  it('a roll call that loads leaves no hold and counts nothing', async () => {
    await arrange();
    const harness = createFederalHarness(database.db, {
      clock: frozenClockAt(new Date(HOLD.getTime() + 30 * DAY_MS).toISOString()),
    });
    const reports = await runHouseVotesStep(harness.deps, federalOptions({ only: 'votes' }));
    const report = reports.find((candidate) => candidate.scope === SESSION_2_SCOPE);
    expect(report?.counts).toMatchObject({ failed: 0 });
    expect(report?.counts).not.toHaveProperty('holdsExpired');
    expect(report?.counts).not.toHaveProperty('failedByKind');
  }, 60_000);
});
