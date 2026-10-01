import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Result } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { BULK_CSV_FILE_KEYS, bulkCsvEntryPath } from './bulk-csv-files.js';
import { readBulkCsvArchive } from './read-bulk-csv-archive.js';
import { readZipArchive } from './zip-archive.js';

function expectOk<Value, Problem>(result: Result<Value, Problem>): Value {
  if (!result.ok) {
    throw new Error(`expected Ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

/** The real, trimmed Indiana 2026 export (see zip-archive.test.ts for how it was written). */
const entries = expectOk(
  readZipArchive(
    new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', 'in-2026-csv-trimmed.zip'))),
  ),
);
const README = 'README';
const path = (suffix: string): string => bulkCsvEntryPath('IN', '2026', suffix);
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function withEntries(
  changes: Readonly<Record<string, string | Uint8Array | null>>,
): ReadonlyMap<string, Uint8Array> {
  const copy = new Map(entries);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) {
      copy.delete(name);
    } else {
      copy.set(name, typeof value === 'string' ? encode(value) : value);
    }
  }
  return copy;
}

/** A cell by column name. */
function cellOf(row: Readonly<Record<string, string>>, column: string): string | undefined {
  return row[column];
}

function readmeWith(field: string, value: string): string {
  const original = new TextDecoder().decode(entries.get(README));
  return original.replace(new RegExp(`${field}: [^\\n]*`), `${field}: ${value}`);
}

describe('bulkCsvEntryPath', () => {
  it('builds the exporter layout', () => {
    expect(bulkCsvEntryPath('IN', '2026', 'vote_people')).toBe('IN/2026/IN_2026_vote_people.csv');
  });
});

describe('readBulkCsvArchive', () => {
  it('parses the README of the real export', () => {
    const tables = expectOk(readBulkCsvArchive(entries));
    expect(tables.readme).toEqual({
      state: 'in',
      session: '2026',
      generatedAt: '2026-09-27T23:05:57.623Z',
      formatVersion: '2.1',
    });
  });

  it('parses every table the ingest reads', () => {
    const { tables } = expectOk(readBulkCsvArchive(entries));
    expect(Object.keys(tables)).toEqual([...BULK_CSV_FILE_KEYS]);
    // CSV order; the assembler sorts.
    expect(tables.bills?.records.map((bill) => cellOf(bill, 'identifier'))).toEqual([
      'SB 164',
      'HB 1032',
      'HB 1065',
    ]);
    expect(tables.bills?.header).toContain('jurisdiction');
    expect(tables.votes?.records).toHaveLength(7);
    expect(tables.votePeople?.records).toHaveLength(549);
    expect(tables.organizations?.records).toHaveLength(49);
    expect(tables.billSources?.header).toEqual(['id', 'note', 'url', 'bill_id']);
  });

  it('finds lower-case entry names too', () => {
    const lowerCased = new Map(
      [...entries].map(([name, bytes]) => [name.replace(/IN/g, 'in'), bytes]),
    );
    lowerCased.set(README, entries.get(README) ?? new Uint8Array());
    expect(expectOk(readBulkCsvArchive(lowerCased)).tables.votes?.records).toHaveLength(7);
  });

  it('rejects another state', () => {
    expect(readBulkCsvArchive(withEntries({ [README]: readmeWith('State', 'OH') }))).toEqual({
      ok: false,
      error: { kind: 'readme', message: 'state is OH, expected in' },
    });
  });

  it('rejects a format major version other than 2', () => {
    expect(
      readBulkCsvArchive(withEntries({ [README]: readmeWith('CSV Format Version', '3.0') })),
    ).toEqual({
      ok: false,
      error: { kind: 'readme', message: 'format version 3.0 is not supported (expected 2.x)' },
    });
  });

  it('rejects a missing README, a missing field and an unparseable Generated At', () => {
    expect(readBulkCsvArchive(withEntries({ [README]: null }))).toEqual({
      ok: false,
      error: { kind: 'readme', message: 'README is missing' },
    });
    expect(
      readBulkCsvArchive(withEntries({ [README]: 'Open States Data Export\n\nState: IN\n' })),
    ).toEqual({
      ok: false,
      error: { kind: 'readme', message: 'missing "Session"' },
    });
    expect(
      readBulkCsvArchive(withEntries({ [README]: readmeWith('Generated At', 'yesterday') })),
    ).toEqual({
      ok: false,
      error: { kind: 'readme', message: 'Generated At: not an ISO-8601 date-time' },
    });
  });

  it('requires bills.csv', () => {
    expect(readBulkCsvArchive(withEntries({ [path('bills')]: null }))).toEqual({
      ok: false,
      error: { kind: 'missing-file', file: 'IN/2026/IN_2026_bills.csv' },
    });
  });

  it('names the columns a table lacks', () => {
    const bills = 'id,identifier,title,classification,session_identifier\r\n';
    expect(readBulkCsvArchive(withEntries({ [path('bills')]: bills }))).toEqual({
      ok: false,
      error: {
        kind: 'missing-columns',
        file: 'IN/2026/IN_2026_bills.csv',
        columns: ['subject', 'organization_classification'],
      },
    });
  });

  it('reports invalid UTF-8 and CSV syntax errors with the file', () => {
    expect(
      readBulkCsvArchive(withEntries({ [path('bills')]: new Uint8Array([0x69, 0x64, 0xff]) })),
    ).toEqual({ ok: false, error: { kind: 'encoding', file: 'IN/2026/IN_2026_bills.csv' } });
    expect(
      readBulkCsvArchive(withEntries({ [path('organizations')]: 'id,classification\r\n"x' })),
    ).toEqual({
      ok: false,
      error: {
        kind: 'csv-syntax',
        file: 'IN/2026/IN_2026_organizations.csv',
        problem: { line: 2, message: 'unterminated quoted cell' },
      },
    });
  });

  it('treats absent votes as "votes not provided" and ignores orphaned vote tables', () => {
    const withoutVotes = withEntries({ [path('votes')]: null });
    const { tables } = expectOk(readBulkCsvArchive(withoutVotes));
    expect(tables.votes).toBeNull();
    expect(tables.votePeople).toBeNull();
    expect(tables.voteCounts).toBeNull();
    expect(tables.voteSources).toBeNull();
  });

  it('requires the vote tables whenever votes.csv is present', () => {
    expect(readBulkCsvArchive(withEntries({ [path('vote_people')]: null }))).toEqual({
      ok: false,
      error: { kind: 'missing-file', file: 'IN/2026/IN_2026_vote_people.csv' },
    });
  });

  it('allows the optional abstracts table to be absent', () => {
    const { tables } = expectOk(
      readBulkCsvArchive(withEntries({ [path('bill_abstracts')]: null })),
    );
    expect(tables.billAbstracts).toBeNull();
  });
});
