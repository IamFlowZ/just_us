import { SUBSCRIBER_STATUSES, type SubscriberStatus } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import {
  nextSubscriberStatus,
  SUBSCRIBER_EVENTS,
  type SubscriberEvent,
  type SubscriberState,
} from './subscriber-transition.js';

const CONFIRMED_AT = new Date('2026-12-01T12:00:00Z');
const BEFORE = new Date('2026-12-01T11:59:59Z');
const AFTER = new Date('2026-12-02T12:00:00Z');

/** The realistic state of each status: unsubscribed here means "at Postmark", which can be undone. */
function stateOf(
  status: SubscriberStatus,
  changes: Partial<SubscriberState> = {},
): SubscriberState {
  const suppressionReason = {
    pending: null,
    active: null,
    unsubscribed: 'ManualSuppression',
    bounced: 'HardBounce',
    complained: 'SpamComplaint',
  }[status];
  return {
    status,
    confirmedAt: status === 'pending' ? null : CONFIRMED_AT,
    suppressionReason,
    suppressedAt: suppressionReason === null ? null : CONFIRMED_AT,
    ...changes,
  };
}

/** M4-02 §3.7's table; null is "none". */
const TABLE: Readonly<
  Record<SubscriberStatus, Readonly<Record<SubscriberEvent, SubscriberStatus | null>>>
> = {
  pending: {
    confirmed: 'active',
    'unsubscribed-by-link': 'unsubscribed',
    unsubscribed: 'unsubscribed',
    bounced: 'bounced',
    complained: 'complained',
    'reactivated-by-recipient': null,
  },
  active: {
    confirmed: 'active',
    'unsubscribed-by-link': 'unsubscribed',
    unsubscribed: 'unsubscribed',
    bounced: 'bounced',
    complained: 'complained',
    'reactivated-by-recipient': 'active',
  },
  unsubscribed: {
    confirmed: 'active',
    'unsubscribed-by-link': null,
    unsubscribed: null,
    bounced: 'bounced',
    complained: 'complained',
    'reactivated-by-recipient': 'active',
  },
  bounced: {
    confirmed: 'active',
    'unsubscribed-by-link': null,
    unsubscribed: null,
    bounced: null,
    complained: 'complained',
    'reactivated-by-recipient': null,
  },
  complained: {
    confirmed: null,
    'unsubscribed-by-link': null,
    unsubscribed: null,
    bounced: null,
    complained: null,
    'reactivated-by-recipient': null,
  },
};

describe('nextSubscriberStatus', () => {
  const cells = SUBSCRIBER_STATUSES.flatMap((status) =>
    SUBSCRIBER_EVENTS.map((event) => [status, event, TABLE[status][event]] as const),
  );
  it.each(cells)('%s + %s → %s', (status, event, next) => {
    expect(nextSubscriberStatus(stateOf(status), event, AFTER)).toBe(next);
  });

  it.each(['bounced', 'unsubscribed', 'reactivated-by-recipient'] as const)(
    'ignores a %s event older than the confirmation',
    (event) => {
      for (const status of ['active', 'unsubscribed'] as const) {
        expect(nextSubscriberStatus(stateOf(status), event, BEFORE)).toBeNull();
      }
    },
  );

  it('applies an event at the very moment of the confirmation', () => {
    expect(nextSubscriberStatus(stateOf('active'), 'bounced', CONFIRMED_AT)).toBe('bounced');
  });

  it('never ignores a complaint, however old', () => {
    expect(nextSubscriberStatus(stateOf('active'), 'complained', BEFORE)).toBe('complained');
  });

  it('does not let Postmark undo an unsubscribe made with our own link', () => {
    const ours = stateOf('unsubscribed', { suppressionReason: null, suppressedAt: null });
    expect(nextSubscriberStatus(ours, 'reactivated-by-recipient', AFTER)).toBeNull();
  });

  it('does not reactivate someone who never confirmed', () => {
    const never = stateOf('unsubscribed', { confirmedAt: null });
    expect(nextSubscriberStatus(never, 'reactivated-by-recipient', AFTER)).toBeNull();
  });

  it('after a reactivation, ignores only an older unsubscribe, never an older bounce or complaint', () => {
    const reactivated = stateOf('active', { suppressedAt: AFTER });
    const older = new Date(AFTER.getTime() - 1);
    expect(nextSubscriberStatus(reactivated, 'unsubscribed', older)).toBeNull();
    expect(nextSubscriberStatus(reactivated, 'unsubscribed', AFTER)).toBe('unsubscribed');
    expect(nextSubscriberStatus(reactivated, 'unsubscribed-by-link', older)).toBe('unsubscribed');
    expect(nextSubscriberStatus(reactivated, 'bounced', older)).toBe('bounced');
    expect(nextSubscriberStatus(reactivated, 'complained', older)).toBe('complained');
  });

  it('on an active row, keeps a newer reactivation and not a repeated or older one', () => {
    const known = stateOf('active', { suppressedAt: AFTER });
    const at = (offsetMs: number) =>
      nextSubscriberStatus(known, 'reactivated-by-recipient', new Date(AFTER.getTime() + offsetMs));
    expect([at(-1), at(0), at(1)]).toEqual([null, null, 'active']);
  });

  it('ignores a reactivation that is older than the stop (a late retry)', () => {
    const stoppedLater = stateOf('unsubscribed', {
      suppressedAt: new Date(AFTER.getTime() + 60_000),
    });
    expect(nextSubscriberStatus(stoppedLater, 'reactivated-by-recipient', AFTER)).toBeNull();
  });
});
