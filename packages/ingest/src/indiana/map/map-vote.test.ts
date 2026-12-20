import { describe, expect, it } from 'vitest';
import { toBillRecordFromApi } from '../records/api-bill-record.js';
import type { OpenStatesBillRecord, OpenStatesVoteRecord } from '../records/bill-record.js';
import { NO_PREVIOUS_RESOLUTIONS } from '../resolve/resolve-vote-positions.js';
import { buildVoterDirectory } from '../resolve/voter-directory.js';
import {
  RECORDED_AT,
  RECORDED_FORMER_MEMBER_ID,
  recordedBill,
  recordedDirectory,
  recordedDirectoryEntries,
  recordedLegislatorId,
} from '../test-support/recorded-fixtures.js';
import { computeVoteContentSha256 } from './content-hash.js';
import {
  chamberCorrectionOf,
  type MappedVote,
  mapVoteOption,
  mapVoteRecord,
  summarizeVoteCounts,
  type VoteMappingContext,
} from './map-vote.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const LA_KEISHA_JACKSON_ID = 'ocd-person/6c8d86c3-4157-4673-a7d9-524c9d49f859';
const ROLL_CALL_231_PDF =
  'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1065/rollcalls/HB1065.231_S.pdf';

const directory = recordedDirectory();

function billRecord(identifier: 'HB 1065' | 'HB 1032' | 'SB 164'): OpenStatesBillRecord {
  return toBillRecordFromApi(recordedBill(identifier), RECORDED_AT);
}

function contextFor(record: OpenStatesBillRecord): VoteMappingContext {
  return {
    sessionId: SESSION_ID,
    sessionIdentifier: '2026',
    billSourceId: record.openstatesBillId,
    actions: record.actions,
    directory,
    previous: NO_PREVIOUS_RESOLUTIONS,
  };
}

function voteOf(record: OpenStatesBillRecord, motionText: string): OpenStatesVoteRecord {
  const vote = record.votes?.find((candidate) => candidate.motionText === motionText);
  if (vote === undefined) {
    throw new Error(`No recorded vote "${motionText}"`);
  }
  return vote;
}

function mapOk(vote: OpenStatesVoteRecord, record: OpenStatesBillRecord): MappedVote {
  const mapped = mapVoteRecord(vote, contextFor(record));
  if (!mapped.ok) {
    throw new Error(`${mapped.error.kind}: ${mapped.error.message}`);
  }
  return mapped.value;
}

const hb1065 = billRecord('HB 1065');
const rollCall231 = voteOf(hb1065, 'HB 1065 - Niemeyer - 3rd Reading');

describe('mapVoteRecord: HB 1065 Senate roll call 231 (recorded)', () => {
  const mapped = mapOk(rollCall231, hb1065);

  it('maps the vote row', () => {
    expect(mapped.bundle.vote).toEqual({
      level: 'state',
      chamber: 'senate',
      source: 'openstates',
      sourceId: 'in:2026:senate:rc:231',
      sessionId: SESSION_ID,
      rollCallNumber: 231,
      votedOn: '2026-02-24',
      votedAt: new Date('2026-02-24T16:35:46.000Z'),
      question: 'HB 1065 - Niemeyer - 3rd Reading',
      motionKind: 'passage',
      motionClassification: ['passage'],
      result: 'pass',
      passed: true,
      yesCount: 47,
      noCount: 1,
      presentCount: 0,
      notVotingCount: 2,
      sourceUrl: ROLL_CALL_231_PDF,
      contentSha256: computeVoteContentSha256(rollCall231, hb1065.openstatesBillId),
      raw: rollCall231.raw,
    });
    expect(mapped.motionKindBasis).toBe('motion-text');
    expect(mapped.issues).toEqual([]);
  });

  it('attributes all 50 positions, keyed by person id', () => {
    const { positions } = mapped.bundle;
    expect(positions).toHaveLength(50);
    expect(positions.every((position) => position.voterKey.startsWith('ocd-person/'))).toBe(true);
    expect(positions.every((position) => position.legislatorId !== null)).toBe(true);
    expect(positions.filter((position) => position.option === 'excused')).toHaveLength(2);
    expect(mapped.unresolvedVoterNames).toEqual([]);
    expect(mapped.referencedPersonIds).toEqual([]);
  });

  it("resolves 'Jackson, L' (no person id upstream) through her curated alias 'Jackson, L.'", () => {
    const upstream = rollCall231.positions.find((position) => position.voterName === 'Jackson, L');
    expect(upstream?.voterPersonId).toBeNull();
    const position = mapped.bundle.positions.find(
      (candidate) => candidate.voterName === 'Jackson, L',
    );
    expect(position).toEqual({
      legislatorId: recordedLegislatorId(LA_KEISHA_JACKSON_ID),
      voterKey: LA_KEISHA_JACKSON_ID,
      voterName: 'Jackson, L',
      option: 'yes',
      rawOption: 'yes',
    });
  });

  it('resolves the disambiguated Senate names by person id (Walker G, Walker K, Ford J.D.)', () => {
    const byName = new Map(
      mapped.bundle.positions.map((position) => [position.voterName, position]),
    );
    expect(byName.get('Walker G')?.voterKey).toBe(
      'ocd-person/0bee6f8c-db8b-4e92-8bd4-799c71c55c2c',
    );
    expect(byName.get('Walker K')?.voterKey).toBe(
      'ocd-person/da010a7d-0344-48cb-b9ba-2eca71007cc6',
    );
    expect(byName.get('Ford J.D.')?.voterKey).toBe(
      'ocd-person/85b8c0cf-3df4-45a1-8c38-d220b7122226',
    );
  });
});

