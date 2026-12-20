/** Shortens long free text for a summary line; the full text lives on the page it links to. */

/** Appended when text is cut; counted in the limit. */
export const TRUNCATION_MARK = '…';

/**
 * `text` when it has at most `maxCharacters` characters. Otherwise the text up to the last space
 * that leaves room for '…' (trailing spaces dropped), plus '…'; with no space in
 * range, a hard cut. The result never exceeds `maxCharacters` (counted in UTF-16 units, as
 * String#length and html-validate count). Throws RangeError unless maxCharacters is an integer ≥ 2.
 */
export function truncateAtWord(text: string, maxCharacters: number): string {
  if (!Number.isInteger(maxCharacters) || maxCharacters < 2) {
    throw new RangeError(
      `truncateAtWord needs an integer limit of at least 2, got ${maxCharacters}`,
    );
  }
  if (text.length <= maxCharacters) {
    return text;
  }
  const room = maxCharacters - TRUNCATION_MARK.length;
  // A space at index `room` means the first `room` characters end exactly at a word boundary.
  const lastSpace = text.lastIndexOf(' ', room);
  const cut = lastSpace > 0 ? text.slice(0, lastSpace) : text.slice(0, room);
  return `${cut.trimEnd()}${TRUNCATION_MARK}`;
}
