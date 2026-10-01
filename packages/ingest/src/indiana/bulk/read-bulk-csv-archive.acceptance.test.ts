/**
 * Acceptance tests for the bulk-adapter adversarial cases (card M1-06 attack list): "a zip entry
 * missing" and "uppercase/lowercase state codes." Uses the real recorded zip fixtures under
 * bulk/fixtures/ where possible (the real 2026 export's README and paths both use uppercase "IN",
 * per the card's implementation-log deviation), independent of read-bulk-csv-archive.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BULK_CSV_FILES, bulkCsvEntryPath } from './bulk-csv-files.js';
import { readBulkCsvArchive } from './read-bulk-csv-archive.js';
import { readZipArchive } from './zip-archive.js';

const FIXTURES_DIRECTORY = join(import.meta.dirname, 'fixtures');

function zipEntries(fileName: string): ReadonlyMap<string, Uint8Array> {
  const bytes = readFileSync(join(FIXTURES_DIRECTORY, fileName));
  const result = readZipArchive(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!result.ok) {
    throw new Error(`fixture ${fileName} did not read as a zip: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

const BILLS_CSV_HEADER =
  'id,identifier,title,classification,subject,session_identifier,organization_classification\n';
const BILLS_CSV_ROW = "ocd-bill/1,HB 1001,A bill,['bill'],[],2026,lower\n";
const ORGANIZATIONS_CSV = 'id,classification\norg-1,lower\n';

function minimalReadme(state: string): string {
  return `Open States Data Export\n\nState: ${state}\nSession: 2026\nGenerated At: 2026-09-27 23:05:57.623328\nCSV Format Version: 2.1\n`;
}

/** A minimal but format-valid archive (bills.csv, bill_actions.csv, bill_sources.csv, bill_sponsorships.csv, bill_versions.csv, bill_version_links.csv, organizations.csv all empty-but-present except bills/organizations), at the given state spelling. */
function minimalEntries(input: {
  readonly readmeState: string;
  readonly pathState: string;
}): ReadonlyMap<string, Uint8Array> {
  const path = (suffix: string): string => bulkCsvEntryPath(input.pathState, '2026', suffix);
  const emptyWithHeader = (header: string): Uint8Array => encode(`${header}\n`);
  return new Map<string, Uint8Array>([
    ['README', encode(minimalReadme(input.readmeState))],
    [path(BULK_CSV_FILES.bills.suffix), encode(BILLS_CSV_HEADER + BILLS_CSV_ROW)],
    [
      path(BULK_CSV_FILES.billActions.suffix),
      emptyWithHeader('bill_id,organization_id,description,date,classification,order'),
    ],
    [path(BULK_CSV_FILES.billSources.suffix), emptyWithHeader('bill_id,url,note')],
    [
      path(BULK_CSV_FILES.billSponsorships.suffix),
      emptyWithHeader('bill_id,name,entity_type,person_id,primary,classification'),
    ],
    [path(BULK_CSV_FILES.billVersions.suffix), emptyWithHeader('id,bill_id,note,date')],
    [path(BULK_CSV_FILES.billVersionLinks.suffix), emptyWithHeader('version_id,media_type,url')],
    [path(BULK_CSV_FILES.organizations.suffix), encode(ORGANIZATIONS_CSV)],
  ]);
}

describe('readBulkCsvArchive: the real trimmed 2026 export (uppercase IN throughout)', () => {
  it('parses the README and every required table from the real archive', () => {
    const result = readBulkCsvArchive(zipEntries('in-2026-csv-trimmed.zip'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.readme).toStrictEqual({
      state: 'in',
      session: '2026',
      generatedAt: '2026-09-27T23:05:57.623Z',
      formatVersion: '2.1',
    });
    expect(result.value.tables.bills).not.toBeNull();
    expect(result.value.tables.votes).not.toBeNull();
    expect(result.value.tables.organizations).not.toBeNull();
  });

  it('parses the deflated copy identically', () => {
    const result = readBulkCsvArchive(zipEntries('in-2026-csv-trimmed-deflated.zip'));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.readme.session).toBe('2026');
    expect(result.value.tables.bills?.records.length).toBeGreaterThan(0);
  });
});

