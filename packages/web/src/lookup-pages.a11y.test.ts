/**
 * The two lookup pages through the Container API. /lookup reads freshness at build time, so the
 * database edge is replaced as in pages.a11y.test.ts. /lookup/results is wiring only, so the handler
 * is replaced by one that returns the plan for each outcome; the real handler runs in its own tests
 * and in the built-server integration test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LookupOutcome } from '@/server/lookup/lookup-outcome';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { EVERY_PAGE_OUTCOME } from '@/testing/lookup-test-data';
import { renderAstroComponent } from '@/testing/render-astro';
import { LOADED } from '@/testing/representative-data';
import ResultsPage from './pages/lookup/results.astro';
import LookupPage from './pages/lookup.astro';

const outcomeUnderTest = vi.hoisted(() => ({ current: undefined as LookupOutcome | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  const { LOADED: loaded } = await import('@/testing/representative-data');
  return { ...original, readDataFreshness: async () => loaded };
});

vi.mock('@/server/lookup/lookup-services', () => ({
  getLookupServices: () => ({ placeholder: 'no services in template tests' }),
}));

vi.mock('@/server/lookup/handle-lookup-request', async () => {
  const { planLookupResponse } = await import('@/server/lookup/lookup-response');
  return {
    handleLookupRequest: async () => {
      if (outcomeUnderTest.current === undefined) {
        throw new Error('set outcomeUnderTest.current before rendering');
      }
      return planLookupResponse(outcomeUnderTest.current, {
        now: Date.parse('2026-12-19T15:00:00.000Z'),
      });
    },
  };
});

describe('/lookup (static form page)', () => {
  it('has no axe findings, one h1, the intro sentence and the island-enhanced form', async () => {
    const html = await renderAstroComponent(LookupPage, {});
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
    expect(html).toMatch(/^<html lang="en">/);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(
      'We send your address to the U.S. Census Bureau to find your districts. We do not save it.',
    );
    expect(html).toMatch(/<astro-island[^>]*client="idle"/);
    expect(html).toMatch(/<form method="post" action="\/lookup\/results"/);
    expect(html).toContain('Data last updated');
    expect(LOADED.kind).toBe('loaded');
  });
});

describe('/lookup/results', () => {
  beforeEach(() => {
    outcomeUnderTest.current = undefined;
  });

  it.each(EVERY_PAGE_OUTCOME)(
    '%s: a complete page with no axe findings, noindex, one h1',
    async (_label, outcome) => {
      outcomeUnderTest.current = outcome;
      const html = await renderAstroComponent(ResultsPage, {});
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
      expect(html).toMatch(/^<html lang="en">/);
      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toContain('<meta name="robots" content="noindex">');
      // The page answers a POST and shows an address: icons, but nothing that invites sharing (M2-29).
      expect(html).not.toMatch(/og:|twitter:|rel="canonical"/);
      expect(html).toContain('<link rel="icon" href="/icon.svg"');
      // Only the resolved page reads freshness; the others leave the footer line out.
      expect(html.includes('Data last updated')).toBe(outcome.kind === 'resolved');
    },
  );
});
