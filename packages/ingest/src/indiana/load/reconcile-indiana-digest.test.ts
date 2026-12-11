import { describe, expect, it } from 'vitest';
import { mapBillRecord } from '../map/map-bill.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import { RECORDED_AT, recordedBills } from '../test-support/recorded-fixtures.js';
import { latestVersionKey } from './reconcile-indiana-digest.js';

function sb2Versions() {
  const bill = recordedBills('updated-since').find((candidate) => candidate.identifier === 'SB 2');
  if (bill === undefined) {
    throw new Error('the updated-since page lost SB 2');
  }
  const mapped = mapBillRecord(toBillRecordFromApi(bill, RECORDED_AT), {
    sessionId: '11111111-1111-4111-8111-111111111111',
    sessionIdentifier: '2026',
    directory: buildVoterDirectory([]),
    previous: NO_PREVIOUS_RESOLUTIONS,
  });
  if (!mapped.ok) {
    throw new Error(mapped.error.message);
  }
  return mapped.value.versions;
}

describe('latestVersionKey', () => {
  it('picks the highest sequence: the enrolled print of SB 2, listed first upstream', () => {
    expect(latestVersionKey(sb2Versions())).toBe('SB0002.06.ENRH');
  });

  it('does not depend on the input order', () => {
    const versions = sb2Versions();
    expect(latestVersionKey(versions.toReversed())).toBe('SB0002.06.ENRH');
    expect(latestVersionKey([...versions.slice(2), ...versions.slice(0, 2)])).toBe(
      'SB0002.06.ENRH',
    );
  });

  it('is null for a bill without versions', () => {
    expect(latestVersionKey([])).toBeNull();
  });
});
