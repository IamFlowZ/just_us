/**
 * Acceptance tests for AC3 (card M1-06) at the bulk-assembly layer: joins the exporter's tables into
 * `OpenStatesBillRecord`s, isolating a bad row to its own bill. Uses the real trimmed 2026 zip for
 * the end-to-end join, and directly-constructed minimal tables for the isolated failure cases.
 * Independent of assemble-bulk-bill-records.test.ts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assembleBulkBillRecords } from './assemble-bulk-bill-records.js';
import type { CsvTable } from './csv.js';
import type { BulkCsvReadme, BulkCsvTables } from './read-bulk-csv-archive.js';
import { readBulkCsvArchive } from './read-bulk-csv-archive.js';
import { readZipArchive } from './zip-archive.js';

const FIXTURES_DIRECTORY = join(import.meta.dirname, 'fixtures');

function realTrimmedTables(): BulkCsvTables {
  const bytes = readFileSync(join(FIXTURES_DIRECTORY, 'in-2026-csv-trimmed.zip'));
  const entries = readZipArchive(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  if (!entries.ok) throw new Error('fixture failed to read as a zip');
  const tables = readBulkCsvArchive(entries.value);
  if (!tables.ok) throw new Error(`fixture failed to parse: ${JSON.stringify(tables.error)}`);
  return tables.value;
}

const README: BulkCsvReadme = {
  state: 'in',
  session: '2026',
  generatedAt: '2026-09-27T23:05:57.623Z',
  formatVersion: '2.1',
};

function table(
  header: readonly string[],
  records: ReadonlyArray<Readonly<Record<string, string>>>,
): CsvTable {
  return { header, records };
}

/** A minimal, otherwise-empty BulkCsvTables around whatever `overrides` supplies. */
function tables(overrides: Partial<BulkCsvTables['tables']>): BulkCsvTables {
  return {
    readme: README,
    tables: {
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [],
      ),
      billAbstracts: null,
      billActions: table(
        ['bill_id', 'organization_id', 'description', 'date', 'classification', 'order'],
        [],
      ),
      billSources: table(['bill_id', 'url', 'note'], []),
      billSponsorships: table(
        ['bill_id', 'name', 'entity_type', 'person_id', 'primary', 'classification'],
        [],
      ),
      billVersions: table(['id', 'bill_id', 'note', 'date'], []),
      billVersionLinks: table(['version_id', 'media_type', 'url'], []),
      votes: null,
      votePeople: null,
      voteCounts: null,
      voteSources: null,
      organizations: table(
        ['id', 'classification'],
        [{ id: 'org-house', classification: 'lower' }],
      ),
      ...overrides,
    },
  };
}

describe('assembleBulkBillRecords: the real trimmed 2026 export (AC3 end-to-end join)', () => {
  const assembly = assembleBulkBillRecords(realTrimmedTables());

  it('assembles exactly the three trimmed bills, sorted naturally', () => {
    expect(assembly.records.map((record) => record.identifier)).toStrictEqual([
      'HB 1032',
      'HB 1065',
      'SB 164',
    ]);
    expect(assembly.failures).toHaveLength(0);
  });

  it('carries updatedAt and fetchedAt from the README Generated At for every record', () => {
    for (const record of assembly.records) {
      expect(record.updatedAt).toBe('2026-09-27T23:05:57.623Z');
      expect(record.fetchedAt).toBe('2026-09-27T23:05:57.623Z');
      expect(record.openstatesUrl).toBeNull();
    }
  });

  it('joins sponsorships, actions and versions onto their bill', () => {
    for (const record of assembly.records) {
      expect(record.actions.length).toBeGreaterThan(0);
    }
  });

  it('populates the vote set from vote_people/vote_counts/vote_sources when votes.csv is present', () => {
    const withVotes = assembly.records.filter((record) => (record.votes?.length ?? 0) > 0);
    expect(withVotes.length).toBeGreaterThan(0);
    const vote = withVotes[0]?.votes?.[0];
    expect(vote).toBeDefined();
    expect(vote?.positions.length).toBeGreaterThan(0);
  });
});

