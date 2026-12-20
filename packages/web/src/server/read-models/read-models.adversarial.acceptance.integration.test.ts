/**
 * Tester-written attacks on the M2-05 read models, derived from the acceptance criteria and the design
 * (not from the implementer's tests): soft deletes and restores, the official-summary filter, seats and
 * parties, bad stored data, the "never" rules and snapshot isolation. Each test builds its own small
 * world on top of `seedAll` with the shared synthetic-row builders.
 */
import {
  type BillVersionLink,
  billActions,
  bills,
  billVersions,
  type DatabaseExecutor,
  legislators,
  seedAll,
  sponsorships,
  summaries,
  terms,
  votePositions,
  votes,
} from '@just-us/db';
import {
  findDistrictId,
  findSessionId,
  insertTestBill,
  insertTestLegislator,
  insertTestSummary,
  insertTestTerm,
  insertTestVote,
  removeTestTerm,
  removeTestVote,
  replaceTestBillActions,
  replaceTestBillVersions,
  replaceTestSponsorships,
  replaceTestVotePositions,
  resolveTestDatabaseConnectionString,
  useTestDatabase,
  withDeletesForbidden,
} from '@just-us/db/testing';
import { count, eq, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebStoredDataInvalidError } from '../errors.js';
import { readBillPages } from './read-bill-pages.js';
import { readLegislatorPages } from './read-legislator-pages.js';
import { readSitePages } from './read-site-pages.js';
import { readVotePages } from './read-vote-pages.js';

const SPONSOR = {
  bioguideId: 'X000001',
  firstName: 'F',
  lastName: 'L',
  party: 'R',
  state: 'IN',
} as const;
const LIMITS = { sponsorshipsPerRole: 10, recentVotes: 20 } as const;

