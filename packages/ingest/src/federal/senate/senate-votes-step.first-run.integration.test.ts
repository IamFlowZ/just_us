import { votePositions } from '@just-us/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  insertFederalLegislators,
  insertLisIdentifiers,
  TEST_INDIANA_LEGISLATORS,
} from './testing/database-fixtures.js';
import { RECORDED_119_2_VOTE_NUMBERS } from './testing/fixture-votes.js';
import {
  detailUrl,
  HOUR_MS,
  MENU_119_2,
  MENU_LAST_MODIFIED,
  STEP_TEST_START,
  useStepHarness,
} from './testing/step-harness.js';

const UNRESOLVED_WARNING =
  'Indiana senators with no LIS identifier match; their positions are stored with legislator_id null';

describe('runSenateVotesStep: first runs and ordering with M1-04', () => {
  const step = useStepHarness();

  describe('with Indiana’s legislators stored (M1-04 members step done)', () => {
    let legislators: ReadonlyMap<string, string> = new Map();

    beforeEach(async () => {
      legislators = await insertFederalLegislators(step.database.db);
    });

    it('(a) the first run is a full pass: every menu vote loads with every Indiana position resolved', async () => {
      const first = await step.run();
      expect(first.outcome.crosswalk.status).toBe('succeeded');
      expect(first.outcome.votes).toMatchObject({
        scope: 'senate:votes:119-2',
        status: 'succeeded',
        since: undefined,
        watermark: MENU_LAST_MODIFIED,
        error: null,
      });
      expect(first.outcome.votes.counts).toEqual({
        fetched: 8,
        inserted: 8,
        updated: 0,
        unchanged: 0,
        restored: 0,
        removed: 0,
        skipped: 0,
        failed: 0,
        unresolved: 0,
        billsCreated: 6,
        relinked: 0,
      });
      expect(first.menuRequests).toEqual([{ url: MENU_119_2, ifModifiedSince: null }]);
      expect(first.detailRequests).toEqual(
        RECORDED_119_2_VOTE_NUMBERS.map((voteNumber) => detailUrl(voteNumber)),
      );

      const [row] = await step.sessionRuns();
      expect(row).toMatchObject({
        source: 'senate_gov',
        status: 'succeeded',
        since: null,
        watermark: MENU_LAST_MODIFIED,
        startedAt: STEP_TEST_START,
        counts: first.outcome.votes.counts,
      });
      const stored = await step.storedVotes();
      expect(stored.map((vote) => vote.sourceId)).toEqual(
        RECORDED_119_2_VOTE_NUMBERS.map(
          (voteNumber) => `119-2-${String(voteNumber).padStart(5, '0')}`,
        ),
      );
      // Milestone criterion: all Indiana senator positions resolve.
      const positions = await step.storedPositions();
      expect(positions).toHaveLength(16);
      for (const vote of stored) {
        const ofVote = positions.filter((position) => position.voteId === vote.id);
        expect(ofVote.find((position) => position.voterKey === 'S391')?.legislatorId).toBe(
          legislators.get('Y000064'),
        );
        expect(ofVote.find((position) => position.voterKey === 'S429')?.legislatorId).toBe(
          legislators.get('B001299'),
        );
      }
      // Milestone criterion: votes without bills load.
      expect(stored.filter((vote) => vote.billId === null).map((vote) => vote.sourceId)).toEqual([
        '119-2-00225',
        '119-2-00241',
      ]);
    });

    it('(g) a dry run fetches and plans but writes nothing', async () => {
      // A dry run reads the stored identifiers (it cannot write the crosswalk's), so seed the two
      // lis rows a previous real crosswalk would have written.
      await insertLisIdentifiers(step.database.db, [
        ['S391', legislators.get('Y000064') ?? ''],
        ['S429', legislators.get('B001299') ?? ''],
      ]);
      const before = await step.tableRowCounts();
      const dry = await step.run({ dryRun: true });
      // 20 desired rows: 2 lis and 3 bioguide rows (the members step's) are already stored.
      expect(dry.outcome.crosswalk.counts).toMatchObject({ inserted: 15, unchanged: 5 });
      expect(dry.outcome.votes.counts).toMatchObject({ fetched: 8, inserted: 8, billsCreated: 0 });
      expect(await step.tableRowCounts()).toEqual(before);
    });
  });

  it('fails the session run with NoTrackedMembersError before any senate.gov vote request', async () => {
    const empty = await step.run();
    expect(empty.outcome.crosswalk).toMatchObject({ status: 'succeeded', counts: { inserted: 0 } });
    expect(empty.outcome.votes).toMatchObject({ status: 'failed' });
    expect(empty.outcome.votes.error?.code).toBe('INGEST_NO_TRACKED_MEMBERS');
    expect(empty.menuRequests).toEqual([]);
    expect(empty.detailRequests).toEqual([]);
    const [row] = await step.sessionRuns();
    expect(row?.error).toContain('--only members');
  });

  it('links positions loaded before a senator’s legislator row existed once it appears (relink)', async () => {
    const [youngOnly] = TEST_INDIANA_LEGISLATORS;
    await insertFederalLegislators(step.database.db, [youngOnly]);
    const first = await step.run();
    expect(first.outcome.votes.counts).toMatchObject({ inserted: 8, unresolved: 8 });
    expect(first.logs.some((line) => line.msg === UNRESOLVED_WARNING)).toBe(true);

    const banks = await insertFederalLegislators(step.database.db, [
      { bioguideId: 'B001299', slug: 'jim-banks', displayName: 'Jim Banks' },
    ]);
    step.clock().advanceBy(HOUR_MS);
    const second = await step.run();
    // Banks's seven schemes, minus the bioguide row the members step wrote with the legislator.
    expect(second.outcome.crosswalk.counts).toMatchObject({ inserted: 6, unchanged: 8 });
    expect(second.outcome.votes.counts).toMatchObject({ relinked: 8, unresolved: 0 });
    const banksPositions = await step.database.db
      .select()
      .from(votePositions)
      .where(eq(votePositions.voterKey, 'S429'));
    expect(banksPositions).toHaveLength(8);
    expect(banksPositions.every((position) => position.legislatorId === banks.get('B001299'))).toBe(
      true,
    );
  });
});