describe('mapVoteRecord: other recorded votes', () => {
  it('maps a second-reading roll call to amendment (HB 1032 House roll call 10)', () => {
    const hb1032 = billRecord('HB 1032');
    const mapped = mapOk(voteOf(hb1032, 'HB 1032 - Smaltz - 2nd Reading'), hb1032);
    expect(mapped.bundle.vote).toMatchObject({
      sourceId: 'in:2026:house:rc:10',
      motionKind: 'amendment',
      passed: false,
      yesCount: 27,
      noCount: 66,
      notVotingCount: 7,
    });
  });

  it("reports HB 1032's former senator (Zay) as unknown-person-id, keyed by his id, for hydration", () => {
    const hb1032 = billRecord('HB 1032');
    const mapped = mapOk(voteOf(hb1032, 'HB 1032 - Gaskill - 3rd Reading'), hb1032);
    const zay = mapped.bundle.positions.find((position) => position.voterName === 'Zay');
    expect(zay).toMatchObject({ legislatorId: null, voterKey: RECORDED_FORMER_MEMBER_ID });
    expect(mapped.referencedPersonIds).toEqual([RECORDED_FORMER_MEMBER_ID]);
    expect(mapped.unresolvedVoterNames).toEqual([{ name: 'Zay', chamber: 'senate' }]);
    expect(mapped.issues).toEqual([
      { kind: 'unresolved-voter', detail: 'in:2026:senate:rc:8: Zay (unknown-person-id)' },
    ]);
  });

  it("maps SB 164 House roll call 344, with 'Mr. Speaker' attributed by id upstream", () => {
    const sb164 = billRecord('SB 164');
    const mapped = mapOk(voteOf(sb164, 'SB 164 - Olthoff - 3rd Reading'), sb164);
    const speaker = mapped.bundle.positions.find(
      (position) => position.voterName === 'Mr. Speaker',
    );
    expect(speaker?.voterKey).toBe('ocd-person/d2667b82-c381-495d-b533-c70a9ae92ec0');
    expect(mapped.bundle.vote).toMatchObject({ yesCount: 88, noCount: 3, notVotingCount: 9 });
  });
});

