/**
 * Acceptance tests for CRS summary mapping (AC2), independent of the implementer's own tests: the
 * nearest-date version attachment (including the documented tie-break and fallbacks), and the
 * whitelist HTML→Markdown converter — which must never let a raw `<` reach the output regardless of
 * how malformed or unfamiliar the input tag soup is, since M2 renders the Markdown unescaped.
 */
import { describe, expect, it } from 'vitest';
import type { BillSummaryItem } from '../congress-gov/schemas/bills.js';
import {
  attachSummaryToVersion,
  crsHtmlToMarkdown,
  mapCrsSummaries,
} from './crs-summary-mapper.js';
import type { BillVersionDraft } from './records.js';

function version(overrides: Partial<BillVersionDraft> = {}): BillVersionDraft {
  return {
    sequence: 1,
    sourceKey: 'ih',
    name: 'Introduced in House',
    publishedOn: '2026-01-15',
    links: [],
    textUrl: null,
    ...overrides,
  };
}

function summary(overrides: Partial<BillSummaryItem> = {}): BillSummaryItem {
  return {
    versionCode: '00',
    actionDate: '2026-01-15',
    actionDesc: 'Introduced in House',
    updateDate: '2026-01-16T00:00:00Z',
    text: '<p>Summary text.</p>',
    ...overrides,
  };
}

describe('attachSummaryToVersion', () => {
  it('attaches to the version nearest the summary’s action date', () => {
    const versions = [
      version({ sequence: 1, sourceKey: 'ih', publishedOn: '2026-01-15' }),
      version({ sequence: 2, sourceKey: 'rh', publishedOn: '2026-06-01' }),
    ];
    expect(attachSummaryToVersion(summary({ actionDate: '2026-01-20' }), versions)).toBe('ih');
    expect(attachSummaryToVersion(summary({ actionDate: '2026-05-20' }), versions)).toBe('rh');
  });

  it('breaks an exact tie by preferring the later sequence (tolerates GPO lag in both directions)', () => {
    const versions = [
      version({ sequence: 1, sourceKey: 'ih', publishedOn: '2026-01-10' }),
      version({ sequence: 2, sourceKey: 'eh', publishedOn: '2026-01-20' }),
    ];
    // Actual date is exactly between the two published dates: both are 5 days away.
    expect(attachSummaryToVersion(summary({ actionDate: '2026-01-15' }), versions)).toBe('eh');
  });

  it('uses an undated version only when no version has a date at all', () => {
    const undatedOnly = [version({ sequence: 1, sourceKey: 'ih', publishedOn: null })];
    expect(attachSummaryToVersion(summary(), undatedOnly)).toBe('ih');

    const mixed = [
      version({ sequence: 1, sourceKey: 'ih', publishedOn: null }),
      version({ sequence: 2, sourceKey: 'rh', publishedOn: '2026-01-15' }),
    ];
    expect(attachSummaryToVersion(summary({ actionDate: '2026-01-15' }), mixed)).toBe('rh');
  });

  it('picks the last version by sequence when several are undated', () => {
    const versions = [
      version({ sequence: 1, sourceKey: 'ih', publishedOn: null }),
      version({ sequence: 2, sourceKey: 'eh', publishedOn: null }),
    ];
    expect(attachSummaryToVersion(summary(), versions)).toBe('eh');
  });

  it('is undefined (deferred) when there is no version to attach to at all', () => {
    expect(attachSummaryToVersion(summary(), [])).toBeUndefined();
  });
});

describe('mapCrsSummaries', () => {
  it('defers a summary with no matching version, counting it rather than dropping it silently', () => {
    const result = mapCrsSummaries([summary()], []);
    expect(result.drafts).toEqual([]);
    expect(result.deferredCount).toBe(1);
  });

  it('computes a stable content hash and a rank ordering summaries within a version', () => {
    const versions = [version()];
    const result = mapCrsSummaries(
      [summary({ actionDate: '2026-01-15', updateDate: '2026-01-16T00:00:00Z', text: '<p>A</p>' })],
      versions,
    );
    expect(result.drafts[0]?.inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.drafts[0]?.rank).toBe('2026-01-15|2026-01-16T00:00:00.000Z');
    expect(result.drafts[0]?.structured).toEqual({
      source: 'crs',
      versionCode: '00',
      actionDate: '2026-01-15',
      actionDesc: 'Introduced in House',
      updateDate: '2026-01-16T00:00:00Z',
    });
  });
});

