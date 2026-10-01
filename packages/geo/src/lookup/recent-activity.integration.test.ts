import { seedAll } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestVote,
  removeTestVote,
  replaceTestSponsorships,
  replaceTestVotePositions,
  type TestSponsorshipInput,
} from '../testing/lookup-test-data.js';
import {
  listRecentSponsorships,
  listRecentVotePositions,
  MAX_RECENT_ACTIVITY_LIMIT,
} from './recent-activity.js';

describe('recent activity (Postgres)', () => {
  const testDatabase = useTestDatabase();
  let legislatorId = '';
  let otherLegislatorId = '';
  let stateSessionId = '';
  let federalSessionId = '';

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    legislatorId = await insertTestLegislator(testDatabase.db, {
      slug: 'test-active-legislator',
      displayName: 'Test Active Legislator',
      level: 'state',
    });
    otherLegislatorId = await insertTestLegislator(testDatabase.db, {
      slug: 'test-other-legislator',
      displayName: 'Test Other Legislator',
      level: 'state',
    });
    stateSessionId = await findSessionId(testDatabase.db, 'state', '2026');
    federalSessionId = await findSessionId(testDatabase.db, 'federal', '119');
  });

  async function bill(
    slug: string,
    options: {
      readonly identifier?: string;
      readonly introducedOn?: string | null;
      readonly latestActionOn?: string | null;
      readonly federal?: boolean;
    } = {},
  ): Promise<string> {
    const federal = options.federal === true;
    return insertTestBill(testDatabase.db, {
      sessionId: federal ? federalSessionId : stateSessionId,
      level: federal ? 'federal' : 'state',
      chamber: 'house',
      billType: federal ? 'hr' : 'hb',
      number: Number(slug.replace(/\D/g, '')) || 1,
      identifier: options.identifier ?? slug.toUpperCase(),
      slug,
      title: `Title of ${slug}`,
      introducedOn: options.introducedOn ?? null,
      latestActionOn: options.latestActionOn ?? null,
    });
  }

  function sponsorship(
    sourceKey: string,
    overrides: Partial<TestSponsorshipInput> = {},
  ): TestSponsorshipInput {
    return {
      sourceKey,
      legislatorId,
      sponsorName: 'Test Active Legislator',
      role: 'author',
      isPrimary: true,
      ...overrides,
    };
  }

  describe('listRecentSponsorships', () => {
    it('orders by coalesce(sponsored_on, introduced_on), newest first, undated last', async () => {
      const dated = await bill('hb-1001-2026', {
        identifier: 'HB 1001',
        introducedOn: '2026-01-06',
      });
      const undated = await bill('hb-1002-2026', { identifier: 'HB 1002' });
      const federal = await bill('hr-1234-119', {
        identifier: 'H.R. 1234',
        introducedOn: '2025-03-01',
        federal: true,
      });
      const cosponsored = await bill('hb-1003-2026', {
        identifier: 'HB 1003',
        introducedOn: '2026-01-05',
      });
      await replaceTestSponsorships(testDatabase.db, dated, [sponsorship('author:1')]);
      await replaceTestSponsorships(testDatabase.db, undated, [sponsorship('author:2')]);
      await replaceTestSponsorships(testDatabase.db, federal, [
        sponsorship('cosponsor:1', {
          role: 'cosponsor',
          isPrimary: false,
          sponsoredOn: '2026-02-10',
        }),
      ]);
      await replaceTestSponsorships(testDatabase.db, cosponsored, [
        sponsorship('coauthor:1', { role: 'coauthor', isPrimary: false }),
      ]);

      const recent = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(recent.map((row) => [row.billIdentifier, row.activityOn])).toEqual([
        ['H.R. 1234', '2026-02-10'],
        ['HB 1001', '2026-01-06'],
        ['HB 1003', '2026-01-05'],
        ['HB 1002', null],
      ]);
      expect(recent[0]).toEqual({
        billIdentifier: 'H.R. 1234',
        billTitle: 'Title of hr-1234-119',
        billSlug: 'hr-1234-119',
        role: 'cosponsor',
        isPrimary: false,
        activityOn: '2026-02-10',
      });
    });

    it('breaks date ties on the latest action, then the identifier', async () => {
      const older = await bill('hb-1010-2026', {
        identifier: 'HB 1010',
        introducedOn: '2026-01-06',
        latestActionOn: '2026-02-01',
      });
      const newer = await bill('hb-1011-2026', {
        identifier: 'HB 1011',
        introducedOn: '2026-01-06',
        latestActionOn: '2026-02-20',
      });
      const sameAction = await bill('hb-1009-2026', {
        identifier: 'HB 1009',
        introducedOn: '2026-01-06',
        latestActionOn: '2026-02-01',
      });
      for (const billId of [older, newer, sameAction]) {
        await replaceTestSponsorships(testDatabase.db, billId, [sponsorship('author:1')]);
      }
      const recent = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(recent.map((row) => row.billIdentifier)).toEqual(['HB 1011', 'HB 1009', 'HB 1010']);
    });

    it('limits the list, and leaves out withdrawn and other legislators’ sponsorships', async () => {
      const billIds = await Promise.all(
        ['hb-1020-2026', 'hb-1021-2026', 'hb-1022-2026'].map((slug, index) =>
          bill(slug, { introducedOn: `2026-01-0${index + 1}` }),
        ),
      );
      for (const billId of billIds) {
        await replaceTestSponsorships(testDatabase.db, billId, [
          sponsorship('author:1'),
          sponsorship('author:other', { legislatorId: otherLegislatorId, sponsorName: 'Other' }),
        ]);
      }
      const withdrawnBill = await bill('hb-1023-2026', { introducedOn: '2026-01-09' });
      await replaceTestSponsorships(testDatabase.db, withdrawnBill, [
        sponsorship('coauthor:1', {
          role: 'coauthor',
          isPrimary: false,
          withdrawnOn: '2026-01-20',
        }),
      ]);
      const unresolvedBill = await bill('hb-1024-2026', { introducedOn: '2026-01-10' });
      await replaceTestSponsorships(testDatabase.db, unresolvedBill, [
        sponsorship('author:unresolved', { legislatorId: null, sponsorName: 'Unknown Name' }),
      ]);

      const all = await listRecentSponsorships(testDatabase.db, legislatorId, 10);
      expect(all.map((row) => row.billSlug)).toEqual([
        'hb-1022-2026',
        'hb-1021-2026',
        'hb-1020-2026',
      ]);
      const two = await listRecentSponsorships(testDatabase.db, legislatorId, 2);
      expect(two.map((row) => row.billSlug)).toEqual(['hb-1022-2026', 'hb-1021-2026']);
    });

    it('leaves out a sponsorship that vanished from its bill’s set (soft delete)', async () => {
      const billId = await bill('hb-1030-2026', { introducedOn: '2026-01-06' });
      await replaceTestSponsorships(testDatabase.db, billId, [
        sponsorship('author:1'),
        sponsorship('coauthor:other', {
          legislatorId: otherLegislatorId,
          sponsorName: 'Other',
          role: 'coauthor',
          isPrimary: false,
        }),
      ]);
      expect(await listRecentSponsorships(testDatabase.db, legislatorId, 5)).toHaveLength(1);

      await replaceTestSponsorships(testDatabase.db, billId, [
        sponsorship('coauthor:other', {
          legislatorId: otherLegislatorId,
          sponsorName: 'Other',
          role: 'coauthor',
          isPrimary: false,
        }),
      ]);
      expect(await listRecentSponsorships(testDatabase.db, legislatorId, 5)).toEqual([]);
      expect(await listRecentSponsorships(testDatabase.db, otherLegislatorId, 5)).toHaveLength(1);
    });
  });

  describe('listRecentVotePositions', () => {
    async function vote(
      sourceId: string,
      votedOn: string,
      options: {
        readonly billId?: string | null;
        readonly votedAt?: Date | null;
        readonly rollCallNumber?: number | null;
        readonly question?: string;
      } = {},
    ): Promise<string> {
      return insertTestVote(testDatabase.db, {
        sessionId: stateSessionId,
        level: 'state',
        chamber: 'house',
        sourceId,
        votedOn,
        question: options.question ?? `Question ${sourceId}`,
        result: 'Passed',
        billId: options.billId ?? null,
        votedAt: options.votedAt ?? null,
        rollCallNumber: options.rollCallNumber ?? null,
      });
    }

    async function castVote(voteId: string, option: 'yes' | 'no' = 'yes'): Promise<void> {
      await replaceTestVotePositions(testDatabase.db, voteId, [
        { voterKey: 'person:active', voterName: 'Active', legislatorId, option },
        {
          voterKey: 'person:other',
          voterName: 'Other',
          legislatorId: otherLegislatorId,
          option: 'no',
        },
      ]);
    }

    it('lists positions newest first, breaking ties by time, then roll-call number', async () => {
      const billId = await bill('hb-1040-2026', { identifier: 'HB 1040' });
      const oldest = await vote('v-oldest', '2026-02-01', { billId, rollCallNumber: 10 });
      const morning = await vote('v-morning', '2026-02-10', {
        votedAt: new Date('2026-02-10T14:00:00Z'),
        rollCallNumber: 20,
      });
      const afternoon = await vote('v-afternoon', '2026-02-10', {
        votedAt: new Date('2026-02-10T19:00:00Z'),
        rollCallNumber: 21,
      });
      const untimedHigh = await vote('v-untimed-high', '2026-02-12', { rollCallNumber: 31 });
      const untimedLow = await vote('v-untimed-low', '2026-02-12', { rollCallNumber: 30 });
      for (const voteId of [oldest, morning, afternoon, untimedHigh, untimedLow]) {
        await castVote(voteId);
      }
      const recent = await listRecentVotePositions(testDatabase.db, legislatorId, 10);
      expect(recent.map((row) => row.question)).toEqual([
        'Question v-untimed-high',
        'Question v-untimed-low',
        'Question v-afternoon',
        'Question v-morning',
        'Question v-oldest',
      ]);
      expect(recent.at(-1)).toEqual({
        votedOn: '2026-02-01',
        chamber: 'house',
        question: 'Question v-oldest',
        result: 'Passed',
        option: 'yes',
        billIdentifier: 'HB 1040',
        billTitle: 'Title of hb-1040-2026',
      });
      const two = await listRecentVotePositions(testDatabase.db, legislatorId, 2);
      expect(two.map((row) => row.question)).toEqual([
        'Question v-untimed-high',
        'Question v-untimed-low',
      ]);
    });

    it('keeps a vote about no bill (a nomination), with a null bill', async () => {
      const nomination = await vote('v-nomination', '2026-03-01', {
        question: 'On the Nomination',
      });
      await castVote(nomination, 'no');
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 5)).toEqual([
        {
          votedOn: '2026-03-01',
          chamber: 'house',
          question: 'On the Nomination',
          result: 'Passed',
          option: 'no',
          billIdentifier: null,
          billTitle: null,
        },
      ]);
    });

    it('never returns an unresolved position (legislator_id null) or another legislator’s', async () => {
      const voteId = await vote('v-unresolved', '2026-03-02');
      await replaceTestVotePositions(testDatabase.db, voteId, [
        { voterKey: 'name:unknown', voterName: 'Unknown', legislatorId: null, option: 'yes' },
        {
          voterKey: 'person:other',
          voterName: 'Other',
          legislatorId: otherLegislatorId,
          option: 'no',
        },
      ]);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 5)).toEqual([]);
      expect(await listRecentVotePositions(testDatabase.db, otherLegislatorId, 5)).toHaveLength(1);
    });

    it('leaves out a position that vanished from its vote’s set (soft delete)', async () => {
      const voteId = await vote('v-corrected', '2026-03-03');
      await castVote(voteId);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 5)).toHaveLength(1);
      await replaceTestVotePositions(testDatabase.db, voteId, [
        {
          voterKey: 'person:other',
          voterName: 'Other',
          legislatorId: otherLegislatorId,
          option: 'no',
        },
      ]);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 5)).toEqual([]);
    });

    it('leaves out a live position on a removed vote (removable parent on the join path)', async () => {
      const kept = await vote('v-kept', '2026-03-04');
      const vanished = await vote('v-vanished', '2026-03-05');
      await castVote(kept);
      await castVote(vanished);
      expect(await listRecentVotePositions(testDatabase.db, legislatorId, 5)).toHaveLength(2);
      await removeTestVote(testDatabase.db, vanished);
      const recent = await listRecentVotePositions(testDatabase.db, legislatorId, 5);
      expect(recent.map((row) => row.question)).toEqual(['Question v-kept']);
    });
  });

  it.each([0, -1, 51, 2.5, Number.NaN])(
    'rejects a limit of %s with a RangeError',
    async (limit) => {
      await expect(listRecentSponsorships(testDatabase.db, legislatorId, limit)).rejects.toThrow(
        RangeError,
      );
      await expect(listRecentVotePositions(testDatabase.db, legislatorId, limit)).rejects.toThrow(
        RangeError,
      );
    },
  );

  it('accepts the maximum limit', async () => {
    expect(
      await listRecentSponsorships(testDatabase.db, legislatorId, MAX_RECENT_ACTIVITY_LIMIT),
    ).toEqual([]);
    expect(
      await listRecentVotePositions(testDatabase.db, legislatorId, MAX_RECENT_ACTIVITY_LIMIT),
    ).toEqual([]);
  });
});
