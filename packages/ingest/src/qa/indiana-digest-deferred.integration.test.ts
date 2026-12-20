/**
 * M2-13: a bill whose digest arrives before any version (M2-11 outcome `deferred`) is counted and
 * named by QA, and warns; it never fails `indiana-digest-coverage`. Once a run sees a version the
 * digest is attached and the deferred count returns to 0; a bill with a live version and no current
 * digest still fails. Recorded SB 2 throughout: run 1 serves it with its versions trimmed away.
 */
import { bills, billVersions, seedAll, summaries } from '@just-us/db';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { useIsolatedTestDatabase } from '../federal/testing/isolated-test-database.js';
import type { OpenStatesBillDto } from '../indiana/client/dtos.js';
import { createFakeOpenStates } from '../indiana/test-support/fake-open-states.js';
import { runHarnessedIngest } from '../indiana/test-support/ingest-harness.js';
import { recordedBills, recordedRosterSlice } from '../indiana/test-support/recorded-fixtures.js';
import { collectQaReport } from './collect-qa-report.js';
import type { QaCheckStatus, QaReport } from './qa-report.js';

const database = useIsolatedTestDatabase();

/** Twenty roster seats are enough: these runs are about one bill's digest. */
const ROSTER = recordedRosterSlice(20);
const FIRST_RUN_AT = Date.parse('2026-09-27T22:00:00.000Z');
const MINUTE_MS = 60_000;

function recordedSb2(): OpenStatesBillDto {
  const bill = recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2');
  if (bill === undefined) {
    throw new Error('SB 2 is on the recorded updated-since page');
  }
  return bill;
}

function fullRunServing(bill: OpenStatesBillDto, runNumber: number) {
  return runHarnessedIngest(database.db, {
    now: new Date(FIRST_RUN_AT + runNumber * MINUTE_MS).toISOString(),
    flags: { full: true },
    minimumRosterSize: 10,
    openStates: (meter) =>
      createFakeOpenStates(meter, {
        bills: (query) => (query.kind === 'session' ? [[bill]] : [[]]),
        currentPeople: ROSTER,
        knownPeople: [],
      }).client,
  });
}

async function collect(): Promise<QaReport> {
  return collectQaReport({
    db: database.db,
    clock: { now: () => FIRST_RUN_AT + 10 * MINUTE_MS },
  });
}

function digestCheckStatus(report: QaReport): QaCheckStatus | undefined {
  return report.checks.find((check) => check.id === 'indiana-digest-coverage')?.status;
}

async function lsaRowsOfSb2(): Promise<readonly { id: string; isCurrent: boolean }[]> {
  return database.db
    .select({ id: summaries.id, isCurrent: summaries.isCurrent })
    .from(summaries)
    .innerJoin(billVersions, eq(billVersions.id, summaries.billVersionId))
    .innerJoin(bills, eq(bills.id, billVersions.billId))
    .where(and(eq(bills.identifier, 'SB 2'), eq(summaries.generator, 'lsa')));
}

describe('deferred digests in QA (M2-13)', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('lists a digest without a version as deferred (warn), attaches it once a version arrives, and still fails a live-version bill without one', async () => {
    const withVersions = recordedSb2();
    expect(withVersions.versions.length).toBeGreaterThan(0);

    // Run 1: upstream has the digest but no version yet.
    const first = await fullRunServing({ ...withVersions, versions: [] }, 1);
    expect(first.report.bills.status).toBe('succeeded');
    expect(first.report.bills.counts).toMatchObject({ digestsUnattached: 1, digestsInserted: 0 });
    expect(await lsaRowsOfSb2()).toEqual([]);
    const deferredReport = await collect();
    expect(deferredReport.digests).toHaveLength(1);
    expect(deferredReport.digests[0]).toMatchObject({
      sourceDigestDeferred: 1,
      sourceDigestNotCurrent: 0,
      examples: { sourceDigestDeferred: ['SB 2'], sourceDigestNotCurrent: [] },
    });
    expect(digestCheckStatus(deferredReport)).toBe('warn');
    const eligibleWithDigestBefore = deferredReport.digests[0]?.eligibleWithCurrentDigest ?? -1;

    // Run 2: the recorded bill as it is, versions included.
    const second = await fullRunServing(withVersions, 2);
    expect(second.report.bills.status).toBe('succeeded');
    expect(second.report.bills.counts).toMatchObject({ digestsInserted: 1, digestsUnattached: 0 });
    const attachedReport = await collect();
    expect(attachedReport.digests[0]).toMatchObject({
      sourceDigestDeferred: 0,
      sourceDigestNotCurrent: 0,
      eligibleWithCurrentDigest: eligibleWithDigestBefore + 1,
      examples: { sourceDigestDeferred: [], sourceDigestNotCurrent: [] },
    });
    expect(digestCheckStatus(attachedReport)).toBe('pass');

    // The digest made non-current on a bill that has live versions: a loader defect, still a failure.
    const rows = await lsaRowsOfSb2();
    expect(rows.filter((row) => row.isCurrent)).toHaveLength(1);
    await database.db
      .update(summaries)
      .set({ isCurrent: false })
      .where(
        eq(summaries.id, rows.find((row) => row.isCurrent)?.id ?? 'no current lsa row on SB 2'),
      );
    const brokenReport = await collect();
    expect(brokenReport.digests[0]).toMatchObject({
      sourceDigestDeferred: 0,
      sourceDigestNotCurrent: 1,
      examples: { sourceDigestDeferred: [], sourceDigestNotCurrent: ['SB 2'] },
    });
    expect(digestCheckStatus(brokenReport)).toBe('fail');
  });
});
