/**
 * The lookup templates inside the layout, in every view state (design §8.1 AC 4): axe in jsdom, plus
 * the structure the design fixes — one h1, an h2 and a list per level, the error summary wired to the
 * field, the no-match steps as an ordered list, the matched address shown exactly once.
 */
import { describeNoMatchGuidance } from '@just-us/geo';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import BaseLayout from '@/layouts/base-layout.astro';
import type { LookupPageOutcome } from '@/server/lookup/lookup-outcome';
import {
  headingOf,
  type LookupPageView,
  toLookupPageView,
} from '@/server/lookup/lookup-view-model';
import { describeAxeFindings, runAxeOnHtml } from '@/testing/axe-in-jsdom';
import {
  EVERY_PAGE_OUTCOME,
  resolvedOutcome,
  STATEHOUSE_MATCHED_ADDRESS_TEXT,
} from '@/testing/lookup-test-data';
import { renderAstroComponent } from '@/testing/render-astro';
import LookupForm from './lookup-form.vue';
import LookupMiss from './lookup-miss.astro';
import LookupProblem from './lookup-problem.astro';
import LookupResolved from './lookup-resolved.astro';

const AS_OF = { now: Date.parse('2026-12-19T15:00:00.000Z') };

async function renderView(view: LookupPageView): Promise<string> {
  const body =
    view.kind === 'resolved'
      ? await renderAstroComponent(LookupResolved, { view: view.resolved })
      : view.kind === 'miss'
        ? await renderAstroComponent(LookupMiss, { view: view.miss })
        : await renderAstroComponent(LookupProblem, { view: view.problem });
  return renderAstroComponent(
    BaseLayout,
    {
      pageTitle: view.title,
      heading: headingOf(view),
      description: 'Lookup result under test.',
      freshness: view.kind === 'resolved' ? view.resolved.freshness : undefined,
      share: null,
      robots: 'noindex',
    },
    body,
  );
}

const PAGE_VIEWS = EVERY_PAGE_OUTCOME.filter(
  (entry): entry is readonly [string, LookupPageOutcome] =>
    entry[1].kind !== 'method-redirect' && entry[1].kind !== 'query-rejected',
).map(([label, outcome]) => [label, toLookupPageView(outcome, AS_OF)] as const);

function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

describe.each(PAGE_VIEWS)('%s', (_label, view) => {
  it('has no axe findings and exactly one h1', async () => {
    const html = await renderView(view);
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<meta name="robots" content="noindex">');
  });
});

describe('the resolved page', () => {
  const resolved = PAGE_VIEWS.find(([label]) => label === 'resolved current')?.[1];
  const withNotice = PAGE_VIEWS.find(
    ([label]) => label === 'resolved 2020 with the ZIP notice',
  )?.[1];
  const withVacancy = PAGE_VIEWS.find(([label]) => label === 'resolved with a vacancy')?.[1];

  it('shows the matched address exactly once, then an h2 and a list per level, and no script', async () => {
    if (resolved === undefined) {
      throw new Error('missing view');
    }
    const html = await renderView(resolved);
    expect(html.split(STATEHOUSE_MATCHED_ADDRESS_TEXT)).toHaveLength(2);
    expect(
      [...html.matchAll(/<h2\b[^>]*>([^<]*)<\/h2>/g)].map((match) => match[1]?.trim()),
    ).toEqual(['In Congress', 'In the Indiana General Assembly']);
    expect(html.match(/<ul class="flex flex-col gap-4">/g)).toHaveLength(2);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<astro-island');
    expect(html).not.toContain('<table');
    expect(html).toContain('Look up another address');
  });

  it('with mail on, asks for an email address after the list, and still has no script', async () => {
    const html = await renderView(
      toLookupPageView(
        resolvedOutcome({ subscriptionOffer: { selectionValue: 'v1.signed' } }),
        AS_OF,
      ),
    );
    const findings = await runAxeOnHtml(html);
    expect(findings, describeAxeFindings(findings)).toEqual([]);
    const document = parse(html);
    expect(
      [...document.querySelectorAll('h2')].map((heading) => heading.textContent?.trim()),
    ).toEqual(['In Congress', 'In the Indiana General Assembly', 'Get an email digest']);
    const form = document.querySelector('form');
    expect([...(form?.elements ?? [])].map((control) => control.getAttribute('name'))).toEqual([
      'districts',
      'email',
      null,
    ]);
    expect(form?.outerHTML).not.toContain('WASHINGTON');
    // The address stays where it was: shown once, above the list.
    expect(html.split(STATEHOUSE_MATCHED_ADDRESS_TEXT)).toHaveLength(2);
    expect(html).not.toMatch(/<script|<astro-island/);
  });

  it('shows the 2020 fallback note and the ZIP notice when they apply', async () => {
    if (withNotice === undefined) {
      throw new Error('missing view');
    }
    const html = await renderView(withNotice);
    expect(html).toContain('The ZIP code in this match is different from the one you entered.');
    expect(html).toContain('2020 Census address list');
  });

  it('keeps a vacancy visible', async () => {
    if (withVacancy === undefined) {
      throw new Error('missing view');
    }
    expect(await renderView(withVacancy)).toContain(
      'We have no one on record for this seat today.',
    );
  });
});

