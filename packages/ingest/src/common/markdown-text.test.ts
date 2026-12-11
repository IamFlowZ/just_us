import { describe, expect, it } from 'vitest';
import { escapeMarkdownText } from './markdown-text.js';

describe('escapeMarkdownText', () => {
  it('turns HTML-significant characters into entities', () => {
    expect(escapeMarkdownText('a < b && c > d')).toBe('a &lt; b &amp;&amp; c &gt; d');
  });

  it('backslash-escapes Markdown specials', () => {
    expect(escapeMarkdownText('*bold* _em_ `code` [link] \\')).toBe(
      '\\*bold\\* \\_em\\_ \\`code\\` \\[link\\] \\\\',
    );
  });

  it('leaves ordinary text, punctuation and non-ASCII characters untouched', () => {
    const text = 'Provides that the “state” may – under IC 6-1.1 – spend $5 (# of units).';
    expect(escapeMarkdownText(text)).toBe(text);
  });
});
