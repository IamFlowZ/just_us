/**
 * Text normalisation for the log redaction safety net. An address logged in an encoded form only
 * looks like an address once decoded, so the redactor also matches against normalised renderings of
 * a string and maps each match back to the characters of the original it came from. The original is
 * then edited only inside those spans, so every other byte of a logged URL or payload survives.
 *
 * One normalisation round decodes, left to right in a single pass:
 * - percent-encoding: runs of `%XX` escapes as UTF-8 (`200%20W%20Washington%20St`), `+` as a space
 *   (form encoding), and the legacy `%uXXXX` escapes of JavaScript's `escape()`;
 * - HTML character references: named ones for whitespace and address punctuation (`&nbsp;`,
 *   `&amp;`, `&comma;`, …) and numeric ones (`&#32;`, `&#xA0;`);
 * - JSON whitespace escapes that double serialisation leaves in a string (a backslash, then `n`,
 *   `r` or `t`), as {@link ESCAPED_WHITESPACE_STAND_IN}.
 * A second round catches one more layer of encoding (`%2520`, `&amp;nbsp;`, `%26nbsp%3B`).
 *
 * Normalisation is total and bounded: a malformed or unknown sequence (`%zz`, a lone `%`, `%C3` on
 * its own, `%u12`, `&bogus;`, `&#xFFFFFF;`) stays literal text, nothing here throws on any input,
 * each round is one linear pass whose output is never longer than its input, and there are at most
 * {@link MAX_NORMALISATION_ROUNDS} rounds. An optional {@link WorkMeter} is told the rounds run, the
 * code units written and the sequences visited, so tests can hold that work to a linear bound.
 */

import { NO_WORK_METER, type WorkMeter } from './work-meter.js';

/** Half-open range `[start, end)` of UTF-16 code-unit indices into the original string. */
export interface SourceSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * A normalised rendering of a string, with the original span behind each of its code units:
 * `text[i]` came from the original's `[sourceStarts[i], sourceEnds[i])`. Parallel arrays of numbers
 * rather than one span object per code unit, so a 256 KiB line allocates two arrays, not 256 Ki
 * objects.
 */
export interface NormalisedView {
  /** The normalised text. */
  readonly text: string;
  readonly sourceStarts: readonly number[];
  readonly sourceEnds: readonly number[];
}

/** Successive rounds tried: one for an encoded string, one more for a string encoded twice. */
export const MAX_NORMALISATION_ROUNDS = 2;

/**
 * What a JSON whitespace escape becomes in a view: U+001F, the unit separator. It is not whitespace
 * to `\s`, so the address pattern chooses where it counts as a space: between the parts of one
 * street ("200 W Washington\nSt"), but not between a street and a unit or city on the next line,
 * which in serialised data usually begins another field.
 */
export const ESCAPED_WHITESPACE_STAND_IN = '\u001F';

/**
 * One normalisable sequence: a `+`; a `%uXXXX` escape; a run of `%XX` escapes; an HTML character
 * reference with its `;` (decimal, hexadecimal, or a name of letters and digits); or a JSON
 * whitespace escape (a whole run of backslashes, for strings serialised more than once, then `n`,
 * `r` or `t`). The run must start the match (`(?<!\\)`): otherwise every position inside a long
 * run of backslashes would rescan the rest of it, which is quadratic.
 */
const NORMALISABLE_SEQUENCE_SOURCE = String.raw`\+|%[uU][0-9A-Fa-f]{4}|(?:%[0-9A-Fa-f]{2})+|&(?:#[0-9]{1,7}|#[xX][0-9A-Fa-f]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});|(?<!\\)\\+[nrt]`;

/**
 * Global, with no capturing groups: `replace` scans a round's input with it from index 0, passes each
 * sequence's offset to its callback, and leaves no `lastIndex` state behind.
 */
const NORMALISABLE_SEQUENCE_PATTERN = new RegExp(NORMALISABLE_SEQUENCE_SOURCE, 'g');

/** Not global, so `test()` is stateless: strings without a sequence get no views at all. */
const CONTAINS_NORMALISABLE_SEQUENCE_PATTERN = new RegExp(NORMALISABLE_SEQUENCE_SOURCE);

