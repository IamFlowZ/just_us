/** Shortens long free text for a summary line; the full text lives on the page it links to. */

/** Appended when text is cut; counted in the limit. */
export const TRUNCATION_MARK = '…';

const GRAPHEMES = new Intl.Segmenter('en', { granularity: 'grapheme' });

/**
 * `text` when it has at most `maxCharacters` characters. Otherwise the text up to the last space
 * that leaves room for '…' (trailing spaces dropped), plus '…'; with no space in range, a hard cut
 * at a grapheme boundary, so a surrogate pair or a combining mark is never split and the result
 * stays well-formed. Never exceeds `maxCharacters` (UTF-16 units, as String#length and
 * html-validate count). Throws RangeError unless maxCharacters is an integer of at least 2.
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
  // The longest whole-grapheme prefix within `room` UTF-16 units.
  let prefixLength = 0;
  for (const { segment } of GRAPHEMES.segment(text)) {
    if (prefixLength + segment.length > room) {
      break;
    }
    prefixLength += segment.length;
  }
  const prefix = text.slice(0, prefixLength);
  // A space right after the prefix means the prefix already ends at a word boundary.
  const endsAtWord = text[prefixLength] === ' ';
  const lastSpace = prefix.lastIndexOf(' ');
  const cut = endsAtWord || lastSpace <= 0 ? prefix : prefix.slice(0, lastSpace);
  return `${cut.trimEnd()}${TRUNCATION_MARK}`;
}
