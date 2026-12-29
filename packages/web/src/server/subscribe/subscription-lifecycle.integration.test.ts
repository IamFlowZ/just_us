/**
 * Subscribe, confirm and unsubscribe against Postgres as the login `just subscribe-role` makes, so a
 * statement that role may not run fails here (M4-01 §8). Every address is under .invalid.
 */
import {
  type DatabaseExecutor,
  type DatabaseHandle,
  INDIANA_DISTRICT_CYCLE,
  magicLinkTokens,
  type SubscriberStatus,
  seedAll,
  subscriberDistricts,
  subscribers,
} from '@just-us/db';
import {
  findDistrictId,
  resolveTestDatabaseConnectionString,
  useTestDatabase,
} from '@just-us/db/testing';
import {
  confirmSubscription,
  createLinkToken,
  type DistrictSelection,
  hashLinkToken,
  type LinkToken,
  parseLinkToken,
  purgeSubscribers,
  requestSubscription,
  type SubscriptionRequestOutcome,
  unsubscribe,
} from '@just-us/mail';
import { testEmailAddress } from '@just-us/mail/testing';
import { createSecret } from '@just-us/shared';
import { eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureLoginRole, SUBSCRIBER_WRITER_LOGIN } from '../../../scripts/web-login-role.js';
import {
  dropTestWebLoginRole,
  perProcessTestWebLoginRole,
} from '../../testing/web-login-role-for-tests.js';
import { createSubscriberDatabase } from '../subscriber-database.js';

const WRITER = perProcessTestWebLoginRole('justus_sub_m4_01', 'integration-only-password-m401');
const NOW = new Date('2026-12-28T12:00:00Z');
const HOUR_MS = 3_600_000;
const later = (hours: number): Date => new Date(NOW.getTime() + hours * HOUR_MS);

type Confirmation = Extract<SubscriptionRequestOutcome, { kind: 'send-confirmation' }>;

function confirmationOf(outcome: SubscriptionRequestOutcome): Confirmation {
  if (outcome.kind !== 'send-confirmation') {
    throw new Error(`expected a confirmation, got ${outcome.kind}`);
  }
  return outcome;
}

/** The unsubscribe token as the link carries it. */
function stopTokenOf(confirmation: Confirmation): LinkToken {
  const token = parseLinkToken(confirmation.unsubscribeToken.reveal());
  if (token === null) {
    throw new Error('the unsubscribe token does not fit in a link');
  }
  return token;
}

