import { describe, expect, it } from 'vitest';
import {
  aggregatePageViews,
  isReadableLog,
  MAX_REFERRER_HOSTS_PER_FILE,
} from './aggregate-page-views.js';
import { buildOwnHosts } from './referrer-host.js';

const OWN_HOSTS = buildOwnHosts(['just-us.fyi']);

async function* linesOf(lines: readonly string[]): AsyncGenerator<string> {
  yield* lines;
}
const aggregate = (lines: readonly string[]) => aggregatePageViews(linesOf(lines), OWN_HOSTS);

const line = (overrides: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    msg: 'handled request',
    ts: Date.parse('2026-12-28T12:00:00Z') / 1000,
    status: 200,
    method: 'GET',
    page_type: 'lookup',
    page_path: '/lookup',
    referrer_host: '',
    ...overrides,
  });
/** A distinct storable host per index, in name order: 'h0000.example', 'h0001.example', … */
const hostNumber = (index: number): string => `h${index.toString().padStart(4, '0')}.example`;

describe('aggregatePageViews', () => {
  it('an empty file has no counts', async () => {
    expect(await aggregate([])).toEqual({
      lineCount: 0,
      malformedCount: 0,
      notCounted: 0,
      counts: [],
    });
  });

  it('adds equal keys, splits days, and sorts by key', async () => {
    const nextDay = Date.parse('2026-12-29T00:00:00Z') / 1000;
    const result = await aggregate([
      line({ ts: nextDay }),
      line(),
      line({ page_type: 'home', page_path: '/' }),
      line({ status: 304 }),
      line({ method: 'HEAD' }),
      '',
    ]);
    expect(result.lineCount).toBe(5);
    expect(result.notCounted).toBe(1);
    expect(result.counts.map((c) => [c.day, c.pageType, c.viewCount])).toEqual([
      ['2026-12-28', 'home', 1],
      ['2026-12-28', 'lookup', 2],
      ['2026-12-29', 'lookup', 1],
    ]);
  });

  it('counts a torn last line as malformed and keeps the rest', async () => {
    const result = await aggregate([line(), line().slice(0, 40)]);
    expect(result).toMatchObject({ lineCount: 2, malformedCount: 1 });
    expect(result.counts).toHaveLength(1);
  });

  it('internal clicks merge with direct views', async () => {
    const result = await aggregate([line({ referrer_host: 'Just-Us.fyi' }), line()]);
    expect(result.counts).toEqual([expect.objectContaining({ referrerHost: '', viewCount: 2 })]);
  });

  it('keeps the 200 most frequent hosts, ties by name, and moves the rest under no referrer', async () => {
    const hosts = Array.from({ length: MAX_REFERRER_HOSTS_PER_FILE + 2 }, (_, i) => hostNumber(i));
    const last = hosts.at(-1) ?? '';
    const result = await aggregate([
      line(),
      ...hosts.toReversed().map((referrer_host) => line({ referrer_host })),
      // Two views: the alphabetically last host is kept, and the two before it are cut.
      line({ referrer_host: last }),
    ]);
    const stored = new Map(result.counts.map((c) => [c.referrerHost, c.viewCount]));
    expect(stored.size).toBe(MAX_REFERRER_HOSTS_PER_FILE + 1);
    expect(stored.get(last)).toBe(2);
    expect(stored.has(hosts.at(-2) ?? '')).toBe(false);
    expect(stored.has(hosts.at(-3) ?? '')).toBe(false);
    expect(stored.has(hosts[0] ?? '')).toBe(true);
    expect(stored.get('')).toBe(3);
    const total = result.counts.reduce((sum, c) => sum + c.viewCount, 0);
    expect(total).toBe(result.lineCount);
  });

  it('exactly 200 hosts are all kept', async () => {
    const hosts = Array.from({ length: MAX_REFERRER_HOSTS_PER_FILE }, (_, i) => hostNumber(i));
    const result = await aggregate(hosts.map((referrer_host) => line({ referrer_host })));
    expect(result.counts).toHaveLength(MAX_REFERRER_HOSTS_PER_FILE);
  });
});

describe('isReadableLog: one line, or 1%', () => {
  it.each([
    [0, 0, true],
    [1, 1, true],
    [2, 2, false],
    [199, 2, false],
    [200, 2, true],
    [300, 3, true],
    [299, 3, false],
  ])('%i lines, %i unreadable: %s', (lineCount, malformedCount, readable) => {
    expect(isReadableLog({ lineCount, malformedCount })).toBe(readable);
  });
});
