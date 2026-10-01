import type { Result } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { type CsvRecord, csvToTable, parseCsv } from './csv.js';

function expectOk<Value, Problem>(result: Result<Value, Problem>): Value {
  if (!result.ok) {
    throw new Error(`expected Ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function cellsOf(text: string): readonly (readonly string[])[] {
  return expectOk(parseCsv(text)).map((record) => record.cells);
}

describe('parseCsv', () => {
  it('splits CRLF records the way Python csv.writer writes them', () => {
    expect(expectOk(parseCsv('id,name\r\n1,Greg Walker\r\n'))).toEqual([
      { line: 1, cells: ['id', 'name'] },
      { line: 2, cells: ['1', 'Greg Walker'] },
    ]);
  });

  it('keeps a comma inside a quoted cell', () => {
    expect(cellsOf('"Jackson, L",yes\r\n')).toEqual([['Jackson, L', 'yes']]);
  });

  it('keeps CRLF, LF and CR inside quoted cells and counts physical lines', () => {
    const text = 'a,b\r\n"one\r\ntwo",x\r\n"three\nfour",y\r\n"five\rsix",z\r\nlast,row';
    expect(expectOk(parseCsv(text))).toEqual([
      { line: 1, cells: ['a', 'b'] },
      { line: 2, cells: ['one\r\ntwo', 'x'] },
      { line: 4, cells: ['three\nfour', 'y'] },
      { line: 6, cells: ['five\rsix', 'z'] },
      { line: 8, cells: ['last', 'row'] },
    ]);
  });

  it('turns doubled quotes into one literal quote', () => {
    expect(cellsOf('"say ""hi""","""",x')).toEqual([['say "hi"', '"', 'x']]);
  });

  it('accepts CRLF, LF and lone CR record ends, with or without a final one', () => {
    expect(cellsOf('a\nb\r\nc\rd')).toEqual([['a'], ['b'], ['c'], ['d']]);
    expect(cellsOf('a,b')).toEqual([['a', 'b']]);
    expect(cellsOf('a,b\n')).toEqual([['a', 'b']]);
  });

  it('drops a leading byte-order mark', () => {
    expect(cellsOf('﻿id,name\r\n1,x')).toEqual([
      ['id', 'name'],
      ['1', 'x'],
    ]);
  });

  it('keeps empty cells, including a trailing one', () => {
    expect(cellsOf('a,,c\r\n,,\r\nx,\r\n"",y')).toEqual([
      ['a', '', 'c'],
      ['', '', ''],
      ['x', ''],
      ['', 'y'],
    ]);
  });

  it('returns a blank line as a record without cells', () => {
    expect(expectOk(parseCsv('a\r\n\r\nb'))).toEqual([
      { line: 1, cells: ['a'] },
      { line: 2, cells: [] },
      { line: 3, cells: ['b'] },
    ]);
  });

  it('treats a quote inside an unquoted cell as literal, as Python does', () => {
    expect(cellsOf('5" floppy,x')).toEqual([['5" floppy', 'x']]);
  });

  it('reports an unterminated quote with the line its cell starts on', () => {
    expect(parseCsv('h1,h2\r\nok,"never\r\nclosed')).toEqual({
      ok: false,
      error: { line: 2, message: 'unterminated quoted cell' },
    });
  });

  it('rejects text after a closing quote', () => {
    expect(parseCsv('h\r\n"ab"c,d')).toEqual({
      ok: false,
      error: { line: 2, message: 'unexpected character after a closing quote' },
    });
  });
});

describe('csvToTable', () => {
  const table = (text: string): ReturnType<typeof csvToTable> =>
    csvToTable(expectOk(parseCsv(text)));

  it('keys every record by the header', () => {
    expect(expectOk(table('id,option\r\n1,yes\r\n2,no\r\n'))).toEqual({
      header: ['id', 'option'],
      records: [
        { id: '1', option: 'yes' },
        { id: '2', option: 'no' },
      ],
    });
  });

  it('skips blank lines and accepts a header without records', () => {
    expect(expectOk(table('id\r\n\r\n1\r\n')).records).toEqual([{ id: '1' }]);
    expect(expectOk(table('id,name\r\n')).records).toEqual([]);
  });

  it('reports a ragged record with its physical line', () => {
    expect(table('a,b\r\n1,2\r\n"multi\nline",x\r\n3\r\n')).toEqual({
      ok: false,
      error: { line: 5, message: 'expected 2 cells, found 1' },
    });
  });

  it('rejects a missing header and a repeated column name', () => {
    expect(csvToTable([])).toEqual({
      ok: false,
      error: { line: 1, message: 'missing header row' },
    });
    const records: readonly CsvRecord[] = [{ line: 1, cells: ['id', 'id'] }];
    expect(csvToTable(records)).toEqual({
      ok: false,
      error: { line: 1, message: 'repeated column name "id"' },
    });
  });
});