describe('the subscription lifecycle, as the subscriber writer', () => {
  const testDatabase = useTestDatabase();
  let writer: DatabaseHandle;
  let home: DistrictSelection;
  let moved: DistrictSelection;

  beforeAll(async () => {
    const client = await testDatabase.pool.connect();
    try {
      await ensureLoginRole(client, WRITER, SUBSCRIBER_WRITER_LOGIN);
    } finally {
      client.release();
    }
    const url = new URL(resolveTestDatabaseConnectionString());
    url.username = WRITER.roleName;
    url.password = WRITER.password;
    writer = await createSubscriberDatabase(
      createSecret('SUBSCRIBE_DATABASE_URL', url.toString()),
      () => undefined,
    );
  });

  afterAll(async () => {
    await writer?.close();
    await dropTestWebLoginRole(testDatabase.pool, WRITER);
  });

  const selectionOf = async (
    house: string,
    stateSenate: string,
    stateHouse: string,
  ): Promise<DistrictSelection> => {
    const idOf = (code: string) => findDistrictId(testDatabase.db, code);
    return {
      districtIds: [
        await idOf(house),
        await idOf('IN-US-SEN'),
        await idOf(stateSenate),
        await idOf(stateHouse),
      ],
      districtCycle: INDIANA_DISTRICT_CYCLE,
    };
  };

  beforeEach(async () => {
    await seedAll(testDatabase.db);
    home = await selectionOf('IN-CD-07', 'IN-SD-46', 'IN-HD-97');
    moved = await selectionOf('IN-CD-05', 'IN-SD-30', 'IN-HD-97');
  });

  const ask = (
    raw = 'resident@example.invalid',
    selection = home,
    now = NOW,
    db: DatabaseExecutor = writer.db,
  ) => requestSubscription(db, { email: testEmailAddress(raw), selection, now });
  const confirm = (token: LinkToken, now = NOW) => confirmSubscription(writer.db, { token, now });
  const stop = (token: LinkToken, now = NOW) => unsubscribe(writer.db, { token, now });
  const onlySubscriber = async () => {
    const [row, ...others] = await testDatabase.db.select().from(subscribers);
    if (row === undefined || others.length > 0) {
      throw new Error(
        `expected one subscriber, found ${others.length + (row === undefined ? 0 : 1)}`,
      );
    }
    return row;
  };
  const liveDistricts = async (): Promise<readonly string[]> =>
    (
      await testDatabase.db
        .select({ id: subscriberDistricts.districtId })
        .from(subscriberDistricts)
        .where(isNull(subscriberDistricts.removedAt))
    )
      .map(({ id }) => id)
      .toSorted();
  const setStatus = (status: SubscriberStatus) =>
    testDatabase.db.update(subscribers).set({ status });

  it('new, confirmed twice, stopped twice, asked again, confirmed again', async () => {
    const first = confirmationOf(await ask('Resident@Example.invalid'));
    expect(first.liftSuppression).toBe(false);
    expect(await onlySubscriber()).toMatchObject({ status: 'pending', confirmedAt: null });
    expect(await liveDistricts()).toEqual([]);

    expect(await confirm(first.confirmToken, later(1))).toBe('confirmed');
    const confirmed = await onlySubscriber();
    expect(confirmed).toMatchObject({
      status: 'active',
      confirmedAt: later(1),
      districtsResolvedAt: NOW,
      districtCycle: INDIANA_DISTRICT_CYCLE,
    });
    expect(await liveDistricts()).toEqual([...home.districtIds].toSorted());
    expect(await confirm(first.confirmToken, later(2))).toBe('already-confirmed');
    expect(await onlySubscriber()).toEqual(confirmed);

    expect(await stop(stopTokenOf(first), later(3))).toBe('unsubscribed');
    const stopped = await onlySubscriber();
    expect(stopped).toMatchObject({ status: 'unsubscribed', unsubscribedAt: later(3) });
    expect(await stop(stopTokenOf(first), later(4))).toBe('already-stopped');
    expect(await onlySubscriber()).toEqual(stopped);
    // The old link cannot bring the subscription back.
    expect(await confirm(first.confirmToken, later(4))).toBe('link-not-valid');

    const again = confirmationOf(await ask('resident@example.invalid', moved, later(5)));
    expect(again.email.reveal()).toBe('Resident@Example.invalid');
    expect((await onlySubscriber()).status).toBe('unsubscribed');
    expect(await confirm(again.confirmToken, later(6))).toBe('confirmed');
    expect(await onlySubscriber()).toMatchObject({ status: 'active', unsubscribedAt: null });
    expect(await liveDistricts()).toEqual([...moved.districtIds].toSorted());
  });

  it('asking for an active address changes nothing until it is confirmed', async () => {
    const first = confirmationOf(await ask());
    await confirm(first.confirmToken);
    const before = await onlySubscriber();
    const second = confirmationOf(await ask('resident@example.invalid', moved, later(1)));
    expect(await onlySubscriber()).toEqual(before);
    expect(await liveDistricts()).toEqual([...home.districtIds].toSorted());

    await confirm(second.confirmToken, later(2));
    expect(await liveDistricts()).toEqual([...moved.districtIds].toSorted());
    // Moving back restores the rows that were marked removed; nothing is deleted.
    const third = confirmationOf(await ask('resident@example.invalid', home, later(3)));
    await confirm(third.confirmToken, later(4));
    expect(await liveDistricts()).toEqual([...home.districtIds].toSorted());
    const everyRow = await testDatabase.db.select().from(subscriberDistricts);
    expect(everyRow).toHaveLength(new Set([...home.districtIds, ...moved.districtIds]).size);
  });

  it('stores only the hash of the confirm token', async () => {
    const { confirmToken } = confirmationOf(await ask());
    const rows = await testDatabase.db.select().from(magicLinkTokens);
    expect(rows).toMatchObject([
      { tokenHash: hashLinkToken(confirmToken), expiresAt: later(24), createdAt: NOW },
    ]);
    expect(JSON.stringify(rows)).not.toContain(confirmToken.reveal());
  });

  it('refuses an expired, an unknown and a superseded link', async () => {
    const first = confirmationOf(await ask());
    const second = confirmationOf(await ask());
    expect(await confirm(first.confirmToken, later(24))).toBe('link-not-valid');
    expect(await confirm(createLinkToken())).toBe('link-not-valid');
    expect(await stop(createLinkToken())).toBe('not-found');
    // The unsubscribe token is no confirm token, and the reverse.
    expect(await confirm(stopTokenOf(first))).toBe('link-not-valid');
    expect(await stop(first.confirmToken)).toBe('not-found');
    expect((await onlySubscriber()).status).toBe('pending');

    expect(await confirm(second.confirmToken)).toBe('confirmed');
    expect(await stop(stopTokenOf(second), later(1))).toBe('unsubscribed');
    expect(await confirm(first.confirmToken, later(2))).toBe('link-not-valid');
  });

  it('stopping before confirming kills the confirm link', async () => {
    const confirmation = confirmationOf(await ask());
    expect(await stop(stopTokenOf(confirmation))).toBe('unsubscribed');
    expect(await confirm(confirmation.confirmToken)).toBe('link-not-valid');
  });

  it('a complaint is final: no mail, no confirming, and stopping changes nothing', async () => {
    const confirmation = confirmationOf(await ask());
    await setStatus('complained');
    const before = await onlySubscriber();
    expect(await ask()).toEqual({ kind: 'complained' });
    expect(await confirm(confirmation.confirmToken)).toBe('link-not-valid');
    expect(await stop(stopTokenOf(confirmation))).toBe('already-stopped');
    expect(await onlySubscriber()).toEqual(before);
    expect(await testDatabase.db.select().from(magicLinkTokens)).toHaveLength(1);
  });

  it('a bounced address asks for its suppression to be lifted, and confirming clears the reason', async () => {
    confirmationOf(await ask());
    await testDatabase.db
      .update(subscribers)
      .set({ status: 'bounced', suppressionReason: 'HardBounce', suppressedAt: NOW });
    const again = confirmationOf(await ask());
    expect(again.liftSuppression).toBe(true);
    expect((await onlySubscriber()).status).toBe('bounced');
    expect(await confirm(again.confirmToken)).toBe('confirmed');
    expect(await onlySubscriber()).toMatchObject({
      status: 'active',
      suppressionReason: null,
      suppressedAt: null,
    });
  });

  it('three mails to one address in 24 hours, whatever its case; the oldest frees a place', async () => {
    for (const raw of ['resident@example.invalid', 'RESIDENT@example.invalid']) {
      confirmationOf(await ask(raw));
    }
    confirmationOf(await ask('resident@example.invalid', home, later(1)));
    expect(await ask()).toEqual({ kind: 'recipient-capped' });
    confirmationOf(await ask('neighbor@example.invalid'));
    expect(await ask('resident@example.invalid', home, later(23.9))).toEqual({
      kind: 'recipient-capped',
    });
    confirmationOf(await ask('resident@example.invalid', home, later(24)));
  });

  it('300 mails in 24 hours for the whole service, and then not even a row', async () => {
    confirmationOf(await ask());
    const { id: subscriberId } = await onlySubscriber();
    await testDatabase.db.insert(magicLinkTokens).values(
      Array.from({ length: 299 }, (_unused, index) => ({
        subscriberId,
        tokenHash: `hash-${index}`,
        purpose: 'confirm' as const,
        expiresAt: later(24),
        createdAt: NOW,
        districtIds: [...home.districtIds],
        districtCycle: home.districtCycle,
      })),
    );
    expect(await ask('neighbor@example.invalid')).toEqual({ kind: 'service-capped' });
    expect((await onlySubscriber()).id).toBe(subscriberId);
    confirmationOf(await ask('neighbor@example.invalid', home, later(24)));
  });

  it('two requests at once for a new address make one row and two links', async () => {
    const outcomes = await Promise.all([ask(), ask('RESIDENT@example.invalid')]);
    const [first, second] = outcomes.map(confirmationOf);
    expect(first?.unsubscribeToken.reveal()).toBe(second?.unsubscribeToken.reveal());
    expect(first?.confirmToken.reveal()).not.toBe(second?.confirmToken.reveal());
    await onlySubscriber();
    expect(await testDatabase.db.select().from(magicLinkTokens)).toHaveLength(2);
  });

  it('two presses at once confirm once', async () => {
    const { confirmToken } = confirmationOf(await ask());
    const outcomes = await Promise.all([confirm(confirmToken), confirm(confirmToken)]);
    expect(outcomes.toSorted()).toEqual(['already-confirmed', 'confirmed']);
    expect(await liveDistricts()).toHaveLength(4);
  });

  it('confirming and stopping at once always ends stopped, never in a deadlock', async () => {
    const confirmation = confirmationOf(await ask());
    const [confirmed, stopped] = await Promise.all([
      confirm(confirmation.confirmToken),
      stop(stopTokenOf(confirmation)),
    ]);
    expect(stopped).toBe('unsubscribed');
    expect(['confirmed', 'link-not-valid']).toContain(confirmed);
    expect((await onlySubscriber()).status).toBe('unsubscribed');
  });

  it('a purged link is an unknown link', async () => {
    const { confirmToken } = confirmationOf(await ask());
    const afterPurge = later(24 * 8);
    expect(await purgeSubscribers(testDatabase.db, afterPurge)).toEqual({
      subscribersDeleted: 1,
      tokensDeleted: 0,
    });
    expect(await confirm(confirmToken, afterPurge)).toBe('link-not-valid');
  });

  it('a database error names neither the address nor the token', async () => {
    const unknownDistrict = '00000000-0000-4000-8000-000000000000';
    const [a, b, c] = home.districtIds;
    const { confirmToken } = confirmationOf(
      await ask('resident@example.invalid', {
        ...home,
        districtIds: [a, b, c, unknownDistrict],
      }),
    );
    const error = await confirm(confirmToken).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: 'MAIL_SUBSCRIBER_STORE', databaseCode: '23503' });
    const printed = JSON.stringify(error) + String(error) + String((error as Error).stack);
    expect(printed).not.toMatch(/resident|example\.invalid/i);
    expect(printed).not.toContain(hashLinkToken(confirmToken));
    // Everything rolled back: the same link still works once its cause is gone.
    const rows = await testDatabase.db
      .select({ usedAt: magicLinkTokens.usedAt })
      .from(magicLinkTokens)
      .where(eq(magicLinkTokens.tokenHash, hashLinkToken(confirmToken)));
    expect(rows).toEqual([{ usedAt: null }]);
    expect((await onlySubscriber()).status).toBe('pending');
  });
});
