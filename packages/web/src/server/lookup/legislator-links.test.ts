import { describe, expect, it } from 'vitest';
import { isPageTypeBuilt, LINKABLE_PAGE_TYPES, legislatorPath } from './legislator-links.js';

describe('the M2-05 route helper stand-in', () => {
  it('builds /legislators/<slug>', () => {
    expect(legislatorPath('andre-carson')).toBe('/legislators/andre-carson');
  });

  it('reports no linkable page type built on this branch', () => {
    for (const pageType of Object.values(LINKABLE_PAGE_TYPES)) {
      expect(isPageTypeBuilt(pageType)).toBe(false);
    }
  });
});
