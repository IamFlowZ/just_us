/**
 * Shortens text to a character budget at a word boundary, ending with an ellipsis that counts toward
 * the budget. Used for the vote page's <title>: html-validate's `long-title` fails titles over 70
 * characters and some official questions are longer (M2-08). M2-06 designs a `truncateAtWord` of its
 * own; the two can merge into one once both cards are on main.
 */

export const ELLIPSIS = '…';

/** Punctuation and spaces that should not dangle before the ellipsis ('Recommit:…' → 'Recommit…'). */
const TRAILING_SEPARATORS = /[\s,;:.\-–—]+$/u;

/**
 * `text` unchanged when it fits; otherwise the longest prefix ending at a space that fits with the
 * ellipsis, separators trimmed. A first word longer than the budget is cut mid-word. Throws
 * RangeError when the budget cannot hold even the ellipsis (programmer error).
 */
export function truncateAtWordBoundary(text: string, maxCharacters: number): string {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < ELLIPSIS.length + 1) {
    throw new RangeError(`maxCharacters must be an integer of at least 2, got ${maxCharacters}`);
  }
  // UTF-16 length, as the validator measures the title.
  if (text.length <= maxCharacters) {
    return text;
  }
  const room = text.slice(0, maxCharacters - ELLIPSIS.length + 1);
  const lastSpace = room.lastIndexOf(' ');
  const cut = lastSpace > 0 ? room.slice(0, lastSpace) : room.slice(0, -1);
  const trimmed = cut.replace(TRAILING_SEPARATORS, '');
  return `${trimmed === '' ? cut : trimmed}${ELLIPSIS}`;
}