const LEGACY_UNICODE_ESCAPE_PATTERN = /^%[uU]/;
const PERCENT_ESCAPE_RUN_PATTERN = /^%[0-9A-Fa-f]{2}/;

/**
 * Whitespace characters named by character references. Built from code points because the formatter
 * turns `\u00A0`-style escapes into invisible literal characters.
 */
const NO_BREAK_SPACE = String.fromCharCode(0x00a0);
const EN_SPACE = String.fromCharCode(0x2002);
const EM_SPACE = String.fromCharCode(0x2003);
const THIN_SPACE = String.fromCharCode(0x2009);

/**
 * Named character references for whitespace and for the punctuation of an address, by lower-case
 * name (matched in any case: a lenient reading only ever finds more). A Map, so a name like
 * `constructor` finds nothing rather than an inherited property.
 */
const NAMED_CHARACTER_REFERENCES: ReadonlyMap<string, string> = new Map([
  ['nbsp', NO_BREAK_SPACE],
  ['ensp', EN_SPACE],
  ['emsp', EM_SPACE],
  ['thinsp', THIN_SPACE],
  ['tab', '\t'],
  ['newline', '\n'],
  ['amp', '&'],
  ['comma', ','],
  ['period', '.'],
  ['num', '#'],
  ['sol', '/'],
  ['apos', "'"],
  ['quot', '"'],
]);

/** `%` and two hex digits. */
const PERCENT_ESCAPE_LENGTH = 3;
/** `%u` and four hex digits. */
const LEGACY_UNICODE_ESCAPE_PREFIX_LENGTH = 2;
/** `&#x` of a hexadecimal character reference; `&#` of a decimal one. */
const HEXADECIMAL_REFERENCE_PREFIX_LENGTH = 3;
const DECIMAL_REFERENCE_PREFIX_LENGTH = 2;
const HEXADECIMAL_RADIX = 16;
const DECIMAL_RADIX = 10;
const FIRST_NON_ASCII_BYTE = 0x80;
/** The smallest code points that UTF-8 encodes in two, three and four bytes. */
const FIRST_TWO_BYTE_CODE_POINT = 0x80;
const FIRST_THREE_BYTE_CODE_POINT = 0x800;
const FIRST_FOUR_BYTE_CODE_POINT = 0x10000;
const FIRST_SURROGATE = 0xd800;
const LAST_SURROGATE = 0xdfff;
const LAST_CODE_POINT = 0x10ffff;

/** Part of a run of `%XX` escapes: its decoded text, or null to keep its characters as they are. */
interface SequencePiece {
  readonly decoded: string | null;
  /** Where the piece starts within its sequence, and how many code units of it the piece covers. */
  readonly offset: number;
  readonly length: number;
}

/** Where each code unit of a round's input came from in the original string. */
interface SourceMap {
  readonly startOf: (index: number) => number;
  readonly endOf: (index: number) => number;
}

/** The first round's input is the original itself. */
const IDENTITY_SOURCE_MAP: SourceMap = {
  startOf: (index) => index,
  endOf: (index) => index + 1,
};

/** `values[index]`, which callers only ask for inside the array: anything else is a bug. */
function elementAt(values: readonly number[], index: number): number {
  const value = values[index];
  if (value === undefined) {
    throw new RangeError(`index ${index} is outside a view of ${values.length} code units`);
  }
  return value;
}

/** A later round's input is the previous view, whose code units already map to the original. */
function sourceMapOf(view: NormalisedView): SourceMap {
  return {
    startOf: (index) => elementAt(view.sourceStarts, index),
    endOf: (index) => elementAt(view.sourceEnds, index),
  };
}

/** How many bytes (so how many `%XX` escapes) UTF-8 spends on a code point. */
function utf8ByteLength(codePoint: number): number {
  if (codePoint < FIRST_TWO_BYTE_CODE_POINT) {
    return 1;
  }
  if (codePoint < FIRST_THREE_BYTE_CODE_POINT) {
    return 2;
  }
  return codePoint < FIRST_FOUR_BYTE_CODE_POINT ? 3 : 4;
}

