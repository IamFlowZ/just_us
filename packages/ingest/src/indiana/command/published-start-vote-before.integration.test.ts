/**
 * M2-21 tester, end to end through `ingest indiana` on the recorded SCR 1 payload (Senate roll call
 * of 2025-11-18, 50 positions): a senator whose open term then carries a published start AFTER the
 * vote date no longer holds the seat on that day. The re-run must succeed, must not delete the
 * position (set replacement only), must show it in the voter-chamber-mismatch check and not in the
 * open-first-term allowance check, and a further run must move nothing (idempotent).
 */
import { legislators, seedAll, terms, votePositions, votes } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { collectQaReport } from '../../qa/collect-qa-report.js';
import { createFakeOpenStates } from '../test-support/fake-open-states.js';
import { runHarnessedIngest } from '../test-support/ingest-harness.js';
import {
  recordedStoredSenateVoteBill,
  STORED_SENATE_VOTE_KEY,
} from '../test-support/recorded-fixtures.js';

const START = Date.parse('2026-09-27T22:00:00.000Z');
/** Eric Bassler (SD 39) has a person-id position on the recorded vote. */
const BASSLER_ID = 'ocd-person/2d517236-2a88-435f-bc1f-ce09de86c6f9';
const PUBLISHED_START_AFTER_THE_VOTE = '2026-02-01';

describe('ingest indiana: a published start after the vote date (M2-21)', () => {
  const database = useTestDatabase();
  let runNumber = 0;

  beforeEach(async () => {
    await seedAll(database.db);
    runNumber = 0;
  });

  async function run() {
    runNumber += 1;
    const bill = recordedStoredSenateVoteBill().bill;
    const harnessed = await runHarnessedIngest(database.db, {
      now: new Date(START + runNumber * 60_000).toISOString(),
      flags: { full: true },
      openStates: (meter) =>
        createFakeOpenStates(meter, {
          bills: (query) => (query.kind === 'session' ? [[bill]] : [[]]),
        }).client,
    });
    return harnessed.report.bills;
  }

  async function basslerLegislatorId(): Promise<string> {
    const [row] = await database.db
      .select({ id: legislators.id })
      .from(legislators)
      .where(eq(legislators.sourceId, BASSLER_ID));
    if (row === undefined) {
      throw new Error('Bassler was not loaded');
    }
    return row.id;
  }

  async function basslerRows() {
    return database.db
      .select({
        id: votePositions.id,
        voterKey: votePositions.voterKey,
        legislatorId: votePositions.legislatorId,
        live: isNull(votePositions.removedAt),
      })
      .from(votePositions)
      .innerJoin(votes, eq(votes.id, votePositions.voteId))
      .where(
        and(eq(votes.sourceId, STORED_SENATE_VOTE_KEY), eq(votePositions.voterName, 'Bassler')),
      )
      .orderBy(asc(votePositions.voterKey));
  }

  async function positionDigest(): Promise<string> {
    return JSON.stringify(
      await database.db
        .select({
          id: votePositions.id,
          voterKey: votePositions.voterKey,
          legislatorId: votePositions.legislatorId,
          removedAt: votePositions.removedAt,
        })
        .from(votePositions)
        .orderBy(asc(votePositions.id)),
    );
  }

  it('flags the position in the mismatch check, not the allowance check, and is idempotent', async () => {
    const first = await run();
    expect(first.status).toBe('succeeded');
    const bassler = await basslerLegislatorId();
    // With a derived start the allowance seats the 2025-11-18 vote.
    const derivedQa = await collectQaReport({
      db: database.db,
      clock: { now: () => START + 3_600_000 },
    });
    expect(derivedQa.voterChamberMismatches.map((entry) => entry.legislatorSlug)).not.toContain(
      'eric-bassler',
    );

    // Dev's shape after the M2-17 backfill: the live term's start is published, and after the vote.
    await database.db
      .update(terms)
      .set({ startOn: PUBLISHED_START_AFTER_THE_VOTE, startSource: 'published' })
      .where(and(eq(terms.legislatorId, bassler), isNull(terms.removedAt)));

    const second = await run();
    expect(second.status).toBe('succeeded');
    const rows = await basslerRows();
    // Not deleted; still one live row; the name agrees with the id, so it stays credited to him
    // (chamber rule step b) and QA, not the resolver, reports the dating problem.
    expect(rows.filter((row) => row.live)).toHaveLength(1);
    const qa = await collectQaReport({ db: database.db, clock: { now: () => START + 7_200_000 } });
    expect(qa.openFirstTermSeatings.map((entry) => entry.legislatorSlug)).not.toContain(
      'eric-bassler',
    );
    expect(
      qa.voterChamberMismatches.filter((entry) => entry.legislatorSlug === 'eric-bassler'),
    ).toEqual([
      expect.objectContaining({
        kind: 'not-seated',
        chamber: 'senate',
        voterName: 'Bassler',
        positions: 1,
        votes: 1,
      }),
    ]);
    expect(qa.checks.find((check) => check.id === 'indiana-voter-chamber-mismatch')?.status).toBe(
      'fail',
    );
    // The ingest did not rewrite the published term (a roster sync must not clobber the backfill).
    const [term] = await database.db
      .select({ startOn: terms.startOn, startSource: terms.startSource })
      .from(terms)
      .where(and(eq(terms.legislatorId, bassler), isNull(terms.removedAt)));
    expect(term).toEqual({
      startOn: PUBLISHED_START_AFTER_THE_VOTE,
      startSource: 'published',
    });

    const digest = await positionDigest();
    const third = await run();
    expect(third.status).toBe('succeeded');
    expect(third.counts).toMatchObject({ removed: 0, restored: 0 });
    expect(await positionDigest()).toBe(digest);
  });
});
