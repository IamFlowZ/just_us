import { describe, expect, it } from 'vitest';
import {
  isLineBasedSource,
  removeWholeLineComments,
  sourceContainsQuote,
} from './quote-in-source.js';

describe('sourceContainsQuote', () => {
  it.each([
    ['a single-quoted string', "title: 'Too many lookups',"],
    ['a double-quoted string', 'title="Too many lookups"'],
    ['a template literal', 'const title = `Too many lookups`;'],
    ['text between tags', '<h1>Too many lookups</h1>'],
    ['text on its own lines', '<p>\n    Too many lookups\n  </p>'],
    ['text next to a template brace', '<p>{lead} Too many lookups {tail}</p>'],
  ])('finds a whole run in %s', (_name, source) => {
    expect(sourceContainsQuote(source, 'Too many lookups')).toBe(true);
  });

  it('fails when the source text was lengthened at either end', () => {
    expect(sourceContainsQuote("'Too many lookups today'", 'Too many lookups')).toBe(false);
    expect(sourceContainsQuote("'Far Too many lookups'", 'Too many lookups')).toBe(false);
  });

  it('fails when the source text was shortened', () => {
    expect(sourceContainsQuote("'Too many'", 'Too many lookups')).toBe(false);
  });

  it('matches text split over source lines and over quote lines', () => {
    const source = '<p>\n    the bills they wrote,\n    and how they voted.\n  </p>';
    expect(sourceContainsQuote(source, 'the bills they wrote, and\n  how they voted.')).toBe(true);
  });

  it('matches a placeholder with exactly one interpolation, never with literal words', () => {
    const quote = 'Legislators serving on <date>.';
    // biome-ignore-start lint/suspicious/noTemplateCurlyInString: source text under test
    expect(sourceContainsQuote('`Legislators serving on ${displayDate}.`', quote)).toBe(true);
    expect(sourceContainsQuote('`Legislators serving on ${month}${day}.`', quote)).toBe(false);
    // biome-ignore-end lint/suspicious/noTemplateCurlyInString: source text under test
    expect(sourceContainsQuote("'Legislators serving on Monday.'", quote)).toBe(false);
  });

  it('lets a leading or trailing ellipsis stand for text that goes on', () => {
    const source = "'First sentence. Second sentence.'";
    expect(sourceContainsQuote(source, 'First sentence.')).toBe(false);
    expect(sourceContainsQuote(source, 'First sentence. …')).toBe(true);
    expect(sourceContainsQuote(source, 'Second sentence.')).toBe(false);
    expect(sourceContainsQuote(source, '…Second sentence.')).toBe(true);
    expect(sourceContainsQuote(source, '…sentence. Second…')).toBe(true);
  });

  it('still pins the end that has no ellipsis', () => {
    expect(sourceContainsQuote("'First sentence. Second.'", 'sentence. …')).toBe(false);
  });

  it('reads regular expression characters literally', () => {
    expect(sourceContainsQuote("'Is it so?'", 'Is it so?')).toBe(true);
    expect(sourceContainsQuote("'Is it s'", 'Is it so?')).toBe(false);
    expect(sourceContainsQuote("'It isX'", 'It is.')).toBe(false);
    expect(sourceContainsQuote("'Official roll call (PDF)'", 'Official roll call (PDF)')).toBe(
      true,
    );
  });

  it('takes a whole line as a run only when told to, and never part of a line', () => {
    const quote = 'Referrer-Policy same-origin';
    const source = '\theader {\n\t\tReferrer-Policy  same-origin\n\t}';
    expect(sourceContainsQuote(source, quote)).toBe(false);
    expect(sourceContainsQuote(source, quote, true)).toBe(true);
    expect(sourceContainsQuote('Referrer-Policy same-origin-when-cross-origin', quote, true)).toBe(
      false,
    );
    expect(sourceContainsQuote('+Referrer-Policy same-origin', quote, true)).toBe(false);
  });

  it('never matches an empty quote', () => {
    expect(sourceContainsQuote("'anything'", '')).toBe(false);
    expect(sourceContainsQuote("'anything'", '…')).toBe(false);
  });
});

describe('removeWholeLineComments', () => {
  const quote = 'Too many lookups';

  it.each([
    ['a one-line doc comment', "/** 'Too many lookups' */\nconst a = 1;", 'copy.ts'],
    ['an indented doc block', "  /**\n   * 'Too many lookups'\n   */\n  a: 1,", 'copy.ts'],
    ['a // line', "  // 'Too many lookups'\n", 'copy.ts'],
    ['a markup comment', '<!-- "Too many lookups" -->\n<p>x</p>', 'page.astro'],
    ['a template comment', '<li>\n  {/* "Too many lookups" */}\n  <b>x</b></li>', 'page.astro'],
    ['a template comment after code', '<li>{/* "Too many lookups" */}</li>', 'page.astro'],
    ['a # line', "# 'Too many lookups'\nrespond 503", 'Caddyfile'],
  ])('a sentence only in %s does not count', (_name, source, path) => {
    expect(sourceContainsQuote(source, quote)).toBe(true);
    expect(sourceContainsQuote(removeWholeLineComments(source, path), quote)).toBe(false);
  });

  it('keeps // inside a URL string and the code around a comment', () => {
    const source = "const url = 'https://www.congress.gov/';\n// gone\nconst b = 2;";
    expect(removeWholeLineComments(source, 'copy.ts')).toBe(
      "const url = 'https://www.congress.gov/';\n\nconst b = 2;",
    );
  });

  it('keeps the text on either side of a template comment as two runs', () => {
    const source = removeWholeLineComments('<p>One{/* note */} two</p>', 'page.astro');
    expect(sourceContainsQuote(source, 'One')).toBe(true);
    expect(sourceContainsQuote(source, 'One two')).toBe(false);
  });

  it('keeps a // comment after code, and # headings in Markdown (documented limits)', () => {
    const trailing = "const a = 1; // 'Too many lookups'";
    expect(removeWholeLineComments(trailing, 'copy.ts')).toBe(trailing);
    expect(removeWholeLineComments('# Too many lookups', 'policy.md')).toBe('# Too many lookups');
  });

  it('calls only configuration files line-based', () => {
    expect(['Caddyfile', 'a.ts', 'a.astro', 'a.vue', 'a.md'].filter(isLineBasedSource)).toEqual([
      'Caddyfile',
    ]);
  });

  it('keeps # lines in code files, where they are not comments', () => {
    expect(removeWholeLineComments('#private = 1;', 'copy.ts')).toBe('#private = 1;');
  });
});