describe('the no-match page', () => {
  it('carries each approved sentence verbatim and the two steps as an ordered list, then the form', async () => {
    const view = PAGE_VIEWS.find(([label]) => label === 'no-match')?.[1];
    if (view === undefined) {
      throw new Error('missing view');
    }
    const html = await renderView(view);
    const document = parse(html);
    const text = document.body.textContent?.replace(/\s+/g, ' ') ?? '';
    const guidance = describeNoMatchGuidance(['current', 'census2020']);
    for (const sentence of [
      guidance.searched,
      guidance.lead,
      ...guidance.steps,
      guidance.closing,
    ]) {
      expect(text).toContain(sentence);
    }
    expect(
      [...document.querySelectorAll('ol > li')].map((item) => item.textContent?.trim()),
    ).toEqual([...guidance.steps]);
    expect(document.querySelector('form[method="post"][action="/lookup/results"]')).not.toBeNull();
  });
});

describe('the invalid-input page', () => {
  it.each(['invalid empty', 'invalid too-long'])(
    '%s: error summary, field error and Error: title',
    async (label) => {
      const view = PAGE_VIEWS.find(([candidate]) => candidate === label)?.[1];
      if (view === undefined) {
        throw new Error('missing view');
      }
      const html = await renderView(view);
      const document = parse(html);
      expect(document.title).toMatch(/^Error: /);
      const summary = document.getElementById('address-error-summary');
      expect(summary?.getAttribute('tabindex')).toBe('-1');
      expect(summary?.hasAttribute('autofocus')).toBe(true);
      expect(summary?.querySelector('a')?.getAttribute('href')).toBe('#address');
      const input = document.getElementById('address');
      expect(input?.getAttribute('aria-invalid')).toBe('true');
      expect(input?.getAttribute('aria-describedby')).toBe('address-hint address-error');
      expect(document.getElementById('address-error')?.textContent).toContain('Error:');
    },
  );
});

describe('the lookup form as plain HTML', () => {
  async function renderForm(initialProblem: 'empty' | 'too-long' | null): Promise<Document> {
    return parse(
      await renderToString(createSSRApp({ render: () => h(LookupForm, { initialProblem }) })),
    );
  }

  it('is a POST to /lookup/results with a labelled field, a hint and a submit button', async () => {
    const document = await renderForm(null);
    const form = document.querySelector('form');
    expect(form?.getAttribute('method')).toBe('post');
    expect(form?.getAttribute('action')).toBe('/lookup/results');
    expect(document.querySelector('label[for="address"]')?.textContent?.trim()).toBe(
      'Your street address, city, and ZIP code',
    );
    const input = document.querySelector('input#address');
    expect(input?.getAttribute('name')).toBe('address');
    expect(input?.getAttribute('type')).toBe('text');
    expect(input?.getAttribute('autocomplete')).toBe('street-address');
    expect(input?.hasAttribute('required')).toBe(true);
    expect(input?.getAttribute('aria-describedby')).toBe('address-hint');
    expect(input?.hasAttribute('aria-invalid')).toBe(false);
    expect(document.getElementById('address-hint')?.textContent).toBe(
      'For example: 200 W Washington St, Indianapolis, IN 46204',
    );
    expect(document.querySelector('button[type="submit"]')?.textContent?.trim()).toBe(
      'Find my legislators',
    );
    expect(document.querySelector('button')?.className).toContain('min-h-11');
    expect(document.querySelector('[role="status"][aria-live="polite"]')?.textContent?.trim()).toBe(
      '',
    );
    expect(document.getElementById('address-error-summary')).toBeNull();
  });

  it('has no axe findings inside the layout, with and without a problem', async () => {
    for (const problem of [null, 'empty', 'too-long'] as const) {
      const form = await renderToString(
        createSSRApp({ render: () => h(LookupForm, { initialProblem: problem }) }),
      );
      const page = await renderAstroComponent(
        BaseLayout,
        { pageTitle: 'Form', description: 'Form under test.', share: null },
        form,
      );
      const findings = await runAxeOnHtml(page);
      expect(findings, describeAxeFindings(findings)).toEqual([]);
    }
  });
});
