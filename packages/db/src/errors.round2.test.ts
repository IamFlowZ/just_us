/**
 * Round 2 (delta): two review findings not covered by round 1's `errors.test.ts`.
 * - Finding: `UpsertRowMissingError` needs the stable code `DB_UPSERT_ROW_MISSING`.
 * - Finding: duplicate-key messages must contain no control characters (round 1 checked three
 *   hardcoded characters on `DuplicateKeyInBatchError`; this sweeps every C0 control character and
 *   DEL, and covers `UpsertRowMissingError` too, since it escapes with the same helper).
 */
import { describe, expect, it } from 'vitest';
import {
  DB_ERROR_CODES,
  DbError,
  DuplicateKeyInBatchError,
  UpsertRowMissingError,
} from './errors.js';

/** Every C0 control character (0x00-0x1F) plus DEL (0x7F): the full range Postgres text cannot
 * store as a raw byte, per the comment on `escapeControlCharacters` in errors.ts. */
const CONTROL_CHARACTERS: ReadonlyArray<string> = [
  ...Array.from({ length: 0x20 }, (_unused, codePoint) => String.fromCodePoint(codePoint)),
  '\u007f',
];

describe('UpsertRowMissingError', () => {
  it('carries the stable DB_UPSERT_ROW_MISSING code and is a DbError', () => {
    const error = new UpsertRowMissingError('bills', 'congress_gov:119-hr-1234');
    expect(error).toBeInstanceOf(DbError);
    expect(error.code).toBe('DB_UPSERT_ROW_MISSING');
    expect(error.code).toBe(DB_ERROR_CODES.upsertRowMissing);
    expect(error.tableName).toBe('bills');
    expect(error.key).toBe('congress_gov:119-hr-1234');
    expect(error.message).toContain('"bills"');
    expect(error.message).toContain('congress_gov:119-hr-1234');
  });

  it('escapes every control character and DEL appearing in the key', () => {
    const key = `left${CONTROL_CHARACTERS.join('')}right`;
    const error = new UpsertRowMissingError('votes', key);
    for (const character of CONTROL_CHARACTERS) {
      expect(error.message).not.toContain(character);
    }
    expect(error.message).toContain('left');
    expect(error.message).toContain('right');
    // The whole message is safe to store: nothing left the printable-ASCII range.
    expect(error.message).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe('DuplicateKeyInBatchError control-character sweep', () => {
  it('escapes every control character and DEL across every offending key', () => {
    const keys = CONTROL_CHARACTERS.map((character, index) => `key-${index}${character}`);
    const error = new DuplicateKeyInBatchError('legislators', keys);

    for (const character of CONTROL_CHARACTERS) {
      expect(error.message).not.toContain(character);
    }
    // Verbatim keys are preserved on the error object for callers that want them unescaped.
    expect(error.duplicateKeys).toEqual(keys);
    // The rendered message is entirely printable ASCII, so it is always safe for a text column.
    expect(error.message).toMatch(/^[\x20-\x7e]*$/);
  });
});
