import { describe, expect, it } from 'vitest';
import {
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
