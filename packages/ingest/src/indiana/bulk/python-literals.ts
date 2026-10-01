/**
 * Python literals as they appear in the bulk CSV cells. The exporter writes Django `.values()` rows
 * through `csv.DictWriter`, which `str()`s every value: array columns become list reprs
 * (`['reading-1', 'referral-committee']`, `["TAXES; Innkeeper's Taxes"]`) and booleans `True`/`False`.
 */
import { err, ok, type Result } from '@just-us/shared';
import type { PythonLiteralProblem } from './bulk-problems.js';

/** Maps (not objects), so no inherited property can ever match a lookup. */
const SINGLE_CHARACTER_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['\\', '\\'],
  ["'", "'"],
  ['"', '"'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);
/** `\xhh`, `\uhhhh`, `\Uhhhhhhhh`: escape letter → hex digit count. */
const HEX_ESCAPE_DIGITS: ReadonlyMap<string, number> = new Map([
  ['x', 2],
  ['u', 4],
  ['U', 8],
]);
const HEX_DIGITS_PATTERN = /^[0-9a-fA-F]+$/;
const MAX_CODE_POINT = 0x10ffff;
const HEX_RADIX = 16;
const WHITESPACE_PATTERN = /\s/;
const PYTHON_BOOLEANS: ReadonlyMap<string, boolean> = new Map([
  ['True', true],
  ['False', false],
]);

/** Mutable state of one parse; lives only inside `parsePythonStringList`. */
interface LiteralCursor {
  position: number;
}

function skipWhitespace(text: string, cursor: LiteralCursor): void {
  while (cursor.position < text.length && WHITESPACE_PATTERN.test(text[cursor.position] ?? '')) {
    cursor.position += 1;
  }
}

/** Reads one quoted Python string literal starting at its opening quote. */
function readStringLiteral(text: string, cursor: LiteralCursor): Result<string, string> {
  const quote = text[cursor.position];
  if (quote !== "'" && quote !== '"') {
    return err(`expected a quoted string at offset ${cursor.position}`);
  }
  cursor.position += 1;
  let value = '';
  while (cursor.position < text.length) {
    const character = text[cursor.position] ?? '';
    if (character === quote) {
      cursor.position += 1;
      return ok(value);
    }
    if (character !== '\\') {
      value += character;
      cursor.position += 1;
      continue;
    }
    const escapeLetter = text[cursor.position + 1] ?? '';
    const simple = SINGLE_CHARACTER_ESCAPES.get(escapeLetter);
    if (simple !== undefined) {
      value += simple;
      cursor.position += 2;
      continue;
    }
    const digitCount = HEX_ESCAPE_DIGITS.get(escapeLetter);
    if (digitCount === undefined) {
      return err(`unsupported escape \\${escapeLetter} at offset ${cursor.position}`);
    }
    const digits = text.slice(cursor.position + 2, cursor.position + 2 + digitCount);
    if (digits.length !== digitCount || !HEX_DIGITS_PATTERN.test(digits)) {
      return err(`malformed \\${escapeLetter} escape at offset ${cursor.position}`);
    }
    const codePoint = Number.parseInt(digits, HEX_RADIX);
    if (codePoint > MAX_CODE_POINT) {
      return err(`code point out of range at offset ${cursor.position}`);
    }
    value += String.fromCodePoint(codePoint);
    cursor.position += 2 + digitCount;
  }
  return err('unterminated string');
}

/**
 * Parses a Python list of strings as `repr()` writes it: `[]`, `['bill']`, `['A', "CHILD'S"]`, with
 * the escapes `\\ \' \" \n \r \t \xhh \uhhhh \Uhhhhhhhh` decoded and non-ASCII characters passed
 * through. An empty cell means an empty list. Anything else (another element type, a trailing
 * comma, an unknown escape, text after the closing bracket) is an Err naming the problem.
 */
export function parsePythonStringList(
  literal: string,
): Result<readonly string[], PythonLiteralProblem> {
  const fail = (message: string): Result<readonly string[], PythonLiteralProblem> =>
    err({ literal, message });
  const text = literal.trim();
  if (text === '') {
    return ok([]);
  }
  if (!text.startsWith('[') || !text.endsWith(']')) {
    return fail('not a list literal');
  }
  const cursor: LiteralCursor = { position: 1 };
  const items: string[] = [];
  skipWhitespace(text, cursor);
  if (text[cursor.position] === ']') {
    return cursor.position === text.length - 1 ? ok(items) : fail('text after the closing bracket');
  }
  for (;;) {
    skipWhitespace(text, cursor);
    const item = readStringLiteral(text, cursor);
    if (!item.ok) {
      return fail(item.error);
    }
    items.push(item.value);
    skipWhitespace(text, cursor);
    const separator = text[cursor.position];
    if (separator === ']') {
      return cursor.position === text.length - 1
        ? ok(items)
        : fail('text after the closing bracket');
    }
    if (separator !== ',') {
      return fail(`expected , or ] at offset ${cursor.position}`);
    }
    cursor.position += 1;
  }
}

/** Parses `True` or `False`; anything else is an Err. */
export function parsePythonBoolean(literal: string): Result<boolean, PythonLiteralProblem> {
  const value = PYTHON_BOOLEANS.get(literal);
  return value === undefined ? err({ literal, message: 'expected True or False' }) : ok(value);
}
