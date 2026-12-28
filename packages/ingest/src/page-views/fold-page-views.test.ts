import { describe, expect, it } from 'vitest';
import { pageViewsScope } from './fold-page-views.js';

describe('pageViewsScope', () => {
  it.each([
    ['2026-12-29T00:20:00.000Z', 'page_views:2026-12-28'],
    ['2027-01-01T00:20:00.000Z', 'page_views:2026-12-31'],
    ['2026-12-29T23:59:59.999Z', 'page_views:2026-12-28'],
  ])('a run at %s completes %s', (now, scope) => {
    expect(pageViewsScope(new Date(now))).toBe(scope);
  });
});
