import { NO_MATCH_GUIDANCE_EXAMPLES } from '@just-us/geo';
import { describe, expect, it } from 'vitest';
import { EVERY_PAGE_OUTCOME } from '../../testing/lookup-test-data.js';
import type { LookupOutcome } from './lookup-outcome.js';
import { planLookupResponse } from './lookup-response.js';

const AS_OF = { now: Date.parse('2026-12-19T15:00:00.000Z') };

function pagePlan(outcome: LookupOutcome) {
  const plan = planLookupResponse(outcome, AS_OF);
  if (plan.kind !== 'page') {
    throw new Error(`expected a page for ${outcome.kind}`);
  }
  return plan;
}

describe('planLookupResponse', () => {
  it('redirects GET/HEAD and any query string to the bare form path, carrying nothing', () => {
    for (const kind of ['method-redirect', 'query-rejected'] as const) {
      expect(planLookupResponse({ kind }, AS_OF)).toEqual({
        kind: 'redirect',
        status: 303,
        location: '/lookup',
      });
    }
  });

  it.each(EVERY_PAGE_OUTCOME)('%s: no-store and noindex on every page', (_label, outcome) => {
    const plan = pagePlan(outcome);
    expect(plan.headers['Cache-Control']).toBe('no-store');
    expect(plan.headers['X-Robots-Tag']).toBe('noindex');
  });

  it.each(EVERY_PAGE_OUTCOME)(
    '%s: sets no cookie (the methodology page says so, M2-03 T9)',
    (_label, outcome) => {
      const headerNames = Object.keys(pagePlan(outcome).headers).map((name) => name.toLowerCase());
      expect(headerNames).not.toContain('set-cookie');
    },
  );

  it('redirects with no headers but Location: no cookie (M2-03 T9)', () => {
    for (const kind of ['method-redirect', 'query-rejected'] as const) {
      expect(Object.keys(planLookupResponse({ kind }, AS_OF)).toSorted()).toEqual([
        'kind',
        'location',
        'status',
      ]);
    }
  });

  it('maps each outcome to its status', () => {
    const statuses = Object.fromEntries(
      EVERY_PAGE_OUTCOME.map(([label, outcome]) => [label, pagePlan(outcome).status]),
    );
    expect(statuses).toEqual({
      'resolved current': 200,
      'resolved 2020 with the ZIP notice': 200,
      'resolved with a vacancy': 200,
      'resolved Fort Wayne': 200,
      'no-match': 200,
      ambiguous: 200,
      'outside-indiana': 200,
      'layer-missing (2020)': 200,
      'placeholder-district': 200,
      'invalid empty': 422,
      'invalid too-long': 422,
      'malformed form': 422,
      '413': 413,
      '415': 415,
      '405': 405,
      '429': 429,
      busy: 503,
      'Census down': 503,
      'client gone': 503,
      contract: 502,
      reference: 500,
      error: 500,
    });
  });

  it('gives every 429 and 503 a Retry-After, and the 405 an Allow header', () => {
    for (const [label, outcome] of EVERY_PAGE_OUTCOME) {
      const plan = pagePlan(outcome);
      const retryAfter = plan.headers['Retry-After'];
      if (plan.status === 429 || plan.status === 503) {
        expect(retryAfter, label).toMatch(/^\d+$/);
      } else {
        expect(retryAfter, label).toBeUndefined();
      }
    }
    expect(pagePlan({ kind: 'rate-limited', retryAfterSeconds: 42 }).headers['Retry-After']).toBe(
      '42',
    );
    expect(pagePlan({ kind: 'busy' }).headers['Retry-After']).toBe('30');
    expect(pagePlan({ kind: 'census-unavailable', error: null }).headers['Retry-After']).toBe(
      '120',
    );
    expect(pagePlan({ kind: 'method-not-allowed' }).headers['Allow']).toBe('POST');
  });

  it('puts no input in a plan: no address, only the Secret, which does not serialise', () => {
    for (const [, outcome] of EVERY_PAGE_OUTCOME) {
      // The no-match guidance quotes two fixed public examples; only those are removed.
      const text = NO_MATCH_GUIDANCE_EXAMPLES.reduce(
        (remaining, example) => remaining.replaceAll(example, ''),
        JSON.stringify(planLookupResponse(outcome, AS_OF)),
      );
      expect(text).not.toMatch(/washington|calhoun|46204|46802/i);
    }
  });
});
