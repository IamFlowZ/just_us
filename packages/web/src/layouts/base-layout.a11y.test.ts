import { describe, expect, it } from 'vitest';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES } from '@/testing/representative-data';
import BaseLayout from './base-layout.astro';

const HEADINGS = [
  ['without a separate heading', {}],
  ['with a separate heading', { heading: 'A heading that differs from the title' }],
] as const;

describe('base-layout.astro', () => {
  describe.each(FRESHNESS_STATES)('data %s', (_state, freshness) => {
    it.each(HEADINGS)('has no axe findings %s', async (_case, headingProps) => {
      const html = await renderAstroComponent(
        BaseLayout,
        { pageTitle: 'Test page', description: 'A test page.', freshness, ...headingProps },
        '<p>Body text.</p>',
      );
      const findings = await runAxeOnHtml(html);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    });
  });

  it('puts the skip link first, targeting main, with one h1 and the site title', async () => {
    const html = await renderAstroComponent(BaseLayout, {
      pageTitle: 'Test page',
      description: 'A test page.',
      freshness: FRESHNESS_STATES[0][1],
      heading: 'Visible heading',
    });
    expect(html).toMatch(/<body[^>]*>\s*<a[^>]*class="skip-link[^"]*"[^>]*href="#main-content"/);
    expect(html).toContain('<main id="main-content"');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('>Visible heading</h1>');
    expect(html).toContain('<title>Test page | just us</title>');
    expect(html).toContain('<html lang="en"');
  });
});
