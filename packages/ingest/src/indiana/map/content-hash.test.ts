import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assembleBulkBillRecords } from '../bulk/assemble-bulk-bill-records.js';
import { readBulkCsvArchive } from '../bulk/read-bulk-csv-archive.js';
import { readZipArchive } from '../bulk/zip-archive.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord, OpenStatesVoteRecord } from '../records/bill-record.js';
import {
  BULK_TRIMMED_ARCHIVE_PATH,
  RECORDED_AT,
  RECORDED_BILL_IDENTIFIERS,
  recordedBill,
} from '../test-support/recorded-fixtures.js';
import { computeVoteContentSha256 } from './content-hash.js';

function bulkRecords(): readonly OpenStatesBillRecord[] {
  const entries = readZipArchive(new Uint8Array(readFileSync(BULK_TRIMMED_ARCHIVE_PATH)));
  if (!entries.ok) {
    throw new Error('trimmed bulk fixture is not a readable zip');
  }
  const tables = readBulkCsvArchive(entries.value);
  if (!tables.ok) {
    throw new Error('trimmed bulk fixture is not the CSV export format');
  }
  return assembleBulkBillRecords(tables.value).records;
}

interface VotePair {
  readonly billSourceId: string;
  readonly api: OpenStatesVoteRecord;
  readonly bulk: OpenStatesVoteRecord;
}

function recordedVotePairs(): readonly VotePair[] {
  const bulkByBill = new Map(bulkRecords().map((record) => [record.openstatesBillId, record]));
  return RECORDED_BILL_IDENTIFIERS.flatMap((identifier) => {
    const api = toBillRecordFromApi(recordedBill(identifier), RECORDED_AT);
    const bulk = bulkByBill.get(api.openstatesBillId);
    return (api.votes ?? []).map((vote): VotePair => {
      const twin = bulk?.votes?.find(
        (candidate) => candidate.openstatesVoteId === vote.openstatesVoteId,
      );
      if (twin === undefined) {
        throw new Error(`bulk fixture lacks vote ${vote.openstatesVoteId}`);
      }
      return { billSourceId: api.openstatesBillId, api: vote, bulk: twin };
    });
  });
}

describe('computeVoteContentSha256', () => {
  const pairs = recordedVotePairs();

  it('covers all seven recorded votes of HB 1065, HB 1032 and SB 164', () => {
    expect(pairs).toHaveLength(7);
  });

  it('hashes the API record and the bulk record of each vote identically', () => {
    for (const pair of pairs) {
      expect(computeVoteContentSha256(pair.bulk, pair.billSourceId)).toBe(
        computeVoteContentSha256(pair.api, pair.billSourceId),
      );
    }
  });

  it('does so although the adapters order counts and positions differently', () => {
    const differentlyOrdered = pairs.filter(
      (pair) =>
        JSON.stringify(pair.api.counts) !== JSON.stringify(pair.bulk.counts) ||
        JSON.stringify(pair.api.positions) !== JSON.stringify(pair.bulk.positions),
    );
    expect(differentlyOrdered.length).toBeGreaterThan(0);
  });

  it('is a 64-hex sha256', () => {
    const [first] = pairs;
    expect(
      first === undefined ? '' : computeVoteContentSha256(first.api, first.billSourceId),
    ).toMatch(/^[0-9a-f]{64}$/);
  });

  it('changes when a position, the result, the motion text or the bill changes (synthetic edits)', () => {
    const hb1065Senate = pairs.find(
      (pair) => pair.api.motionText === 'HB 1065 - Niemeyer - 3rd Reading',
    );
    if (hb1065Senate === undefined) {
      throw new Error('fixture lost HB 1065 roll call 231');
    }
    const { api, billSourceId } = hb1065Senate;
    const original = computeVoteContentSha256(api, billSourceId);
    const [firstPosition, ...otherPositions] = api.positions;
    if (firstPosition === undefined) {
      throw new Error('fixture lost positions');
    }
    const flipped: OpenStatesVoteRecord = {
      ...api,
      positions: [
        { ...firstPosition, option: firstPosition.option === 'yes' ? 'no' : 'yes' },
        ...otherPositions,
      ],
    };
    expect(computeVoteContentSha256(flipped, billSourceId)).not.toBe(original);
    expect(computeVoteContentSha256({ ...api, result: 'fail' }, billSourceId)).not.toBe(original);
    expect(
      computeVoteContentSha256({ ...api, motionText: `${api.motionText} ` }, billSourceId),
    ).not.toBe(original);
    expect(computeVoteContentSha256(api, 'ocd-bill/9cf1f4e2-3858-43bf-9d41-b1948e06eb99')).not.toBe(
      original,
    );
  });

  it('ignores the upstream vote id and raw payload, which regenerate', () => {
    const [first] = pairs;
    if (first === undefined) {
      throw new Error('no recorded votes');
    }
    const regenerated: OpenStatesVoteRecord = {
      ...first.api,
      openstatesVoteId: 'ocd-vote/00000000-0000-0000-0000-000000000000',
      raw: { adapter: 'openstates-api-v3', payload: {} },
    };
    expect(computeVoteContentSha256(regenerated, first.billSourceId)).toBe(
      computeVoteContentSha256(first.api, first.billSourceId),
    );
  });
});
