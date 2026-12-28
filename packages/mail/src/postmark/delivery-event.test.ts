import { createSecret } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type PostmarkFixtureName, readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import { suppressionToDeliveryEvent, toDeliveryEvent } from './delivery-event.js';
import { type PostmarkWebhookPayload, postmarkWebhookSchema } from './postmark-schemas.js';

const ADDRESS = 'resident@example.invalid';
const OCCURRED_AT = new Date('2026-11-05T16:33:54.907Z');

function payload(
  name: PostmarkFixtureName,
  changes: Readonly<Record<string, unknown>> = {},
): PostmarkWebhookPayload {
  return postmarkWebhookSchema.parse({ ...(readPostmarkFixture(name) as object), ...changes });
}

describe('toDeliveryEvent', () => {
  it('a bounce that made the address inactive', () => {
    const event = toDeliveryEvent(payload('documentation/webhook-bounce'));
    expect(event).toMatchObject({ kind: 'bounced', reason: 'HardBounce', occurredAt: OCCURRED_AT });
    expect(event?.email.reveal()).toBe(ADDRESS);
    expect(JSON.stringify(event)).not.toContain(ADDRESS);
  });

  it.each(['SoftBounce', 'Transient', 'HardBounce'])(
    'a %s that left the address active is nothing',
    (Type) => {
      expect(
        toDeliveryEvent(payload('documentation/webhook-bounce', { Type, Inactive: false })),
      ).toBeNull();
    },
  );

  it('a spam complaint, always', () => {
    expect(
      toDeliveryEvent(payload('synthetic/webhook-spam-complaint', { Inactive: false })),
    ).toMatchObject({ kind: 'complained', reason: 'SpamComplaint', occurredAt: OCCURRED_AT });
  });

  it.each([
    ['HardBounce', 'bounced', 'HardBounce'],
    ['SpamComplaint', 'complained', 'SpamComplaint'],
    ['ManualSuppression', 'unsubscribed', 'ManualSuppression'],
    // Not documented; we stop, and no reactivation at Postmark undoes it.
    [null, 'unsubscribed', 'Unspecified'],
  ])('a suppression for %s', (SuppressionReason, kind, reason) => {
    expect(
      toDeliveryEvent(payload('documentation/webhook-subscription-change', { SuppressionReason })),
    ).toMatchObject({ kind, reason, occurredAt: OCCURRED_AT });
  });

  it.each([
    ['Recipient', 'reactivated-by-recipient'],
    ['Customer', null],
    ['Admin', null],
  ])('a reactivation by %s', (Origin, kind) => {
    const event = toDeliveryEvent(
      payload('documentation/webhook-subscription-change', {
        Origin,
        SuppressSending: false,
        SuppressionReason: null,
        Tag: null,
        MessageID: null,
        Metadata: {},
      }),
    );
    expect(event?.kind ?? null).toBe(kind);
  });

  it('an address we could never have stored is nothing', () => {
    expect(
      toDeliveryEvent(payload('documentation/webhook-bounce', { Email: 'not an address' })),
    ).toBeNull();
  });
});

describe('suppressionToDeliveryEvent', () => {
  it.each([
    ['HardBounce', 'bounced'],
    ['SpamComplaint', 'complained'],
    ['ManualSuppression', 'unsubscribed'],
  ] as const)('%s is %s', (reason, kind) => {
    expect(
      suppressionToDeliveryEvent({
        rawEmail: createSecret('suppressed address', ADDRESS),
        reason,
        createdAt: OCCURRED_AT,
      }),
    ).toMatchObject({ kind, reason, occurredAt: OCCURRED_AT });
  });
});