/** `decodeURIComponent`, or null when the escapes are not valid UTF-8 (the only error it can raise here). */
function decodeUriComponentOrNull(escapes: string): string | null {
  try {
    return decodeURIComponent(escapes);
  } catch (error: unknown) {
    if (error instanceof URIError) {
      // Malformed UTF-8 is an expected property of arbitrary logged text: the caller keeps it literal.
      return null;
    }
    throw error;
  }
}

/**
 * A run of consecutive `%XX` escapes: decoded as UTF-8 when valid, each code point covering exactly
 * its UTF-8 length in escapes; otherwise escape by escape, where ASCII bytes decode and other bytes
 * stay literal (they are not text on their own).
 */
function decodePercentEscapeRun(run: string): readonly SequencePiece[] {
  const decoded = decodeUriComponentOrNull(run);
  if (decoded === null) {
    return Array.from({ length: run.length / PERCENT_ESCAPE_LENGTH }, (_, index) => {
      const offset = index * PERCENT_ESCAPE_LENGTH;
      const byte = Number.parseInt(
        run.slice(offset + 1, offset + PERCENT_ESCAPE_LENGTH),
        HEXADECIMAL_RADIX,
      );
      return {
        decoded: byte < FIRST_NON_ASCII_BYTE ? String.fromCharCode(byte) : null,
        offset,
        length: PERCENT_ESCAPE_LENGTH,
      };
    });
  }
  const pieces: SequencePiece[] = [];
  let offset = 0;
  for (const character of decoded) {
    const length = utf8ByteLength(character.codePointAt(0) ?? 0) * PERCENT_ESCAPE_LENGTH;
    pieces.push({ decoded: character, offset, length });
    offset += length;
  }
  return pieces;
}

/** A Unicode scalar value: in range and not a surrogate (which is only half of a character). */
function isScalarValue(codePoint: number): boolean {
  return (
    codePoint <= LAST_CODE_POINT && (codePoint < FIRST_SURROGATE || codePoint > LAST_SURROGATE)
  );
}

/** `&name;`, `&#32;` or `&#x20;` as its character, or null for an unknown name or an invalid number. */
function decodeCharacterReference(reference: string): string | null {
  if (!reference.startsWith('&#')) {
    return NAMED_CHARACTER_REFERENCES.get(reference.slice(1, -1).toLowerCase()) ?? null;
  }
  const isHexadecimal = reference.startsWith('&#x') || reference.startsWith('&#X');
  const codePoint = Number.parseInt(
    reference.slice(
      isHexadecimal ? HEXADECIMAL_REFERENCE_PREFIX_LENGTH : DECIMAL_REFERENCE_PREFIX_LENGTH,
      -1,
    ),
    isHexadecimal ? HEXADECIMAL_RADIX : DECIMAL_RADIX,
  );
  return isScalarValue(codePoint) ? String.fromCodePoint(codePoint) : null;
}

/**
 * A sequence matched by {@link NORMALISABLE_SEQUENCE_PATTERN} other than a `%XX` run, which decodes
 * or stays literal as a whole: its decoded text, or null to keep it as it is.
 */
function decodeWholeSequence(sequence: string): string | null {
  if (sequence === '+') {
    return ' ';
  }
  if (sequence.startsWith('\\')) {
    return ESCAPED_WHITESPACE_STAND_IN;
  }
  if (sequence.startsWith('&')) {
    return decodeCharacterReference(sequence);
  }
  if (LEGACY_UNICODE_ESCAPE_PATTERN.test(sequence)) {
    // Any code unit, surrogates included: escape() writes a character outside the BMP as two escapes.
    return String.fromCharCode(
      Number.parseInt(sequence.slice(LEGACY_UNICODE_ESCAPE_PREFIX_LENGTH), HEXADECIMAL_RADIX),
    );
  }
  throw new Error(
    `decodeWholeSequence: ${JSON.stringify(sequence)} is not a normalisable sequence`,
  );
}

