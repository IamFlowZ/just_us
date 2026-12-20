import { describe, expect, it } from 'vitest';
import { PAGE_TYPES } from '../page-types.js';
import { isPageTypeBuilt, LINKABLE_PAGE_TYPES, legislatorPath } from './legislator-links.js';

describe("the lookup's route helpers (M2-05 site-routes.ts)", () => {
  it('builds /legislators/<slug>', () => {
    expect(legislatorPath('andre-carson')).toBe('/legislators/andre-carson');
  });

  it('reports a linkable page type as built exactly when PAGE_TYPES has its row', () => {
    for (const pageType of Object.values(LINKABLE_PAGE_TYPES)) {
      expect(isPageTypeBuilt(pageType), pageType).toBe(Object.hasOwn(PAGE_TYPES, pageType));
    }
  });
});
