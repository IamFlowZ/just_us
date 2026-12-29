/** The link pages without a database: GET reads nothing, POST acts, and no line holds a token. */
import {
  confirmSubscription,
  createLinkToken,
  SubscriberStoreError,
  unsubscribe,
} from '@just-us/mail';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubscribeHarness } from '../../testing/subscribe-harness.js';
import { handleLinkRequest } from './handle-link-request.js';
import { LINK_ACTIONS } from './subscribe-outcome.js';

vi.mock('@just-us/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@just-us/mail')>()),
  confirmSubscription: vi.fn(),
  unsubscribe: vi.fn(),
}));
const confirmed = vi.mocked(confirmSubscription);
const unsubscribed = vi.mocked(unsubscribe);
const rawToken = createLinkToken().reveal();

beforeEach(() => {
  confirmed.mockReset().mockResolvedValue('confirmed');
  unsubscribed.mockReset().mockResolvedValue('unsubscribed');
});

describe.each(LINK_ACTIONS)('%s', (action) => {
  it.each(['GET', 'HEAD'])(
    '%s shows the button for any token and touches no service',
    async (method) => {
      const getServices = vi.fn(() => {
        throw new Error('not expected');
      });
      for (const token of [rawToken, 'nonsense', undefined]) {
        expect(
          await handleLinkRequest(getServices, { action, method, rawToken: token }),
        ).toMatchObject({ status: 200, view: { kind: 'button' } });
      }
      expect(getServices).not.toHaveBeenCalled();
    },
  );

  it('POST acts once and writes one line without the token', async () => {
    const harness = createSubscribeHarness();
    const plan = await handleLinkRequest(() => harness.services, {
      action,
      method: 'POST',
      rawToken,
    });
    expect(plan.status).toBe(200);
    expect(confirmed.mock.calls.length + unsubscribed.mock.calls.length).toBe(1);
    expect(harness.logRecords()).toMatchObject([{ action, httpStatus: 200, errorName: null }]);
    expect(harness.rawLog()).not.toContain(rawToken);
  });

  it('refuses a token that cannot be ours without asking the database', async () => {
    const harness = createSubscribeHarness({ database: () => Promise.reject(new Error('unused')) });
    const plan = await handleLinkRequest(() => harness.services, {
      action,
      method: 'POST',
      rawToken: 'canary-token',
    });
    expect(plan.status).toBe(action === 'confirm' ? 410 : 404);
    expect(harness.rawLog()).not.toContain('canary');
  });

  it('answers other methods 405, mail off 503, a database away 503, a bug 500', async () => {
    const statusOf = async (
      getServices: Parameters<typeof handleLinkRequest>[0],
      method = 'POST',
    ): Promise<number> =>
      (await handleLinkRequest(getServices, { action, method, rawToken })).status;
    const harness = createSubscribeHarness();
    expect(await statusOf(() => harness.services, 'DELETE')).toBe(405);
    const off = createSubscribeHarness({ isMailOn: false });
    expect(await statusOf(() => off.services)).toBe(503);
    const down = createSubscribeHarness({
      database: () => Promise.reject(new SubscriberStoreError('x', 'ECONNREFUSED', 'Error')),
    });
    expect(await statusOf(() => down.services)).toBe(503);
    const broken = createSubscribeHarness({ database: () => Promise.reject(new Error('canary')) });
    expect(await statusOf(() => broken.services)).toBe(500);
    expect(broken.rawLog()).not.toContain('canary');
    expect(
      await statusOf(() => {
        throw new Error('no services');
      }),
    ).toBe(500);
  });
});
