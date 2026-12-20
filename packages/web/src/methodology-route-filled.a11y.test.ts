/**
 * The methodology route with every placeholder filled by stand-in text (M2-03 T8): the page as it
 * will read once Dakota's facts land, with no marks. The copy module is replaced in this file only;
 * methodology-route.a11y.test.ts covers the page as it is today.
 */
import { describe, expect, it, vi } from 'vitest';
import { PLACEHOLDER_MARKER } from '@/server/methodology/methodology-placeholders';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES } from '@/testing/representative-data';
import MethodologyRoute from './pages/methodology.astro';

const freshnessUnderTest = vi.hoisted(() => ({
  current: undefined as import('@/server/data-freshness').DataFreshness | undefined,
}));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return {
    ...original,
    readDataFreshness: async () => {
      if (freshnessUnderTest.current === undefined) {
        throw new Error('set freshnessUnderTest.current before rendering a page');
      }
      return freshnessUnderTest.current;
    },
  };
});

vi.mock('@/server/methodology/methodology-copy', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/methodology/methodology-copy')>();
  const { fillMethodologyPlaceholders } = await import('@/testing/methodology-filled-copy');
  return {
    ...original,
    METHODOLOGY_SECTIONS: fillMethodologyPlaceholders(original.METHODOLOGY_SECTIONS),
  };
});

describe('pages/methodology.astro with the placeholders filled', () => {
  it.each(FRESHNESS_STATES)(
    'has no marks and no axe findings, data %s',
    async (_state, freshness) => {
      freshnessUnderTest.current = freshness;
      const html = await renderAstroComponent(MethodologyRoute, {});
      expect(html).not.toContain(PLACEHOLDER_MARKER);
      expect(html).not.toContain('<mark');
      expect(html).toContain('Stand-in for operatorIdentity');
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    },
  );
});
