import { type SubscriberStatus, subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { describe, expect, it } from 'vitest';
import type { DeliveryEvent } from '../postmark/delivery-event.js';
import { insertTestSubscriber, readSubscriber } from '../testing/subscriber-rows.js';
import { testEmailAddress } from '../testing/test-message.js';
import { applyDeliveryEvent } from './apply-delivery-event.js';

const STORED_EMAIL = 'Resident@Example.invalid';
const NOW = new Date('2026-12-28T12:00:00Z');
const OCCURRED_AT = new Date('2026-12-27T12:00:00Z');

function eventOf(changes: Partial<DeliveryEvent> = {}): DeliveryEvent {
  return {
    kind: 'bounced',
    email: testEmailAddress('resident@example.invalid'),
    reason: 'HardBounce',
    occurredAt: OCCURRED_AT,
    ...changes,
  };
}

describe('applyDeliveryEvent', () => {
  const testDatabase = useTestDatabase();

  it.each([
    ['bounced', 'HardBounce', 'bounced', null],
    ['complained', 'SpamComplaint', 'complained', null],
    ['unsubscribed', 'ManualSuppression', 'unsubscribed', OCCURRED_AT],
  ] as const)(
    '%s: keeps the address and records why and when',
    async (kind, reason, status, unsubscribedAt) => {
      const id = await insertTestSubscriber(testDatabase.db, { email: STORED_EMAIL });
      const event = eventOf({ kind, reason });
      expect(await applyDeliveryEvent(testDatabase.db, event, NOW)).toBe('applied');
      const applied = await readSubscriber(testDatabase.db, id);
      expect(applied).toMatchObject({
        email: STORED_EMAIL,
        status,
        suppressionReason: reason,
        suppressedAt: OCCURRED_AT,
        unsubscribedAt,
        updatedAt: NOW,
      });
      // Postmark retries: the same event again changes nothing.
      const later = new Date(NOW.getTime() + 60_000);
      expect(await applyDeliveryEvent(testDatabase.db, event, later)).toBe('unchanged');
      expect(await readSubscriber(testDatabase.db, id)).toEqual(applied);
    },
  );

  it('a recipient who reactivates at Postmark is active again', async () => {
    const id = await insertTestSubscriber(testDatabase.db, { email: STORED_EMAIL });
    await applyDeliveryEvent(
      testDatabase.db,
      eventOf({ kind: 'unsubscribed', reason: 'ManualSuppression' }),
      NOW,
    );
    const reactivated = eventOf({
      kind: 'reactivated-by-recipient',
      reason: 'Reactivated',
      occurredAt: NOW,
    });
    expect(await applyDeliveryEvent(testDatabase.db, reactivated, NOW)).toBe('applied');
    expect(await readSubscriber(testDatabase.db, id)).toMatchObject({
      status: 'active',
      suppressionReason: null,
      suppressedAt: NOW,
      unsubscribedAt: null,
    });
    // Webhooks are not ordered: a late retry of the undone unsubscribe changes nothing, a new one does.
    const unsubscribedAt = (occurredAt: Date): DeliveryEvent =>
      eventOf({ kind: 'unsubscribed', reason: 'ManualSuppression', occurredAt });
    expect(await applyDeliveryEvent(testDatabase.db, unsubscribedAt(OCCURRED_AT), NOW)).toBe(
      'unchanged',
    );
    expect((await readSubscriber(testDatabase.db, id)).status).toBe('active');
    const later = new Date(NOW.getTime() + 1);
    expect(await applyDeliveryEvent(testDatabase.db, unsubscribedAt(later), later)).toBe('applied');
    expect((await readSubscriber(testDatabase.db, id)).status).toBe('unsubscribed');
  });

  it('an unsubscribe overtaken by the reactivation that undid it is ignored', async () => {
    const id = await insertTestSubscriber(testDatabase.db, { email: STORED_EMAIL });
    // The unsubscribe of OCCURRED_AT got a 503, so the reactivation of NOW arrives first.
    const reactivated = eventOf({
      kind: 'reactivated-by-recipient',
      reason: 'Reactivated',
      occurredAt: NOW,
    });
    expect(await applyDeliveryEvent(testDatabase.db, reactivated, NOW)).toBe('applied');
    const kept = await readSubscriber(testDatabase.db, id);
    expect(kept).toMatchObject({ status: 'active', suppressionReason: null, suppressedAt: NOW });
    const later = new Date(NOW.getTime() + 60_000);
    const retried = eventOf({ kind: 'unsubscribed', reason: 'ManualSuppression' });
    expect(await applyDeliveryEvent(testDatabase.db, retried, later)).toBe('unchanged');
    expect(await applyDeliveryEvent(testDatabase.db, reactivated, later)).toBe('unchanged');
    expect(await readSubscriber(testDatabase.db, id)).toEqual(kept);
  });

  it('changes only the subscriber it names', async () => {
    await insertTestSubscriber(testDatabase.db, { email: STORED_EMAIL });
    const other = await insertTestSubscriber(testDatabase.db);
    await applyDeliveryEvent(testDatabase.db, eventOf(), NOW);
    expect((await readSubscriber(testDatabase.db, other)).status).toBe<SubscriberStatus>('active');
  });

  it('an address nobody subscribed with creates nothing', async () => {
    expect(await applyDeliveryEvent(testDatabase.db, eventOf(), NOW)).toBe('no-subscriber');
    expect(await testDatabase.db.select().from(subscribers)).toEqual([]);
  });

  it('a bounce and a complaint at the same moment end as a complaint', async () => {
    const id = await insertTestSubscriber(testDatabase.db, { email: STORED_EMAIL });
    await Promise.all([
      applyDeliveryEvent(testDatabase.db, eventOf(), NOW),
      applyDeliveryEvent(
        testDatabase.db,
        eventOf({ kind: 'complained', reason: 'SpamComplaint' }),
        NOW,
      ),
    ]);
    expect((await readSubscriber(testDatabase.db, id)).status).toBe('complained');
  });
});
