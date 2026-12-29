import { describe, expect, it } from 'vitest';
import type { LinkAction, LinkOutcome, SubscribeOutcome } from './subscribe-outcome.js';
import {
  planLinkResponse,
  planSubscribeResponse,
  type SubscribePagePlan,
  subscribeHeadingOf,
} from './subscribe-response.js';

const error = new Error('never shown');

function pageOf(outcome: SubscribeOutcome): SubscribePagePlan {
  const plan = planSubscribeResponse(outcome);
  if (plan.kind !== 'page') {
    throw new Error(`${outcome.kind} is not a page`);
  }
  return plan;
}

describe('planSubscribeResponse', () => {
  it('answers alike whatever we know about the address', () => {
    const bytes = (['accepted', 'complained', 'recipient-capped'] as const).map((kind) =>
      JSON.stringify(planSubscribeResponse({ kind })),
    );
    expect(new Set(bytes).size).toBe(1);
    expect(pageOf({ kind: 'accepted' })).toMatchObject({
      status: 200,
      view: { kind: 'message', title: 'Check your email' },
    });
  });

  it.each([
    [{ kind: 'invalid-selection' }, 400, 'Look up your address again'],
    [{ kind: 'malformed-form' }, 422, 'Look up your address again'],
    [{ kind: 'method-not-allowed' }, 405, 'Use the sign-up form'],
    [{ kind: 'body-too-large' }, 413, 'Use the sign-up form'],
    [{ kind: 'unsupported-content-type' }, 415, 'Use the sign-up form'],
    [{ kind: 'rate-limited', retryAfterSeconds: 360 }, 429, 'Too many requests'],
    [{ kind: 'service-capped' }, 503, 'Sign-up is not working right now'],
    [{ kind: 'mail-off' }, 503, 'Sign-up is not working right now'],
    [{ kind: 'unavailable', error }, 503, 'Sign-up is not working right now'],
    [{ kind: 'failed', error }, 500, 'Something went wrong'],
  ] as const satisfies readonly (readonly [SubscribeOutcome, number, string])[])(
    '%j → %i',
    (outcome, status, title) => {
      const plan = pageOf(outcome);
      expect(plan).toMatchObject({ status, view: { kind: 'message', title } });
      expect(plan.headers).toMatchObject({
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      });
      expect(JSON.stringify(plan)).not.toContain(error.message);
    },
  );

  it('adds Retry-After and Allow where the status asks for them', () => {
    expect(pageOf({ kind: 'rate-limited', retryAfterSeconds: 360 }).headers['Retry-After']).toBe(
      '360',
    );
    expect(pageOf({ kind: 'method-not-allowed' }).headers['Allow']).toBe('POST');
  });

  it.each(['method-redirect', 'query-rejected'] as const)('%s → 303 to the lookup', (kind) => {
    expect(planSubscribeResponse({ kind })).toEqual({
      kind: 'redirect',
      status: 303,
      location: '/lookup',
    });
  });

  it('shows the form again for an email problem, with the same districts', () => {
    const plan = pageOf({ kind: 'invalid-email', reason: 'invalid', selectionValue: 'signed' });
    expect(plan.status).toBe(422);
    expect(plan.view).toEqual({
      kind: 'form',
      title: 'Error: Check your email address',
      problem: 'invalid',
      selectionValue: 'signed',
    });
    expect(subscribeHeadingOf(plan.view)).toBe('Check your email address');
  });
});

describe('planLinkResponse', () => {
  it.each([
    ['confirm', { kind: 'button' }, 200, 'Confirm your email digest'],
    ['unsubscribe', { kind: 'button' }, 200, 'Stop the email digest'],
    ['confirm', { kind: 'confirmed' }, 200, 'You will get the email digest'],
    ['confirm', { kind: 'link-not-valid' }, 410, 'This link does not work'],
    ['unsubscribe', { kind: 'unsubscribed' }, 200, 'You will get no more digests from us'],
    ['unsubscribe', { kind: 'not-found' }, 404, 'This link does not work'],
    ['confirm', { kind: 'method-not-allowed' }, 405, 'Use the link in your email'],
    ['confirm', { kind: 'mail-off' }, 503, 'We could not confirm right now'],
    ['confirm', { kind: 'unavailable', error }, 503, 'We could not confirm right now'],
    ['unsubscribe', { kind: 'unavailable', error }, 503, 'We could not stop the email right now'],
    ['unsubscribe', { kind: 'failed', error }, 500, 'We could not stop the email right now'],
  ] as const satisfies readonly (readonly [LinkAction, LinkOutcome, number, string])[])(
    '%s %j → %i',
    (action, outcome, status, title) => {
      const plan = planLinkResponse(action, outcome);
      expect(plan).toMatchObject({ status, view: { title } });
      expect(plan.headers).toMatchObject({
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      });
    },
  );

  it('a second press shows the same page as the first', () => {
    expect(planLinkResponse('confirm', { kind: 'already-confirmed' })).toEqual(
      planLinkResponse('confirm', { kind: 'confirmed' }),
    );
    expect(planLinkResponse('unsubscribe', { kind: 'already-stopped' })).toEqual(
      planLinkResponse('unsubscribe', { kind: 'unsubscribed' }),
    );
  });
});
