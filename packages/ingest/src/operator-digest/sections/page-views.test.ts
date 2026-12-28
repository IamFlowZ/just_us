import { describe, expect, it } from 'vitest';
import {
  type PageViewCountRow,
  type PageViewRows,
  pagePathCandidates,
  summarizePageViews,
} from './page-views.js';

const row = (overrides: Partial<PageViewCountRow> = {}): PageViewCountRow => ({
  page_type: 'bill',
  page_path: '/bills/us/119/hr/1',
  status_class: '2xx',
  referrer_host: '',
  view_count: 1,
  ...overrides,
});
const rowsOf = (
  counts: readonly PageViewCountRow[],
  coverage: Partial<PageViewRows['coverage']> = {},
): PageViewRows => ({
  counts,
  coverage: {
    days_with_data: 7,
    last_day_ever: '2026-12-27',
    last_day_before_end: '2026-12-27',
    is_sunday_folded: true,
    ...coverage,
  },
});
const summarize = (rows: PageViewRows, published: readonly string[]) =>
  summarizePageViews(rows, new Set(published), new Set());

describe('summarizePageViews', () => {
  it('ranks published pages and referrers, and counts the rest', () => {
    const rows = rowsOf([
      row({ page_type: 'home', page_path: '/', view_count: 9, referrer_host: 'www.example.org' }),
      row({ page_type: 'home', page_path: '/', view_count: 3 }),
      row({ page_type: 'lookup_results', page_path: '', view_count: 5 }),
      row({ page_path: '/bills/us/119/hr/2', view_count: 4 }),
      row({ page_type: 'asset', page_path: '', view_count: 900 }),
      row({ page_type: 'robots', page_path: '', view_count: 7 }),
      row({ page_type: 'other', page_path: '', status_class: '4xx', view_count: 30 }),
      row({ page_type: 'home', page_path: '/', status_class: '3xx', view_count: 2 }),
      row({ page_type: 'home', page_path: '/', view_count: 1, referrer_host: '203.0.113.7' }),
    ]);
    expect(pagePathCandidates(rows)).toEqual(['/', '/lookup/results', '/bills/us/119/hr/2']);
    expect(summarize(rows, ['/'])).toEqual({
      kind: 'views',
      daysWithData: 7,
      isSundayFolded: true,
      successfulViews: 22,
      byStatusClass: [
        { statusClass: '2xx', count: 29 },
        { statusClass: '3xx', count: 2 },
        { statusClass: '4xx', count: 30 },
        { statusClass: '5xx', count: 0 },
      ],
      topPages: [
        { text: '/', count: 13 },
        { text: '/lookup/results', count: 5 },
      ],
      otherPageViews: 4,
      topReferrers: [{ text: 'www.example.org', count: 9 }],
      otherReferrerViews: 1,
      noReferrerViews: 12,
    });
  });

  it('names the sign-up and link pages by type, for their paths are not stored (M4-01)', () => {
    const rows = rowsOf([
      row({ page_type: 'subscribe', page_path: '', view_count: 3 }),
      row({ page_type: 'subscribe_confirm', page_path: '', view_count: 2 }),
      row({ page_type: 'unsubscribe', page_path: '', view_count: 1 }),
    ]);
    expect(summarize(rows, [])).toMatchObject({
      topPages: [
        { text: '/subscribe', count: 3 },
        { text: '/subscribe/confirm', count: 2 },
        { text: '/unsubscribe', count: 1 },
      ],
      otherPageViews: 0,
    });
  });

  it('lists at most ten pages and hosts', () => {
    const letters = [...'abcdefghijkl'];
    const rows = rowsOf(
      letters.map((letter, index) =>
        row({
          page_path: `/bills/${letter}`,
          referrer_host: `${letter}.example`,
          view_count: 20 - index,
        }),
      ),
    );
    const section = summarize(
      rows,
      letters.map((letter) => `/bills/${letter}`),
    );
    expect(section).toMatchObject({ otherPageViews: 19, otherReferrerViews: 19 });
    expect(section.kind === 'views' ? section.topPages : []).toHaveLength(10);
    expect(section.kind === 'views' ? section.topReferrers : []).toHaveLength(10);
  });

  it('tells an empty table from a week without data', () => {
    const empty = {
      days_with_data: 0,
      last_day_ever: null,
      last_day_before_end: null,
      is_sunday_folded: false,
    };
    expect(summarize(rowsOf([], empty), [])).toEqual({ kind: 'no-data' });
    expect(
      summarize(
        rowsOf([], { ...empty, last_day_ever: '2026-12-28', last_day_before_end: '2026-12-18' }),
        [],
      ),
    ).toEqual({ kind: 'nothing-this-week', lastDay: '2026-12-18', isSundayFolded: false });
  });
});
