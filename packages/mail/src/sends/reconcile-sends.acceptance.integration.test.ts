/**
 * Tester's attack on the daily reconcile (M4-02 §4.2): the message search, what a failed lookup leaves,
 * and reconcile running while deliverSend has a request on its way. The search replies are synthetic:
 * no recorded or documented reply exists yet.
 */
import { useTestDatabase } from '@just-us/db/testing';
import { instantClock, systemClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import type { Sender, SendFailure } from '../sender/sender.js';
import { createFakePostmarkApi } from '../testing/fake-postmark-api.js';
import { createFakeSender } from '../testing/fake-sender.js';
import { type ScriptedReply, scriptPostmark } from '../testing/scripted-postmark-http.js';
import { insertTestSend, insertTestSubscriber, readSend } from '../testing/subscriber-rows.js';
import { type DeliverSendInput, deliverSend } from './deliver-send.js';
import { reconcileSends } from './reconcile-sends.js';

const HOUR_MS = 3_600_000;
const NO_SUPPRESSIONS: readonly ScriptedReply[] = [
  { status: 200, body: { TrackOpens: false, TrackLinks: 'None' } },
  { status: 200, body: { Suppressions: [] } },
  { status: 200, body: { Suppressions: [] } },
];
const CONTENT = {
  subject: 'Digest',
  textBody: 'Text',
  htmlBody: '<p>Text</p>',
  stream: 'broadcast',
  oneClickUnsubscribeUrl: null,
} as const;
const inputFor = (sendId: string): DeliverSendInput => ({
  sendId,
  contentSha256: 'b'.repeat(64),
  buildMessage: () => CONTENT,
});

describe('reconcile: attacks', () => {
  const testDatabase = useTestDatabase();
  const hoursAgo = (hours: number): Date => new Date(Date.now() - hours * HOUR_MS);
  const queue = async (queuedAt: Date, status: 'queued' | 'unknown' = 'unknown'): Promise<string> =>
    insertTestSend(testDatabase.db, await insertTestSubscriber(testDatabase.db), {
      status,
      queuedAt,
    });
  const reconcile = (replies: readonly ScriptedReply[]) => {
    const scripted = scriptPostmark([...NO_SUPPRESSIONS, ...replies]);
    return {
      scripted,
      report: reconcileSends({
        db: testDatabase.db,
        api: scripted.api,
        clock: systemClock,
        isMessageSearchVerified: true,
      }),
    };
  };

  it('searches GET /messages/outbound with count, offset and tag, on the broadcast stream', async () => {
    const sendId = await queue(hoursAgo(2));
    const { scripted, report } = reconcile([
      { status: 200, body: { TotalCount: 1, Messages: [{ MessageID: 'm-1', Tag: sendId }] } },
    ]);
    await report;
    const search = scripted.requests.at(-1);
    expect(search?.method).toBe('GET');
    expect(search?.url.origin).toBe('https://api.postmarkapp.com');
    expect(search?.url.pathname).toBe('/messages/outbound');
    expect(Object.fromEntries(search?.url.searchParams ?? [])).toEqual({
      count: '2',
      offset: '0',
      tag: sendId,
      messagestream: 'digests',
    });
    expect(await readSend(testDatabase.db, sendId)).toMatchObject({
      status: 'sent',
      providerMessageId: 'm-1',
    });
  });

  it('marks a send failed only after 200 with TotalCount 0 and past the window', async () => {
    const old = await queue(hoursAgo(2));
    const young = await queue(hoursAgo(0.9));
    const { scripted, report } = reconcile([
      { status: 200, body: { TotalCount: 0, Messages: [] } },
    ]);
    expect((await report).unknownSends).toEqual({ foundSent: 0, notFound: 1 });
    expect(scripted.requests).toHaveLength(NO_SUPPRESSIONS.length + 1);
    expect((await readSend(testDatabase.db, old)).status).toBe('failed');
    expect((await readSend(testDatabase.db, young)).status).toBe('unknown');
  });

  it('does not read an empty page of a non-empty result as "never accepted"', async () => {
    const sendId = await queue(hoursAgo(2));
    const { report } = reconcile([{ status: 200, body: { TotalCount: 3, Messages: [] } }]);
    await report.catch(() => undefined);
    expect((await readSend(testDatabase.db, sendId)).status).toBe('unknown');
  });

  it.each([
    ['401', [{ status: 401, body: { ErrorCode: 10 } }]],
    ['404', [{ status: 404 }]],
    ['422', [{ status: 422, body: { ErrorCode: 300 } }]],
    ['500, four times', Array.from({ length: 4 }, () => ({ status: 500 }))],
    ['429, four times', Array.from({ length: 4 }, () => ({ status: 429 }))],
    ['200 without Messages', [{ status: 200, body: { TotalCount: 0 } }]],
    ['200 that is not JSON', [{ status: 200, body: '<html>' }]],
    [
      '200 with another tag',
      [{ status: 200, body: { TotalCount: 1, Messages: [{ MessageID: 'x', Tag: 'other' }] } }],
    ],
  ] as const)('leaves the send unknown when the search answers %s', async (_name, replies) => {
    const sendId = await queue(hoursAgo(2));
    const scripted = scriptPostmark([...NO_SUPPRESSIONS, ...replies]);
    const failure = await reconcileSends({
      db: testDatabase.db,
      api: scripted.api,
      clock: instantClock(Date.now()),
      isMessageSearchVerified: true,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(String((failure as Error).message)).not.toContain('@');
    expect((await readSend(testDatabase.db, sendId)).status).toBe('unknown');
  });

  it('is a no-op the second time', async () => {
    const sendId = await queue(hoursAgo(2));
    const api = createFakePostmarkApi({ messagesByTag: { [sendId]: 'm-2' } });
    const run = () =>
      reconcileSends({
        db: testDatabase.db,
        api,
        clock: systemClock,
        isMessageSearchVerified: true,
      });
    expect((await run()).unknownSends.foundSent).toBe(1);
    expect((await run()).unknownSends).toEqual({ foundSent: 0, notFound: 0 });
    expect(api.searchedTags).toEqual([sendId]);
  });

  describe('while a request is on its way', () => {
    /** A sender during whose request a whole reconcile runs; then it answers `failure` or a receipt. */
    const racingSender = (failure: SendFailure | null): Sender => {
      const inner = createFakeSender({ failWith: () => failure });
      return {
        send: async (message) => {
          await reconcileSends({
            db: testDatabase.db,
            api: createFakePostmarkApi(),
            clock: systemClock,
            isMessageSearchVerified: true,
          });
          return inner.send(message);
        },
      };
    };
    const deliver = (sender: Sender, sendId: string) =>
      deliverSend({ db: testDatabase.db, sender, clock: systemClock }, inputFor(sendId));

    it('ends sent when Postmark accepted, however old the queued row', async () => {
      const sendId = await queue(hoursAgo(5), 'queued');
      expect(await deliver(racingSender(null), sendId)).toEqual({ kind: 'sent' });
      expect((await readSend(testDatabase.db, sendId)).status).toBe('sent');
    });

    // queued_at is when the row was queued, not when the request left: the hour has not passed.
    it('keeps an old queued row unknown when the answer is ambiguous', async () => {
      const sendId = await queue(hoursAgo(5), 'queued');
      await deliver(racingSender({ kind: 'ambiguous', reason: 'timeout' }), sendId);
      expect((await readSend(testDatabase.db, sendId)).status).toBe('unknown');
    });

    it('returns an old row to queued when Postmark certainly did not accept it', async () => {
      const sendId = await queue(hoursAgo(5), 'queued');
      await deliver(racingSender({ kind: 'not-accepted', reason: 'throttled' }), sendId);
      expect((await readSend(testDatabase.db, sendId)).status).toBe('queued');
    });

    it('never double-sends and never touches a sent row', async () => {
      const sendId = await queue(hoursAgo(5), 'queued');
      const sender = createFakeSender();
      const outcomes = await Promise.all(Array.from({ length: 6 }, () => deliver(sender, sendId)));
      await reconcileSends({
        db: testDatabase.db,
        api: createFakePostmarkApi(),
        clock: systemClock,
        isMessageSearchVerified: true,
      });
      expect(sender.attempted).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.kind === 'sent')).toHaveLength(1);
      expect((await readSend(testDatabase.db, sendId)).status).toBe('sent');
    });
  });

  it('sends nothing for a recipient who turns complained between two runs', async () => {
    const subscriberId = await insertTestSubscriber(testDatabase.db, { status: 'complained' });
    const sendId = await insertTestSend(testDatabase.db, subscriberId);
    const sender = createFakeSender();
    const outcome = await deliverSend(
      { db: testDatabase.db, sender: { send: async (m) => sender.send(m) }, clock: systemClock },
      inputFor(sendId),
    );
    expect(outcome).toEqual({ kind: 'skipped', reason: 'not_active' });
    expect(sender.attempted).toEqual([]);
  });
});
