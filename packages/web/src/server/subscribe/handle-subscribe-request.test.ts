/** POST /subscribe without a database: the order of its checks, and a mail that nobody waits for. */
import {
  createLinkToken,
  createUnsubscribeToken,
  requestSubscription,
  type SendFailure,
  SubscriberStoreError,
  type SubscriptionRequestOutcome,
  SuppressionNotLiftedError,
} from '@just-us/mail';
import { createFakeSender, testEmailAddress } from '@just-us/mail/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_CLIENT_ADDRESS, TEST_ORIGIN } from '../../testing/lookup-handler-harness.js';
import {
  createSubscribeHarness,
  type SubscribeHarness,
  signedTestSelection,
  subscribePost,
  TEST_SELECTION,
} from '../../testing/subscribe-harness.js';
import { MailEnvironmentPartialError } from '../errors.js';
import { handleSubscribeRequest } from './handle-subscribe-request.js';
import { SUBSCRIBE_LOG_KEYS } from './subscribe-log.js';

vi.mock('@just-us/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@just-us/mail')>()),
  requestSubscription: vi.fn(),
}));
const requested = vi.mocked(requestSubscription);

const EMAIL = 'resident@example.invalid';
const confirmToken = createLinkToken();
const unsubscribeToken = createUnsubscribeToken();
const SEND: SubscriptionRequestOutcome = {
  kind: 'send-confirmation',
  email: testEmailAddress(EMAIL),
  confirmToken,
  unsubscribeToken,
  liftSuppression: false,
};
/** pino's own keys; the test logger adds no binding. */
const ENVELOPE_KEYS = ['level', 'time', 'pid', 'hostname', 'msg', 'service'];

const handle = (harness: SubscribeHarness, request: Request) =>
  handleSubscribeRequest(() => harness.services, { request, clientAddress: TEST_CLIENT_ADDRESS });
const goodPost = () => subscribePost({ email: EMAIL, districts: signedTestSelection() });
const linesOf = (harness: SubscribeHarness, action: string) =>
  harness.logRecords().filter((line) => line['action'] === action);

beforeEach(() => {
  requested.mockReset().mockResolvedValue(SEND);
});

