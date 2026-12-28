import { describe, expect, it } from 'vitest';
import type { AccessLogEntry } from './access-log-line.js';
import { toPageViewKey } from './page-view-key.js';
import { buildOwnHosts } from './referrer-host.js';

const OWN_HOSTS = buildOwnHosts(['just-us.fyi']);
const entry = (overrides: Partial<AccessLogEntry> = {}): AccessLogEntry => ({
  at: new Date('2026-12-28T15:00:00.000Z'),
  status: 200,
  pageType: 'bill',
  method: 'GET',
  referrerHost: 'WWW.Google.com',
  pagePath: '/bills/us/119/hr/1',
  ...overrides,
});
const keyOf = (overrides: Partial<AccessLogEntry>) => toPageViewKey(entry(overrides), OWN_HOSTS);

describe('toPageViewKey (M2-25 §3.2)', () => {
  it('a page view keeps its type, path and lower-cased referrer', () => {
    expect(keyOf({})).toEqual({
      day: '2026-12-28',
      pageType: 'bill',
      pagePath: '/bills/us/119/hr/1',
      statusClass: '2xx',
      referrerHost: 'www.google.com',
    });
  });

  it('an internal click has no referrer (Referrer-Policy same-origin, M2-30)', () => {
    expect(keyOf({ referrerHost: 'www.just-us.fyi' })?.referrerHost).toBe('');
  });

  it.each([
    ['HEAD', { method: 'HEAD' as const }],
    ['a client that left (status 0)', { status: 0 }],
    ['an informational status', { status: 101 }],
  ])('%s is not counted', (_name, overrides) => {
    expect(keyOf(overrides)).toBeNull();
  });

  it.each([400, 404, 405, 429, 499])(
    'status %i is other/4xx, without path or referrer',
    (status) => {
      expect(keyOf({ status })).toEqual({
        day: '2026-12-28',
        pageType: 'other',
        pagePath: '',
        statusClass: '4xx',
        referrerHost: '',
      });
    },
  );

  it('an asset keeps its status class only', () => {
    const asset = { pageType: 'asset', pagePath: '/x' } as const;
    expect(keyOf(asset)).toMatchObject({ pageType: 'asset', pagePath: '', referrerHost: '' });
    expect(keyOf({ ...asset, status: 500 })).toMatchObject({ statusClass: '5xx' });
    expect(keyOf({ ...asset, status: 404 })).toMatchObject({ pageType: 'other' });
  });

  it.each(['subscribe', 'subscribe_confirm', 'unsubscribe'] as const)(
    '%s is counted by type only, without a path (M4-01)',
    (pageType) => {
      expect(keyOf({ pageType, pagePath: '' })).toMatchObject({ pageType, pagePath: '' });
    },
  );

  it('lookup_results is a lookup only when posted; the 303 for a query is other', () => {
    const results = { pageType: 'lookup_results', pagePath: '' } as const;
    expect(keyOf({ ...results, method: 'POST' })).toMatchObject({ pageType: 'lookup_results' });
    expect(keyOf({ ...results, status: 303 })).toMatchObject({
      pageType: 'other',
      statusClass: '3xx',
    });
  });

  it('a 5xx keeps its type and drops the path', () => {
    expect(keyOf({ status: 503 })).toMatchObject({
      pageType: 'bill',
      pagePath: '',
      statusClass: '5xx',
    });
  });

  it.each([
    [200, '2xx'],
    [299, '2xx'],
    [304, '2xx'],
    [301, '3xx'],
    [308, '3xx'],
    [500, '5xx'],
    [599, '5xx'],
  ])('status %i is %s (304: a returning visitor saw the page)', (status, statusClass) => {
    expect(keyOf({ status })?.statusClass).toBe(statusClass);
  });

  it.each([
    ['2026-12-28T23:59:59.999Z', '2026-12-28'],
    ['2026-12-29T00:00:00.000Z', '2026-12-29'],
  ])('%s belongs to the UTC day %s', (instant, day) => {
    expect(keyOf({ at: new Date(instant) })?.day).toBe(day);
  });
});
