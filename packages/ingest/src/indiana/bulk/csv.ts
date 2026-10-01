/**
 * CSV in the dialect the Open States exporter writes with Python's `csv.DictWriter` (the `excel`
 * dialect): `,` separates cells, `"` quotes them, `""` is a literal quote, records end with CRLF
 * (LF and a lone CR are accepted too), and quoted cells may contain newlines. Text is UTF-8,
 * decoded by the caller; a leading BOM is ignored.
 */
import { err, ok, type Result } from '@just-us/shared';
import type { CsvSyntaxProblem } from './bulk-problems.js';

/** One record, with the 1-based physical line it starts on (quoted newlines make the two differ). */
export interface CsvRecord {
  readonly line: number;
  readonly cells: readonly string[];
}

/** A header-keyed table: every record has exactly the header's columns. */
export interface CsvTable {
  readonly header: readonly string[];
  readonly records: readonly Readonly<Record<string, string>>[];
}

const BYTE_ORDER_MARK = '﻿';
const CHARACTER_CODES = {
  comma: 0x2c,
  quote: 0x22,
  carriageReturn: 0x0d,
  lineFeed: 0x0a,
} as const;

/** Mutable state of one parse; lives only inside `parseCsv`. */
interface CsvCursor {
  position: number;
  line: number;
}

function isRecordEnd(code: number): boolean {
  return code === CHARACTER_CODES.carriageReturn || code === CHARACTER_CODES.lineFeed;
}

/** Advances past one record terminator (CRLF, LF or CR) at `cursor.position`. */
function skipRecordEnd(text: string, cursor: CsvCursor): void {
  const code = text.charCodeAt(cursor.position);
  cursor.position += 1;
  if (
    code === CHARACTER_CODES.carriageReturn &&
    text.charCodeAt(cursor.position) === CHARACTER_CODES.lineFeed
  ) {
    cursor.position += 1;
  }
  cursor.line += 1;
}

/** Reads a quoted cell starting at the opening quote; leaves the cursor after the closing quote. */
function readQuotedCell(text: string, cursor: CsvCursor): Result<string, CsvSyntaxProblem> {
  const startLine = cursor.line;
  cursor.position += 1;
  let value = '';
  let segmentStart = cursor.position;
  for (;;) {
    const quoteAt = text.indexOf('"', cursor.position);
    if (quoteAt === -1) {
      return err({ line: startLine, message: 'unterminated quoted cell' });
    }
    // Count the newlines inside the quoted part so later line numbers stay physical.
    for (let index = cursor.position; index < quoteAt; index += 1) {
      const code = text.charCodeAt(index);
      if (
        code === CHARACTER_CODES.lineFeed ||
        (code === CHARACTER_CODES.carriageReturn &&
          text.charCodeAt(index + 1) !== CHARACTER_CODES.lineFeed)
      ) {
        cursor.line += 1;
      }
    }
    if (text.charCodeAt(quoteAt + 1) === CHARACTER_CODES.quote) {
      value += `${text.slice(segmentStart, quoteAt)}"`;
      cursor.position = quoteAt + 2;
      segmentStart = cursor.position;
      continue;
    }
    value += text.slice(segmentStart, quoteAt);
    cursor.position = quoteAt + 1;
    return ok(value);
  }
}

/** Reads an unquoted cell up to the next comma or record end (a stray quote is literal, as in Python). */
function readUnquotedCell(text: string, cursor: CsvCursor): string {
  const start = cursor.position;
  while (cursor.position < text.length) {
    const code = text.charCodeAt(cursor.position);
    if (code === CHARACTER_CODES.comma || isRecordEnd(code)) {
      break;
    }
    cursor.position += 1;
  }
  return text.slice(start, cursor.position);
}

/**
 * Splits CSV text into records of cells. A blank line yields a record with no cells (Python's
 * reader does the same, and `csvToTable` skips it); a final record terminator does not start an
 * empty record. Errors carry the physical line: an unterminated quote reports the line its cell
 * starts on; a character other than a comma or a record end after a closing quote is rejected.
 */
export function parseCsv(text: string): Result<readonly CsvRecord[], CsvSyntaxProblem> {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
  const cursor: CsvCursor = { position: 0, line: 1 };
  const records: CsvRecord[] = [];
  while (cursor.position < source.length) {
    const recordLine = cursor.line;
    if (isRecordEnd(source.charCodeAt(cursor.position))) {
      skipRecordEnd(source, cursor);
      records.push({ line: recordLine, cells: [] });
      continue;
    }
    const cells: string[] = [];
    for (;;) {
      if (source.charCodeAt(cursor.position) === CHARACTER_CODES.quote) {
        const quoted = readQuotedCell(source, cursor);
        if (!quoted.ok) {
          return quoted;
        }
        cells.push(quoted.value);
        const next = source.charCodeAt(cursor.position);
        if (
          cursor.position < source.length &&
          next !== CHARACTER_CODES.comma &&
          !isRecordEnd(next)
        ) {
          return err({ line: cursor.line, message: 'unexpected character after a closing quote' });
        }
      } else {
        cells.push(readUnquotedCell(source, cursor));
      }
      if (cursor.position >= source.length) {
        break;
      }
      if (source.charCodeAt(cursor.position) === CHARACTER_CODES.comma) {
        cursor.position += 1;
        continue;
      }
      skipRecordEnd(source, cursor);
      break;
    }
    records.push({ line: recordLine, cells });
  }
  return ok(records);
}

/**
 * Turns parsed records into a header-keyed table. Record 1 is the header (non-empty, no repeated
 * names); blank records are skipped; every other record must have exactly `header.length` cells,
 * else a CsvSyntaxProblem with that record's line.
 */
export function csvToTable(records: readonly CsvRecord[]): Result<CsvTable, CsvSyntaxProblem> {
  const [headerRecord, ...dataRecords] = records;
  if (headerRecord === undefined || headerRecord.cells.length === 0) {
    return err({ line: headerRecord?.line ?? 1, message: 'missing header row' });
  }
  const header = headerRecord.cells;
  const repeated = header.find((name, index) => header.indexOf(name) !== index);
  if (repeated !== undefined) {
    return err({ line: headerRecord.line, message: `repeated column name "${repeated}"` });
  }
  const rows: Readonly<Record<string, string>>[] = [];
  for (const record of dataRecords) {
    if (record.cells.length === 0) {
      continue;
    }
    if (record.cells.length !== header.length) {
      return err({
        line: record.line,
        message: `expected ${header.length} cells, found ${record.cells.length}`,
      });
    }
    rows.push(Object.fromEntries(header.map((name, index) => [name, record.cells[index] ?? ''])));
  }
  return ok({ header, records: rows });
}
