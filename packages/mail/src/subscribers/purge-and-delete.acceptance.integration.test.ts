/** Tester's boundaries for the purge, and `subscriber-delete` as a real process. */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { magicLinkTokens, subscribers } from '@just-us/db';
import { resolveTestDatabaseConnectionString, useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import { insertTestSubscriber } from '../testing/subscriber-rows.js';
import { purgeSubscribers } from './purge-subscribers.js';

const NOW = new Date('2027-01-10T12:00:00Z');
const DAY_MS = 86_400_000;
const SEVEN_DAYS_AGO = NOW.getTime() - 7 * DAY_MS;
const CLI = fileURLToPath(new URL('../cli.ts', import.meta.url));
const EMAIL = 'resident@example.invalid';

describe('the purge: boundaries', () => {
  const testDatabase = useTestDatabase();
  const ids = async (): Promise<Set<string>> =>
    new Set((await testDatabase.db.select().from(subscribers)).map((row) => row.id));
  const unconfirmed = (values: Partial<typeof subscribers.$inferInsert> = {}): Promise<string> =>
    insertTestSubscriber(testDatabase.db, {
      status: 'pending',
      confirmedAt: null,
      createdAt: new Date(SEVEN_DAYS_AGO - 1),
      ...values,
    });
  const token = async (
    subscriberId: string,
    expiresAt: Date,
    createdAt = new Date(SEVEN_DAYS_AGO - 1),
  ): Promise<void> => {
    await testDatabase.db.insert(magicLinkTokens).values({
      subscriberId,
      tokenHash: randomUUID(),
      purpose: 'manage',
      expiresAt,
      createdAt,
    });
  };

  it('deletes only never-confirmed rows older than seven days, and only once', async () => {
    const stale = await unconfirmed();
    const kept = [
      // Stopped before confirming: the row is what limits later confirm mails (M4-01).
      await unconfirmed({ status: 'unsubscribed' }),
      await unconfirmed({ createdAt: new Date(SEVEN_DAYS_AGO) }),
      await unconfirmed({ status: 'bounced' }),
      await unconfirmed({ status: 'complained' }),
      await unconfirmed({ status: 'unsubscribed', confirmedAt: new Date(SEVEN_DAYS_AGO) }),
      await unconfirmed({ status: 'active', confirmedAt: new Date(SEVEN_DAYS_AGO) }),
    ];
    const withLiveToken = await unconfirmed();
    await token(withLiveToken, new Date(NOW.getTime() + 1));
    const expiredOfKept = kept[5] ?? '';
    await token(expiredOfKept, new Date(NOW.getTime() - 1));
    await token(expiredOfKept, NOW);
    // Expired, but the weekly cap still counts it.
    await token(expiredOfKept, new Date(NOW.getTime() - 1), new Date(SEVEN_DAYS_AGO));

    expect(await purgeSubscribers(testDatabase.db, NOW)).toEqual({
      subscribersDeleted: 1,
      tokensDeleted: 1,
    });
    const remaining = await ids();
    expect(remaining.has(stale)).toBe(false);
    expect(remaining).toEqual(new Set([...kept, withLiveToken]));
    expect(await purgeSubscribers(testDatabase.db, NOW)).toEqual({
      subscribersDeleted: 0,
      tokensDeleted: 0,
    });
  });
});

describe('subscriber-delete as a process', () => {
  const testDatabase = useTestDatabase();
  const run = (argv: readonly string[], input: string) =>
    new Promise<{ code: number; output: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        ['--conditions=development', '--import', 'tsx', CLI, ...argv],
        {
          env: {
            PATH: process.env['PATH'] ?? '',
            DATABASE_URL: resolveTestDatabaseConnectionString(),
            LOG_LEVEL: 'trace',
          },
          timeout: 45_000,
        },
        (error, stdout, stderr) => {
          resolve({
            code: error === null ? 0 : Number(error.code),
            output: `${stdout}${stderr}`,
          });
        },
      );
      child.stdin?.end(input);
    });
  const count = async (): Promise<number> =>
    (await testDatabase.db.select().from(subscribers)).length;

  it('refuses an address as an argument, without quoting it, and deletes nothing', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const result = await run(['subscriber-delete', EMAIL], `${EMAIL}\n`);
    expect(result.code).toBe(2);
    expect(result.output).not.toContain('@');
    expect(await count()).toBe(1);
  });

  it('reads the address from standard input, whatever its case, and never prints it', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    await insertTestSubscriber(testDatabase.db, { email: 'other@example.invalid' });
    const result = await run(['subscriber-delete'], 'Resident@Example.INVALID\r\n');
    expect(result).toMatchObject({ code: 0 });
    expect(result.output).toContain('deleted');
    expect(result.output).not.toContain('@');
    expect(await count()).toBe(1);
  });

  it.each([
    ['nothing', ''],
    ['a blank line', '\n'],
    ['a wildcard', '%\n'],
  ])('deletes nothing for %s', async (_name, input) => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const result = await run(['subscriber-delete'], input);
    expect(result.code).toBe(2);
    expect(await count()).toBe(1);
  });
});
