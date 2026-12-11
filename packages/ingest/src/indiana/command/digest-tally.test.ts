import { describe, expect, it } from 'vitest';
import { type BillBundle, mapBillRecord } from '../map/map-bill.js';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import { RECORDED_AT, recordedBill } from '../test-support/recorded-fixtures.js';
import {
  DIGEST_AMBIGUOUS_LOG_MESSAGE,
  DIGEST_NOTE_UNRECOGNISED_LOG_MESSAGE,
  digestCountsOf,
  digestWarnings,
  dryRunDigestCounts,
} from './digest-tally.js';

/** Recorded HB 1065 with its real digest abstract re-noted (as if Open States renamed the note). */
function hb1065WithNote(note: string): BillBundle {
  const bill = recordedBill('HB 1065');
  const mapped = mapBillRecord(
    toBillRecordFromApi(
      { ...bill, abstracts: bill.abstracts.map((abstract) => ({ ...abstract, note })) },
      RECORDED_AT,
    ),
    {
      sessionId: '11111111-1111-4111-8111-111111111111',
      sessionIdentifier: '2026',
      directory: buildVoterDirectory([]),
      previous: NO_PREVIOUS_RESOLUTIONS,
    },
  );
  if (!mapped.ok) {
    throw new Error(mapped.error.message);
  }
  return mapped.value;
}

describe('a bill whose abstract has a note other than Digest (M2-11 review)', () => {
  const bundle = hb1065WithNote('Synopsis');

  it('maps to no digest with an abstract-not-digest issue naming the bill and the note only', () => {
    expect(bundle.digest).toEqual({ kind: 'absent', reason: 'no-abstract' });
    expect(bundle.issues.filter((issue) => issue.kind === 'abstract-not-digest')).toEqual([
      { kind: 'abstract-not-digest', detail: 'HB 1065: note "Synopsis"' },
    ]);
  });

  it('is logged at warn', () => {
    expect(digestWarnings(bundle.issues)).toEqual([DIGEST_NOTE_UNRECOGNISED_LOG_MESSAGE]);
  });

  it('counts as unattached, not absent, in a real run and in a dry run', () => {
    expect(digestCountsOf('absent', bundle.issues)).toEqual({ digestsUnattached: 1 });
    expect(dryRunDigestCounts(bundle.digest, bundle.issues)).toEqual({ digestsUnattached: 1 });
  });

  it('still counts a retirement as retired: the write must show', () => {
    expect(digestCountsOf('retired', bundle.issues)).toEqual({ digestsRetired: 1 });
  });
});

describe('digest counts and warnings of ordinary bills', () => {
  const ordinary = hb1065WithNote('Digest');

  it('a bill with its Digest abstract warns nothing; absence and outcomes count as designed', () => {
    expect(digestWarnings(ordinary.issues)).toEqual([]);
    expect(digestCountsOf('absent', [])).toEqual({ digestsAbsent: 1 });
    expect(digestCountsOf('restored', [])).toEqual({ digestsSuperseded: 1 });
    expect(digestCountsOf('ceded', [])).toEqual({ digestsUnattached: 1 });
    expect(dryRunDigestCounts(ordinary.digest, ordinary.issues)).toEqual({});
    expect(dryRunDigestCounts({ kind: 'absent', reason: 'none-literal' }, [])).toEqual({
      digestsAbsent: 1,
    });
  });

  it('two different digests warn with the ambiguity message', () => {
    expect(
      digestWarnings([{ kind: 'digest-ambiguous', detail: 'HB 1: 2 different digests' }]),
    ).toEqual([DIGEST_AMBIGUOUS_LOG_MESSAGE]);
  });
});