describe('mapVoteRecord: synthetic edits of roll call 231', () => {
  it('drops an identical duplicate position with an issue', () => {
    const [first] = rollCall231.positions;
    if (first === undefined) {
      throw new Error('fixture lost positions');
    }
    const mapped = mapOk({ ...rollCall231, positions: [...rollCall231.positions, first] }, hb1065);
    expect(mapped.bundle.positions).toHaveLength(50);
    expect(mapped.issues.map((issue) => issue.kind)).toContain('duplicate-position-dropped');
  });

  it('fails on a conflicting duplicate position', () => {
    const [first] = rollCall231.positions;
    if (first === undefined) {
      throw new Error('fixture lost positions');
    }
    const conflicting = { ...first, option: first.option === 'yes' ? 'no' : 'yes' };
    const mapped = mapVoteRecord(
      { ...rollCall231, positions: [...rollCall231.positions, conflicting] },
      contextFor(hb1065),
    );
    expect(mapped.ok).toBe(false);
    expect(mapped.ok ? null : mapped.error.kind).toBe('conflicting-duplicate-position');
  });

  it('fails when the vote organization is not a chamber', () => {
    const mapped = mapVoteRecord(
      { ...rollCall231, organizationClassification: 'legislature' },
      contextFor(hb1065),
    );
    expect(mapped.ok ? null : mapped.error.kind).toBe('vote-chamber');
  });

  it.each(['Feb 24, 2026', '2026-02-24T11:35:46', '2026-02-30T11:35:46-05:00', ''])(
    'fails on an unusable start date %j',
    (startDate) => {
      const mapped = mapVoteRecord({ ...rollCall231, startDate }, contextFor(hb1065));
      expect(mapped.ok ? null : mapped.error.kind).toBe('vote-start-date');
    },
  );

  it('keeps a bare start date as voted_on with no voted_at', () => {
    const mapped = mapOk({ ...rollCall231, startDate: '2026-02-24' }, hb1065);
    expect(mapped.bundle.vote).toMatchObject({ votedOn: '2026-02-24', votedAt: null });
  });

  it('maps an unknown result to passed null with an issue', () => {
    const mapped = mapOk({ ...rollCall231, result: 'adopted' }, hb1065);
    expect(mapped.bundle.vote.passed).toBeNull();
    expect(mapped.issues).toContainEqual({
      kind: 'unknown-vote-result',
      detail: 'in:2026:senate:rc:231: adopted',
    });
  });

  it("maps an unknown option to 'other' with an issue, and the counts then disagree", () => {
    const positions = rollCall231.positions.map((position) =>
      position.voterName === 'Leising' ? { ...position, option: 'abstained' } : position,
    );
    const mapped = mapOk({ ...rollCall231, positions }, hb1065);
    const leising = mapped.bundle.positions.find((position) => position.voterName === 'Leising');
    expect(leising).toMatchObject({ option: 'other', rawOption: 'abstained' });
    expect(mapped.issues.map((issue) => issue.kind)).toEqual(
      expect.arrayContaining(['unknown-vote-option', 'vote-count-mismatch']),
    );
  });

  it('falls back to a content-hash key when no source names the roll call', () => {
    const mapped = mapOk({ ...rollCall231, sources: [] }, hb1065);
    expect(mapped.bundle.vote.sourceId).toMatch(/^in:2026:senate:h:[0-9a-f]{16}$/);
    expect(mapped.bundle.vote.rollCallNumber).toBeNull();
    expect(mapped.bundle.vote.sourceUrl).toBeNull();
    expect(mapped.issues.map((issue) => issue.kind)).toContain('vote-key-fallback');
  });

  it('names an unresolvable voter by a name key (synthetic: person id dropped from a name no one bears)', () => {
    const positions = rollCall231.positions.map((position) =>
      position.voterName === 'Leising'
        ? { ...position, voterName: 'Nobody Q', voterPersonId: null }
        : position,
    );
    const mapped = mapOk({ ...rollCall231, positions }, hb1065);
    expect(
      mapped.bundle.positions.find((position) => position.voterName === 'Nobody Q'),
    ).toMatchObject({
      legislatorId: null,
      voterKey: 'name:nobody q',
    });
    expect(mapped.referencedPersonIds).toEqual([]);
  });
});

