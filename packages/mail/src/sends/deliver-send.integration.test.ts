/** The ledger: a mail leaves at most once, and never to someone who is not active (M4-02 §4.1). */
import { type SubscriberStatus, sends, subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { systemClock } from '@just-us/shared';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { MailMessageInvalidError } from '../errors.js';
import type { Sender, SendFailure } from '../sender/sender.js';
import { parseLinkToken } from '../subscribers/link-token.js';
import { unsubscribe } from '../subscribers/unsubscribe.js';
import { createFakeSender } from '../testing/fake-sender.js';
import { insertTestSend, insertTestSubscriber, readSend } from '../testing/subscriber-rows.js';
import { type DeliverSendInput, deliverSend } from './deliver-send.js';

const CONTENT = {
  subject: 'Digest',
  textBody: 'Text',
  htmlBody: '<p>Text</p>',
  stream: 'broadcast',
  oneClickUnsubscribeUrl: null,
} as const;
const inputFor = (sendId: string): DeliverSendInput => ({
  sendId,
  contentSha256: 'a'.repeat(64),
  buildMessage: () => CONTENT,
});

describe('deliverSend', () => {
  const testDatabase = useTestDatabase();
  const deliver = (sender: Sender, input: DeliverSendInput) =>
    deliverSend({ db: testDatabase.db, sender, clock: systemClock }, input);
  const queueSend = async (status: SubscriberStatus = 'active'): Promise<string> =>
    insertTestSend(testDatabase.db, await insertTestSubscriber(testDatabase.db, { status }));

  it('sends a queued row to its subscriber and records the receipt', async () => {
    const email = 'Resident@Example.invalid';
    const subscriberId = await insertTestSubscriber(testDatabase.db, {
      email,
      unsubscribeToken: 'token-of-this-test',
    });
    const sendId = await insertTestSend(testDatabase.db, subscriberId);
    const acceptedAt = new Date('2026-12-28T12:00:00Z');
    const sender = createFakeSender({ now: () => acceptedAt.getTime() });
    let seenToken = '';
    const outcome = await deliver(sender, {
      ...inputFor(sendId),
      buildMessage: ({ unsubscribeToken }) => {
        seenToken = unsubscribeToken.reveal();
        return CONTENT;
      },
    });
    expect(outcome).toEqual({ kind: 'sent' });
    expect(seenToken).toBe('token-of-this-test');
    expect(sender.attempted).toHaveLength(1);
    expect(sender.attempted[0]?.to.reveal()).toBe(email);
    expect(sender.attempted[0]?.tag).toBe(sendId);
    expect(await readSend(testDatabase.db, sendId)).toMatchObject({
      status: 'sent',
      provider: 'postmark',
      providerMessageId: 'fake-1',
      contentSha256: 'a'.repeat(64),
      sentAt: acceptedAt,
      error: null,
    });
  });

  it('dates the claim when the row is taken, not when it was queued', async () => {
    const claimedAt = new Date('2027-01-10T12:00:00Z');
    const sendId = await insertTestSend(
      testDatabase.db,
      await insertTestSubscriber(testDatabase.db),
      { queuedAt: new Date('2027-01-10T06:00:00Z') },
    );
    expect((await readSend(testDatabase.db, sendId)).claimedAt).toBeNull();
    const sender: Sender = createFakeSender({
      failWith: () => ({ kind: 'ambiguous', reason: 'timeout' }),
    });
    await deliverSend(
      { db: testDatabase.db, sender, clock: { now: () => claimedAt.getTime() } },
      inputFor(sendId),
    );
    expect(await readSend(testDatabase.db, sendId)).toMatchObject({ status: 'unknown', claimedAt });
  });

  it('has written unknown before the request leaves', async () => {
    const sendId = await queueSend();
    const statuses: string[] = [];
    const inner = createFakeSender();
    await deliver(
      {
        send: async (message) => {
          statuses.push((await readSend(testDatabase.db, sendId)).status);
          return inner.send(message);
        },
      },
      inputFor(sendId),
    );
    expect(statuses).toEqual(['unknown']);
  });

  it.each(['pending', 'unsubscribed', 'bounced', 'complained'] as const)(
    'never sends to a subscriber who is %s',
    async (status) => {
      const sendId = await queueSend(status);
      const sender = createFakeSender();
      expect(await deliver(sender, inputFor(sendId))).toEqual({
        kind: 'skipped',
        reason: 'not_active',
      });
      expect(sender.attempted).toHaveLength(0);
      expect(await readSend(testDatabase.db, sendId)).toMatchObject({
        status: 'skipped',
        skipReason: 'not_active',
      });
    },
  );

  it('never sends to someone who pressed our own unsubscribe link after the row was queued', async () => {
    const sendId = await queueSend();
    const token = parseLinkToken('t'.repeat(43));
    if (token === null) {
      throw new Error('the test token is malformed');
    }
    await testDatabase.db.update(subscribers).set({ unsubscribeToken: token.reveal() });
    expect(await unsubscribe(testDatabase.db, { token, now: new Date() })).toBe('unsubscribed');
    const sender = createFakeSender();
    expect(await deliver(sender, inputFor(sendId))).toEqual({
      kind: 'skipped',
      reason: 'not_active',
    });
    expect(sender.attempted).toHaveLength(0);
  });

  it('sees a bounce that arrives after the row was queued', async () => {
    const sendId = await queueSend();
    await testDatabase.db.update(subscribers).set({ status: 'bounced' });
    const sender = createFakeSender();
    expect((await deliver(sender, inputFor(sendId))).kind).toBe('skipped');
    expect(sender.attempted).toHaveLength(0);
  });

  it('two runs at once send once', async () => {
    const sendId = await queueSend();
    const sender = createFakeSender();
    const outcomes = await Promise.all([
      deliver(sender, inputFor(sendId)),
      deliver(sender, inputFor(sendId)),
    ]);
    expect(outcomes.map(({ kind }) => kind).toSorted()).toEqual(['already-handled', 'sent']);
    expect(sender.attempted).toHaveLength(1);
  });

  it('a crash while sending leaves unknown, and a rerun does not send', async () => {
    const sendId = await queueSend();
    const crash = new RangeError('synthetic crash');
    await expect(deliver({ send: () => Promise.reject(crash) }, inputFor(sendId))).rejects.toBe(
      crash,
    );
    expect((await readSend(testDatabase.db, sendId)).status).toBe('unknown');
    const sender = createFakeSender();
    expect(await deliver(sender, inputFor(sendId))).toEqual({ kind: 'already-handled' });
    expect(sender.attempted).toHaveLength(0);
  });

  const failures: readonly (readonly [SendFailure, string, string, string | null])[] = [
    [{ kind: 'not-accepted', reason: 'throttled' }, 'not-accepted', 'queued', null],
    [{ kind: 'account-problem', providerCode: 10 }, 'account-problem', 'queued', null],
    [{ kind: 'recipient-suppressed' }, 'failed', 'failed', 'recipient-suppressed'],
    [{ kind: 'message-rejected', providerCode: 300 }, 'failed', 'failed', 'message-rejected'],
    [{ kind: 'ambiguous', reason: 'timeout' }, 'unknown', 'unknown', null],
  ];
  it.each(failures)('%o', async (failure, kind, status, error) => {
    const sendId = await queueSend();
    const outcome = await deliver(createFakeSender({ failWith: () => failure }), inputFor(sendId));
    expect(outcome).toEqual({ kind });
    expect(await readSend(testDatabase.db, sendId)).toMatchObject({ status, error });
  });

  it.each(['not-accepted', 'account-problem'] as const)(
    'a rerun after %s sends the digest',
    async (kind) => {
      const sendId = await queueSend();
      const failure: SendFailure =
        kind === 'not-accepted' ? { kind, reason: 'maintenance' } : { kind, providerCode: null };
      await deliver(createFakeSender({ failWith: () => failure }), inputFor(sendId));
      expect(await deliver(createFakeSender(), inputFor(sendId))).toEqual({ kind: 'sent' });
    },
  );

  it('puts the row back when the message cannot be built or is invalid: nothing left', async () => {
    const bug = new RangeError('synthetic renderer bug');
    const first = await queueSend();
    await expect(
      deliver(createFakeSender(), {
        ...inputFor(first),
        buildMessage: () => {
          throw bug;
        },
      }),
    ).rejects.toBe(bug);
    const second = await queueSend();
    await expect(
      deliver(createFakeSender(), {
        ...inputFor(second),
        buildMessage: () => ({ ...CONTENT, subject: '' }),
      }),
    ).rejects.toBeInstanceOf(MailMessageInvalidError);
    const rows = await testDatabase.db.select({ status: sends.status }).from(sends);
    expect(rows).toEqual([{ status: 'queued' }, { status: 'queued' }]);
  });

  it('a stored address that does not parse fails without a send', async () => {
    const subscriberId = await insertTestSubscriber(testDatabase.db, { email: 'not an address' });
    const sendId = await insertTestSend(testDatabase.db, subscriberId);
    const sender = createFakeSender();
    expect(await deliver(sender, inputFor(sendId))).toEqual({ kind: 'failed' });
    expect(sender.attempted).toHaveLength(0);
    expect((await readSend(testDatabase.db, sendId)).error).toBe('invalid-address');
  });

  it('a late receipt corrects a row the reconcile had already failed', async () => {
    const sendId = await queueSend();
    const inner = createFakeSender();
    await deliver(
      {
        send: async (message) => {
          await testDatabase.db
            .update(sends)
            .set({ status: 'failed', error: 'not_found_at_provider' })
            .where(eq(sends.id, sendId));
          return inner.send(message);
        },
      },
      inputFor(sendId),
    );
    expect(await readSend(testDatabase.db, sendId)).toMatchObject({ status: 'sent', error: null });
  });
});
