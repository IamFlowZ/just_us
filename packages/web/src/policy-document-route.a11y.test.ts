/**
 * The policy-document route (pages/methodology/[slug].astro) through the Container API, with the
 * props getStaticPaths gives it (M2-03 fill, 2026-12-21): a complete document, h1 then h2s, each
 * section labelled by its heading, no script, no axe findings, and the text of the copy data.
 * This file lives outside src/pages because Astro routes every .ts file there as an endpoint.
 */
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataFreshness } from '@/server/data-freshness';
import { PLACEHOLDER_MARKER } from '@/server/methodology/methodology-placeholders';
import {
  type PolicyDocument,
  policyDocumentPlainLines,
} from '@/server/methodology/policy-document';
import { POLICY_DOCUMENTS } from '@/server/methodology/policy-documents';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import { renderAstroComponent } from '@/testing/render-astro';
import { FRESHNESS_STATES, LOADED } from '@/testing/representative-data';
import PolicyDocumentRoute, { getStaticPaths } from './pages/methodology/[slug].astro';

const freshnessUnderTest = vi.hoisted(() => ({ current: undefined as DataFreshness | undefined }));

vi.mock('@/server/build-database', () => ({
  getBuildDatabase: async () => ({ placeholder: 'no database in template tests' }),
}));

vi.mock('@/server/data-freshness', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/data-freshness')>();
  return {
    ...original,
    readDataFreshness: async (): Promise<DataFreshness> => {
      if (freshnessUnderTest.current === undefined) {
        throw new Error('set freshnessUnderTest.current before rendering a page');
      }
      return freshnessUnderTest.current;
    },
  };
});

function renderRoute(policyDocument: PolicyDocument): Promise<string> {
  return renderAstroComponent(PolicyDocumentRoute, { policyDocument });
}

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

const CASES = POLICY_DOCUMENTS.map(
  (policyDocument) => [policyDocument.slug, policyDocument] as const,
);

describe('pages/methodology/[slug].astro', () => {
  beforeEach(() => {
    freshnessUnderTest.current = LOADED;
  });

  it('builds one page per policy document, at its slug', () => {
    const paths = getStaticPaths();
    expect(paths.map(({ params }) => params.slug)).toEqual(
      POLICY_DOCUMENTS.map(({ slug }) => slug),
    );
    expect(paths.map(({ props }) => props.policyDocument)).toEqual([...POLICY_DOCUMENTS]);
  });

  it.each(CASES)(
    '%s is a complete document with one h1, its title, no script and no inline handlers',
    async (_slug, policyDocument) => {
      const html = await renderRoute(policyDocument);
      expect(html).toMatch(/^<html lang="en">/);
      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toContain(`<title>${policyDocument.title} | just us</title>`);
      expect(html).not.toContain('<script');
      expect(html).not.toMatch(/\son[a-z]+=/i);
      expect(html).not.toContain(PLACEHOLDER_MARKER);
      expect(html).toContain('<a href="/methodology">Read how this site works</a>');
    },
  );

  it.each(CASES)(
    '%s has h2s in section order, each labelling its section, and no deeper headings',
    async (_slug, policyDocument) => {
      const document = parse(await renderRoute(policyDocument));
      const main = document.querySelector('main');
      const headings = [...(main?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])];
      expect(headings.map((heading) => heading.tagName)).toEqual([
        'H1',
        ...policyDocument.sections.map(() => 'H2'),
      ]);
      const sections = [...(main?.querySelectorAll('section') ?? [])];
      expect(sections.map((section) => section.getAttribute('aria-labelledby'))).toEqual(
        policyDocument.sections.map(({ id }) => id),
      );
      for (const { id } of policyDocument.sections) {
        expect(document.querySelectorAll(`[id="${id}"]`), id).toHaveLength(1);
      }
    },
  );

  it.each(CASES)('%s shows every line of its copy data', async (_slug, policyDocument) => {
    const text = parse(await renderRoute(policyDocument))
      .querySelector('main')
      ?.textContent?.replace(/\s+/g, ' ');
    for (const line of policyDocumentPlainLines(policyDocument)) {
      expect(text, line).toContain(line);
    }
  });

  it.each(
    CASES.flatMap(([slug, policyDocument]) =>
      FRESHNESS_STATES.map(
        ([state, freshness]) => [slug, state, policyDocument, freshness] as const,
      ),
    ),
  )('%s has no axe findings, data %s', async (_slug, _state, policyDocument, freshness) => {
    freshnessUnderTest.current = freshness;
    const findings = await runAxeOnHtml(await renderRoute(policyDocument));
    expect(findings, describeAxeFindings(findings)).toEqual([]);
  });
});
