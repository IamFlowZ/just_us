import { describe, expect, it } from 'vitest';
import {
  link,
  list,
  listLinks,
  listPlaceholders,
  type MethodologySection,
  paragraph,
  placeholder,
  toPlainText,
} from './methodology-content.js';

const SECTIONS: readonly MethodologySection[] = [
  {
    id: 'what-this-site-shows',
    heading: 'First heading',
    blocks: [
      paragraph('Plain text, then ', link('a link', 'https://example.org/'), '.'),
      list(['One item.'], ['Two ', placeholder('repositoryUrl'), ' item.']),
    ],
  },
  {
    id: 'who-runs-this',
    heading: 'Second heading',
    blocks: [
      paragraph(placeholder('operatorIdentity')),
      paragraph('Again ', placeholder('repositoryUrl'), ' and ', link('home', '/'), '.'),
    ],
  },
];

describe('builders', () => {
  it('build the typed parts and blocks', () => {
    expect(link('text', '/lookup')).toEqual({ kind: 'link', text: 'text', href: '/lookup' });
    expect(placeholder('funding')).toEqual({ kind: 'placeholder', id: 'funding' });
    expect(paragraph('a', 'b')).toEqual({ kind: 'paragraph', parts: ['a', 'b'] });
    expect(list(['a'], ['b'])).toEqual({ kind: 'list', items: [['a'], ['b']] });
  });
});

describe('listPlaceholders', () => {
  it('lists every placeholder in reading order, duplicates kept', () => {
    expect(listPlaceholders(SECTIONS)).toEqual([
      'repositoryUrl',
      'operatorIdentity',
      'repositoryUrl',
    ]);
  });

  it('is empty for sections without placeholders', () => {
    expect(listPlaceholders([{ id: 'summaries', heading: 'H', blocks: [paragraph('x')] }])).toEqual(
      [],
    );
  });
});

describe('listLinks', () => {
  it('lists every link in reading order', () => {
    expect(listLinks(SECTIONS).map((part) => part.href)).toEqual(['https://example.org/', '/']);
  });
});

describe('toPlainText', () => {
  it('gives headings and one line per paragraph or list item, links as their text, placeholders left out', () => {
    expect(toPlainText(SECTIONS)).toBe(
      [
        'First heading',
        'Plain text, then a link.',
        'One item.',
        'Two item.',
        'Second heading',
        'Again and home.',
      ].join('\n'),
    );
  });

  it('drops a block that is only a placeholder', () => {
    expect(toPlainText(SECTIONS).split('\n')).not.toContain('');
  });
});