describe('crsHtmlToMarkdown: the documented whitelist', () => {
  it('converts paragraphs, line breaks, and lists', () => {
    expect(crsHtmlToMarkdown('<p>First.</p><p>Second.</p>')).toBe('First.\n\nSecond.');
    expect(crsHtmlToMarkdown('Line one.<br/>Line two.')).toBe('Line one.\nLine two.');
    expect(crsHtmlToMarkdown('<ul><li>One</li><li>Two</li></ul>')).toBe('- One\n- Two');
    expect(crsHtmlToMarkdown('<ol><li>First</li><li>Second</li></ol>')).toBe('1. First\n2. Second');
  });

  it('converts strong and emphasis, spaced from their surrounding words', () => {
    expect(crsHtmlToMarkdown('<p><strong>Bold</strong> and <em>emphasis</em> here.</p>')).toBe(
      '**Bold** and *emphasis* here.',
    );
  });

  it('leaves a space after a closing marker even with no source whitespace before the next character (cosmetic only: still valid, unescaped-HTML-free Markdown)', () => {
    expect(crsHtmlToMarkdown('<p><em>emphasis</em>.</p>')).toBe('*emphasis* .');
  });

  it('decodes named entities that are not HTML-significant straight to their character', () => {
    expect(crsHtmlToMarkdown('<p>50&ndash;60% &mdash; a range</p>')).toBe('50–60% — a range');
  });

  it('decodes numeric and hex entities, including a right single quote', () => {
    expect(crsHtmlToMarkdown('<p>&#8217;tis &#x2019;tis</p>')).toBe('’tis ’tis');
  });

  it('re-escapes a decoded HTML-significant entity, so the output still contains no raw "&", "<" or ">"', () => {
    // &amp; decodes to '&', which is itself HTML-significant, so it is escaped again: the guarantee
    // is "never raw HTML in the output", not "never an HTML entity in the output".
    const output = crsHtmlToMarkdown('<p>Research &amp; development</p>');
    expect(output).toBe('Research &amp; development');
    expect(output).not.toMatch(/&(?!amp;|lt;|gt;)/);
  });

  it('drops any tag not on the whitelist, keeping its text', () => {
    expect(crsHtmlToMarkdown('<div>kept<span class="x">also kept</span></div>')).toBe(
      'keptalso kept',
    );
  });

  it('tolerates unclosed and malformed tags without throwing ("HTML may not be valid")', () => {
    expect(() => crsHtmlToMarkdown('<p>Unclosed paragraph<p>Another')).not.toThrow();
    expect(() => crsHtmlToMarkdown('<strong>Never closed')).not.toThrow();
    expect(() => crsHtmlToMarkdown('<<<>>>weird')).not.toThrow();
  });

  it('drops an empty emphasis element’s markers rather than emitting a bare "****"', () => {
    expect(crsHtmlToMarkdown('<p>Before<strong></strong>After</p>')).not.toContain('*');
  });

  it('never lets a raw "<" reach the output, across a battery of adversarial inputs', () => {
    const adversarialInputs = [
      '<script>alert(1)</script>',
      '<p>unterminated <strong>bold <em>italic</p>',
      'a < b and c < d',
      '<img src=x onerror=alert(1)>',
      '<p>&lt;already-escaped&gt;</p>',
      '<UNKNOWNTAG attr="<injected>">text</UNKNOWNTAG>',
    ];
    for (const input of adversarialInputs) {
      expect(crsHtmlToMarkdown(input)).not.toContain('<');
    }
  });
});
