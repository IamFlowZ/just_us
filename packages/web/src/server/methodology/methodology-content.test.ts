import { describe, expect, it } from 'vitest';
import {
  blocksToPlainLines,
  type ContentSection,
  code,
  link,
  linksOf,
  list,
  listInlineParts,
  listLinks,
  type MethodologySection,
  paragraph,
  toPlainText,
} from './methodology-content.js';

const SECTIONS: readonly MethodologySection[] = [
  {
    id: 'what-this-site-shows',
    heading: 'First heading',
    blocks: [
      paragraph('Plain text, then ', link('a link', 'https://example.org/'), '.'),
      list(['One item.'], ['Two ', code('git commit -s'), ' item.']),
    ],
  },
  {
    id: 'who-runs-this',
    heading: 'Second heading',
    blocks: [
      paragraph('Write to ', link('someone@example.org', 'mailto:someone@example.org'), '.'),
      paragraph('Again and ', link('home', '/'), '.'),
    ],
  },
];

describe('builders', () => {
  it('build the typed parts and blocks', () => {
    expect(link('text', '/lookup')).toEqual({ kind: 'link', text: 'text', href: '/lookup' });
    expect(link('mail', 'mailto:a@example.org')).toEqual({
      kind: 'link',
      text: 'mail',
      href: 'mailto:a@example.org',
    });
    expect(code('git commit -s')).toEqual({ kind: 'code', text: 'git commit -s' });
    expect(paragraph('a', 'b')).toEqual({ kind: 'paragraph', parts: ['a', 'b'] });
    expect(list(['a'], ['b'])).toEqual({ kind: 'list', items: [['a'], ['b']] });
  });
});

describe('listInlineParts, listLinks and linksOf', () => {
  it('lists every part in reading order, list items one after another', () => {
    expect(listInlineParts(SECTIONS)).toHaveLength(13);
  });

  it('lists every link in reading order, mailto included', () => {
    expect(listLinks(SECTIONS).map((part) => part.href)).toEqual([
      'https://example.org/',
      'mailto:someone@example.org',
      '/',
    ]);
    expect(linksOf(['text', code('x')])).toEqual([]);
  });

  it('works on any headed section, not only the methodology ids', () => {
    const generic: readonly ContentSection[] = [
      { id: 'any-id', heading: 'H', blocks: [paragraph(link('x y z', '/x'))] },
    ];
    expect(listLinks(generic).map((part) => part.href)).toEqual(['/x']);
  });
});

describe('toPlainText and blocksToPlainLines', () => {
  it('gives headings and one line per paragraph or list item, links and code as their text', () => {
    expect(toPlainText(SECTIONS)).toBe(
      [
        'First heading',
        'Plain text, then a link.',
        'One item.',
        'Two git commit -s item.',
        'Second heading',
        'Write to someone@example.org.',
        'Again and home.',
      ].join('\n'),
    );
  });

  it('collapses whitespace and drops empty blocks', () => {
    expect(blocksToPlainLines([paragraph('  a \n  b  '), paragraph(''), list([' '])])).toEqual([
      'a b',
    ]);
  });
});