describe('mapVoteRecord: the chamber rule (M2-14), synthetic edits of roll call 231', () => {
  // Roll call 231 (Senate, 2026-02-24) as recorded in September carries Tyler Johnson's id on
  // "Johnson". The tests swap in Blake Johnson's (House) id, as upstream has sent since 2026-12-11.
  const TYLER_JOHNSON_ID = 'ocd-person/5e19b0fa-7bdc-4732-826c-adf5fbad4e21';
  const BLAKE_JOHNSON_ID = 'ocd-person/5fd5f8d8-b47c-4b69-ba1a-d89f0fb106a7';
  /** The recorded roster with slugs, as `readVoterDirectoryEntries` reads them. */
  const sluggedDirectory = buildVoterDirectory(
    recordedDirectoryEntries().map((entry) => ({
      ...entry,
      slug: entry.displayName.toLowerCase().replaceAll(/[^a-z]+/g, '-'),
    })),
  );

  function mapWithBlakeOn(voterName: string): MappedVote {
    const positions = rollCall231.positions.map((position) =>
      position.voterName === 'Johnson'
        ? { ...position, voterName, voterPersonId: BLAKE_JOHNSON_ID }
        : position,
    );
    const mapped = mapVoteRecord(
      { ...rollCall231, positions },
      { ...contextFor(hb1065), directory: sluggedDirectory },
    );
    if (!mapped.ok) {
      throw new Error(mapped.error.message);
    }
    return mapped.value;
  }

  it('the recording carries the senator id on "Johnson" and maps with no correction', () => {
    expect(
      rollCall231.positions.find((position) => position.voterName === 'Johnson')?.voterPersonId,
    ).toBe(TYLER_JOHNSON_ID);
    expect(mapped231().chamberCorrections).toEqual([]);
  });

  it('chamber-name: a House member\'s id on Senate "Johnson" keys and credits the senator, with one correction', () => {
    const mapped = mapWithBlakeOn('Johnson');
    expect(
      mapped.bundle.positions.find((position) => position.voterName === 'Johnson'),
    ).toMatchObject({
      legislatorId: recordedLegislatorId(TYLER_JOHNSON_ID),
      voterKey: TYLER_JOHNSON_ID,
    });
    expect(
      mapped.bundle.positions.some(
        (position) => position.legislatorId === recordedLegislatorId(BLAKE_JOHNSON_ID),
      ),
    ).toBe(false);
    expect(mapped.chamberCorrections).toEqual([
      {
        voteSourceId: 'in:2026:senate:rc:231',
        chamber: 'senate',
        votedOn: '2026-02-24',
        voterName: 'Johnson',
        fromLegislator: 'blake-johnson',
        toLegislator: 'tyler-johnson',
      },
    ]);
    expect(mapped.unresolvedVoterNames).toEqual([]);
    expect(mapped.issues.filter((issue) => issue.kind === 'unresolved-voter')).toEqual([]);
  });

  it('not-seated-in-chamber: a name naming no senator keys by name, credits nobody, and reports it', () => {
    const mapped = mapWithBlakeOn('Johnsen');
    expect(
      mapped.bundle.positions.find((position) => position.voterName === 'Johnsen'),
    ).toMatchObject({ legislatorId: null, voterKey: 'name:johnsen' });
    expect(mapped.chamberCorrections).toEqual([
      {
        voteSourceId: 'in:2026:senate:rc:231',
        chamber: 'senate',
        votedOn: '2026-02-24',
        voterName: 'Johnsen',
        fromLegislator: 'blake-johnson',
        toLegislator: null,
      },
    ]);
    expect(mapped.issues.filter((issue) => issue.kind === 'unresolved-voter')).toEqual([
      {
        kind: 'unresolved-voter',
        detail: 'in:2026:senate:rc:231: Johnsen (not-seated-in-chamber)',
      },
    ]);
    expect(mapped.unresolvedVoterNames).toEqual([{ name: 'Johnsen', chamber: 'senate' }]);
    // A rejected id is never a hydration candidate.
    expect(mapped.referencedPersonIds).toEqual([]);
  });

  it('a correction that then collides keys the rejected-id row by name, deterministically', () => {
    // Synthetic: upstream also prints the senator as "Johnson, T" with his own id on the same roll
    // call, so the corrected "Johnson" collides with it and both end 'duplicate-legislator'.
    const tylerJohnson = rollCall231.positions.find((position) => position.voterName === 'Johnson');
    if (tylerJohnson === undefined) {
      throw new Error('roll call 231 prints "Johnson"');
    }
    const vote = {
      ...rollCall231,
      positions: [
        ...rollCall231.positions.map((position) =>
          position.voterName === 'Johnson'
            ? { ...position, voterPersonId: BLAKE_JOHNSON_ID }
            : position,
        ),
        { ...tylerJohnson, voterName: 'Johnson, T', voterPersonId: TYLER_JOHNSON_ID },
      ],
    };
    const mapOnce = () => {
      const mapped = mapVoteRecord(vote, { ...contextFor(hb1065), directory: sluggedDirectory });
      if (!mapped.ok) {
        throw new Error(mapped.error.message);
      }
      return mapped.value;
    };
    const mapped = mapOnce();
    const byName = new Map(mapped.bundle.positions.map((row) => [row.voterName, row]));
    expect(byName.get('Johnson')).toMatchObject({ legislatorId: null, voterKey: 'name:johnson' });
    expect(byName.get('Johnson, T')).toMatchObject({
      legislatorId: null,
      voterKey: TYLER_JOHNSON_ID,
    });
    expect(mapped.bundle.positions.some((row) => row.voterKey === BLAKE_JOHNSON_ID)).toBe(false);
    expect(mapOnce().bundle.positions).toEqual(mapped.bundle.positions);
  });

  it('labels a legislator without a slug by display name', () => {
    const mapped = mapVoteRecord(
      {
        ...rollCall231,
        positions: rollCall231.positions.map((position) =>
          position.voterName === 'Johnson'
            ? { ...position, voterPersonId: BLAKE_JOHNSON_ID }
            : position,
        ),
      },
      contextFor(hb1065),
    );
    expect(mapped.ok && mapped.value.chamberCorrections).toMatchObject([
      { fromLegislator: 'Blake Johnson', toLegislator: 'Tyler Johnson' },
    ]);
  });

  it('chamberCorrectionOf throws on the impossible states (no id, unknown id, unknown target)', () => {
    const vote = {
      voteSourceId: 'in:2026:senate:rc:231',
      chamber: 'senate',
      votedOn: '2026-02-24',
    } as const;
    const corrected = {
      kind: 'resolved',
      legislatorId: recordedLegislatorId(TYLER_JOHNSON_ID),
      personId: TYLER_JOHNSON_ID,
      method: 'chamber-name',
    } as const;
    expect(() =>
      chamberCorrectionOf(
        sluggedDirectory,
        corrected,
        { voterName: 'Johnson', voterPersonId: null },
        vote,
      ),
    ).toThrow(/mapVoteRecord: in:2026:senate:rc:231/);
    expect(() =>
      chamberCorrectionOf(
        sluggedDirectory,
        { kind: 'unresolved', reason: 'not-seated-in-chamber' },
        { voterName: 'Johnson', voterPersonId: 'ocd-person/unknown' },
        vote,
      ),
    ).toThrow(/without a known upstream person id/);
    expect(() =>
      chamberCorrectionOf(
        sluggedDirectory,
        { ...corrected, legislatorId: 'L:nobody' },
        { voterName: 'Johnson', voterPersonId: BLAKE_JOHNSON_ID },
        vote,
      ),
    ).toThrow(/not in the directory/);
    expect(
      chamberCorrectionOf(
        sluggedDirectory,
        { ...corrected, method: 'person-id' },
        { voterName: 'Johnson', voterPersonId: TYLER_JOHNSON_ID },
        vote,
      ),
    ).toBeNull();
  });

  function mapped231(): MappedVote {
    return mapOk(rollCall231, hb1065);
  }
});

