import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordedExchangeSchema, sha256Hex } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { billSummariesPageSchema } from '../congress-gov/schemas/bills.js';
import { CONGRESS_GOV_FIXTURES_DIRECTORY } from '../testing/federal-fixtures.js';
import {
  attachSummaryToVersion,
  crsHtmlToMarkdown,
  mapCrsSummaries,
} from './crs-summary-mapper.js';
import type { BillVersionDraft } from './records.js';

async function recordedSummaryTexts(): Promise<readonly string[]> {
  const names = (await readdir(CONGRESS_GOV_FIXTURES_DIRECTORY)).filter((name) =>
    name.includes('-summaries.'),
  );
  const texts = await Promise.all(
    names.map(async (name) => {
      const exchange = recordedExchangeSchema.parse(
        JSON.parse(await readFile(join(CONGRESS_GOV_FIXTURES_DIRECTORY, name), 'utf8')),
      );
      return billSummariesPageSchema
        .parse(JSON.parse(exchange.response.body))
        .summaries.map((summary) => summary.text);
    }),
  );
  return texts.flat();
}

const version = (
  sourceKey: string,
  sequence: number,
  publishedOn: string | null,
): BillVersionDraft => ({
  sequence,
  sourceKey,
  name: sourceKey,
  publishedOn,
  links: [],
  textUrl: null,
});

describe('crsHtmlToMarkdown', () => {
  it('converts the recorded S. 942 summary, dropping the empty <strong>', () => {
    expect(
      crsHtmlToMarkdown(
        '<p><strong>Resident Education Deferred Interest Act or the REDI Act</strong><strong></strong></p> <p>This bill allows borrowers in medical or dental internships or residency programs to defer student loan payments until the completion of their programs. </p>',
      ),
    ).toBe(
      '**Resident Education Deferred Interest Act or the REDI Act**\n\nThis bill allows borrowers in medical or dental internships or residency programs to defer student loan payments until the completion of their programs.',
    );
  });

  it('renders lists, emphasis, line breaks and entities', () => {
    expect(
      crsHtmlToMarkdown(
        '<p>The bill:</p><ul><li>raises <em>limits</em>;</li><li>adds &sect;&nbsp;5 &amp; <b>more</b></li></ul><p>A<br>B &#8212; C &#x2019;</p><ol><li>one</li><li>two</li></ol>',
      ),
    ).toBe(
      'The bill:\n\n- raises *limits* ;\n- adds § 5 &amp; **more**\n\nA\nB — C ’\n\n1. one\n2. two',
    );
  });

  it('drops unknown tags but keeps their text, tolerates unclosed tags, and escapes stray markup', () => {
    expect(
      crsHtmlToMarkdown(
        '<p>See <a href="https://x">the <span>report</span></a>.<p>Second <strong>bold',
      ),
    ).toBe('See the report.\n\nSecond **bold**');
    expect(crsHtmlToMarkdown('<p>Less than 5 &lt; 6, a < b, 2*3_4</p>')).toBe(
      'Less than 5 &lt; 6, a &lt; b, 2\\*3\\_4',
    );
    expect(crsHtmlToMarkdown('<script>alert(1)</script>')).toBe('alert(1)');
  });

  it('never emits a raw "<" for any recorded summary', async () => {
    const texts = await recordedSummaryTexts();
    expect(texts.length).toBeGreaterThan(5);
    for (const text of texts) {
      const markdown = crsHtmlToMarkdown(text);
      expect(markdown).not.toContain('<');
      expect(markdown.length).toBeGreaterThan(0);
    }
  });
});

describe('attachSummaryToVersion', () => {
  const versions = [
    version('ih', 1, '2025-01-10'),
    version('rh', 2, '2025-03-01'),
    version('eh', 3, '2025-03-05'),
  ];

  it('picks the nearest date in either direction', () => {
    expect(attachSummaryToVersion({ actionDate: '2025-01-09' }, versions)).toBe('ih');
    expect(attachSummaryToVersion({ actionDate: '2025-03-02' }, versions)).toBe('rh');
    expect(attachSummaryToVersion({ actionDate: '2025-06-01' }, versions)).toBe('eh');
  });

  it('breaks ties toward the later version', () => {
    expect(attachSummaryToVersion({ actionDate: '2025-03-03' }, versions)).toBe('eh');
  });

  it('uses undated versions only when none has a date, and defers with no versions', () => {
    expect(
      attachSummaryToVersion({ actionDate: '2025-03-03' }, [...versions, version('enr', 4, null)]),
    ).toBe('eh');
    expect(
      attachSummaryToVersion({ actionDate: '2025-03-03' }, [
        version('a', 1, null),
        version('b', 2, null),
      ]),
    ).toBe('b');
    expect(attachSummaryToVersion({ actionDate: '2025-03-03' }, [])).toBeUndefined();
  });
});

describe('mapCrsSummaries', () => {
  it('hashes the CRS HTML, ranks by action and update dates, and counts deferrals', () => {
    const summary = {
      versionCode: '00',
      actionDate: '2025-01-10',
      actionDesc: 'Introduced in House',
      updateDate: '2025-02-01T10:00:00Z',
      text: '<p>Hi</p>',
    };
    const mapped = mapCrsSummaries([summary], [version('ih', 1, '2025-01-10')]);
    expect(mapped.drafts).toEqual([
      {
        versionSourceKey: 'ih',
        headline: 'Introduced in House',
        bodyMarkdown: 'Hi',
        structured: {
          source: 'crs',
          versionCode: '00',
          actionDate: '2025-01-10',
          actionDesc: 'Introduced in House',
          updateDate: '2025-02-01T10:00:00Z',
        },
        inputSha256: sha256Hex(new TextEncoder().encode('<p>Hi</p>')),
        generatedAt: new Date('2025-02-01T10:00:00Z'),
        rank: '2025-01-10|2025-02-01T10:00:00.000Z',
      },
    ]);
    expect(mapCrsSummaries([summary], []).deferredCount).toBe(1);
  });
});
