/**
 * M1-08 AC9 / AC13 / P1 / P6 (tester): the Indiana bills step's policies, observed from the report, the
 * `ingest_runs` row and the QA report together. A failed bill holds the watermark for at most 7 days to
 * the millisecond; a vote that moves between bills is logged once, counted once, shown by QA as a
 * warning, and a re-run sees no move; failures are counted per kind, and QA lists the kinds.
 */
import { ingestRuns, seedAll, votes } from '@just-us/db';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import { useIsolatedTestDatabase } from '../../federal/testing/isolated-test-database.js';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  recordedBill,
  recordedBills,
  recordedRosterSlice,
} from '../test-support/recorded-fixtures.js';
import { VOTE_MOVED_LOG_MESSAGE } from './bills-step.js';

const database = useIsolatedTestDatabase();
const DAY_MS = 86_400_000;
const BILLS_SCOPE = 'indiana:bills:2026';
const ROLL_CALL_231 = 'in:2026:senate:rc:231';

/** Eleven roster seats are enough: these runs are about bills. */
const ROSTER = recordedRosterSlice(20);

let runNumber = 0;

function fullRun(
  pages: readonly (readonly OpenStatesBillDto[])[],
  nowMs: number = Date.parse('2026-09-27T22:00:00.000Z') + ++runNumber * 60_000,
) {
  const capturing = createCapturingLogger();
  return runHarnessedIngest(database.db, {
    now: new Date(nowMs).toISOString(),
    flags: { full: true },
    minimumRosterSize: 10,
    logger: capturing.logger,
    openStates: (meter) =>
      createFakeOpenStates(meter, {
        bills: (query) => (query.kind === 'session' ? pages : [[]]),
        currentPeople: ROSTER,
        knownPeople: [],
      }).client,
  }).then((run) => ({ ...run, logs: capturing.records }));
}

async function billsRuns() {
  return database.db
    .select()
    .from(ingestRuns)
    .where(eq(ingestRuns.scope, BILLS_SCOPE))
    .orderBy(asc(ingestRuns.startedAt));
}

describe('the 7-day hold cap on the Indiana bills scope, to the millisecond', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  /** The first two recorded pages with SB 67's roll call attributed to no chamber (it fails to load). */
  function pagesWithBrokenSb67() {
    const [firstPage, secondPage] = [recordedBills('session-1'), recordedBills('session-2')];
    const sb67 = firstPage.find((bill) => bill.identifier === 'SB 67');
    const newest = firstPage.find((bill) => bill.identifier === 'SB 246');
    if (sb67 === undefined || newest === undefined) {
      throw new Error('SB 67 and SB 246 are on the first recorded page');
    }
    const broken = firstPage.map((bill) =>
      bill === sb67
        ? {
            ...bill,
            votes: bill.votes.map((vote) => ({
              ...vote,
              organization: { ...vote.organization, classification: 'executive' },
            })),
          }
        : bill,
    );
    return { sb67, newest, pages: [broken, secondPage] as const };
  }

  it('is held at exactly 7 days and expires 1 ms later', async () => {
    const { sb67, newest, pages } = pagesWithBrokenSb67();
    const failedAt = Date.parse(sb67.updated_at);

    const atCap = await fullRun(pages, failedAt + 7 * DAY_MS);
    expect(atCap.report.bills.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'vote-chamber': 1 },
    });
    expect(atCap.report.bills.counts).not.toHaveProperty('holdsExpired');
    // Held at the failed bill's own update instant, not advanced to the newest bill seen.
    expect(atCap.report.bills.watermark).toBe(sb67.updated_at);

    const pastCap = await fullRun(pages, failedAt + 7 * DAY_MS + 1);
    expect(pastCap.report.bills.counts).toMatchObject({
      failed: 1,
      holdsExpired: 1,
      failedByKind: { 'vote-chamber': 1 },
    });
    expect(pastCap.report.bills.watermark).toBe(newest.updated_at);
    expect(pastCap.logs()).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: 'watermark hold expired',
        scope: BILLS_SCOPE,
        holds: [{ key: sb67.id, at: new Date(failedAt).toISOString() }],
      }),
    );
    const rows = await billsRuns();
    expect(rows.at(-1)?.counts).toMatchObject({
      holdsExpired: 1,
      holdsExpiredOldestAt: new Date(failedAt).toISOString(),
      expiredHolds: [{ key: sb67.id, at: new Date(failedAt).toISOString() }],
    });
    // A --full run covers the whole session (§12 (a)): no retried-key list.
    expect(rows.at(-1)?.counts).not.toHaveProperty('retriedKeys');
    expect(rows.at(-1)?.watermark?.toISOString()).toBe(new Date(newest.updated_at).toISOString());
  }, 120_000);

  it('QA shows the failure by kind and the expired hold as warnings, never as a failed check', async () => {
    const { sb67, pages } = pagesWithBrokenSb67();
    await fullRun(pages, Date.parse(sb67.updated_at) + 30 * DAY_MS);
    const report = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse(sb67.updated_at) + 31 * DAY_MS },
    });
    const check = (id: string) => report.checks.find((entry) => entry.id === id);
    expect(check('failed-items')).toMatchObject({ status: 'warn' });
    expect(check('failed-items')?.observed).toContain(
      'indiana:bills:2026: failed 1 (vote-chamber 1)',
    );
    expect(check('expired-watermark-holds')).toMatchObject({ status: 'warn' });
    expect(check('expired-watermark-holds')?.observed).toContain('indiana:bills:2026: 1');
    expect(check('latest-runs-succeeded')?.status).toBe('pass');
    expect(
      report.checks.filter((entry) => entry.status === 'fail').map((entry) => entry.id),
    ).not.toContain('failed-items');
  }, 120_000);
});

