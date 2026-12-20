import { describe, expect, it } from 'vitest';
import {
  escapedLength,
  fitsDocumentTitle,
  formatDocumentTitle,
  MAX_DOCUMENT_TITLE_CHARACTERS,
} from './document-title.js';

describe('formatDocumentTitle', () => {
  it('appends the site name', () => {
    expect(formatDocumentTitle('Todd Young, U.S. Senator')).toBe(
      'Todd Young, U.S. Senator | just us',
    );
  });
});

describe('fitsDocumentTitle', () => {
  it("follows html-validate long-title's 70-character limit, inclusive", () => {
    const suffixLength = formatDocumentTitle('').length;
    expect(fitsDocumentTitle('x'.repeat(MAX_DOCUMENT_TITLE_CHARACTERS - suffixLength))).toBe(true);
    expect(fitsDocumentTitle('x'.repeat(MAX_DOCUMENT_TITLE_CHARACTERS - suffixLength + 1))).toBe(
      false,
    );
  });
});

describe('escapedLength', () => {
  it('counts the characters html-validate sees after Astro escapes the text', () => {
    expect(escapedLength("O'Brien")).toBe(11);
    expect(escapedLength('A & B <C> "D"')).toBe(33);
    expect(escapedLength('André')).toBe(5);
  });

  it('makes an apostrophe cost five characters against the limit', () => {
    const suffixLength = formatDocumentTitle('').length;
    const room = MAX_DOCUMENT_TITLE_CHARACTERS - suffixLength;
    expect(fitsDocumentTitle(`'${'x'.repeat(room - 1)}`)).toBe(false);
    expect(fitsDocumentTitle(`'${'x'.repeat(room - 5)}`)).toBe(true);
  });
});
