import { describe, expect, it } from 'vitest';
import { DB_ERROR_CODES, DbError, DuplicateKeyInBatchError } from './errors.js';

describe('DuplicateKeyInBatchError', () => {
  it('is a DbError with a stable code that names the table and keys', () => {
    const error = new DuplicateKeyInBatchError('legislators', ['congress_gov:B001']);
    expect(error).toBeInstanceOf(DbError);
    expect(error.code).toBe(DB_ERROR_CODES.duplicateKeyInBatch);
    expect(error.message).toContain('"legislators"');
    expect(error.message).toContain('(congress_gov:B001)');
  });

  it('escapes control characters so the message never carries a NUL', () => {
    const error = new DuplicateKeyInBatchError('bills', ['a\u0000b', 'tab\there', 'del\u007f']);
    expect(error.message).not.toContain('\u0000');
    expect(error.message).not.toContain('\t');
    expect(error.message).not.toContain('\u007f');
    expect(error.message).toContain('(a\\u0000b, tab\\u0009here, del\\u007f)');
  });

  it('keeps the keys verbatim on the error object', () => {
    const error = new DuplicateKeyInBatchError('bills', ['a\u0000b']);
    expect(error.duplicateKeys).toEqual(['a\u0000b']);
  });
});
