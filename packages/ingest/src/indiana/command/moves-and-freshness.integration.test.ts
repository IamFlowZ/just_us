/**
 * M1-08 at the command level: a vote that moves between bills is logged and counted (P6), a load
 * conflict is counted by kind (S2), and the sessions step records Open States' own
 * `latest_bill_update` as `source_modified_at` (S1).
 */
import { ingestRuns, seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import type { OpenStatesBillDto } from '../client/dtos.js';
import { INDIANA_INGEST_SCOPES } from '../constants.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  recordedBill,
  recordedJurisdiction,
  recordedRosterSlice,
} from '../test-support/recorded-fixtures.js';
import { VOTE_MOVED_LOG_MESSAGE } from './bills-step.js';
import { parseLatestBillUpdate } from './sessions-step.js';

const NOW = Date.parse('2026-09-27T22:00:00.000Z');
const ROLL_CALL_231 = 'in:2026:senate:rc:231';

function isRollCall231(vote: OpenStatesBillDto['votes'][number]): boolean {
  return vote.sources.some((source) => source.url.endsWith('HB1065.231_S.pdf'));
}

/** HB 1065 without its Senate roll call 231 (synthetic: upstream moved it). */
function hb1065Without231(): OpenStatesBillDto {
  const hb1065 = recordedBill('HB 1065');
  return { ...hb1065, votes: hb1065.votes.filter((vote) => !isRollCall231(vote)) };
}

/** HB 1032 as recorded plus HB 1065's roll call 231 (synthetic: where upstream moved it). */
function hb1032With231(): OpenStatesBillDto {
  const rollCall231 = recordedBill('HB 1065').votes.find(isRollCall231);
  if (rollCall231 === undefined) {
    throw new Error('HB 1065 has Senate roll call 231');
  }
  const hb1032 = recordedBill('HB 1032');
  return { ...hb1032, votes: [...hb1032.votes, rollCall231] };
}

describe('ingest indiana: vote moves, failure kinds and upstream freshness (M1-08)', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    await seedAll(database.db);
  });

  function fullRun(pages: readonly (readonly OpenStatesBillDto[])[]) {
    runNumber += 1;
    const capturing = createCapturingLogger();
    return runHarnessedIngest(database.db, {
      now: new Date(NOW + runNumber * 60_000).toISOString(),
      flags: { full: true },
      minimumRosterSize: 10,
      logger: capturing.logger,
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: (query) => (query.kind === 'session' ? pages : [[]]),
          currentPeople: recordedRosterSlice(20),
          knownPeople: [],
        }).client,
    }).then((run) => ({ ...run, logs: capturing.records }));
  }

  it('logs and counts a vote restored under a different bill, then counts a live-key conflict by kind', async () => {
    await fullRun([[recordedBill('HB 1065')]]);

    // Upstream moves roll call 231 from HB 1065 to HB 1032: HB 1065 (newer) first, then HB 1032.
    const moved = await fullRun([[hb1065Without231(), hb1032With231()]]);
    expect(moved.report.bills.counts).toMatchObject({ votesMoved: 1, failed: 0 });
    expect(moved.report.bills.counts).not.toHaveProperty('failedByKind');
    expect(moved.logs()).toContainEqual(
      expect.objectContaining({
        level: 40,
        msg: VOTE_MOVED_LOG_MESSAGE,
        voteKey: ROLL_CALL_231,
        fromBillSourceId: recordedBill('HB 1065').id,
        toBillSourceId: recordedBill('HB 1032').id,
      }),
    );

    // HB 1065 claims it back while it is live under HB 1032: a load conflict, counted by kind.
    const conflict = await fullRun([[recordedBill('HB 1065')]]);
    expect(conflict.report.bills.counts).toMatchObject({
      failed: 1,
      failedByKind: { 'load-conflict': 1 },
    });
    expect(conflict.report.bills.counts).not.toHaveProperty('votesMoved');
    const rows = await database.db
      .select({ counts: ingestRuns.counts })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, 'indiana:bills:2026'))
      .orderBy(asc(ingestRuns.startedAt));
    expect(rows.map((row) => row.counts)).toEqual([
      expect.not.objectContaining({ votesMoved: expect.anything() }),
      expect.objectContaining({ votesMoved: 1 }),
      expect.objectContaining({ failedByKind: { 'load-conflict': 1 } }),
    ]);
  });

  it('the sessions step records latest_bill_update as source_modified_at', async () => {
    await fullRun([[]]);
    const [sessionsRun] = await database.db
      .select({ sourceModifiedAt: ingestRuns.sourceModifiedAt, status: ingestRuns.status })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, INDIANA_INGEST_SCOPES.sessions));
    expect(recordedJurisdiction().latest_bill_update).toBe('2026-09-27T11:18:12.588913+00:00');
    expect(sessionsRun).toEqual({
      status: 'succeeded',
      // Microseconds truncated to milliseconds.
      sourceModifiedAt: new Date('2026-09-27T11:18:12.588Z'),
    });
  });
});

describe('ingest indiana: a person failing its schema is counted by kind (M1-08 S2)', () => {
  const database = useTestDatabase();

  beforeEach(async () => {
    await seedAll(database.db);
  });

  it('writes failedByKind { record-schema } on the people run', async () => {
    const { report } = await runHarnessedIngest(database.db, {
      now: new Date(NOW).toISOString(),
      flags: { full: true },
      minimumRosterSize: 10,
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: () => [[]],
          currentPeople: recordedRosterSlice(20),
          knownPeople: [],
          invalidCurrentPeople: [
            { index: 20, openstatesId: 'ocd-person/broken', updatedAt: null, issues: [] },
          ],
        }).client,
    });
    expect(report.people.counts).toMatchObject({
      fetched: 21,
      failed: 1,
      failedByKind: { 'record-schema': 1 },
    });
    const [peopleRun] = await database.db
      .select({ counts: ingestRuns.counts })
      .from(ingestRuns)
      .where(eq(ingestRuns.scope, INDIANA_INGEST_SCOPES.people));
    expect(peopleRun?.counts).toMatchObject({ failedByKind: { 'record-schema': 1 } });
  });
});

describe('parseLatestBillUpdate', () => {
  it('parses Open States instants and leaves an unparseable value null with a warning', () => {
    const capturing = createCapturingLogger();
    expect(parseLatestBillUpdate('2026-10-01T08:18:12.085472+00:00', capturing.logger)).toEqual(
      new Date('2026-10-01T08:18:12.085Z'),
    );
    expect(capturing.records()).toEqual([]);
    expect(parseLatestBillUpdate('yesterday', capturing.logger)).toBeNull();
    expect(capturing.records()).toEqual([
      expect.objectContaining({ level: 40, latestBillUpdate: 'yesterday' }),
    ]);
  });
});
