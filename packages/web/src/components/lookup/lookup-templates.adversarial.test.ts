/**
 * Template-level checks written from the acceptance criteria: the legislator-link shim in both link
 * states reaches the rendered anchors, the ZIP-corrected notice appears only when the matched ZIP
 * differs, and the no-match guidance is the geo guidance word for word for both address-list tuples.
 */
import { describeNoMatchGuidance } from '@just-us/geo';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toLookupPageView } from '@/server/lookup/lookup-view-model';
import { resolvedOutcome } from '@/testing/lookup-test-data';
import { renderAstroComponent } from '@/testing/render-astro';
import LookupMiss from './lookup-miss.astro';
import LookupResolved from './lookup-resolved.astro';

const links = vi.hoisted(() => ({ built: false }));

vi.mock('../../server/lookup/legislator-links.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../server/lookup/legislator-links.js')>();
  return { ...original, isPageTypeBuilt: () => links.built };
});

const AS_OF = { now: Date.parse('2026-12-19T15:00:00.000Z') };
const ZIP_NOTICE_START = 'The ZIP code in this match is different';

async function renderResolved(
  zipCheck: Parameters<typeof resolvedOutcome>[0] extends infer O
    ? O extends { zipCheck?: infer Z }
      ? Z
      : never
    : never,
): Promise<Document> {
  const view = toLookupPageView(resolvedOutcome({ zipCheck }), AS_OF);
  if (view.kind !== 'resolved') {
    throw new Error('expected resolved');
  }
  const html = await renderAstroComponent(LookupResolved, { view: view.resolved });
  return new JSDOM(`<!DOCTYPE html><html lang="en"><body>${html}</body></html>`).window.document;
}

afterEach(() => {
  links.built = false;
});

describe('legislator links in the rendered result (the M2-05 shim, both states)', () => {
  it('renders plain names and no legislator anchor while the page type is not built', async () => {
    links.built = false;
    const document = await renderResolved('zip-unchanged');
    expect(document.querySelectorAll('a[href^="/legislators/"]')).toHaveLength(0);
    expect(document.body.textContent).toContain('Todd Young');
  });

  it('renders one /legislators/<slug> anchor per holder, with the name as its text, once built', async () => {
    links.built = true;
    const document = await renderResolved('zip-unchanged');
    const anchors = [...document.querySelectorAll('a[href^="/legislators/"]')];
    expect(anchors).toHaveLength(5);
    for (const anchor of anchors) {
      expect(anchor.getAttribute('href')).toMatch(/^\/legislators\/[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect((anchor.textContent ?? '').trim().length).toBeGreaterThan(0);
    }
    // Distinct link texts: no two anchors say the same thing for different people.
    expect(new Set(anchors.map((anchor) => anchor.textContent?.trim())).size).toBe(5);
  });
});

describe('the ZIP-corrected notice', () => {
  it.each([
    ['zip-changed', true],
    ['zip-unchanged', false],
    ['no-zip-entered', false],
    ['no-zip-in-match', false],
  ] as const)('%s -> notice shown: %s', async (zipCheck, shown) => {
    const document = await renderResolved(zipCheck);
    expect((document.body.textContent ?? '').includes(ZIP_NOTICE_START)).toBe(shown);
  });
});

describe('the no-match guidance is the geo guidance', () => {
  const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

  it.each([[['current', 'census2020'] as const], [['current'] as const]])(
    'benchmarks tried %j: every sentence appears in order, once, unaltered',
    async (tried) => {
      const view = toLookupPageView(
        { kind: 'miss', miss: { kind: 'no-match', benchmarksTried: [...tried] } },
        AS_OF,
      );
      if (view.kind !== 'miss') {
        throw new Error('expected a miss view');
      }
      const html = await renderAstroComponent(LookupMiss, { view: view.miss });
      const document = new JSDOM(`<!DOCTYPE html><html lang="en"><body>${html}</body></html>`)
        .window.document;
      const guidance = describeNoMatchGuidance([...tried]);
      const text = collapse(document.body.textContent ?? '');
      const sentences = [guidance.searched, guidance.steps[0], guidance.steps[1], guidance.closing];
      let from = 0;
      for (const sentence of sentences) {
        const at = text.indexOf(collapse(sentence), from);
        expect(at, sentence).toBeGreaterThanOrEqual(from);
        from = at + sentence.length;
        expect(text.split(collapse(sentence)).length - 1, sentence).toBe(1);
      }
      expect(
        [...document.querySelectorAll('ol > li')].map((item) => collapse(item.textContent ?? '')),
      ).toEqual(guidance.steps.map(collapse));
    },
  );
});