describe('mapVoteOption', () => {
  it.each([
    ['yes', 'yes'],
    ['no', 'no'],
    ['not voting', 'not_voting'],
    ['excused', 'excused'],
    ['absent', 'not_voting'],
    ['abstain', 'present'],
    ['paired', 'other'],
    ['Yes', 'yes'],
  ] as const)('%s → %s', (option, mapped) => {
    expect(mapVoteOption(option)).toEqual({ option: mapped, recognized: true });
  });

  it('maps anything else to other, unrecognised', () => {
    expect(mapVoteOption('abstained')).toEqual({ option: 'other', recognized: false });
  });
});

describe('summarizeVoteCounts', () => {
  it('sums excused and not voting into not_voting, and checks the counts against the positions', () => {
    expect(summarizeVoteCounts(rollCall231)).toEqual({
      yesCount: 47,
      noCount: 1,
      presentCount: 0,
      notVotingCount: 2,
      countedTotal: 50,
      matchesPositions: true,
    });
  });

  it('falls back to the position tally for an option without a count (synthetic: no "no" count)', () => {
    const summary = summarizeVoteCounts({
      ...rollCall231,
      counts: rollCall231.counts.filter((count) => count.option !== 'no'),
    });
    expect(summary).toMatchObject({ noCount: 1, countedTotal: 49, matchesPositions: false });
  });

  it('detects counts that disagree with the positions (synthetic)', () => {
    const summary = summarizeVoteCounts({
      ...rollCall231,
      counts: rollCall231.counts.map((count) =>
        count.option === 'yes' ? { ...count, value: 46 } : count,
      ),
    });
    expect(summary).toMatchObject({ yesCount: 46, matchesPositions: false });
  });
});
