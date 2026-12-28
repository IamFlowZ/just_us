/** Rows for this package's integration tests. Every address is under .invalid. */
import { randomUUID } from 'node:crypto';
import { type Database, digestIssues, type SendStatus, sends, subscribers } from '@just-us/db';
import { singleRow } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';

export async function insertTestSubscriber(
  db: Database,
  values: Partial<typeof subscribers.$inferInsert> = {},
): Promise<string> {
  const rows = await db
    .insert(subscribers)
    .values({
      email: `resident-${randomUUID()}@example.invalid`,
      unsubscribeToken: randomUUID(),
      status: 'active',
      confirmedAt: new Date('2026-12-01T12:00:00Z'),
      ...values,
    })
    .returning({ id: subscribers.id });
  return singleRow(rows, 'subscriber').id;
}

/** One digest issue and one send of it. An `unknown` row was always claimed: by default, when it was queued. */
export async function insertTestSend(
  db: Database,
  subscriberId: string,
  values: {
    readonly status?: SendStatus;
    readonly queuedAt?: Date;
    readonly claimedAt?: Date;
  } = {},
): Promise<string> {
  const day = `2026-01-${String(1 + Math.floor(Math.random() * 28)).padStart(2, '0')}`;
  await db
    .insert(digestIssues)
    .values({ cadence: 'weekly', periodStart: day, periodEnd: day })
    .onConflictDoNothing();
  const issue = singleRow(
    await db
      .select({ id: digestIssues.id })
      .from(digestIssues)
      .where(eq(digestIssues.periodStart, day)),
    'digest issue',
  );
  const rows = await db
    .insert(sends)
    .values({
      issueId: issue.id,
      subscriberId,
      ...(values.status === 'unknown' ? { claimedAt: values.queuedAt ?? new Date() } : {}),
      ...values,
    })
    .returning({ id: sends.id });
  return singleRow(rows, 'send').id;
}

export async function readSend(db: Database, id: string): Promise<typeof sends.$inferSelect> {
  return singleRow(await db.select().from(sends).where(eq(sends.id, id)), 'send');
}

export async function readSubscriber(
  db: Database,
  id: string,
): Promise<typeof subscribers.$inferSelect> {
  return singleRow(await db.select().from(subscribers).where(eq(subscribers.id, id)), 'subscriber');
}
