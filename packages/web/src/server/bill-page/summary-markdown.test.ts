import { describe, expect, it } from 'vitest';
import {
  parseSummaryMarkdown,
  type SummaryDocument,
  summaryDocumentText,
} from './summary-markdown.js';

const text = (value: string) => ({ kind: 'text', text: value }) as const;
const lineBreak = { kind: 'lineBreak' } as const;

function paragraphs(document: SummaryDocument): readonly string[] {
  return document.blocks.map((block) => block.kind);
}

describe('parseSummaryMarkdown: blocks', () => {
  it('returns no blocks for an empty or blank body', () => {
    expect(parseSummaryMarkdown('')).toEqual({ blocks: [] });
    expect(parseSummaryMarkdown('  \n\n \t\n')).toEqual({ blocks: [] });
  });

  it('splits paragraphs on runs of blank lines and normalises CRLF', () => {
    const document = parseSummaryMarkdown('First.\r\n\r\n\r\nSecond.\n \nThird.');
    expect(document.blocks).toEqual([
      { kind: 'paragraph', inlines: [text('First.')] },
      { kind: 'paragraph', inlines: [text('Second.')] },
      { kind: 'paragraph', inlines: [text('Third.')] },
    ]);
  });

  it('joins single newlines inside a paragraph with line breaks', () => {
    expect(parseSummaryMarkdown('Line one\nLine two').blocks).toEqual([
      { kind: 'paragraph', inlines: [text('Line one'), lineBreak, text('Line two')] },
    ]);
  });

  it('reads a bullet list that follows a paragraph line with no blank line (CRS)', () => {
    const document = parseSummaryMarkdown(
      'The bill does the following:\n- covers sleep apnea;\n- expands testing.',
    );
    expect(document.blocks).toEqual([
      { kind: 'paragraph', inlines: [text('The bill does the following:')] },
      {
        kind: 'list',
        ordered: false,
        items: [[text('covers sleep apnea;')], [text('expands testing.')]],
        numbers: [null, null],
      },
    ]);
  });

  it('reads an ordered list when the first marker is a number', () => {
    expect(parseSummaryMarkdown('1. one\n2. two').blocks).toEqual([
      { kind: 'list', ordered: true, items: [[text('one')], [text('two')]], numbers: [1, 2] },
    ]);
  });

  it('flattens nested items and keeps their text', () => {
    expect(parseSummaryMarkdown('- outer\n  1. inner\n- next').blocks).toEqual([
      {
        kind: 'list',
        ordered: false,
        items: [[text('outer')], [text('inner')], [text('next')]],
        numbers: [null, 1, null],
      },
    ]);
  });

  it('keeps the source numbers of an ordered list that does not start at 1', () => {
    expect(parseSummaryMarkdown('3. three\n4. four\n1. restarted').blocks).toEqual([
      {
        kind: 'list',
        ordered: true,
        items: [[text('three')], [text('four')], [text('restarted')]],
        numbers: [3, 4, 1],
      },
    ]);
  });

  it('starts a paragraph again after a list', () => {
    expect(paragraphs(parseSummaryMarkdown('- a\n- b\nAfter.'))).toEqual(['list', 'paragraph']);
  });
});

describe('parseSummaryMarkdown: inlines', () => {
  it('reads balanced strong and emphasis', () => {
    expect(parseSummaryMarkdown('**Bold** and *soft* text').blocks).toEqual([
      {
        kind: 'paragraph',
        inlines: [
          { kind: 'strong', children: [text('Bold')] },
          text(' and '),
          { kind: 'emphasis', children: [text('soft')] },
          text(' text'),
        ],
      },
    ]);
  });

  it('reads emphasis inside strong ([ *sic* ] inside a bold title, H.R. 275)', () => {
    expect(parseSummaryMarkdown('**Foreign Act of 2024 \\[ *sic* \\]**').blocks).toEqual([
      {
        kind: 'paragraph',
        inlines: [
          {
            kind: 'strong',
            children: [
              text('Foreign Act of 2024 [ '),
              { kind: 'emphasis', children: [text('sic')] },
              text(' ]'),
            ],
          },
        ],
      },
    ]);
  });

  it('drops an unbalanced marker and keeps every word', () => {
    expect(summaryDocumentText(parseSummaryMarkdown('**Act of 2026 and more'))).toBe(
      'Act of 2026 and more',
    );
    expect(summaryDocumentText(parseSummaryMarkdown('a *b c'))).toBe('a b c');
    expect(summaryDocumentText(parseSummaryMarkdown('\\[ *sic \\]'))).toBe('[ sic ]');
  });

  it('pairs markers across a line break inside one paragraph (a <br> inside <strong>)', () => {
    expect(parseSummaryMarkdown('**Act of 2026\n**').blocks).toEqual([
      {
        kind: 'paragraph',
        inlines: [{ kind: 'strong', children: [text('Act of 2026'), lineBreak] }],
      },
    ]);
  });

  it('decodes every escape the writer emits, and keeps an unknown backslash', () => {
    expect(summaryDocumentText(parseSummaryMarkdown('\\[ \\] \\* \\_ \\\\ \\` \\q'))).toBe(
      '[ ] * _ \\ ` \\q',
    );
  });

  it('decodes the three entities and no other', () => {
    expect(summaryDocumentText(parseSummaryMarkdown('&amp; &lt;b&gt; &quot; &amp;amp;'))).toBe(
      '& <b> &quot; &amp;',
    );
  });

  it('treats underscores as text', () => {
    expect(parseSummaryMarkdown('_not emphasis_').blocks).toEqual([
      { kind: 'paragraph', inlines: [text('_not emphasis_')] },
    ]);
  });

  it('drops an empty pair', () => {
    expect(parseSummaryMarkdown('a **** b').blocks).toEqual([
      { kind: 'paragraph', inlines: [text('a  b')] },
    ]);
  });

  it('keeps script-like text as text', () => {
    expect(summaryDocumentText(parseSummaryMarkdown('&lt;script&gt;alert(1)&lt;/script&gt;'))).toBe(
      '<script>alert(1)</script>',
    );
  });
});

/** Mulberry32: a seeded generator, so the random inputs are the same on every run. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('parseSummaryMarkdown is total', () => {
  it('never throws on 1,000 random strings and never yields an empty node', () => {
    const random = seededRandom(20261219);
    const alphabet = [
      '*',
      '**',
      '\\',
      '\n',
      '\n\n',
      '- ',
      '1. ',
      '&lt;',
      '&',
      '[',
      ' ',
      'a',
      'Z',
      '_',
      '`',
    ];
    for (let run = 0; run < 1000; run += 1) {
      const length = Math.floor(random() * 40);
      const input = Array.from(
        { length },
        () => alphabet[Math.floor(random() * alphabet.length)] ?? '',
      ).join('');
      const document = parseSummaryMarkdown(input);
      for (const block of document.blocks) {
        if (block.kind === 'paragraph') {
          expect(block.inlines.length).toBeGreaterThan(0);
        } else {
          expect(block.items.length).toBeGreaterThan(0);
        }
      }
      // Every letter of the input survives, in order.
      expect(summaryDocumentText(document).replace(/[^aZ]/g, '')).toBe(input.replace(/[^aZ]/g, ''));
    }
  });
});