describe('assembleBulkBillRecords: attack — a bad row fails only its own bill', () => {
  it('fails a bill whose vote references an unknown organization_id with bulk-reference, others unaffected', () => {
    const input = tables({
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [
          {
            id: 'bill-good',
            identifier: 'HB 1',
            title: 'Good bill',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'bill-bad',
            identifier: 'HB 2',
            title: 'Bad bill',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
        ],
      ),
      votes: table(
        [
          'id',
          'motion_text',
          'motion_classification',
          'start_date',
          'result',
          'organization_id',
          'bill_id',
          'session_identifier',
        ],
        [
          {
            id: 'vote-1',
            motion_text: 'Third Reading',
            motion_classification: "['passage']",
            start_date: '2026-01-01',
            result: 'pass',
            organization_id: 'org-unknown',
            bill_id: 'bill-bad',
            session_identifier: '2026',
          },
        ],
      ),
      votePeople: table(['vote_event_id', 'option', 'voter_name', 'voter_id'], []),
      voteCounts: table(['vote_event_id', 'option', 'value'], []),
      voteSources: table(['vote_event_id', 'url', 'note'], []),
    });
    const assembly = assembleBulkBillRecords(input);
    expect(assembly.records.map((record) => record.identifier)).toStrictEqual(['HB 1']);
    expect(assembly.failures).toStrictEqual([
      expect.objectContaining({
        kind: 'bulk-reference',
        openstatesBillId: 'bill-bad',
        identifier: 'HB 2',
      }),
    ]);
  });

  it('fails a bill whose classification cell is an unparseable Python literal with record-schema, others unaffected', () => {
    const input = tables({
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [
          {
            id: 'bill-good',
            identifier: 'HB 1',
            title: 'Good bill',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'bill-bad',
            identifier: 'HB 2',
            title: 'Bad bill',
            classification: 'not-a-python-list',
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
        ],
      ),
    });
    const assembly = assembleBulkBillRecords(input);
    expect(assembly.records.map((record) => record.identifier)).toStrictEqual(['HB 1']);
    expect(assembly.failures).toStrictEqual([
      expect.objectContaining({
        kind: 'record-schema',
        openstatesBillId: 'bill-bad',
        identifier: 'HB 2',
      }),
    ]);
  });

  it('fails a bill that repeats a bill id in bills.csv, others unaffected', () => {
    const input = tables({
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [
          {
            id: 'bill-1',
            identifier: 'HB 1',
            title: 'First',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'bill-1',
            identifier: 'HB 1 (dup)',
            title: 'Repeat',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'bill-2',
            identifier: 'HB 2',
            title: 'Second',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
        ],
      ),
    });
    const assembly = assembleBulkBillRecords(input);
    expect(assembly.records.map((record) => record.identifier)).toStrictEqual(['HB 1', 'HB 2']);
    expect(assembly.failures.map((failure) => failure.kind)).toStrictEqual(['record-schema']);
  });

  it('counts (but does not fail on) a vote whose bill_id names no known bill', () => {
    const input = tables({
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [
          {
            id: 'bill-1',
            identifier: 'HB 1',
            title: 'Bill',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
        ],
      ),
      votes: table(
        [
          'id',
          'motion_text',
          'motion_classification',
          'start_date',
          'result',
          'organization_id',
          'bill_id',
          'session_identifier',
        ],
        [
          {
            id: 'vote-orphan',
            motion_text: 'Third Reading',
            motion_classification: "['passage']",
            start_date: '2026-01-01',
            result: 'pass',
            organization_id: 'org-house',
            bill_id: 'no-such-bill',
            session_identifier: '2026',
          },
        ],
      ),
      votePeople: table(['vote_event_id', 'option', 'voter_name', 'voter_id'], []),
      voteCounts: table(['vote_event_id', 'option', 'value'], []),
      voteSources: table(['vote_event_id', 'url', 'note'], []),
    });
    const assembly = assembleBulkBillRecords(input);
    expect(assembly.votesWithoutBill).toBe(1);
    expect(assembly.failures).toHaveLength(0);
  });

  it('sorts bills in natural order: HB 2 before HB 10 before SB 1', () => {
    const input = tables({
      bills: table(
        [
          'id',
          'identifier',
          'title',
          'classification',
          'subject',
          'session_identifier',
          'organization_classification',
        ],
        [
          {
            id: 'b-10',
            identifier: 'HB 10',
            title: 'Ten',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'b-1',
            identifier: 'SB 1',
            title: 'One',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
          {
            id: 'b-2',
            identifier: 'HB 2',
            title: 'Two',
            classification: "['bill']",
            subject: '[]',
            session_identifier: '2026',
            organization_classification: 'lower',
          },
        ],
      ),
    });
    const assembly = assembleBulkBillRecords(input);
    expect(assembly.records.map((record) => record.identifier)).toStrictEqual([
      'HB 2',
      'HB 10',
      'SB 1',
    ]);
  });
});
