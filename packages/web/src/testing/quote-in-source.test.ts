import { describe, expect, it } from 'vitest';
import { removeWholeLineComments, sourceContainsQuote } from './quote-in-source.js';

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

  it('keeps # lines in code files, where they are not comments', () => {
    expect(removeWholeLineComments('#private = 1;', 'copy.ts')).toBe('#private = 1;');
  });
});
