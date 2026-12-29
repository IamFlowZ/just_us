/**
 * Every view of the digest sign-up, and its form in both places (M4-01 §7.4): axe in jsdom, and the
 * structure the design fixes. The three routes are wiring only, so their handlers are replaced here; the
 * real ones run in subscribe-route.integration.test.ts.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import SubscribeForm from '@/components/subscribe/subscribe-form.astro';
import SubscribePage from '@/components/subscribe/subscribe-page.astro';
import { SUBSCRIBE_FORM_PROBLEMS } from '@/server/subscribe/subscribe-copy';
import {
  planLinkResponse,
  planSubscribeResponse,
  type SubscribePageView,
} from '@/server/subscribe/subscribe-response';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import ConfirmRoute from './pages/subscribe/confirm/[token].astro';
import SubscribeRoute from './pages/subscribe.astro';
import UnsubscribeRoute from './pages/unsubscribe/[token].astro';

const subscribeOutcome = vi.hoisted(() => ({ kind: 'accepted' as 'accepted' | 'signup-closed' }));

vi.mock('@/server/subscribe/handle-subscribe-request', async () => {
  const { planSubscribeResponse: plan } = await import('@/server/subscribe/subscribe-response');
  return { handleSubscribeRequest: async () => plan({ kind: subscribeOutcome.kind }) };
});
vi.mock('@/server/subscribe/handle-link-request', async () => {
  const { planLinkResponse: plan } = await import('@/server/subscribe/subscribe-response');
  return {
    handleLinkRequest: async (_services: unknown, input: { action: 'confirm' | 'unsubscribe' }) =>
      plan(input.action, { kind: 'button' }),
  };
});

const error = new Error('never shown');

function subscribeView(outcome: Parameters<typeof planSubscribeResponse>[0]): SubscribePageView {
  const plan = planSubscribeResponse(outcome);
  if (plan.kind !== 'page') {
    throw new Error(`${outcome.kind} is not a page`);
  }
  return plan.view;
}

const VIEWS: readonly (readonly [string, SubscribePageView])[] = [
  ['accepted', subscribeView({ kind: 'accepted' })],
  ...SUBSCRIBE_FORM_PROBLEMS.map(
    (reason) =>
      [
        `email ${reason}`,
        subscribeView({ kind: 'invalid-email', reason, selectionValue: 'v1.signed' }),
      ] as const,
  ),
  ['selection problem', subscribeView({ kind: 'invalid-selection' })],
  ['not the form', subscribeView({ kind: 'unsupported-content-type' })],
  ['rate limited', subscribeView({ kind: 'rate-limited', retryAfterSeconds: 360 })],
  ['unavailable', subscribeView({ kind: 'mail-off' })],
  ['failed', subscribeView({ kind: 'failed', error })],
  ['confirm button', planLinkResponse('confirm', { kind: 'button' }).view],
  ['confirmed', planLinkResponse('confirm', { kind: 'confirmed' }).view],
  ['confirm link not valid', planLinkResponse('confirm', { kind: 'link-not-valid' }).view],
  ['confirm unavailable', planLinkResponse('confirm', { kind: 'mail-off' }).view],
  ['link method', planLinkResponse('confirm', { kind: 'method-not-allowed' }).view],
  ['unsubscribe button', planLinkResponse('unsubscribe', { kind: 'button' }).view],
  ['stopped', planLinkResponse('unsubscribe', { kind: 'unsubscribed' }).view],
  ['subscription not found', planLinkResponse('unsubscribe', { kind: 'not-found' }).view],
  ['unsubscribe unavailable', planLinkResponse('unsubscribe', { kind: 'mail-off' }).view],
];

const parse = (html: string): Document => new JSDOM(html).window.document;

describe.each(VIEWS)('%s', (_label, view) => {
  it('is a complete page: no axe findings, one h1, noindex, no script and nothing to share', async () => {
    const html = await renderAstroComponent(SubscribePage, { view });
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toMatch(/<script|<astro-island|og:|twitter:|rel="canonical"/);
    expect(html).not.toContain(error.message);
  });
});

describe('the form', () => {
  it('on the results page: one labelled email field, no script, no error', async () => {
    const html = await renderAstroComponent(SubscribeForm, {
      selectionValue: 'v1.signed',
      problem: null,
    });
    const document = parse(html);
    const form = document.querySelector('form');
    expect(form?.getAttribute('method')).toBe('post');
    expect(form?.getAttribute('action')).toBe('/subscribe');
    const email = document.querySelector('input[name="email"]');
    const attributes = Object.fromEntries(
      [...(email?.attributes ?? [])].map(({ name, value }) => [name, value]),
    );
    expect(attributes).toMatchObject({
      type: 'email',
      autocomplete: 'email',
      spellcheck: 'false',
      required: '',
      'aria-describedby': 'digest-email-hint',
    });
    expect(attributes).not.toHaveProperty('aria-invalid');
    expect(attributes).not.toHaveProperty('value');
    expect(document.querySelector(`label[for="${email?.id}"]`)?.textContent?.trim()).toBe(
      'Email address',
    );
    expect(document.querySelector('input[name="districts"]')?.getAttribute('value')).toBe(
      'v1.signed',
    );
    for (const control of [email, document.querySelector('button[type="submit"]')]) {
      expect(control?.className).toContain('min-h-11');
    }
    expect(document.querySelector('a')?.getAttribute('href')).toBe('/methodology#email-digest');
    expect(document.querySelectorAll('h2')).toHaveLength(1);
    expect(html).not.toMatch(/<script|<astro-island|autofocus/);
  });

  it('after a problem: "Error:" in the title, a focused summary linked to the field, the same districts', async () => {
    const view = subscribeView({
      kind: 'invalid-email',
      reason: 'invalid',
      selectionValue: 'v1.signed',
    });
    const document = parse(await renderAstroComponent(SubscribePage, { view }));
    expect(document.title).toMatch(/^Error: Check your email address/);
    expect(document.querySelector('h1')?.textContent).toBe('Check your email address');
    const summary = document.querySelector('[autofocus]');
    expect(summary?.getAttribute('tabindex')).toBe('-1');
    const input = document.querySelector('input[name="email"]');
    expect(summary?.querySelector('a')?.getAttribute('href')).toBe(`#${input?.id}`);
    expect(input?.getAttribute('aria-invalid')).toBe('true');
    const errorId = input?.getAttribute('aria-describedby')?.split(' ')[1] ?? '';
    expect(document.getElementById(errorId)?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Error: Enter an email address in the form name@example.com.',
    );
    expect(document.querySelector('input[name="districts"]')?.getAttribute('value')).toBe(
      'v1.signed',
    );
  });
});

describe('the button pages', () => {
  it('post to their own URL, so the page does not repeat the token', async () => {
    for (const action of ['confirm', 'unsubscribe'] as const) {
      const { view } = planLinkResponse(action, { kind: 'button' });
      const form = parse(await renderAstroComponent(SubscribePage, { view })).querySelector('form');
      expect(form?.getAttribute('method')).toBe('post');
      expect(form?.hasAttribute('action')).toBe(false);
      expect(form?.querySelectorAll('button')).toHaveLength(1);
    }
  });
});

describe('the routes', () => {
  it('/subscribe has the words of the not-found page while sign-up is closed', async () => {
    subscribeOutcome.kind = 'signup-closed';
    const html = await renderAstroComponent(SubscribeRoute, {});
    subscribeOutcome.kind = 'accepted';
    const document = parse(html);
    expect(document.title).toBe('Page not found | just us');
    expect(document.querySelector('h1')?.textContent).toBe('We could not find that page');
    expect(document.querySelector('main')?.textContent).toContain(
      'The address may be mistyped, or the page may have moved.',
    );
    expect(html).not.toMatch(/sign[- ]up|digest|subscri/i);
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });

  it.each([
    ['/subscribe', SubscribeRoute, 'Check your email'],
    ['/subscribe/confirm/[token]', ConfirmRoute, 'Confirm your email digest'],
    ['/unsubscribe/[token]', UnsubscribeRoute, 'Stop the email digest'],
  ] as const)('%s renders its plan', async (_path, route, heading) => {
    const html = await renderAstroComponent(route, {});
    expect(parse(html).querySelector('h1')?.textContent).toBe(heading);
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});
