import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assembleBulkBillRecords } from '../bulk/assemble-bulk-bill-records.js';
import { readBulkCsvArchive } from '../bulk/read-bulk-csv-archive.js';
import { readZipArchive } from '../bulk/zip-archive.js';
import { summarizeVoteCounts } from '../map/map-vote.js';
import { BULK_TRIMMED_ARCHIVE_PATH, recordedBill } from '../test-support/recorded-fixtures.js';
import { toVoteRecordFromApi } from './api-bill-record.js';
import type { OpenStatesVoteRecord } from './bill-record.js';
import { readSourceCountedTotal } from './stored-vote-counts.js';

/** The recorded SB 164 votes, from the API. */
function apiVotes(): readonly OpenStatesVoteRecord[] {
  return recordedBill('SB 164').votes.map(toVoteRecordFromApi);
}

/** The recorded SB 164 votes, from the trimmed real bulk export. */
function bulkVotes(): readonly OpenStatesVoteRecord[] {
  const entries = readZipArchive(new Uint8Array(readFileSync(BULK_TRIMMED_ARCHIVE_PATH)));
  if (!entries.ok) {
    throw new Error('the trimmed archive is a readable zip');
  }
  const tables = readBulkCsvArchive(entries.value);
  if (!tables.ok) {
    throw new Error('the trimmed archive is a CSV export');
  }
  const record = assembleBulkBillRecords(tables.value).records.find(
    (candidate) => candidate.identifier === 'SB 164',
  );
  if (record?.votes == null) {
    throw new Error('SB 164 and its votes are in the trimmed archive');
  }
  return record.votes;
}

describe('readSourceCountedTotal', () => {
  it("reads back exactly the mapper's countedTotal from the API and the bulk envelopes", () => {
    for (const vote of [...apiVotes(), ...bulkVotes()]) {
      expect(readSourceCountedTotal(JSON.parse(JSON.stringify(vote.raw)))).toBe(
        summarizeVoteCounts(vote).countedTotal,
      );
    }
    // House roll call 344: 88 + 3 + 2 + 7 printed names.
    expect(apiVotes().map((vote) => readSourceCountedTotal(vote.raw))).toContain(100);
  });

  it('is 0 when the source gave no counts, never a tally of the printed names', () => {
    const [event] = recordedBill('SB 164').votes;
    if (event === undefined) {
      throw new Error('SB 164 has votes');
    }
    const withoutCounts = toVoteRecordFromApi({ ...event, counts: [] });
    expect(withoutCounts.positions.length).toBeGreaterThan(0);
    expect(readSourceCountedTotal(withoutCounts.raw)).toBe(0);
  });

  it('is null for anything that is not a vote envelope we wrote', () => {
    expect(readSourceCountedTotal(null)).toBeNull();
    expect(readSourceCountedTotal({ adapter: 'openstates-api-v3', payload: {} })).toBeNull();
    expect(
      readSourceCountedTotal({
        adapter: 'openstates-api-v3',
        payload: { counts: [{ value: -1 }] },
      }),
    ).toBeNull();
    expect(
      readSourceCountedTotal({
        adapter: 'openstates-bulk-csv-2',
        payload: { counts: [{ value: '4.0' }] },
      }),
    ).toBeNull();
    expect(
      readSourceCountedTotal({ adapter: 'openstates-bulk-csv-3', payload: { counts: [] } }),
    ).toBeNull();
    expect(
      readSourceCountedTotal({
        adapter: 'openstates-bulk-csv-2',
        payload: { counts: [{ value: '99999999999999999999' }] },
      }),
    ).toBeNull();
  });
});
