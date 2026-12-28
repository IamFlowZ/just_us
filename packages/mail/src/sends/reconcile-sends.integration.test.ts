import { sends } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  createFakePostmarkApi,
  type FakePostmarkState,
  type FakeSuppression,
} from '../testing/fake-postmark-api.js';
import {
  insertTestSend,
  insertTestSubscriber,
  readSend,
  readSubscriber,
} from '../testing/subscriber-rows.js';
import { listReconcileFindings, reconcileSends } from './reconcile-sends.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const MINUTE_MS = 60_000;
const CONFIRMED_AT = new Date('2026-12-01T12:00:00Z');
const BEFORE_CONFIRMING = new Date('2026-11-01T12:00:00Z');
const AFTER_CONFIRMING = new Date('2026-12-10T12:00:00Z');
const EMAIL = 'resident@example.invalid';

function suppression(changes: Partial<FakeSuppression> = {}): FakeSuppression {
  return {
    stream: 'broadcast',
    email: EMAIL,
    reason: 'HardBounce',
    createdAt: AFTER_CONFIRMING,
    ...changes,
  };
}

describe('reconcileSends', () => {
  const testDatabase = useTestDatabase();
  const reconcile = async (state: FakePostmarkState) => {
    const api = createFakePostmarkApi(state);
    const report = await reconcileSends({
      db: testDatabase.db,
      api,
      clock: { now: () => NOW },
      isMessageSearchVerified: true,
    });
    return { api, report };
  };

  it.each([
    [{ trackOpens: true }, true],
    [{ trackLinks: 'HtmlAndText' }, true],
    [{}, false],
  ])('server settings %o: tracking on is %s', async (state, trackingOn) => {
    const { report } = await reconcile(state);
    expect(report.trackingOn).toBe(trackingOn);
    expect(listReconcileFindings(report)).toEqual(trackingOn ? ['tracking-on'] : []);
  });

  it.each(['transactional', 'broadcast'] as const)(
    'applies a webhook we lost, on the %s stream',
    async (stream) => {
      const id = await insertTestSubscriber(testDatabase.db, { email: EMAIL });
      const { report } = await reconcile({ suppressions: [suppression({ stream })] });
      expect(report.suppressions).toMatchObject({ listed: 1, applied: 1, lifted: 0 });
      expect(await readSubscriber(testDatabase.db, id)).toMatchObject({
        status: 'bounced',
        suppressionReason: 'HardBounce',
        suppressedAt: AFTER_CONFIRMING,
      });
    },
  );

  it.each(['HardBounce', 'ManualSuppression'] as const)(
    'lifts a %s older than the confirmation: the person came back',
    async (reason) => {
      const id = await insertTestSubscriber(testDatabase.db, {
        email: EMAIL,
        confirmedAt: CONFIRMED_AT,
      });
      const { api, report } = await reconcile({
        suppressions: [suppression({ reason, createdAt: BEFORE_CONFIRMING })],
      });
      expect(report.suppressions).toMatchObject({ lifted: 1, notLifted: 0, applied: 0 });
      expect(api.remainingSuppressions()).toEqual([]);
      expect((await readSubscriber(testDatabase.db, id)).status).toBe('active');
    },
  );

  it('never lifts a spam complaint, however old', async () => {
    const id = await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const { api, report } = await reconcile({
      suppressions: [suppression({ reason: 'SpamComplaint', createdAt: BEFORE_CONFIRMING })],
    });
    expect(report.suppressions).toMatchObject({ lifted: 0, applied: 1 });
    expect(api.remainingSuppressions()).toHaveLength(1);
    expect((await readSubscriber(testDatabase.db, id)).status).toBe('complained');
  });

  it('does not lift for someone who is not active', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL, status: 'unsubscribed' });
    const { api } = await reconcile({
      suppressions: [suppression({ reason: 'ManualSuppression', createdAt: BEFORE_CONFIRMING })],
    });
    expect(api.remainingSuppressions()).toHaveLength(1);
  });

  it('counts an address we do not know, and one that is not an address', async () => {
    const { report } = await reconcile({
      suppressions: [suppression(), suppression({ email: 'not an address' })],
    });
    expect(report.suppressions).toMatchObject({ listed: 2, withoutSubscriber: 2 });
    expect(listReconcileFindings(report)).toEqual([]);
  });

  it('settles unknown sends claimed over an hour ago, however long ago they were queued', async () => {
    const subscriberId = await insertTestSubscriber(testDatabase.db);
    const unknownSend = async (minutesAgo: number): Promise<string> =>
      insertTestSend(testDatabase.db, await insertTestSubscriber(testDatabase.db), {
        status: 'unknown',
        queuedAt: new Date(NOW - 5 * 60 * MINUTE_MS),
        claimedAt: new Date(NOW - minutesAgo * MINUTE_MS),
      });
    const found = await unknownSend(62);
    const lost = await unknownSend(61);
    const recent = await unknownSend(59);
    const queued = await insertTestSend(testDatabase.db, subscriberId, {
      queuedAt: new Date(NOW - 90 * MINUTE_MS),
    });
    const { api, report } = await reconcile({ messagesByTag: { [found]: 'message-1' } });
    expect(api.searchedTags).toEqual([found, lost]);
    expect(report.unknownSends).toEqual({ foundSent: 1, notFound: 1 });
    expect(listReconcileFindings(report)).toEqual(['sends-not-found']);
    expect(await readSend(testDatabase.db, found)).toMatchObject({
      status: 'sent',
      providerMessageId: 'message-1',
    });
    expect(await readSend(testDatabase.db, lost)).toMatchObject({
      status: 'failed',
      error: 'not_found_at_provider',
    });
    expect((await readSend(testDatabase.db, recent)).status).toBe('unknown');
    expect((await readSend(testDatabase.db, queued)).status).toBe('queued');
  });

  it.each([
    ['not found', null],
    ['found', { providerMessageId: 'message-1' }],
  ])(
    'leaves and does not count a row claimed again during its lookup (%s)',
    async (_name, message) => {
      const sendId = await insertTestSend(
        testDatabase.db,
        await insertTestSubscriber(testDatabase.db),
        { status: 'unknown', claimedAt: new Date(NOW - 90 * MINUTE_MS) },
      );
      const claimedAgainAt = new Date(NOW - MINUTE_MS);
      const report = await reconcileSends({
        db: testDatabase.db,
        api: {
          ...createFakePostmarkApi(),
          findMessageByTag: async () => {
            await testDatabase.db
              .update(sends)
              .set({ claimedAt: claimedAgainAt })
              .where(eq(sends.id, sendId));
            return message;
          },
        },
        clock: { now: () => NOW },
        isMessageSearchVerified: true,
      });
      expect(report.unknownSends).toEqual({ foundSent: 0, notFound: 0 });
      expect(await readSend(testDatabase.db, sendId)).toMatchObject({
        status: 'unknown',
        claimedAt: claimedAgainAt,
        providerMessageId: null,
        error: null,
      });
    },
  );

  it('while the search is unverified: records what it finds, reports the rest, and fails nothing', async () => {
    const unknownSend = async (): Promise<string> =>
      insertTestSend(testDatabase.db, await insertTestSubscriber(testDatabase.db), {
        status: 'unknown',
        claimedAt: new Date(NOW - 90 * MINUTE_MS),
      });
    const found = await unknownSend();
    const lost = await unknownSend();
    const report = await reconcileSends({
      db: testDatabase.db,
      api: createFakePostmarkApi({ messagesByTag: { [found]: 'message-1' } }),
      clock: { now: () => NOW },
      isMessageSearchVerified: false,
    });
    expect(report).toMatchObject({
      isMessageSearchVerified: false,
      unknownSends: { foundSent: 1, notFound: 1 },
    });
    expect(listReconcileFindings(report)).toEqual(['sends-not-found']);
    expect((await readSend(testDatabase.db, found)).status).toBe('sent');
    expect(await readSend(testDatabase.db, lost)).toMatchObject({ status: 'unknown', error: null });
  });
});