/**
 * One normalisation round over `text`, whose code units map to the original through `sourceMap`.
 * One pass, linear in `text`; the local arrays are the only mutable state and never escape unfinished.
 * `meter` hears of each batch of code units written and each sequence visited.
 */
function normaliseOnce(text: string, sourceMap: SourceMap, meter: WorkMeter): NormalisedView {
  const chunks: string[] = [];
  const sourceStarts: number[] = [];
  const sourceEnds: number[] = [];
  const keep = (from: number, to: number): void => {
    chunks.push(text.slice(from, to));
    meter.count('normalisation-code-unit', to - from);
    for (let index = from; index < to; index += 1) {
      sourceStarts.push(sourceMap.startOf(index));
      sourceEnds.push(sourceMap.endOf(index));
    }
  };
  const emit = (decoded: string | null, from: number, to: number): void => {
    if (decoded === null) {
      keep(from, to);
      return;
    }
    chunks.push(decoded);
    const start = sourceMap.startOf(from);
    const end = sourceMap.endOf(to - 1);
    meter.count('normalisation-code-unit', decoded.length);
    // A character outside the BMP is two code units; both map to the same original span.
    for (let unit = 0; unit < decoded.length; unit += 1) {
      sourceStarts.push(start);
      sourceEnds.push(end);
    }
  };
  let cursor = 0;
  // `replace` only to visit each sequence with its offset (no match arrays); its result is unused.
  text.replace(NORMALISABLE_SEQUENCE_PATTERN, (sequence: string, offset: number): string => {
    meter.count('normalisation-sequence', 1);
    keep(cursor, offset);
    if (PERCENT_ESCAPE_RUN_PATTERN.test(sequence)) {
      for (const piece of decodePercentEscapeRun(sequence)) {
        emit(piece.decoded, offset + piece.offset, offset + piece.offset + piece.length);
      }
    } else {
      emit(decodeWholeSequence(sequence), offset, offset + sequence.length);
    }
    cursor = offset + sequence.length;
    return sequence;
  });
  keep(cursor, text.length);
  return { text: chunks.join(''), sourceStarts, sourceEnds };
}

/**
 * Pure. The original span behind normalised code units `[start, end)` of a view. Throws a
 * RangeError for an empty or out-of-range span: callers only pass spans of matches found in
 * `view.text`.
 */
export function sourceSpanOf(view: NormalisedView, start: number, end: number): SourceSpan {
  const first = view.sourceStarts[start];
  const last = view.sourceEnds[end - 1];
  if (end <= start || first === undefined || last === undefined) {
    throw new RangeError(
      `sourceSpanOf: [${start}, ${end}) is not a non-empty span of a ${view.text.length}-unit view`,
    );
  }
  return { start: first, end: last };
}

/** Normalises `text` again and again (at most `roundsLeft` times) until a round changes nothing. */
function normaliseRounds(
  text: string,
  sourceMap: SourceMap,
  roundsLeft: number,
  meter: WorkMeter,
): readonly NormalisedView[] {
  if (roundsLeft === 0 || !CONTAINS_NORMALISABLE_SEQUENCE_PATTERN.test(text)) {
    return [];
  }
  meter.count('normalisation-round', 1);
  const view = normaliseOnce(text, sourceMap, meter);
  if (view.text === text) {
    return [];
  }
  return [view, ...normaliseRounds(view.text, sourceMapOf(view), roundsLeft - 1, meter)];
}

/**
 * Pure. Up to {@link MAX_NORMALISATION_ROUNDS} successive normalisations of `text` (percent and
 * `%uXXXX` escapes, `+`, HTML character references, JSON whitespace escapes), each mapped back to
 * spans of `text` itself. Rounds that change nothing are left out, so plain text yields `[]`. Never
 * throws. `meter` (default: none) is told the work done; it never changes the result.
 */
export function normalisedViews(
  text: string,
  meter: WorkMeter = NO_WORK_METER,
): readonly NormalisedView[] {
  return normaliseRounds(text, IDENTITY_SOURCE_MAP, MAX_NORMALISATION_ROUNDS, meter);
}