describe('M2-05 read models, adversarial', () => {
  const testDatabase = useTestDatabase();

  let federalSession = '';
  let stateSession = '';

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    federalSession = await findSessionId(testDatabase.db, 'federal', '119');
    stateSession = await findSessionId(testDatabase.db, 'state', '2026');
  });

  const db = (): DatabaseExecutor => testDatabase.db;

  /** A fetched federal bill by default (its raw is the detail payload); `detailFetchedAt: null` = listing only. */
  async function federalBill(
    number: number,
    extra: { raw?: unknown; detailFetchedAt?: Date | null } = {},
  ): Promise<string> {
    return insertTestBill(db(), {
      sessionId: federalSession,
      level: 'federal',
      chamber: 'house',
      billType: 'hr',
      number,
      identifier: `H.R. ${number}`,
      slug: `hr-${number}-119`,
      title: `Federal bill ${number}`,
      raw: extra.raw === undefined ? { sponsors: [SPONSOR] } : extra.raw,
      detailFetchedAt:
        extra.detailFetchedAt === undefined
          ? new Date('2026-09-27T12:00:00.000Z')
          : extra.detailFetchedAt,
    });
  }

  async function stateBill(number: number): Promise<string> {
    return insertTestBill(db(), {
      sessionId: stateSession,
      level: 'state',
      chamber: 'house',
      billType: 'hb',
      number,
      identifier: `HB ${number}`,
      slug: `hb-${number}-2026`,
      title: `State bill ${number}`,
    });
  }

  async function stateLegislator(
    slug: string,
    party: string | null = 'Democratic',
  ): Promise<string> {
    return insertTestLegislator(db(), {
      slug,
      displayName: slug,
      level: 'state',
      party,
      source: 'openstates',
    });
  }

  async function rejection(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('expected a rejection');
  }

  function expectStoredDataInvalid(error: unknown): WebStoredDataInvalidError {
    expect(error).toBeInstanceOf(WebStoredDataInvalidError);
    const invalid = error as WebStoredDataInvalidError;
    expect(invalid.code).toBe(WEB_ERROR_CODES.WEB_STORED_DATA_INVALID);
    return invalid;
  }

  describe('(2) soft deletes hide a row, a restore brings it back, nothing is hard-deleted', () => {
    it('terms: a removed term disappears from the legislator and from the seat at a vote; restoring returns both', async () => {
      const senator = await stateLegislator('sd-member');
      const termId = await insertTestTerm(db(), {
        legislatorId: senator,
        districtId: await findDistrictId(db(), 'IN-SD-46'),
        chamber: 'senate',
        startOn: '2024-01-01',
        party: 'Republican',
      });
      const vote = await insertTestVote(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'senate',
        sourceId: 'in:2026:senate:rc:1',
        source: 'openstates',
        votedOn: '2026-02-01',
        rollCallNumber: 1,
        question: 'q',
        result: 'passed',
      });
      await replaceTestVotePositions(db(), vote, [
        { voterKey: 'a', voterName: 'A', legislatorId: senator, option: 'yes' },
      ]);

      const seat = async () => {
        const position = (await readVotePages(db())).at(0)?.positions.at(0);
        return position === undefined ? 'no-position' : position.seatAtVote;
      };
      const termCount = async () =>
        (await readLegislatorPages(db())).find((view) => view.slug === 'sd-member')?.terms.length;

      expect(await termCount()).toBe(1);
      expect(await seat()).toEqual({ districtNumber: 46, termParty: 'Republican' });

      await removeTestTerm(db(), termId);
      expect(await termCount()).toBe(0);
      expect(await seat()).toBeNull();

      await db().update(terms).set({ removedAt: null }).where(eq(terms.id, termId));
      expect(await termCount()).toBe(1);
      expect(await seat()).toEqual({ districtNumber: 46, termParty: 'Republican' });
    });

    it('sponsorships: a removed row leaves the bill and the legislator totals; restoring returns it', async () => {
      const author = await stateLegislator('author-one');
      const billId = await stateBill(1);
      const set = [
        {
          sourceKey: 'author:a',
          legislatorId: author,
          sponsorName: 'A',
          role: 'author',
          isPrimary: true,
        },
        {
          sourceKey: 'coauthor:b',
          legislatorId: author,
          sponsorName: 'A',
          role: 'coauthor',
          isPrimary: false,
        },
      ];
      await replaceTestSponsorships(db(), billId, set);
      const read = async () => ({
        onBill: (await readBillPages(db())).find((view) => view.slug === 'hb-1-2026')?.sponsorships
          .length,
        totals: (await readLegislatorPages(db()))
          .find((view) => view.slug === 'author-one')
          ?.sponsorships.map((entry) => `${entry.role}:${entry.total}`),
      });
      expect(await read()).toEqual({ onBill: 2, totals: ['author:1', 'coauthor:1'] });

      await replaceTestSponsorships(db(), billId, set.slice(0, 1));
      expect(await read()).toEqual({ onBill: 1, totals: ['author:1'] });

      await replaceTestSponsorships(db(), billId, set);
      expect(await read()).toEqual({ onBill: 2, totals: ['author:1', 'coauthor:1'] });
    });

    it('actions, versions and the summary on a removed version: hidden together, back together', async () => {
      const billId = await federalBill(10);
      const actions = [
        { sourceKey: 'a1', sequence: 1, actedOn: '2025-01-03', description: 'Introduced' },
        { sourceKey: 'a2', sequence: 2, actedOn: '2025-02-03', description: 'Referred' },
      ];
      const versions = [
        { sourceKey: 'ih', sequence: 1, name: 'Introduced' },
        { sourceKey: 'rh', sequence: 2, name: 'Reported' },
      ];
      await replaceTestBillActions(db(), billId, actions);
      const ids = await replaceTestBillVersions(db(), billId, versions);
      const reportedId = ids.get('rh');
      if (reportedId === undefined) {
        throw new Error('no version id');
      }
      await insertTestSummary(db(), {
        billVersionId: reportedId,
        generator: 'crs',
        headline: 'h',
        bodyMarkdown: 'b',
        structured: { actionDate: '2025-06-01' },
      });
      const view = async () => {
        const bill = (await readBillPages(db())).find(
          (candidate) => candidate.slug === 'hr-10-119',
        );
        return {
          actions: bill?.actions.length,
          versions: bill?.versions.length,
          summaries: bill?.officialSummaryCandidates.length,
        };
      };
      expect(await view()).toEqual({ actions: 2, versions: 2, summaries: 1 });
      await replaceTestBillActions(db(), billId, actions.slice(0, 1));
      await replaceTestBillVersions(db(), billId, versions.slice(0, 1));
      expect(await view()).toEqual({ actions: 1, versions: 1, summaries: 0 });
      // The summary row itself is untouched: it is hidden only through its version.
      expect((await db().select({ rows: count() }).from(summaries))[0]?.rows).toBe(1);
      await replaceTestBillActions(db(), billId, actions);
      await replaceTestBillVersions(db(), billId, versions);
      expect(await view()).toEqual({ actions: 2, versions: 2, summaries: 1 });
    });

    it('votes and positions: a removed vote leaves the vote list, the bill and the legislator; a removed position leaves the vote and the total', async () => {
      const member = await stateLegislator('voter-one');
      const other = await stateLegislator('voter-two');
      const billId = await stateBill(2);
      const first = await insertTestVote(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'house',
        source: 'openstates',
        sourceId: 'in:2026:house:rc:1',
        rollCallNumber: 1,
        votedOn: '2026-01-10',
        question: 'first',
        result: 'passed',
        billId,
      });
      const second = await insertTestVote(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'house',
        source: 'openstates',
        sourceId: 'in:2026:house:rc:2',
        rollCallNumber: 2,
        votedOn: '2026-01-11',
        question: 'second',
        result: 'passed',
        billId,
      });
      for (const vote of [first, second]) {
        await replaceTestVotePositions(db(), vote, [
          { voterKey: 'one', voterName: 'One', legislatorId: member, option: 'yes' },
          { voterKey: 'two', voterName: 'Two', legislatorId: other, option: 'no' },
        ]);
      }
      const snapshot = async () => {
        const site = await readSitePages(db(), LIMITS);
        const legislator = site.legislators.find((view) => view.slug === 'voter-one');
        return {
          votes: site.votes.map((view) => view.routeKey.sourceId),
          positions: site.votes.map((view) => view.positions.length),
          billRollCalls: site.bills.find((view) => view.slug === 'hb-2-2026')?.rollCalls.length,
          voteTotal: legislator?.voteTotal,
          recent: legislator?.recentVotes.map((vote) => vote.question),
        };
      };
      expect(await snapshot()).toEqual({
        votes: ['in:2026:house:rc:1', 'in:2026:house:rc:2'],
        positions: [2, 2],
        billRollCalls: 2,
        voteTotal: 2,
        recent: ['second', 'first'],
      });

      await replaceTestVotePositions(db(), second, [
        { voterKey: 'two', voterName: 'Two', legislatorId: other, option: 'no' },
      ]);
      expect(await snapshot()).toMatchObject({
        positions: [2, 1],
        voteTotal: 1,
        recent: ['first'],
      });

      await removeTestVote(db(), first);
      expect(await snapshot()).toEqual({
        votes: ['in:2026:house:rc:2'],
        positions: [1],
        billRollCalls: 1,
        voteTotal: 0,
        recent: [],
      });

      await db().update(votes).set({ removedAt: null }).where(eq(votes.id, first));
      await replaceTestVotePositions(db(), second, [
        { voterKey: 'one', voterName: 'One', legislatorId: member, option: 'yes' },
        { voterKey: 'two', voterName: 'Two', legislatorId: other, option: 'no' },
      ]);
      expect(await snapshot()).toMatchObject({
        votes: ['in:2026:house:rc:1', 'in:2026:house:rc:2'],
        voteTotal: 2,
      });
    });

    it('reading never writes or deletes: DELETE is forbidden on every public removable table while the site is read, and row counts hold, removed rows included', async () => {
      const member = await stateLegislator('keeper');
      const billId = await stateBill(3);
      await replaceTestSponsorships(db(), billId, [
        { sourceKey: 'k', legislatorId: member, sponsorName: 'K', role: 'author', isPrimary: true },
      ]);
      await replaceTestSponsorships(db(), billId, []);
      const countRows = async () => ({
        legislators: (await db().select({ rows: count() }).from(legislators))[0]?.rows,
        removedSponsorships: (
          await db()
            .select({ rows: count() })
            .from(sponsorships)
            .where(isNotNull(sponsorships.removedAt))
        )[0]?.rows,
        bills: (await db().select({ rows: count() }).from(bills))[0]?.rows,
        versions: (await db().select({ rows: count() }).from(billVersions))[0]?.rows,
        actions: (await db().select({ rows: count() }).from(billActions))[0]?.rows,
        positions: (await db().select({ rows: count() }).from(votePositions))[0]?.rows,
        terms: (await db().select({ rows: count() }).from(terms))[0]?.rows,
      });
      const before = await countRows();
      await withDeletesForbidden(
        testDatabase.pool,
        [
          'legislators',
          'terms',
          'bills',
          'sponsorships',
          'bill_actions',
          'bill_versions',
          'summaries',
          'votes',
          'vote_positions',
        ],
        () => readSitePages(db(), LIMITS),
      );
      expect(await countRows()).toEqual(before);
      expect(before.removedSponsorships).toBe(1);
    });
  });

  describe('(3) the official-summary filter', () => {
    async function versionWith(
      billNumber: number,
      key: string,
    ): Promise<{ billId: string; versionId: string }> {
      const billId = await federalBill(billNumber);
      const ids = await replaceTestBillVersions(db(), billId, [
        { sourceKey: key, sequence: 1, name: key },
      ]);
      const versionId = ids.get(key);
      if (versionId === undefined) {
        throw new Error('no version id');
      }
      return { billId, versionId };
    }

    it('returns only current, model-less, prompt-less crs/lsa rows: llm, human, crs with a model or a prompt, and superseded rows never come back', async () => {
      const { versionId } = await versionWith(20, 'ih');
      // Distinct versions are needed for several current rows; non-current rows may share one.
      await insertTestSummary(db(), {
        billVersionId: versionId,
        generator: 'llm',
        model: 'claude',
        promptVersion: 'p1',
        headline: 'LLM',
        bodyMarkdown: 'x',
      });
      const other = await versionWith(21, 'ih');
      await insertTestSummary(db(), {
        billVersionId: other.versionId,
        generator: 'human',
        headline: 'HUMAN',
        bodyMarkdown: 'x',
      });
      const withModel = await versionWith(22, 'ih');
      await insertTestSummary(db(), {
        billVersionId: withModel.versionId,
        generator: 'crs',
        model: 'claude-x',
        promptVersion: 'p1',
        headline: 'CRS WITH MODEL',
        bodyMarkdown: 'x',
        structured: { actionDate: '2025-01-01' },
      });
      const withPromptOnly = await versionWith(23, 'ih');
      await insertTestSummary(db(), {
        billVersionId: withPromptOnly.versionId,
        generator: 'crs',
        promptVersion: 'p1',
        headline: 'CRS WITH PROMPT',
        bodyMarkdown: 'x',
        structured: { actionDate: '2025-01-01' },
      });
      const superseded = await versionWith(24, 'ih');
      await insertTestSummary(db(), {
        billVersionId: superseded.versionId,
        generator: 'crs',
        isCurrent: false,
        headline: 'CRS OLD',
        bodyMarkdown: 'x',
        structured: { actionDate: '2025-01-01' },
      });
      const good = await versionWith(25, 'ih');
      await insertTestSummary(db(), {
        billVersionId: good.versionId,
        generator: 'crs',
        headline: 'CRS GOOD',
        bodyMarkdown: 'x',
        structured: { actionDate: '2025-01-01' },
      });

      const headlines = (await readBillPages(db())).flatMap((view) =>
        view.officialSummaryCandidates.map((candidate) => candidate.headline),
      );
      expect(headlines).toEqual(['CRS GOOD']);
    });

    it('orders several current CRS rows newest action date first, then newest generated_at, null dates last', async () => {
      const billId = await federalBill(30);
      const versions = await replaceTestBillVersions(db(), billId, [
        { sourceKey: 'v1', sequence: 1, name: 'v1' },
        { sourceKey: 'v2', sequence: 2, name: 'v2' },
        { sourceKey: 'v3', sequence: 3, name: 'v3' },
        { sourceKey: 'v4', sequence: 4, name: 'v4' },
      ]);
      const version = (key: string): string => {
        const found = versions.get(key);
        if (found === undefined) {
          throw new Error(key);
        }
        return found;
      };
      await insertTestSummary(db(), {
        billVersionId: version('v1'),
        generator: 'crs',
        headline: 'oldest',
        bodyMarkdown: 'x',
        structured: { actionDate: '2024-03-01' },
        generatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      await insertTestSummary(db(), {
        billVersionId: version('v2'),
        generator: 'crs',
        headline: 'newest',
        bodyMarkdown: 'x',
        structured: { actionDate: '2025-09-09' },
        generatedAt: new Date('2026-01-01T00:00:00Z'),
      });
      await insertTestSummary(db(), {
        billVersionId: version('v3'),
        generator: 'crs',
        headline: 'tie-older-generated',
        bodyMarkdown: 'x',
        structured: { actionDate: '2024-03-01' },
        generatedAt: new Date('2025-01-01T00:00:00Z'),
      });
      await insertTestSummary(db(), {
        billVersionId: version('v4'),
        generator: 'lsa',
        headline: 'lsa-no-date',
        bodyMarkdown: 'x',
        structured: {},
      });
      const bill = (await readBillPages(db())).find((view) => view.slug === 'hr-30-119');
      expect(bill?.officialSummaryCandidates.map((candidate) => candidate.headline)).toEqual([
        'newest',
        'oldest',
        'tie-older-generated',
        'lsa-no-date',
      ]);
      expect(bill?.officialSummaryCandidates.at(-1)?.crsActionDate).toBeNull();
    });

    it('an Indiana bill with one current lsa row yields exactly one candidate; a second current row on the same version is impossible (unique index)', async () => {
      const billId = await stateBill(31);
      const ids = await replaceTestBillVersions(db(), billId, [
        { sourceKey: 'v', sequence: 1, name: 'v' },
      ]);
      const versionId = ids.get('v');
      if (versionId === undefined) {
        throw new Error('no version');
      }
      await insertTestSummary(db(), {
        billVersionId: versionId,
        generator: 'lsa',
        headline: 'digest',
        bodyMarkdown: 'x',
        structured: {},
      });
      await expect(
        insertTestSummary(db(), {
          billVersionId: versionId,
          generator: 'lsa',
          headline: 'digest 2',
          bodyMarkdown: 'y',
          structured: {},
        }),
      ).rejects.toThrow();
      const bill = (await readBillPages(db())).find((view) => view.slug === 'hb-31-2026');
      expect(bill?.officialSummaryCandidates).toHaveLength(1);
      expect(bill?.officialSummaryCandidates[0]).toMatchObject({
        generator: 'lsa',
        crsActionDate: null,
        model: null,
        promptVersion: null,
        isCurrent: true,
      });
    });
  });

  describe('(4) seats, parties and federal positions', () => {
    it('a US Senate seat with a null district number is still a seat; party comes from the term, not the position', async () => {
      const senator = await insertTestLegislator(db(), {
        slug: 'us-senator',
        displayName: 'US Senator',
        level: 'federal',
        party: 'Independent',
        source: 'congress_gov',
        sourceId: 'S000001',
      });
      await insertTestTerm(db(), {
        legislatorId: senator,
        districtId: await findDistrictId(db(), 'IN-US-SEN'),
        chamber: 'senate',
        startOn: '2025-01-03',
        party: 'Republican',
      });
      const vote = await insertTestVote(db(), {
        sessionId: federalSession,
        level: 'federal',
        chamber: 'senate',
        source: 'senate_gov',
        sourceId: '119-1-00001',
        congressSession: 1,
        rollCallNumber: 1,
        votedOn: '2025-02-01',
        question: 'q',
        result: 'Agreed to',
        yesCount: 52,
        noCount: 48,
        raw: { roll_call_vote: { tie_breaker: { by_whom: '', tie_breaker_vote: '' } } },
      });
      await replaceTestVotePositions(db(), vote, [
        {
          voterKey: 'S000001',
          voterName: 'Senator',
          legislatorId: senator,
          option: 'yes',
          party: 'D',
        },
      ]);
      const view = (await readVotePages(db())).at(0);
      expect(view?.counts).toEqual({ yes: 52, no: 48, present: 0, notVoting: 0 });
      expect(view?.positions).toHaveLength(1);
      expect(view?.positions[0]?.seatAtVote).toEqual({
        districtNumber: null,
        termParty: 'Republican',
      });
      expect(view?.positions[0]?.positionParty).toBe('D');
      expect(view?.tieBreaker).toBeNull();
    });

    it('seat date boundaries: start day and end day inclusive, the day before and after are not seated; the newest overlapping term wins', async () => {
      const member = await stateLegislator('boundary');
      await insertTestTerm(db(), {
        legislatorId: member,
        districtId: await findDistrictId(db(), 'IN-HD-97'),
        chamber: 'house',
        startOn: '2024-11-06',
        endOn: '2025-12-31',
        party: 'Democratic',
      });
      await insertTestTerm(db(), {
        legislatorId: member,
        districtId: await findDistrictId(db(), 'IN-HD-20'),
        chamber: 'house',
        startOn: '2025-12-31',
        party: 'Republican',
      });
      const dates = ['2024-11-05', '2024-11-06', '2025-12-30', '2025-12-31', '2026-01-01'];
      for (const [index, votedOn] of dates.entries()) {
        const vote = await insertTestVote(db(), {
          sessionId: stateSession,
          level: 'state',
          chamber: 'house',
          source: 'openstates',
          sourceId: `in:2026:house:rc:${index + 1}`,
          rollCallNumber: index + 1,
          votedOn,
          question: 'q',
          result: 'passed',
        });
        await replaceTestVotePositions(db(), vote, [
          { voterKey: 'm', voterName: 'M', legislatorId: member, option: 'yes' },
        ]);
      }
      const seats = (await readVotePages(db())).map((view) => {
        const seat = view.positions[0]?.seatAtVote;
        return seat === null || seat === undefined
          ? null
          : `${seat.districtNumber}:${seat.termParty}`;
      });
      expect(seats).toEqual([
        null,
        '97:Democratic',
        '97:Democratic',
        '20:Republican',
        '20:Republican',
      ]);
    });

    it('seatedInOtherChamberAtVote is true only for a live term in the other chamber covering the vote date', async () => {
      const member = await stateLegislator('cross');
      const houseTerm = await insertTestTerm(db(), {
        legislatorId: member,
        districtId: await findDistrictId(db(), 'IN-HD-97'),
        chamber: 'house',
        startOn: '2024-01-01',
      });
      const vote = await insertTestVote(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'senate',
        source: 'openstates',
        sourceId: 'in:2026:senate:rc:1',
        rollCallNumber: 1,
        votedOn: '2026-02-01',
        question: 'q',
        result: 'passed',
      });
      await replaceTestVotePositions(db(), vote, [
        { voterKey: 'm', voterName: 'M', legislatorId: member, option: 'yes' },
        { voterKey: 'u', voterName: 'Unresolved', legislatorId: null, option: 'no' },
      ]);
      const positions = async () => (await readVotePages(db())).at(0)?.positions ?? [];
      const byKey = async (key: string) =>
        (await positions()).find((position) => position.voterKey === key);
      expect((await byKey('m'))?.seatedInOtherChamberAtVote).toBe(true);
      expect((await byKey('m'))?.seatAtVote).toBeNull();
      expect(await byKey('u')).toMatchObject({
        legislator: null,
        seatAtVote: null,
        seatedInOtherChamberAtVote: false,
      });
      await removeTestTerm(db(), houseTerm);
      expect((await byKey('m'))?.seatedInOtherChamberAtVote).toBe(false);
    });

    it('federal votes list only the positions stored, whatever the chamber-wide totals', async () => {
      const member = await insertTestLegislator(db(), {
        slug: 'us-rep',
        displayName: 'US Rep',
        level: 'federal',
        source: 'congress_gov',
        sourceId: 'R000001',
      });
      const vote = await insertTestVote(db(), {
        sessionId: federalSession,
        level: 'federal',
        chamber: 'house',
        source: 'congress_gov',
        sourceId: '119-1-1',
        congressSession: 1,
        rollCallNumber: 1,
        votedOn: '2025-02-01',
        question: 'q',
        result: 'Passed',
        yesCount: 218,
        noCount: 214,
        presentCount: 1,
        notVotingCount: 2,
      });
      await replaceTestVotePositions(db(), vote, [
        { voterKey: 'R000001', voterName: 'Rep', legislatorId: member, option: 'yes' },
      ]);
      const view = (await readVotePages(db())).at(0);
      expect(view?.counts).toEqual({ yes: 218, no: 214, present: 1, notVoting: 2 });
      expect(view?.positions).toHaveLength(1);
    });
  });

  describe('(5) bad stored data throws WEB_STORED_DATA_INVALID without leaking the payload', () => {
    const SECRET = 'SECRET-PAYLOAD-MARKER';

    it('a federal raw sponsor without a bioguideId', async () => {
      await federalBill(40, {
        raw: { sponsors: [{ firstName: SECRET, lastName: 'L', party: 'R', state: 'IN' }] },
      });
      const error = expectStoredDataInvalid(await rejection(readBillPages(db())));
      expect(error.location.table).toBe('bills');
      expect(error.location.naturalKey).toContain('hr-40-119');
      expect(`${error.message} ${JSON.stringify(error.context)}`).not.toContain(SECRET);
    });

    it('garbage raw on an Indiana bill is never read; a federal bill with no cosponsors key has 0', async () => {
      await insertTestBill(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'house',
        billType: 'hb',
        number: 41,
        identifier: 'HB 41',
        slug: 'hb-41-2026',
        title: 't',
        raw: { sponsors: SECRET },
      });
      await federalBill(42, { raw: { sponsors: [SPONSOR] } });
      const views = await readBillPages(db());
      expect(views.find((view) => view.slug === 'hb-41-2026')?.federalSponsor).toBeNull();
      const federal = views.find((view) => view.slug === 'hr-42-119');
      expect(federal?.federalSponsor).toMatchObject({
        bioguideId: 'X000001',
        middleName: null,
        district: null,
        legislatorSlug: null,
        isHouseMember: true,
      });
      expect(federal?.federalCosponsorCount).toBe(0);
    });

    it('a federal bill known only from its listing never parses raw: garbage there is pending, not an error', async () => {
      await federalBill(44, {
        raw: { sponsors: SECRET, cosponsors: 'nope' },
        detailFetchedAt: null,
      });
      const [pending] = await readBillPages(db(), { kind: 'keys', keys: ['hr-44-119'] });
      expect(pending).toMatchObject({
        detailPending: true,
        federalSponsor: null,
        federalCosponsorCount: null,
      });
    });

    it('an unknown sponsorship role throws in both the bill and the legislator read', async () => {
      const member = await stateLegislator('odd-role');
      const billId = await stateBill(43);
      await replaceTestSponsorships(db(), billId, [
        {
          sourceKey: 'x',
          legislatorId: member,
          sponsorName: 'X',
          role: 'sponsor-ish',
          isPrimary: false,
        },
      ]);
      expect(expectStoredDataInvalid(await rejection(readBillPages(db()))).location.column).toBe(
        'role',
      );
      expectStoredDataInvalid(await rejection(readLegislatorPages(db())));
    });

    it('a withdrawn or removed sponsorship with an unknown role does not stop the legislator read', async () => {
      const member = await stateLegislator('odd-role-gone');
      const billId = await stateBill(44);
      await replaceTestSponsorships(db(), billId, [
        {
          sourceKey: 'x',
          legislatorId: member,
          sponsorName: 'X',
          role: 'sponsor-ish',
          isPrimary: false,
        },
      ]);
      await replaceTestSponsorships(db(), billId, []);
      await expect(readLegislatorPages(db())).resolves.toBeDefined();
      await expect(readBillPages(db())).resolves.toBeDefined();
    });

    it('a senate_gov vote: tie-break outside Yea/Nay/empty, or missing, throws; Nay maps to no', async () => {
      const make = async (id: string, raw: unknown) =>
        insertTestVote(db(), {
          sessionId: federalSession,
          level: 'federal',
          chamber: 'senate',
          source: 'senate_gov',
          sourceId: id,
          congressSession: 1,
          rollCallNumber: Number(id.slice(-5)),
          votedOn: '2025-02-01',
          question: 'q',
          result: 'r',
          raw,
        });
      const nay = await make('119-1-00001', {
        roll_call_vote: { tie_breaker: { by_whom: 'VP', tie_breaker_vote: 'Nay' } },
      });
      expect((await readVotePages(db())).at(0)?.tieBreaker).toEqual({ byWhom: 'VP', option: 'no' });
      await removeTestVote(db(), nay);
      await make('119-1-00002', {
        roll_call_vote: { tie_breaker: { by_whom: 'VP', tie_breaker_vote: 'Maybe' } },
      });
      expectStoredDataInvalid(await rejection(readVotePages(db())));
      await make('119-1-00003', {});
      expectStoredDataInvalid(await rejection(readVotePages(db())));
    });

    it('bad data on a removed vote is not read', async () => {
      const id = await insertTestVote(db(), {
        sessionId: federalSession,
        level: 'federal',
        chamber: 'senate',
        source: 'senate_gov',
        sourceId: '119-1-00009',
        congressSession: 1,
        rollCallNumber: 9,
        votedOn: '2025-02-01',
        question: 'q',
        result: 'r',
        raw: { roll_call_vote: { tie_breaker: 'garbage' } },
        documents: [{ nope: 1 }] as never,
      });
      await removeTestVote(db(), id);
      await expect(readVotePages(db())).resolves.toEqual([]);
    });

    it('malformed documents on a live vote throw', async () => {
      await insertTestVote(db(), {
        sessionId: stateSession,
        level: 'state',
        chamber: 'house',
        source: 'openstates',
        sourceId: 'in:2026:house:rc:77',
        rollCallNumber: 77,
        votedOn: '2026-01-01',
        question: 'q',
        result: 'r',
        documents: [{ nope: 1 }] as never,
      });
      expectStoredDataInvalid(await rejection(readVotePages(db())));
    });

    it('malformed version links, and a crs summary without an ISO action date, throw', async () => {
      const billId = await federalBill(45);
      const ids = await replaceTestBillVersions(db(), billId, [
        {
          sourceKey: 'ih',
          sequence: 1,
          name: 'ih',
          links: [{ nope: 1 }] as unknown as readonly BillVersionLink[],
        },
      ]);
      expectStoredDataInvalid(await rejection(readBillPages(db())));
      await replaceTestBillVersions(db(), billId, [{ sourceKey: 'ih', sequence: 1, name: 'ih' }]);
      const versionId = ids.get('ih');
      if (versionId === undefined) {
        throw new Error('no id');
      }
      await insertTestSummary(db(), {
        billVersionId: versionId,
        generator: 'crs',
        headline: 'h',
        bodyMarkdown: 'b',
        structured: { actionDate: 'June 1' },
      });
      expectStoredDataInvalid(await rejection(readBillPages(db())));
    });
  });

  describe('(7) enumeration and snapshot', () => {
    it('empty keys select nothing; unknown keys select nothing; limits outside 1..50 reject before any read', async () => {
      await stateLegislator('someone');
      await stateBill(50);
      expect(await readLegislatorPages(db(), LIMITS, { kind: 'keys', keys: [] })).toEqual([]);
      expect(await readBillPages(db(), { kind: 'keys', keys: [] })).toEqual([]);
      expect(await readVotePages(db(), { kind: 'keys', keys: [] })).toEqual([]);
      expect(await readBillPages(db(), { kind: 'keys', keys: ['nope'] })).toEqual([]);
      for (const bad of [0, 51, 1.5, Number.NaN, -1]) {
        await expect(
          readSitePages(db(), { sponsorshipsPerRole: bad, recentVotes: 20 }),
        ).rejects.toThrow(RangeError);
        await expect(
          readSitePages(db(), { sponsorshipsPerRole: 10, recentVotes: bad }),
        ).rejects.toThrow(RangeError);
      }
      await expect(
        readSitePages(db(), { sponsorshipsPerRole: 1, recentVotes: 50 }),
      ).resolves.toBeDefined();
    });

    it('one snapshot: a bill and a vote committed after the first statement are in no list of that read, and are in the next read', async () => {
      await stateBill(60);
      const readerPool = new pg.Pool({
        connectionString: resolveTestDatabaseConnectionString(),
        max: 2,
      });
      let fired = false;
      const originalConnect = readerPool.connect.bind(readerPool) as () => Promise<pg.PoolClient>;
      const interceptingConnect = async (): Promise<pg.PoolClient> => {
        const client = await originalConnect();
        return new Proxy(client, {
          get(target, property) {
            const value: unknown = Reflect.get(target, property, target);
            if (property !== 'query' || typeof value !== 'function') {
              return typeof value === 'function' ? value.bind(target) : value;
            }
            return async (...args: unknown[]): Promise<unknown> => {
              const result: unknown = await Reflect.apply(value, target, args);
              const first = args[0];
              const text =
                typeof first === 'string'
                  ? first
                  : String((first as { readonly text?: unknown }).text ?? '');
              if (
                !fired &&
                /select/i.test(text) &&
                /"legislators"/.test(text) &&
                !/^begin/i.test(text)
              ) {
                fired = true;
                // A different connection commits new rows in the middle of the read.
                const lateBill = await stateBill(61);
                await insertTestVote(db(), {
                  sessionId: stateSession,
                  level: 'state',
                  chamber: 'house',
                  source: 'openstates',
                  sourceId: 'in:2026:house:rc:61',
                  rollCallNumber: 61,
                  votedOn: '2026-03-01',
                  question: 'late',
                  result: 'r',
                  billId: lateBill,
                });
              }
              return result;
            };
          },
        });
      };
      readerPool.connect = interceptingConnect as unknown as typeof readerPool.connect;
      const reader = drizzle(readerPool);
      try {
        const during = await readSitePages(reader as unknown as DatabaseExecutor, LIMITS);
        expect(fired).toBe(true);
        expect(during.bills.map((view) => view.slug)).toEqual(['hb-60-2026']);
        expect(during.votes).toEqual([]);
        const after = await readSitePages(db(), LIMITS);
        expect(after.bills.map((view) => view.slug)).toEqual(['hb-60-2026', 'hb-61-2026']);
        expect(after.votes.map((view) => view.bill?.slug)).toEqual(['hb-61-2026']);
      } finally {
        await readerPool.end();
      }
    });
  });
});
