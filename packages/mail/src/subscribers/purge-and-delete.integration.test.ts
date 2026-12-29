import { randomUUID } from 'node:crypto';
import { magicLinkTokens, sends, subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { insertTestSend, insertTestSubscriber } from '../testing/subscriber-rows.js';
import { testEmailAddress } from '../testing/test-message.js';
import { deleteSubscriber } from './delete-subscriber.js';
import { purgeSubscribers } from './purge-subscribers.js';

const NOW = new Date('2026-12-28T12:00:00Z');
const HOUR_MS = 3_600_000;
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 24 * HOUR_MS);
const OLD = daysAgo(7.1);
const RECENT = daysAgo(6.9);

describe('purgeSubscribers and deleteSubscriber', () => {
  const testDatabase = useTestDatabase();
  const insertToken = (subscriberId: string, expiresAt: Date) =>
    testDatabase.db.insert(magicLinkTokens).values({
      subscriberId,
      tokenHash: randomUUID(),
      purpose: 'manage',
      expiresAt,
      createdAt: OLD,
    });
  const remainingIds = async (): Promise<readonly string[]> =>
    (await testDatabase.db.select({ id: subscribers.id }).from(subscribers)).map(({ id }) => id);

  it.each([
    ['pending, old', { status: 'pending', createdAt: OLD, confirmedAt: null }, true],
    [
      'unsubscribed before confirming, old',
      { status: 'unsubscribed', createdAt: OLD, confirmedAt: null },
      false,
    ],
    [
      'pending, under seven days',
      { status: 'pending', createdAt: RECENT, confirmedAt: null },
      false,
    ],
    ['bounced, never confirmed', { status: 'bounced', createdAt: OLD, confirmedAt: null }, false],
    [
      'complained, never confirmed',
      { status: 'complained', createdAt: OLD, confirmedAt: null },
      false,
    ],
    ['active', { status: 'active', createdAt: OLD }, false],
    ['unsubscribed after confirming', { status: 'unsubscribed', createdAt: OLD }, false],
  ] as const)('%s: deleted is %s', async (_name, values, isDeleted) => {
    const id = await insertTestSubscriber(testDatabase.db, values);
    const report = await purgeSubscribers(testDatabase.db, NOW);
    expect(report.subscribersDeleted).toBe(isDeleted ? 1 : 0);
    expect(await remainingIds()).toEqual(isDeleted ? [] : [id]);
  });

  it('keeps an old pending row while its link still works, and deletes expired tokens', async () => {
    const values = { status: 'pending', createdAt: OLD, confirmedAt: null } as const;
    const waiting = await insertTestSubscriber(testDatabase.db, values);
    await insertToken(waiting, new Date(NOW.getTime() + HOUR_MS));
    await insertToken(waiting, new Date(NOW.getTime() - HOUR_MS));
    expect(await purgeSubscribers(testDatabase.db, NOW)).toEqual({
      subscribersDeleted: 0,
      tokensDeleted: 1,
    });
    expect(await remainingIds()).toEqual([waiting]);
    const later = new Date(NOW.getTime() + 2 * HOUR_MS);
    expect((await purgeSubscribers(testDatabase.db, later)).subscribersDeleted).toBe(1);
  });

  it('deletes one person whatever the case, with their sends and tokens, and nobody else', async () => {
    const target = await insertTestSubscriber(testDatabase.db, {
      email: 'Resident@Example.invalid',
    });
    const other = await insertTestSubscriber(testDatabase.db);
    await insertTestSend(testDatabase.db, target);
    await insertToken(target, NOW);
    const email = testEmailAddress('resident@example.INVALID');
    expect(await deleteSubscriber(testDatabase.db, email)).toBe('deleted');
    expect(await remainingIds()).toEqual([other]);
    expect(await testDatabase.db.select().from(sends)).toEqual([]);
    expect(await testDatabase.db.select().from(magicLinkTokens)).toEqual([]);
    expect(await deleteSubscriber(testDatabase.db, email)).toBe('not-found');
  });
});
