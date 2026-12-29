/** Tester: the purge (M4-02) against a new request for a stale pending row (M4-01 §4.1, §4.4). */
import { magicLinkTokens, subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it, vi } from 'vitest';
import { insertTestSubscriber } from '../testing/subscriber-rows.js';
import { testEmailAddress } from '../testing/test-message.js';
import { purgeSubscribers } from './purge-subscribers.js';
import { requestSubscription } from './request-subscription.js';

const NOW = new Date('2027-01-10T12:00:00Z');
const EIGHT_DAYS_MS = 8 * 86_400_000;
const EMAIL = 'resident@example.invalid';
const SELECTION = {
  districtIds: [
    '0199a1b2-0000-7000-8000-000000000001',
    '0199a1b2-0000-7000-8000-000000000002',
    '0199a1b2-0000-7000-8000-000000000003',
    '0199a1b2-0000-7000-8000-000000000004',
  ],
  districtCycle: '2022',
} as const;

describe('the purge and a new request for a stale pending row', () => {
  const testDatabase = useTestDatabase();
  const staleRow = (): Promise<string> =>
    insertTestSubscriber(testDatabase.db, {
      email: EMAIL,
      status: 'pending',
      confirmedAt: null,
      createdAt: new Date(NOW.getTime() - EIGHT_DAYS_MS),
    });
  const ask = (db: Parameters<typeof requestSubscription>[0]) =>
    requestSubscription(db, { email: testEmailAddress(EMAIL), selection: SELECTION, now: NOW });
  const counts = async (): Promise<{ subscribers: number; tokens: number }> => ({
    subscribers: (await testDatabase.db.select().from(subscribers)).length,
    tokens: (await testDatabase.db.select().from(magicLinkTokens)).length,
  });

  it('request, then purge: the fresh link keeps the row', async () => {
    await staleRow();
    expect((await ask(testDatabase.db)).kind).toBe('send-confirmation');
    await purgeSubscribers(testDatabase.db, NOW);
    expect(await counts()).toEqual({ subscribers: 1, tokens: 1 });
  });

  it('purge, then request: a new row and a link', async () => {
    await staleRow();
    await purgeSubscribers(testDatabase.db, NOW);
    expect((await ask(testDatabase.db)).kind).toBe('send-confirmation');
    expect(await counts()).toEqual({ subscribers: 1, tokens: 1 });
  });

  it('purge starting while the request has not committed: the issued link survives', async () => {
    await staleRow();
    const { purge, outcome } = await testDatabase.db.transaction(async (transaction) => {
      const requested = await ask(transaction);
      const running = purgeSubscribers(testDatabase.db, NOW);
      // The purge is now waiting for the row the request holds.
      await vi.waitFor(async () => {
        const waiting = await testDatabase.pool.query(
          `select 1 from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query ilike 'delete from "subscribers"%'`,
        );
        expect(waiting.rowCount).toBe(1);
      });
      return { purge: running, outcome: requested };
    });
    await purge;
    expect(outcome.kind).toBe('send-confirmation');
    // A mail with this link is about to leave: the row and the token must still be there.
    expect(await counts()).toEqual({ subscribers: 1, tokens: 1 });
  });
});
