import { describe, expect, it } from 'vitest';
import { MarketingKitInvalidError } from '../../src/server/errors.js';
import { toCheckableText } from './checkable-text.js';

describe('toCheckableText', () => {
  it('splits sentences whose marks follow the punctuation, stacked marks included', () => {
    expect(toCheckableText('It is done.[^a][^b-2] Next one.[^c] No mark.').sentences).toEqual([
      { text: 'It is done.', sourceIds: ['a', 'b-2'] },
      { text: 'Next one.', sourceIds: ['c'] },
      { text: 'No mark.', sourceIds: [] },
    ]);
  });

  it('reads a mark at the end of a line that has no punctuation', () => {
    expect(toCheckableText('Go there.[^a] https://just-us.fyi[^domain]').sentences).toEqual([
      { text: 'Go there.', sourceIds: ['a'] },
      { text: 'https://just-us.fyi', sourceIds: ['domain'] },
    ]);
  });

  it('does not split at U.S.', () => {
    const { sentences, allLines } = toCheckableText('The U.S. Senate voted.[^a]');
    expect(sentences).toHaveLength(1);
    expect(allLines).toEqual(['The U.S. Senate voted.']);
  });

  it('reads links and strong text as their words', () => {
    expect(toCheckableText('See [the site](https://just-us.fyi) **now**.').allLines).toEqual([
      'See the site now.',
    ]);
  });

  it('joins a wrapped paragraph and reads each list item on its own', () => {
    const { sentences } = toCheckableText('One\nsentence.[^a]\n\n- First.[^b]\n- Second.[^c]\n');
    expect(sentences.map(({ text }) => text)).toEqual(['One sentence.', 'First.', 'Second.']);
  });

  it('keeps headings and table cells out of the sentences but in the lines', () => {
    const text = toCheckableText(
      '# One\n\n### Three\n\n| Head | Two |\n|---|:--|\n| a cell[^a] | b |\n\nProse.[^a]',
    );
    expect(text.sentences.map((sentence) => sentence.text)).toEqual(['Prose.']);
    expect(text.allLines).toEqual(['One', 'Three', 'Head', 'Two', 'a cell', 'b', 'Prose.']);
  });

  it('reads a backslash escape as the character it shows', () => {
    expect(toCheckableText('A pro\\-x page\\.').allLines).toEqual(['A pro-x page.']);
  });

  it('allows an underscore inside a word', () => {
    expect(toCheckableText('The file just_us_name.').allLines).toEqual(['The file just_us_name.']);
  });

  it.each([
    ['a fourth-level heading', '#### Deep'],
    ['a heading with text under it', '# Head\ntext'],
    ['a numbered list', '1. One'],
    ['a numbered list inside a paragraph', 'Text\n1. One'],
    ['a star list', '* One'],
    ['a nested list', '- One\n  - Two'],
    ['a list that turns into prose', '- One\ntext'],
    ['a quote', '> Quoted'],
    ['a rule', '---'],
    ['a fence', '```\ncode\n```'],
    ['a code span', 'Run `just`.'],
    ['single emphasis', 'It is *so*.'],
    ['underscore emphasis', 'It is _so_.'],
    ['raw HTML', 'A <br> tag.'],
    ['a character reference', 'A page&nbsp;here.'],
    ['an invisible character', 'A pa\u2060ge.'],
    ['a comment', '<!-- hidden -->'],
    ['an image', '![alt](https://just-us.fyi/a.png)'],
    ['a link that is not https', '[mail](mailto:someone)'],
    ['a footnote definition', '[^a]: text\n\n[link][ref]'],
    ['an unfilled token', 'It has {{figures.x}} bills.'],
    ['a table without a divider', '| a | b |\n| c | d |'],
  ])('throws on %s', (_name, markdown) => {
    expect(() => toCheckableText(markdown)).toThrow(MarketingKitInvalidError);
  });
});