describe('readBulkCsvArchive: attack — a zip entry (a required CSV) is missing', () => {
  it('reports missing-file (bills.csv) for the real README-only fixture', () => {
    const result = readBulkCsvArchive(zipEntries('in-2026-csv-readme-only.zip'));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toStrictEqual({
      kind: 'missing-file',
      file: 'IN/2026/IN_2026_bills.csv',
    });
  });

  it('reports missing-file for a with-votes file (vote_people.csv) present votes.csv but absent voters', () => {
    const entries = new Map(minimalEntries({ readmeState: 'IN', pathState: 'IN' }));
    entries.set(
      bulkCsvEntryPath('IN', '2026', BULK_CSV_FILES.votes.suffix),
      encode(
        'id,motion_text,motion_classification,start_date,result,organization_id,bill_id,session_identifier\n',
      ),
    );
    // vote_people.csv, vote_counts.csv and vote_sources.csv are deliberately left out.
    const result = readBulkCsvArchive(entries);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('missing-file');
  });

  it('treats an absent votes.csv as optional: existing votes stay untouched, not a format error', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'IN', pathState: 'IN' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.tables.votes).toBeNull();
    expect(result.value.tables.votePeople).toBeNull();
  });
});

describe('readBulkCsvArchive: attack — uppercase/lowercase state codes', () => {
  it('finds every table when both the README and the entry paths use uppercase "IN"', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'IN', pathState: 'IN' }));
    expect(result.ok).toBe(true);
  });

  it('finds every table when both the README and the entry paths use lowercase "in"', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'in', pathState: 'in' }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.readme.state).toBe('in');
  });

  it('falls back to a lowercase path when the README says "IN" but the archive paths are lowercase', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'IN', pathState: 'in' }));
    expect(result.ok).toBe(true);
  });

  it('falls back to an uppercase path when the README says "in" but the archive paths are uppercase', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'in', pathState: 'IN' }));
    expect(result.ok).toBe(true);
  });

  it('is case-insensitive when validating the README state against the expected value ("in")', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'In', pathState: 'In' }));
    expect(result.ok).toBe(true);
  });

  it('rejects a state other than Indiana', () => {
    const result = readBulkCsvArchive(minimalEntries({ readmeState: 'OH', pathState: 'OH' }));
    expect(result).toStrictEqual({
      ok: false,
      error: { kind: 'readme', message: 'state is OH, expected in' },
    });
  });
});

describe('readBulkCsvArchive: README and column validation', () => {
  it('rejects a format major version other than 2', () => {
    const entries = new Map<string, Uint8Array>([
      [
        'README',
        encode(
          'Open States Data Export\n\nState: IN\nSession: 2026\nGenerated At: 2026-09-27 23:05:57.623328\nCSV Format Version: 3.0\n',
        ),
      ],
    ]);
    const result = readBulkCsvArchive(entries);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('readme');
  });

  it('rejects a README missing entirely', () => {
    const result = readBulkCsvArchive(new Map());
    expect(result).toStrictEqual({
      ok: false,
      error: { kind: 'readme', message: 'README is missing' },
    });
  });

  it('reports missing-columns when a required column is absent from a present table', () => {
    const entries = new Map(minimalEntries({ readmeState: 'IN', pathState: 'IN' }));
    entries.set(
      bulkCsvEntryPath('IN', '2026', BULK_CSV_FILES.bills.suffix),
      encode('id,identifier,title\nocd-bill/1,HB 1001,A bill\n'),
    );
    const result = readBulkCsvArchive(entries);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toStrictEqual({
      kind: 'missing-columns',
      file: 'IN/2026/IN_2026_bills.csv',
      columns: ['classification', 'subject', 'session_identifier', 'organization_classification'],
    });
  });
});
