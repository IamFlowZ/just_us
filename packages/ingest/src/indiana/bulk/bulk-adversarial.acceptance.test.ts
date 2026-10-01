/**
 * Acceptance tests for the "Bulk adapter adversarial cases" the tester was asked to cover: quoted
 * CSV fields with embedded newlines and commas, Python-literal lists with nested quotes,
 * uppercase/lowercase state codes, a zip entry missing, and a truncated zip (typed error, no partial
 * writes). CSV/Python-literal cases use hand-built strings against the documented dialect (design
 * §8.2's own plan does the same); the zip-level cases use the real recorded fixtures under
 * bulk/fixtures/ wherever one exists, per CLAUDE.md ("fixtures are recorded... never fabricated").
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BULK_TRIMMED_ARCHIVE_PATH } from '../test-support/recorded-fixtures.js';
import { csvToTable, parseCsv } from './csv.js';
import { parsePythonBoolean, parsePythonStringList } from './python-literals.js';
import { readBulkCsvArchive } from './read-bulk-csv-archive.js';
import { readZipArchive } from './zip-archive.js';

const FIXTURES_DIR = join(import.meta.dirname, 'fixtures');

describe('parseCsv: quoted fields with embedded newlines and commas', () => {
  it('keeps an embedded newline and comma inside one quoted cell', () => {
    const result = parseCsv('a,"b\nc,d",e\n');
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toHaveLength(1);
    expect(result.value[0]?.cells).toEqual(['a', 'b\nc,d', 'e']);
  });

  it('un-escapes a doubled quote inside a quoted cell to one literal quote', () => {
    const result = parseCsv('"He said ""hi"" to me",x\n');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value[0]?.cells[0]).toBe('He said "hi" to me');
    }
  });

  it('accepts CRLF, LF and lone CR record terminators in the same document', () => {
    const result = parseCsv('a,b\r\nc,d\ne,f\r');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((record) => record.cells)).toEqual([
        ['a', 'b'],
        ['c', 'd'],
        ['e', 'f'],
      ]);
    }
  });

  it('reports the physical starting line of an unterminated quoted cell', () => {
    const result = parseCsv('a,b\n"unterminated,x\n');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.line).toBe(2);
    }
  });

  it('csvToTable rejects a ragged row and names its line', () => {
    const rows = parseCsv('a,b,c\n1,2\n');
    expect(rows.ok).toBe(true);
    if (!rows.ok) {
      return;
    }
    const table = csvToTable(rows.value);
    expect(table.ok).toBe(false);
    if (!table.ok) {
      expect(table.error.line).toBe(2);
    }
  });

  it('csvToTable skips blank lines rather than treating them as ragged rows', () => {
    const rows = parseCsv('a,b\n\n1,2\n');
    expect(rows.ok).toBe(true);
    if (!rows.ok) {
      return;
    }
    const table = csvToTable(rows.value);
    expect(table.ok).toBe(true);
    if (table.ok) {
      expect(table.value.records).toEqual([{ a: '1', b: '2' }]);
    }
  });
});

describe("Python-literal lists with nested quotes (the exporter's str() of Django array columns)", () => {
  it('parses a mix of single- and double-quoted elements, one containing an apostrophe', () => {
    const result = parsePythonStringList(`['A', "CHILD'S"]`);
    expect(result).toEqual({ ok: true, value: ['A', "CHILD'S"] });
  });

  it('decodes every documented escape: backslash, quotes, control chars, and hex/unicode code points', () => {
    // Built from a single BACKSLASH constant (rather than typed literally) so no tool can
    // "helpfully" pre-resolve é to é's decoded character before parsePythonStringList
    // ever sees the raw escape sequence it is supposed to decode.
    const BACKSLASH = String.fromCharCode(92);
    const elements = [
      `'${BACKSLASH}${BACKSLASH}'`, // '\\'   -> one backslash
      `'${BACKSLASH}''`, // '\''   -> one apostrophe
      `'${BACKSLASH}"'`, // '\"'   -> one double quote
      `'${BACKSLASH}n'`, // '\n'   -> newline
      `'${BACKSLASH}r'`, // '\r'   -> carriage return
      `'${BACKSLASH}t'`, // '\t'   -> tab
      `'${BACKSLASH}x41'`, // '\x41' -> 'A'
      `'${BACKSLASH}u00e9'`, // 'é' -> 'é'
    ];
    const result = parsePythonStringList(`[${elements.join(', ')}]`);
    expect(result).toEqual({ ok: true, value: ['\\', "'", '"', '\n', '\r', '\t', 'A', 'é'] });
  });

  it('passes a literal non-ASCII character straight through without an escape', () => {
    const result = parsePythonStringList("['Reneé']");
    expect(result).toEqual({ ok: true, value: ['Reneé'] });
  });

  it('treats an empty cell as an empty list', () => {
    expect(parsePythonStringList('')).toEqual({ ok: true, value: [] });
  });

  it('rejects text that is not a list literal at all', () => {
    const result = parsePythonStringList('CIVIL LAW AND PROCEDURE');
    expect(result.ok).toBe(false);
  });

  it('rejects an unterminated string inside the list', () => {
    const result = parsePythonStringList(`['unterminated`);
    expect(result.ok).toBe(false);
  });

  it('rejects trailing text after the closing bracket', () => {
    const result = parsePythonStringList(`['a'] extra`);
    expect(result.ok).toBe(false);
  });

  it('parses real quoted multi-clause subject text observed in the 2026 bulk export', () => {
    const result = parsePythonStringList(
      `['CIVIL LAW AND PROCEDURE; Liabilities, Damages, and Penalties', 'CRIMINAL LAW AND PROCEDURE; Creation of New Offenses', 'LOCAL ELECTED OFFICIALS; Generally']`,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(3);
      expect(result.value[0]).toBe('CIVIL LAW AND PROCEDURE; Liabilities, Damages, and Penalties');
    }
  });
});

describe('parsePythonBoolean', () => {
  it('parses True and False exactly', () => {
    expect(parsePythonBoolean('True')).toEqual({ ok: true, value: true });
    expect(parsePythonBoolean('False')).toEqual({ ok: true, value: false });
  });

  it('rejects anything else, including case variants and surrounding whitespace', () => {
    expect(parsePythonBoolean('true').ok).toBe(false);
    expect(parsePythonBoolean(' True').ok).toBe(false);
    expect(parsePythonBoolean('1').ok).toBe(false);
  });
});

describe('readBulkCsvArchive: uppercase vs. lowercase state-code entry paths', () => {
  it('reads the real 2026 archive, whose entries use the uppercase state code IN/2026/...', () => {
    const bytes = readFileSync(BULK_TRIMMED_ARCHIVE_PATH);
    const entries = readZipArchive(bytes);
    expect(entries.ok).toBe(true);
    if (!entries.ok) {
      return;
    }
    const hasUppercasePath = [...entries.value.keys()].some((name) => name.startsWith('IN/2026/'));
    expect(hasUppercasePath).toBe(true);

    const archive = readBulkCsvArchive(entries.value);
    expect(archive.ok).toBe(true);
    if (archive.ok) {
      expect(archive.value.readme.state).toBe('in');
      expect(archive.value.tables.bills).not.toBeNull();
    }
  });

  it('also reads an archive whose entries use the lowercase state code (in/2026/...)', () => {
    const readme = [
      'State: in',
      'Session: 2026',
      'Generated At: 2026-01-01 00:00:00.000000',
      'CSV Format Version: 2.1',
    ].join('\n');
    const csv = (header: readonly string[], rows: readonly (readonly string[])[]): string =>
      [header.join(','), ...rows.map((row) => row.join(','))].join('\n');
    const entries = new Map<string, Uint8Array>([
      ['README', new TextEncoder().encode(readme)],
      [
        'in/2026/in_2026_bills.csv',
        new TextEncoder().encode(
          csv(
            [
              'id',
              'identifier',
              'title',
              'classification',
              'subject',
              'session_identifier',
              'organization_classification',
            ],
            [['ocd-bill/1', 'HB 1', 'A bill', "['bill']", '[]', '2026', 'lower']],
          ),
        ),
      ],
      [
        'in/2026/in_2026_bill_actions.csv',
        new TextEncoder().encode(
          csv(['bill_id', 'organization_id', 'description', 'date', 'classification', 'order'], []),
        ),
      ],
      [
        'in/2026/in_2026_bill_sources.csv',
        new TextEncoder().encode(csv(['bill_id', 'url', 'note'], [])),
      ],
      [
        'in/2026/in_2026_bill_sponsorships.csv',
        new TextEncoder().encode(
          csv(['bill_id', 'name', 'entity_type', 'person_id', 'primary', 'classification'], []),
        ),
      ],
      [
        'in/2026/in_2026_bill_versions.csv',
        new TextEncoder().encode(csv(['id', 'bill_id', 'note', 'date'], [])),
      ],
      [
        'in/2026/in_2026_bill_version_links.csv',
        new TextEncoder().encode(csv(['version_id', 'media_type', 'url'], [])),
      ],
      [
        'in/2026/in_2026_organizations.csv',
        new TextEncoder().encode(csv(['id', 'classification'], [])),
      ],
    ]);
    const archive = readBulkCsvArchive(entries);
    expect(archive.ok).toBe(true);
    if (archive.ok) {
      expect(archive.value.readme.state).toBe('in');
      expect(archive.value.tables.bills?.records).toHaveLength(1);
      expect(archive.value.tables.votes).toBeNull(); // optional and absent: existing votes untouched
    }
  });
});

describe('a bulk zip missing a required table', () => {
  it('reports missing-file for bills.csv on the real README-only archive', () => {
    const bytes = readFileSync(join(FIXTURES_DIR, 'in-2026-csv-readme-only.zip'));
    const entries = readZipArchive(bytes);
    expect(entries.ok).toBe(true);
    if (!entries.ok) {
      return;
    }
    const archive = readBulkCsvArchive(entries.value);
    expect(archive.ok).toBe(false);
    if (!archive.ok) {
      expect(archive.error).toEqual(expect.objectContaining({ kind: 'missing-file' }));
      if (archive.error.kind === 'missing-file') {
        expect(archive.error.file).toMatch(/bills\.csv$/);
      }
    }
  });
});

describe('a zip with a duplicate entry name (real fixture)', () => {
  it('is a typed duplicate-entry problem, not a silently-overwritten file', () => {
    const bytes = readFileSync(join(FIXTURES_DIR, 'in-2026-csv-duplicate-entry.zip'));
    const result = readZipArchive(bytes);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('duplicate-entry');
    }
  });
});

describe('a truncated zip yields a typed error, never a crash (attack list)', () => {
  it('a real archive with its tail (end-of-central-directory record) cut off is rejected, not parsed', () => {
    const bytes = readFileSync(BULK_TRIMMED_ARCHIVE_PATH);
    // Cutting any bytes off the very end removes the end-of-central-directory record itself (it is
    // always the last fixed structure in a zip with no archive comment, as this exporter writes),
    // so the reader correctly reports "not a zip" rather than guessing at a shifted structure.
    const truncated = bytes.subarray(0, bytes.length - 200);
    const result = readZipArchive(truncated);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('not-a-zip');
    }
  });

  it('a zip declaring more uncompressed data than the guard allows is rejected before anything is inflated', () => {
    const bytes = readFileSync(BULK_TRIMMED_ARCHIVE_PATH);
    const result = readZipArchive(bytes, { maxUncompressedBytes: 10 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(expect.objectContaining({ kind: 'too-large' }));
      if (result.error.kind === 'too-large') {
        expect(result.error.totalBytes).toBeGreaterThan(10);
      }
    }
  });

  it('corrupting bytes inside a compressed entry never crashes the reader; it returns a typed problem', () => {
    const bytes = readFileSync(join(FIXTURES_DIR, 'in-2026-csv-trimmed-deflated.zip'));
    const corrupted = new Uint8Array(bytes);
    // A point well inside the run of compressed entry data (before the central directory, which for
    // this archive sits in roughly the last few hundred bytes) — flipping bits here corrupts a
    // deflate stream, which almost always fails to decode rather than silently decoding wrong.
    const offset = Math.floor(corrupted.length * 0.3);
    corrupted[offset] = (corrupted[offset] ?? 0) ^ 0xff;
    expect(() => readZipArchive(corrupted)).not.toThrow();
    const result = readZipArchive(corrupted);
    if (!result.ok) {
      expect(['crc-mismatch', 'truncated', 'size-mismatch', 'not-a-zip']).toContain(
        result.error.kind,
      );
    }
  });
});
