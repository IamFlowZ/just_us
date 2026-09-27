import { describe, expect, it } from 'vitest';
import { expectConstraintViolation } from '../testing/postgres-errors.js';
import { singleRow } from '../testing/rows.js';
import { useTestDatabase } from '../testing/use-test-database.js';
import { bills, billVersions, legislativeSessions } from './legislation.js';
import { districts } from './people.js';
import { subscribers } from './subscribers.js';
import { type SummaryInsert, summaries } from './summaries.js';
import { votes } from './votes.js';

describe('schema constraints', () => {
  const testDatabase = useTestDatabase();

  describe('summaries: exactly one target', () => {
    async function createTargets(): Promise<{ billVersionId: string; voteId: string }> {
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
            sourceId: '119-hr-1',
            sessionId: session.id,
            chamber: 'house',
            billType: 'hr',
            number: 1,
            identifier: 'H.R. 1',
            slug: 'hr-1-119',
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
            sourceId: '119-2-1',
            sessionId: session.id,
            votedOn: '2026-01-15',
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
      headline: 'Headline',
      bodyMarkdown: 'Body',
      structured: {},
      inputSha256: 'abc',
    };

    it('rejects a summary with both a bill version and a vote', async () => {
      const targets = await createTargets();
      await expectConstraintViolation(
        testDatabase.db.insert(summaries).values({ ...baseSummary, ...targets }),
        'summaries_exactly_one_target_check',
      );
    });

    it('rejects a summary with neither target', async () => {
      await expectConstraintViolation(
        testDatabase.db.insert(summaries).values(baseSummary),
        'summaries_exactly_one_target_check',
      );
    });

    it('accepts a summary with exactly one target', async () => {
      const { billVersionId, voteId } = await createTargets();
      await expect(
        testDatabase.db.insert(summaries).values({ ...baseSummary, billVersionId }),
      ).resolves.toBeDefined();
      await expect(
        testDatabase.db.insert(summaries).values({ ...baseSummary, voteId }),
      ).resolves.toBeDefined();
    });
  });

  describe('districts: unique seat with nulls not distinct', () => {
    const statewide = {
      level: 'federal',
      chamber: 'senate',
      state: 'IN',
      number: null,
      name: 'Indiana (statewide, U.S. Senate)',
    } as const;

    it('rejects a second statewide row even though its number is null', async () => {
      await testDatabase.db.insert(districts).values({ ...statewide, code: 'IN-US-SEN' });
      await expectConstraintViolation(
        testDatabase.db.insert(districts).values({ ...statewide, code: 'IN-US-SEN-DUPLICATE' }),
        'districts_seat_unique',
      );
    });

    it('still allows distinct numbered districts in the same chamber', async () => {
      await expect(
        testDatabase.db.insert(districts).values([
          {
            level: 'federal',
            chamber: 'house',
            state: 'IN',
            number: 1,
            code: 'IN-CD-01',
            name: '1st',
          },
          {
            level: 'federal',
            chamber: 'house',
            state: 'IN',
            number: 2,
            code: 'IN-CD-02',
            name: '2nd',
          },
        ]),
      ).resolves.toBeDefined();
    });

    it('rejects a duplicate (code, cycle)', async () => {
      await testDatabase.db.insert(districts).values({
        level: 'state',
        chamber: 'house',
        state: 'IN',
        number: 7,
        code: 'IN-HD-07',
        name: 'HD 7',
      });
      await expectConstraintViolation(
        testDatabase.db.insert(districts).values({
          level: 'state',
          chamber: 'house',
          state: 'IN',
          number: 8,
          code: 'IN-HD-07',
          name: 'HD 8',
        }),
        'districts_code_cycle_unique',
      );
    });
  });

  describe('subscribers: case-insensitive unique email', () => {
    it('rejects the same address in different case', async () => {
      await testDatabase.db
        .insert(subscribers)
        .values({ email: 'Person@Example.com', unsubscribeToken: 'token-1' });
      await expectConstraintViolation(
        testDatabase.db
          .insert(subscribers)
          .values({ email: 'person@example.com', unsubscribeToken: 'token-2' }),
        'subscribers_email_idx',
      );
    });
  });
});
