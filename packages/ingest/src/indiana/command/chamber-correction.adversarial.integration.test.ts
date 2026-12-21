/**
 * M2-14 adversarial, independent of the implementer's tests: the chamber rule against terms whose
 * dates are derived (term-dates.ts), re-resolution that must never delete, idempotency over three
 * runs, and the log line's contents.
 */
import { legislators, seedAll, terms, votePositions, votes } from '@just-us/db';
import { useTestDatabase, withDeletesForbidden } from '@just-us/db/testing';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { createCapturingLogger } from '../../federal/senate/testing/database-fixtures.js';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import type { QaReport } from '../../qa/qa-report.js';
import { VOTER_CHAMBER_CORRECTED_LOG_MESSAGE } from '../constants.js';
import { readVoterDirectoryEntries } from '../load/read-voter-directory.js';
import { reresolveUnresolved } from '../load/reresolve-unresolved.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  RECORDED_BLAKE_JOHNSON_ID,
  RECORDED_TYLER_JOHNSON_ID,
  recordedStoredSenateVoteBill,
  STORED_SENATE_VOTE_KEY,
} from '../test-support/recorded-fixtures.js';

const SEPTEMBER = Date.parse('2026-09-27T22:00:00.000Z');
const AFTER_ELECTION = Date.parse('2026-12-19T12:00:00.000Z');
const CHECK_ID = 'indiana-voter-chamber-mismatch';
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe('M2-14 adversarial (integration)', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    runNumber = 0;
    await seedAll(database.db);
  });

  function run(start: number, flags: Readonly<Record<string, unknown>> = { full: true }) {
    runNumber += 1;
    const capturing = createCapturingLogger();
    const { bill } = recordedStoredSenateVoteBill();
    return runHarnessedIngest(database.db, {
      now: new Date(start + runNumber * 60_000).toISOString(),
      flags,
      logger: capturing.logger,
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: (query) => (query.kind === 'session' ? [[bill]] : [[]]),
        }).client,
    }).then((harnessed) => ({
      counts: harnessed.report.bills.counts,
      records: capturing.records(),
      corrections: capturing
        .records()
        .filter((record) => record.msg === VOTER_CHAMBER_CORRECTED_LOG_MESSAGE),
    }));
  }

  async function legislatorIdOf(sourceId: string): Promise<string> {
    const [row] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.sourceId, sourceId));
    if (row === undefined) {
      throw new Error(`no legislator ${sourceId}`);
    }
    return row.id;
  }

  async function voteRows() {
    return database.db
      .select({
        id: votePositions.id,
        voterKey: votePositions.voterKey,
        voterName: votePositions.voterName,
        legislatorId: votePositions.legislatorId,
        removedAt: votePositions.removedAt,
      })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(eq(votes.sourceId, STORED_SENATE_VOTE_KEY))
      .orderBy(asc(votePositions.id));
  }

  function qa(at: number): Promise<QaReport> {
    return collectQaReport({ db: database.db, clock: { now: () => at + 3_600_000 } });
  }

  // DEFECT D1 (term-start gate), fixed: a legislator's earliest live term is open-ended backwards in
  // the resolver's seat test and in the QA SQL (heldSeatOnWithOpenFirstTerm).
  describe('a database first synced after the 2026 election (every term starts after it)', () => {
    it('still credits the Senate "Johnson" to Tyler Johnson', async () => {
      await run(AFTER_ELECTION);
      // Derived after the election (2026-11-04 or the 2027 session's 2026-11-17, by term-dates.ts):
      // every term starts long after the 2025-11-18 vote.
      const starts = await database.db.selectDistinct({ startOn: terms.startOn }).from(terms);
      expect(starts.length).toBeGreaterThan(0);
      expect(starts.every((row) => row.startOn > '2026-11-03')).toBe(true);
      const live = (await voteRows()).filter((row) => row.removedAt === null);
      const johnson = live.find((row) => row.voterName === 'Johnson');
      expect(johnson?.legislatorId).toBe(await legislatorIdOf(RECORDED_TYLER_JOHNSON_ID));
    });

    it('does not make the QA check fail for every senator on a 2025 roll call', async () => {
      await run(AFTER_ELECTION);
      const report = await qa(AFTER_ELECTION);
      expect(report.checks.find((check) => check.id === CHECK_ID)?.status).not.toBe('fail');
    });

    it('documents the former blast radius: no position is reported not-seated, Johnson is corrected', async () => {
      const result = await run(AFTER_ELECTION);
      const report = await qa(AFTER_ELECTION);
      expect(
        report.voterChamberMismatches.filter((entry) => entry.kind === 'not-seated'),
      ).toHaveLength(0);
      expect(report.voterChamberMismatches.map((entry) => entry.legislatorSlug)).toEqual([
        'andy-zay',
      ]);
      expect(result.counts).toMatchObject({
        positionsChamberCorrected: 1,
        positionsChamberUnattributed: 0,
      });
    });
  });

  it('never hard-deletes a position: a null rejected-id row stays null on re-resolution and the next load fixes it', async () => {
    await run(SEPTEMBER);
    const tylerId = await legislatorIdOf(RECORDED_TYLER_JOHNSON_ID);
    const blakeId = await legislatorIdOf(RECORDED_BLAKE_JOHNSON_ID);
    const initial = await voteRows();
    const johnson = initial.find((row) => row.voterName === 'Johnson');
    if (johnson === undefined) {
      throw new Error('Johnson row missing');
    }
    // Upstream-keyed-by-Blake row with no attribution, as a never-resolved load would leave it.
    await database.db
      .update(votePositions)
      .set({ voterKey: RECORDED_BLAKE_JOHNSON_ID, legislatorId: null })
      .where(eq(votePositions.id, johnson.id));
    const [sessionRow] = await database.db
      .select({ sessionId: votes.sessionId })
      .from(votes)
      .where(eq(votes.sourceId, STORED_SENATE_VOTE_KEY));
    if (sessionRow === undefined) {
      throw new Error('vote missing');
    }
    const totalBefore = (await voteRows()).length;
    const directory = buildVoterDirectory(await readVoterDirectoryEntries(database.db));

    const outcome = await withDeletesForbidden(database.pool, ['vote_positions'], () =>
      reresolveUnresolved(database.db, directory, sessionRow.sessionId),
    );
    expect(outcome.positionsResolved).toBe(0);
    const stillNull = (await voteRows()).find((row) => row.id === johnson.id);
    expect(stillNull?.legislatorId).toBeNull();
    expect(stillNull?.legislatorId).not.toBe(blakeId);

    await withDeletesForbidden(database.pool, ['vote_positions'], () => run(SEPTEMBER));
    const after = await voteRows();
    expect(after.length).toBeGreaterThanOrEqual(totalBefore);
    const liveJohnson = after.filter(
      (row) => row.voterName === 'Johnson' && row.removedAt === null,
    );
    expect(liveJohnson).toHaveLength(1);
    expect(liveJohnson[0]?.legislatorId).toBe(tylerId);
    expect(after.every((row) => row.legislatorId !== blakeId || row.removedAt !== null)).toBe(true);
  });

  it('is idempotent over three consecutive runs: ids, removed_at and counts are stable', async () => {
    const first = await run(SEPTEMBER);
    const afterFirst = JSON.stringify(await voteRows());
    const second = await withDeletesForbidden(database.pool, ['vote_positions', 'votes'], () =>
      run(SEPTEMBER),
    );
    const afterSecond = JSON.stringify(await voteRows());
    const third = await withDeletesForbidden(database.pool, ['vote_positions', 'votes'], () =>
      run(SEPTEMBER),
    );
    expect(afterSecond).toBe(afterFirst);
    expect(JSON.stringify(await voteRows())).toBe(afterFirst);
    for (const later of [second, third]) {
      expect(later.counts).toMatchObject({
        removed: 0,
        restored: 0,
        votesRemoved: 0,
        positionsUnresolved: 0,
        positionsChamberCorrected: first.counts.positionsChamberCorrected,
      });
    }
    expect((await voteRows()).filter((row) => row.removedAt !== null)).toEqual([]);
  });

  it('logs slugs and the printed name only: no UUIDs, no legislator display names', async () => {
    const result = await run(SEPTEMBER);
    expect(result.corrections).toHaveLength(1);
    const serialized = JSON.stringify(result.corrections[0]);
    expect(serialized).not.toMatch(UUID_PATTERN);
    expect(serialized).not.toContain('Blake');
    expect(serialized).not.toContain('Tyler');
    expect(serialized).toContain('tyler-johnson');
    // M2-17: the grouped line carries exactly these fields beside pino's own.
    expect(result.corrections[0]).toMatchObject({
      voterName: 'Johnson',
      fromLegislator: 'blake-johnson',
      toLegislator: 'tyler-johnson',
      count: 1,
      exampleVoteKey: STORED_SENATE_VOTE_KEY,
    });
    expect(Object.keys(result.corrections[0] ?? {})).not.toContain('chamber');
    const everything = JSON.stringify(result.records);
    expect(everything).not.toContain(RECORDED_BLAKE_JOHNSON_ID);
    expect(everything).not.toContain(RECORDED_TYLER_JOHNSON_ID);
    expect(and(isNull(votePositions.removedAt))).toBeDefined();
  });
});
