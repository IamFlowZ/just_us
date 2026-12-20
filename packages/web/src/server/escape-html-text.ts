/**
 * HTML text escaping as Astro applies it to `{expression}` text: the five characters & < > " '.
 * Used to measure text as written into the HTML source (html-validate's long-title counts the
 * escaped title). Kept local, not imported from Astro's internal runtime module; the test proves it
 * matches Astro's output.
 */

/** Each escaped character and its entity, as Astro writes them. */
export const HTML_TEXT_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
} as const satisfies Readonly<Record<string, string>>;

const ESCAPABLE = /[&<>"']/g;

function isEscapable(character: string): character is keyof typeof HTML_TEXT_ESCAPES {
  return Object.hasOwn(HTML_TEXT_ESCAPES, character);
}

/** "O'Brien & Co" → "O&#39;Brien &amp; Co". */
export function escapeHtmlText(text: string): string {
  return text.replace(ESCAPABLE, (character) =>
    isEscapable(character) ? HTML_TEXT_ESCAPES[character] : character,
  );
}

/** The length of `text` once escaped ("O'Brien" → 11), in UTF-16 units as html-validate counts. */
export function escapedLength(text: string): number {
  return escapeHtmlText(text).length;
}
