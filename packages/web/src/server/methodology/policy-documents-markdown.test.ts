/**
 * The canonical Markdown of each policy document (repository root) and the page data the site
 * renders carry the same paragraphs, headings, list items and link targets (M2-03 fill), so the
 * two cannot drift. Reads two files from the repository; no other I/O.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  policyDocumentAsMarkdownReads,
  readMarkdownPlainText,
} from '../../testing/markdown-plain-text.js';
import {
  code,
  linksOf,
  listBlockInlineParts,
  listInlineParts,
  paragraph,
} from './methodology-content.js';
import type { PolicyDocument } from './policy-document.js';
import { POLICY_DOCUMENTS } from './policy-documents.js';

const REPOSITORY_ROOT = new URL('../../../../../', import.meta.url);

/** The canonical file of each document, at the repository root. */
const MARKDOWN_FILE_OF_SLUG: Readonly<Record<string, string>> = {
  'contributor-license-agreement': 'CLA.md',
  'trademark-policy': 'TRADEMARK-POLICY.md',
};

function readCanonicalMarkdown(document: PolicyDocument): string {
  const fileName = MARKDOWN_FILE_OF_SLUG[document.slug];
  if (fileName === undefined) {
    throw new Error(`add the canonical Markdown file of ${document.slug} to this test`);
  }
  return readFileSync(fileURLToPath(new URL(fileName, REPOSITORY_ROOT)), 'utf8');
}

describe.each(POLICY_DOCUMENTS.map((document) => [document.slug, document] as const))(
  '%s Markdown and page data',
  (_slug, document) => {
    const markdown = readMarkdownPlainText(readCanonicalMarkdown(document));

    it('carry the same lines in the same order, code spans and code parts alike', () => {
      expect(markdown.lines).toEqual(policyDocumentAsMarkdownReads(document));
    });

    it('link the same targets in the same order', () => {
      expect(markdown.hrefs).toEqual(
        linksOf([
          ...listBlockInlineParts(document.intro),
          ...listInlineParts(document.sections),
        ]).map(({ href }) => href),
      );
    });
  },
);

describe('readMarkdownPlainText', () => {
  it('reads headings, paragraphs, list items, links and code spans, and drops comments', () => {
    expect(
      readMarkdownPlainText(
        [
          '<!-- a note -->',
          '# Title',
          '',
          'One line',
          'and the next, with [a link](https://example.org/).',
          '',
          '## Section',
          '',
          '- first `git commit -s`',
          '- second `Signed-off-by: A <a@example.org>`',
          '',
        ].join('\n'),
      ),
    ).toEqual({
      lines: [
        'Title',
        'One line and the next, with a link.',
        'Section',
        'first `git commit -s`',
        'second `Signed-off-by: A <a@example.org>`',
      ],
      hrefs: ['https://example.org/'],
    });
  });

  it.each([
    ['a deeper heading', '### Deep'],
    ['a numbered list', '1. one'],
    ['a block quote', '> quoted'],
    ['strong emphasis', 'Some **bold** text.'],
    ['single star emphasis', 'Some *slanted* text.'],
    ['single underscore emphasis', 'Some _slanted_ text.'],
    ['raw HTML', 'A <b>tag</b>.'],
    ['a mixed list block', '- item\nnot an item'],
  ])('throws on %s', (_label, markdown) => {
    expect(() => readMarkdownPlainText(markdown)).toThrow();
  });

  it('allows an intra-word underscore and keeps the name just_us as written', () => {
    expect(readMarkdownPlainText('The names "just_us" and just_us.').lines).toEqual([
      'The names "just_us" and just_us.',
    ]);
  });
});

describe('policyDocumentAsMarkdownReads', () => {
  it('keeps a code part distinct from the same plain text', () => {
    const asCode = policyDocumentAsMarkdownReads({
      slug: 's',
      path: '/methodology/trademark-policy',
      title: 'T',
      description: 'D',
      intro: [],
      sections: [
        { id: 'a', heading: 'H', blocks: [paragraph('Run ', code('git commit -s'), '.')] },
      ],
    });
    expect(asCode).toEqual(['T', 'H', 'Run `git commit -s`.']);
    expect(readMarkdownPlainText('# T\n\n## H\n\nRun git commit -s.').lines).not.toEqual(asCode);
  });
});
