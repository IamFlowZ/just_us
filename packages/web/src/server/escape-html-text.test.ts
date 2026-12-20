import { escapeHTML } from 'astro/runtime/server/escape.js';
import { describe, expect, it } from 'vitest';
import { escapedLength, escapeHtmlText } from './escape-html-text.js';

describe('escapeHtmlText', () => {
  it("matches Astro's own text escaping on a probe of every escaped character and others", () => {
    const probe = `O'Brien & Sons <b>"quoted"</b> André 𝔄 — 100% \`tick\` = / \\ ''&&`;
    expect(escapeHtmlText(probe)).toBe(String(escapeHTML(probe)));
  });

  it('escapes the five characters and nothing else', () => {
    expect(escapeHtmlText(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
    expect(escapeHtmlText('André = ok')).toBe('André = ok');
  });
});

describe('escapedLength', () => {
  it('counts the characters html-validate sees', () => {
    expect(escapedLength("O'Brien")).toBe(11);
    expect(escapedLength('A & B <C> "D"')).toBe(33);
    expect(escapedLength('André')).toBe(5);
  });
});