describe('handleSubscribeRequest', () => {
  it('stores the request, answers, and sends one mail with both links', async () => {
    const harness = createSubscribeHarness();
    expect(await handle(harness, goodPost())).toMatchObject({ status: 200 });
    expect(requested).toHaveBeenCalledOnce();
    const input = requested.mock.calls[0]?.[1];
    expect(input?.email.reveal()).toBe(EMAIL);
    expect(input?.selection).toEqual(TEST_SELECTION);
    await vi.waitFor(() => expect(linesOf(harness, 'confirm-email')).toHaveLength(1));
    const [message, ...others] = harness.fakeSender.accepted;
    expect(others).toEqual([]);
    expect(message?.to.reveal()).toBe(EMAIL);
    expect(message?.textBody).toContain(
      `https://site.example.invalid/subscribe/confirm/${confirmToken.reveal()}\n`,
    );
    expect(message?.oneClickUnsubscribeUrl?.href).toBe(
      `https://site.example.invalid/unsubscribe/${unsubscribeToken.reveal()}`,
    );
    expect(harness.liftedAddresses).toEqual([]);
    expect(linesOf(harness, 'subscribe')).toMatchObject([{ outcome: 'accepted', httpStatus: 200 }]);
    expect(linesOf(harness, 'confirm-email')).toMatchObject([
      { outcome: 'sent', delivery: 'sent', httpStatus: null },
    ]);
  });

  it('logs only the agreed keys, and no address, token, district or client address', async () => {
    const harness = createSubscribeHarness();
    await handle(harness, goodPost());
    await handle(
      harness,
      subscribePost({ email: 'canary-not-an-email', districts: signedTestSelection() }),
    );
    await handle(harness, subscribePost({ email: EMAIL, districts: 'canary-selection' }));
    await vi.waitFor(() => expect(linesOf(harness, 'confirm-email')).toHaveLength(1));
    for (const record of harness.logRecords()) {
      const own = Object.keys(record).filter((key) => !ENVELOPE_KEYS.includes(key));
      expect(SUBSCRIBE_LOG_KEYS).toEqual(expect.arrayContaining(own));
    }
    for (const secret of [
      EMAIL,
      'canary',
      confirmToken.reveal(),
      unsubscribeToken.reveal(),
      TEST_SELECTION.districtIds[0],
      signedTestSelection(),
      TEST_CLIENT_ADDRESS,
    ]) {
      expect(harness.rawLog()).not.toContain(secret);
    }
  });

  it('does not wait for a sender that never answers', async () => {
    const harness = createSubscribeHarness({
      sender: { send: () => new Promise(() => undefined) },
    });
    expect(await handle(harness, goodPost())).toMatchObject({ status: 200 });
  });

  it.each([
    ['rejects', () => Promise.reject(new TypeError(`canary ${EMAIL}`))],
    [
      'throws at once',
      () => {
        throw new TypeError(`canary ${EMAIL}`);
      },
    ],
  ])(
    'a sender that %s: the same page, one log line, no unhandled rejection',
    async (_label, send) => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        const harness = createSubscribeHarness({ sender: { send } });
        expect(await handle(harness, goodPost())).toMatchObject({ status: 200 });
        await vi.waitFor(() => expect(linesOf(harness, 'confirm-email')).toHaveLength(1));
        await new Promise((resolve) => setImmediate(resolve));
        expect(linesOf(harness, 'confirm-email')).toMatchObject([
          { outcome: 'failed', errorName: 'TypeError', errorCode: null },
        ]);
        expect(harness.rawLog()).not.toContain('canary');
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    },
  );

  it('logs why Postmark refused a mail', async () => {
    const failure: SendFailure = { kind: 'recipient-suppressed' };
    const harness = createSubscribeHarness({
      sender: createFakeSender({ failWith: () => failure }),
    });
    await handle(harness, goodPost());
    await vi.waitFor(() =>
      expect(linesOf(harness, 'confirm-email')).toMatchObject([
        { outcome: 'not-sent', delivery: 'recipient-suppressed', level: 40 },
      ]),
    );
  });

  it('lifts the suppression of a bounced address before sending', async () => {
    requested.mockResolvedValue({ ...SEND, liftSuppression: true });
    const harness = createSubscribeHarness();
    await handle(harness, goodPost());
    await vi.waitFor(() => expect(harness.fakeSender.accepted).toHaveLength(1));
    expect(harness.liftedAddresses).toEqual([EMAIL]);
  });

  it('sends nothing when Postmark keeps the suppression', async () => {
    requested.mockResolvedValue({ ...SEND, liftSuppression: true });
    const harness = createSubscribeHarness({
      liftSuppression: () => Promise.reject(new SuppressionNotLiftedError(1)),
    });
    await handle(harness, goodPost());
    await vi.waitFor(() =>
      expect(linesOf(harness, 'confirm-email')).toMatchObject([
        { outcome: 'failed', errorCode: 'MAIL_SUPPRESSION_NOT_LIFTED' },
      ]),
    );
    expect(harness.fakeSender.attempted).toEqual([]);
  });

  it.each(['complained', 'recipient-capped'] as const)(
    '%s: the page of an accepted request, and no mail',
    async (kind) => {
      const accepted = await handle(createSubscribeHarness(), goodPost());
      requested.mockResolvedValue({ kind });
      const harness = createSubscribeHarness();
      expect(await handle(harness, goodPost())).toEqual(accepted);
      await new Promise((resolve) => setImmediate(resolve));
      expect(harness.fakeSender.attempted).toEqual([]);
      expect(harness.logRecords()).toMatchObject([{ action: 'subscribe', outcome: kind }]);
    },
  );

  it('checks the districts before the email, and shows the email problem with the same districts', async () => {
    const harness = createSubscribeHarness();
    expect(await handle(harness, subscribePost({ email: '', districts: 'x' }))).toMatchObject({
      status: 400,
    });
    const districts = signedTestSelection();
    expect(await handle(harness, subscribePost({ email: 'canary', districts }))).toMatchObject({
      status: 422,
      view: { kind: 'form', problem: 'invalid', selectionValue: districts },
    });
    expect(requested).not.toHaveBeenCalled();
  });

  it('a mistake costs no place in the rate limit; the eleventh request in a row waits', async () => {
    const harness = createSubscribeHarness();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await handle(harness, subscribePost({ email: 'x', districts: signedTestSelection() }));
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(await handle(harness, goodPost())).toMatchObject({ status: 200 });
    }
    expect(await handle(harness, goodPost())).toMatchObject({
      status: 429,
      headers: { 'Retry-After': '360' },
    });
    expect(requested).toHaveBeenCalledTimes(10);
  });

  it.each([
    ['GET', new Request(`${TEST_ORIGIN}/subscribe`), 303],
    ['a query', new Request(`${TEST_ORIGIN}/subscribe?email=x`, { method: 'POST' }), 303],
    ['PUT', new Request(`${TEST_ORIGIN}/subscribe`, { method: 'PUT' }), 405],
    ['JSON', new Request(`${TEST_ORIGIN}/subscribe`, { method: 'POST', body: '{}' }), 415],
  ])('%s → %i', async (_label, request, status) => {
    expect(await handle(createSubscribeHarness(), request)).toMatchObject({ status });
  });

  it('while sign-up is closed, answers every request with the not-found page and stores nothing', async () => {
    const closed = createSubscribeHarness({ isSignupOpen: false });
    for (const request of [
      goodPost(),
      new Request(`${TEST_ORIGIN}/subscribe`),
      new Request(`${TEST_ORIGIN}/subscribe`, { method: 'PUT' }),
    ]) {
      expect(await handle(closed, request)).toEqual({
        kind: 'not-found',
        status: 404,
        headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
      });
    }
    expect(requested).not.toHaveBeenCalled();
    expect(closed.fakeSender.attempted).toEqual([]);
    expect(closed.logRecords()[0]).toMatchObject({ outcome: 'signup-closed', httpStatus: 404 });
    expect(closed.rawLog()).not.toContain('@');
  });

  it('mail off, a database that is away, and our own failure', async () => {
    const off = createSubscribeHarness({ isMailOn: false });
    expect(await handle(off, goodPost())).toMatchObject({ status: 503 });
    const down = createSubscribeHarness();
    requested.mockRejectedValue(new SubscriberStoreError('request', 'ECONNREFUSED', 'Error'));
    expect(await handle(down, goodPost())).toMatchObject({ status: 503 });
    expect(down.logRecords()).toMatchObject([
      { outcome: 'unavailable', errorCode: 'MAIL_SUBSCRIBER_STORE' },
    ]);
    requested.mockRejectedValue(new Error(`canary ${EMAIL}`));
    const broken = createSubscribeHarness();
    expect(await handle(broken, goodPost())).toMatchObject({ status: 500 });
    expect(broken.rawLog()).not.toContain('canary');
  });

  it('a half-set environment is a page, not a throw', async () => {
    const plan = await handleSubscribeRequest(
      () => {
        throw new MailEnvironmentPartialError(['SUBSCRIBE_FORM_SECRET']);
      },
      { request: goodPost(), clientAddress: TEST_CLIENT_ADDRESS },
    );
    expect(plan).toMatchObject({ status: 500 });
  });
});
