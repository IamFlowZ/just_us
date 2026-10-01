/**
 * Acceptance tests for the bulk-adapter adversarial cases (card M1-06 attack list): "quoted CSV
 * fields with embedded newlines and commas." Derived from design §3.5 / §8.2 (Python's `csv` `excel`
 * dialect), independent of csv.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { csvToTable, parseCsv } from './csv.js';

function unwrap<T, E>(
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E },
): T {
  if (!result.ok) {
    throw new Error(`expected ok, got error: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

describe('parseCsv: quoted fields with embedded commas and newlines (attack)', () => {
  it('reads a quoted cell containing a comma without splitting it into two cells', () => {
    const records = unwrap(parseCsv('id,description\n1,"TAXES; Innkeeper\'s Taxes, generally"\n'));
    expect(records[1]?.cells).toStrictEqual(['1', "TAXES; Innkeeper's Taxes, generally"]);
  });

  it('reads a quoted cell containing an embedded LF newline as one cell, on the record it started', () => {
    const records = unwrap(parseCsv('id,note\n1,"line one\nline two"\n2,fine\n'));
    expect(records[1]?.cells).toStrictEqual(['1', 'line one\nline two']);
    expect(records[1]?.line).toBe(2);
    // The next physical record starts after the embedded newline is accounted for.
    expect(records[2]?.cells).toStrictEqual(['2', 'fine']);
    expect(records[2]?.line).toBe(4);
  });

  it('reads a quoted cell containing an embedded CRLF newline as one cell', () => {
    const records = unwrap(parseCsv('id,note\r\n1,"line one\r\nline two"\r\n2,fine\r\n'));
    expect(records[1]?.cells).toStrictEqual(['1', 'line one\r\nline two']);
    expect(records[2]?.cells).toStrictEqual(['2', 'fine']);
  });

  it('decodes a doubled quote inside a quoted cell as one literal quote', () => {
    const records = unwrap(parseCsv('id,note\n1,"She said ""hello"" to him"\n'));
    expect(records[1]?.cells).toStrictEqual(['1', 'She said "hello" to him']);
  });

  it('reads an unquoted cell up to the next comma even if it contains a stray quote', () => {
    const records = unwrap(parseCsv('id,note\n1,say"hi\n'));
    expect(records[1]?.cells).toStrictEqual(['1', 'say"hi']);
  });

  it('accepts a bare LF as a record terminator (not just CRLF)', () => {
    const records = unwrap(parseCsv('a,b\n1,2\n3,4'));
    expect(records).toHaveLength(3);
    expect(records[2]?.cells).toStrictEqual(['3', '4']);
  });

  it('accepts a bare CR as a record terminator', () => {
    const records = unwrap(parseCsv('a,b\r1,2\r'));
    expect(records[1]?.cells).toStrictEqual(['1', '2']);
  });

  it('does not require a trailing newline at end of file', () => {
    const records = unwrap(parseCsv('a,b\n1,2'));
    expect(records).toHaveLength(2);
    expect(records[1]?.cells).toStrictEqual(['1', '2']);
  });

  it('drops a leading UTF-8 BOM before parsing', () => {
    const records = unwrap(parseCsv('﻿a,b\n1,2\n'));
    expect(records[0]?.cells).toStrictEqual(['a', 'b']);
  });

  it('produces an empty-cells record for a blank line', () => {
    const records = unwrap(parseCsv('a,b\n\n1,2\n'));
    expect(records[1]?.cells).toStrictEqual([]);
  });

  it('reports the physical starting line of an unterminated quoted cell', () => {
    const result = parseCsv('a,b\n1,"unterminated\nstill going');
    expect(result).toStrictEqual({
      ok: false,
      error: { line: 2, message: 'unterminated quoted cell' },
    });
  });

  it('rejects a stray character right after a closing quote', () => {
    const result = parseCsv('a,b\n"quoted"x,2\n');
    expect(result.ok).toBe(false);
  });

  it('handles an empty cell between two commas', () => {
    const records = unwrap(parseCsv('a,b,c\n1,,3\n'));
    expect(records[1]?.cells).toStrictEqual(['1', '', '3']);
  });
});

describe('csvToTable: header-keyed rows and ragged-row detection', () => {
  it('keys each row by the header, skipping blank records', () => {
    const table = unwrap(csvToTable(unwrap(parseCsv('id,name\n1,Alice\n\n2,Bob\n'))));
    expect(table.header).toStrictEqual(['id', 'name']);
    expect(table.records).toStrictEqual([
      { id: '1', name: 'Alice' },
      { id: '2', name: 'Bob' },
    ]);
  });

  it('reports the line of a ragged row with too few cells', () => {
    const result = csvToTable(unwrap(parseCsv('id,name,party\n1,Alice\n')));
    expect(result).toStrictEqual({
      ok: false,
      error: { line: 2, message: 'expected 3 cells, found 2' },
    });
  });

  it('reports the line of a ragged row with too many cells', () => {
    const result = csvToTable(unwrap(parseCsv('id,name\n1,Alice,extra\n')));
    expect(result.ok).toBe(false);
  });

  it('rejects a repeated header column name', () => {
    const result = csvToTable(unwrap(parseCsv('id,id\n1,2\n')));
    expect(result.ok).toBe(false);
  });

  it('rejects an empty file (no header row)', () => {
    const result = csvToTable([]);
    expect(result.ok).toBe(false);
  });
});