describe('a vote that moves between bills (P6), end to end', () => {
  beforeEach(async () => {
    await seedAll(database.db);
  });

  const isRollCall231 = (vote: OpenStatesBillDto['votes'][number]): boolean =>
    vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf'));

  function hb1065Without231(): OpenStatesBillDto {
    const hb1065 = recordedBill('HB 1065');
    return { ...hb1065, votes: hb1065.votes.filter((vote) => !isRollCall231(vote)) };
  }

  function hb1032With231(): OpenStatesBillDto {
    const moved = recordedBill('HB 1065').votes.find(isRollCall231);
    if (moved === undefined) {
      throw new Error('HB 1065 has roll call 231');
    }
    const hb1032 = recordedBill('HB 1032');
    return { ...hb1032, votes: [...hb1032.votes, moved] };
  }

  it('is logged once, counted once, restored with its positions under the new bill, and gone on the next run', async () => {
    await fullRun([[recordedBill('HB 1065'), recordedBill('HB 1032')]]);
    const [original] = await database.db
      .select({ id: votes.id, billId: votes.billId })
      .from(votes)
      .where(eq(votes.sourceId, ROLL_CALL_231));
    expect(original?.billId).not.toBeNull();

    // Upstream moves roll call 231 from HB 1065 to HB 1032. HB 1065 is processed first: the vote
    // vanishes there (marked removed), then HB 1032 lists it (a move, not a conflict).
    const moved = await fullRun([[hb1065Without231(), hb1032With231()]]);
    expect(moved.report.bills.counts).toMatchObject({ votesMoved: 1, failed: 0 });
    expect(moved.logs().filter((line) => line['msg'] === VOTE_MOVED_LOG_MESSAGE)).toEqual([
      expect.objectContaining({
        level: 40,
        voteKey: ROLL_CALL_231,
        fromBillSourceId: recordedBill('HB 1065').id,
        toBillSourceId: recordedBill('HB 1032').id,
      }),
    ]);
    const [after] = await database.db
      .select({ id: votes.id, billId: votes.billId, removedAt: votes.removedAt })
      .from(votes)
      .where(eq(votes.sourceId, ROLL_CALL_231));
    // The same row (its id never changes), live again under the other bill.
    expect(after?.id).toBe(original?.id);
    expect(after?.removedAt).toBeNull();
    expect(after?.billId).not.toBe(original?.billId);

    // QA surfaces it: the warning names the scope and the count.
    const qa = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse('2026-09-28T00:00:00Z') },
    });
    const check = qa.checks.find((entry) => entry.id === 'indiana-votes-moved');
    expect(check).toMatchObject({ status: 'warn' });
    expect(check?.observed).toContain('1 moves');
    expect(check?.observed).toContain(BILLS_SCOPE);

    // Nothing moves on the next run: the vote is already where upstream says, and the count is absent.
    const again = await fullRun([[hb1065Without231(), hb1032With231()]]);
    expect(again.report.bills.counts).not.toHaveProperty('votesMoved');
    expect(again.logs().filter((line) => line['msg'] === VOTE_MOVED_LOG_MESSAGE)).toEqual([]);
    const rows = await billsRuns();
    expect(rows.map((row) => (row.counts as Record<string, unknown>)['votesMoved'] ?? 0)).toEqual([
      0, 1, 0,
    ]);
    // Σ votesMoved over all runs still says 1: the QA total is all-time (design §1.6).
    const later = await collectQaReport({
      db: database.db,
      clock: { now: () => Date.parse('2026-09-29T00:00:00Z') },
    });
    expect(later.runs.find((run) => run.scope === BILLS_SCOPE)?.votesMovedTotal).toBe(1);
  }, 120_000);

  it('a roll call live under another bill is a load-conflict by kind, not a move', async () => {
    await fullRun([[recordedBill('HB 1065'), recordedBill('HB 1032')]]);
    // HB 1032 claims HB 1065's live roll call 231: refused, counted per kind, and HB 1065 keeps it.
    const conflicting = await fullRun([[recordedBill('HB 1065'), hb1032With231()]]);
    expect(conflicting.report.bills.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'load-conflict': 1 },
    });
    expect(conflicting.report.bills.counts).not.toHaveProperty('votesMoved');
    const [stillThere] = await database.db
      .select({ removedAt: votes.removedAt })
      .from(votes)
      .where(eq(votes.sourceId, ROLL_CALL_231));
    expect(stillThere?.removedAt).toBeNull();
  }, 120_000);
});
