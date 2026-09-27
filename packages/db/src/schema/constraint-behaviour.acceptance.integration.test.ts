/**
 * Independent behavioural tests of the constraints docs/design/schema.md calls for: attempts to
 * write data the design says must be rejected actually fail, and the one cascade the design
 * documents ("Legislators are never deleted" notwithstanding, `terms` is defensively cascaded)
 * actually happens. Complements schema-conformance.acceptance.integration.test.ts, which checks
 * the constraints exist; this file checks they work.
 */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  expectConstraintViolation,
  findPostgresError,
  POSTGRES_ERROR_CODES,
} from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { bills, billVersions, legislativeSessions, sponsorships } from './legislation.js';
import { districts, legislators, terms } from './people.js';
import { digestIssues, sends, subscribers } from './subscribers.js';
import { type SummaryInsert, summaries } from './summaries.js';
import { votes } from './votes.js';

describe('constraint behaviour (docs/design/schema.md)', () => {
  const testDatabase = useTestDatabase();

  describe('summaries: exactly one of bill_version_id / vote_id', () => {
    async function createTargets(db: typeof testDatabase.db): Promise<{
      billVersionId: string;
      voteId: string;
    }> {
      const session = singleRow(
        await db
          .insert(legislativeSessions)
          .values({ level: 'federal', identifier: '119', name: '119th Congress' })
          .returning({ id: legislativeSessions.id }),
        'session',
      );
      const bill = singleRow(
        await db
          .insert(bills)
          .values({
            level: 'federal',
            source: 'congress_gov',
            sourceId: '119-hr-9',
            sessionId: session.id,
            chamber: 'house',
            billType: 'hr',
            number: 9,
            identifier: 'H.R. 9',
            slug: 'hr-9-119',
            title: 'A bill',
          })
          .returning({ id: bills.id }),
        'bill',
      );
      const version = singleRow(
        await db
          .insert(billVersions)
          .values({ billId: bill.id, sequence: 1, sourceKey: 'ih', name: 'Introduced in House' })
          .returning({ id: billVersions.id }),
        'bill version',
      );
      const vote = singleRow(
        await db
          .insert(votes)
          .values({
            level: 'federal',
            chamber: 'house',
            source: 'congress_gov',
            sourceId: '119-2-9',
            sessionId: session.id,
            votedOn: '2026-02-01',
            question: 'On Passage',
            result: 'Passed',
          })
          .returning({ id: votes.id }),
        'vote',
      );
      return { billVersionId: version.id, voteId: vote.id };
    }

    const baseSummary: SummaryInsert = {
      generator: 'llm',
      headline: 'A headline',
      bodyMarkdown: 'Body',
      structured: {},
      inputSha256: 'deadbeef',
    };

    it('rejects a row with both targets set', async () => {
      const { db } = testDatabase;
      const targets = await createTargets(db);
      await expectConstraintViolation(
        db.insert(summaries).values({ ...baseSummary, ...targets }),
        'summaries_exactly_one_target_check',
      );
    });

    it('rejects a row with neither target set', async () => {
      await expectConstraintViolation(
        testDatabase.db.insert(summaries).values(baseSummary),
        'summaries_exactly_one_target_check',
      );
    });

    it('accepts a row with exactly one target set (either one)', async () => {
      const { db } = testDatabase;
      const { billVersionId, voteId } = await createTargets(db);
      await expect(
        db.insert(summaries).values({ ...baseSummary, billVersionId }),
      ).resolves.toBeDefined();
      await expect(db.insert(summaries).values({ ...baseSummary, voteId })).resolves.toBeDefined();
    });
  });

  describe('districts: the statewide seat is unique even with a null number', () => {
    it('rejects a second statewide US Senate row', async () => {
      const { db } = testDatabase;
      const statewide = {
        level: 'federal' as const,
        chamber: 'senate' as const,
        state: 'IN',
        number: null,
        name: 'Indiana (statewide, U.S. Senate)',
      };
      await db.insert(districts).values({ ...statewide, code: 'IN-US-SEN' });
      await expectConstraintViolation(
        db.insert(districts).values({ ...statewide, code: 'IN-US-SEN-2' }),
        'districts_seat_unique',
      );
    });

    it('rejects a duplicate (code, cycle) even for a different seat', async () => {
      const { db } = testDatabase;
      await db.insert(districts).values({
        level: 'state',
        chamber: 'house',
        state: 'IN',
        number: 7,
        code: 'IN-HD-07',
        name: 'Indiana House District 7',
      });
      await expectConstraintViolation(
        db.insert(districts).values({
          level: 'state',
          chamber: 'senate',
          state: 'IN',
          number: 99,
          code: 'IN-HD-07',
          name: 'wrong seat, same code',
        }),
        'districts_code_cycle_unique',
      );
    });
  });

  describe('subscribers: email is unique case-insensitively', () => {
    it('rejects the same address differing only by case', async () => {
      const { db } = testDatabase;
      await db
        .insert(subscribers)
        .values({ email: 'Reader@Example.com', unsubscribeToken: 'tok-1' });
      await expectConstraintViolation(
        db.insert(subscribers).values({ email: 'reader@example.com', unsubscribeToken: 'tok-2' }),
        'subscribers_email_idx',
      );
    });
  });

  describe('sends: never double-send', () => {
    it('rejects a second send for the same issue and subscriber', async () => {
      const { db } = testDatabase;
      const issue = singleRow(
        await db
          .insert(digestIssues)
          .values({ cadence: 'weekly', periodStart: '2026-01-05', periodEnd: '2026-01-11' })
          .returning({ id: digestIssues.id }),
        'issue',
      );
      const subscriber = singleRow(
        await db
          .insert(subscribers)
          .values({ email: 'digest-reader@example.com', unsubscribeToken: 'tok-send' })
          .returning({ id: subscribers.id }),
        'subscriber',
      );
      await db.insert(sends).values({ issueId: issue.id, subscriberId: subscriber.id });
      await expectConstraintViolation(
        db.insert(sends).values({ issueId: issue.id, subscriberId: subscriber.id }),
        'sends_issue_id_subscriber_id_unique',
      );
    });
  });

  describe('terms: cascades when a legislator is deleted', () => {
    it('deletes the term row when its legislator is deleted', async () => {
      const { db } = testDatabase;
      const legislator = singleRow(
        await db
          .insert(legislators)
          .values({
            level: 'federal',
            source: 'congress_gov',
            sourceId: 'D001',
            slug: 'member-d001',
            displayName: 'Member D001',
          })
          .returning({ id: legislators.id }),
        'legislator',
      );
      const district = singleRow(
        await db
          .insert(districts)
          .values({
            level: 'federal',
            chamber: 'house',
            state: 'IN',
            number: 3,
            code: 'IN-CD-03',
            name: "Indiana's 3rd congressional district",
          })
          .returning({ id: districts.id }),
        'district',
      );
      await db.insert(terms).values({
        legislatorId: legislator.id,
        districtId: district.id,
        chamber: 'house',
        startOn: '2025-01-03',
      });

      await db.delete(legislators).where(eq(legislators.id, legislator.id));

      const remainingTerms = await db.select().from(terms).where(eq(terms.districtId, district.id));
      expect(remainingTerms).toHaveLength(0);
      const remainingLegislators = await db
        .select()
        .from(legislators)
        .where(eq(legislators.id, legislator.id));
      expect(remainingLegislators).toHaveLength(0);
    });

    it('restricts deletion of a legislator who still has sponsorships (no cascade there)', async () => {
      const { db } = testDatabase;
      const session = singleRow(
        await db
          .insert(legislativeSessions)
          .values({ level: 'federal', identifier: '119', name: '119th Congress' })
          .returning({ id: legislativeSessions.id }),
        'session',
      );
      const bill = singleRow(
        await db
          .insert(bills)
          .values({
            level: 'federal',
            source: 'congress_gov',
            sourceId: '119-hr-42',
            sessionId: session.id,
            chamber: 'house',
            billType: 'hr',
            number: 42,
            identifier: 'H.R. 42',
            slug: 'hr-42-119',
            title: 'Another bill',
          })
          .returning({ id: bills.id }),
        'bill',
      );
      const legislator = singleRow(
        await db
          .insert(legislators)
          .values({
            level: 'federal',
            source: 'congress_gov',
            sourceId: 'D002',
            slug: 'member-d002',
            displayName: 'Member D002',
          })
          .returning({ id: legislators.id }),
        'legislator',
      );
      await db.insert(sponsorships).values({
        billId: bill.id,
        legislatorId: legislator.id,
        sponsorName: 'Member D002',
        role: 'sponsor',
        isPrimary: true,
        sourceKey: 'S042',
      });

      let caught: unknown;
      try {
        await db.delete(legislators).where(eq(legislators.id, legislator.id));
      } catch (error) {
        caught = error;
      }
      const details = findPostgresError(caught);
      expect(details?.code).toBe(POSTGRES_ERROR_CODES.foreignKeyViolation);
      const stillThere = await db
        .select()
        .from(legislators)
        .where(eq(legislators.id, legislator.id));
      expect(stillThere).toHaveLength(1);
    });
  });
});
