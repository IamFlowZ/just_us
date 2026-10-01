import { describe, expect, it } from 'vitest';
import {
  RECORDED_FORMER_MEMBER_ID,
  recordedBill,
  recordedCurrentPeople,
  recordedDirectory,
  recordedDirectoryEntries,
  recordedLegislatorId,
} from '../test-support/recorded-fixtures.js';
import {
  isPresidingOfficerName,
  NO_PREVIOUS_RESOLUTIONS,
  type PositionResolution,
  type PreviousPositionResolutions,
  resolveSponsor,
  resolveVotePositions,
  type VoteResolutionInput,
} from './resolve-vote-positions.js';
import {
  buildVoterDirectory,
  resolveName,
  type VoterDirectoryEntry,
  type VoterDirectoryTerm,
} from './voter-directory.js';

function personIdOf(name: string): string {
  const person = recordedCurrentPeople().find((candidate) => candidate.name === name);
  if (person === undefined) {
    throw new Error(`${name} is not in the recorded roster`);
  }
  return person.id;
}

const HUSTON = recordedLegislatorId(personIdOf('Todd Huston'));
const ROLL_CALL_344_KEY = 'in:2026:house:rc:344';

/**
 * SB 164, House roll call 344 (2026-02-24), as recorded: 100 printed names, counts 88 + 3 + 2 + 7.
 * Person ids stripped, as if the names came straight off the PDF.
 */
function rollCall344(): VoteResolutionInput {
  const vote = recordedBill('SB 164').votes.find((candidate) =>
    candidate.sources.some((source) => source.url.endsWith('SB0164.344_H.pdf')),
  );
  if (vote === undefined) {
    throw new Error('roll call 344 missing');
  }
  return {
    voteSourceId: ROLL_CALL_344_KEY,
    chamber: 'house',
    votedOn: vote.start_date.slice(0, 10),
    countedTotal: vote.counts.reduce((total, count) => total + count.value, 0),
    positions: vote.votes.map((position) => ({
      voterName: position.voter_name,
      voterPersonId: null,
    })),
  };
}

function resolutionOf(
  resolutions: readonly PositionResolution[],
  input: VoteResolutionInput,
  voterName: string,
): PositionResolution | undefined {
  return resolutions[input.positions.findIndex((position) => position.voterName === voterName)];
}

describe('resolveVotePositions on SB 164 House roll call 344 (names only)', () => {
  const directory = recordedDirectory();

  it('attributes every printed name, and "Mr. Speaker" to the one House member not otherwise present', () => {
    const input = rollCall344();
    expect(input.positions).toHaveLength(100);
    expect(input.countedTotal).toBe(100);
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    expect(resolutions.filter((resolution) => resolution.kind === 'unresolved')).toEqual([]);
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toEqual({
      kind: 'resolved',
      legislatorId: HUSTON,
      personId: personIdOf('Todd Huston'),
      method: 'presiding-officer',
    });
    expect(resolutionOf(resolutions, input, 'Johnson, B')).toMatchObject({
      legislatorId: recordedLegislatorId(personIdOf('Blake Johnson')),
      method: 'alias',
    });
  });

  it('fails closed when the counts do not account for every printed name — the Huston alias is not used', () => {
    const input = { ...rollCall344(), countedTotal: 101 };
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    // Huston's other_names include "Mr. Speaker", yet only elimination may attribute the name.
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('fails closed when two House members remain unaccounted for', () => {
    const full = rollCall344();
    const positions = full.positions.filter((position) => position.voterName !== 'Smith, V');
    const input = { ...full, positions, countedTotal: positions.length };
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toMatchObject({
      reason: 'presiding-officer-undetermined',
    });
  });

  it('fails closed when nobody remains (the Speaker is also printed by name)', () => {
    const full = rollCall344();
    const positions = [...full.positions, { voterName: 'Huston', voterPersonId: null }];
    const input = { ...full, positions, countedTotal: positions.length };
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toMatchObject({
      reason: 'presiding-officer-undetermined',
    });
    expect(resolutionOf(resolutions, input, 'Huston')).toMatchObject({ legislatorId: HUSTON });
  });

  it('fails closed on two "Mr. Speaker" positions', () => {
    const full = rollCall344();
    const positions = [...full.positions, { voterName: 'Mr. Speaker', voterPersonId: null }];
    const input = { ...full, positions, countedTotal: positions.length };
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    expect(
      resolutions.filter(
        (resolution) =>
          resolution.kind === 'unresolved' &&
          resolution.reason === 'presiding-officer-undetermined',
      ),
    ).toHaveLength(2);
  });

  it('fails closed when the only candidate took the seat after the vote (synthetic term start)', () => {
    const entries = recordedDirectoryEntries().map((entry) =>
      entry.legislatorId === HUSTON
        ? { ...entry, terms: entry.terms.map((term) => ({ ...term, startOn: '2026-11-04' })) }
        : entry,
    );
    const input = rollCall344();
    const resolutions = resolveVotePositions(
      buildVoterDirectory(entries),
      input,
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toMatchObject({
      reason: 'presiding-officer-undetermined',
    });
  });

  it('keeps a stored attribution the roster can no longer make (previous tier)', () => {
    const input = { ...rollCall344(), countedTotal: 101 };
    const previous: PreviousPositionResolutions = {
      byVote: new Map([
        [
          ROLL_CALL_344_KEY,
          new Map([['mr speaker', { legislatorId: HUSTON, personId: personIdOf('Todd Huston') }]]),
        ],
      ]),
    };
    const resolutions = resolveVotePositions(directory, input, previous);
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toMatchObject({
      legislatorId: HUSTON,
      method: 'previous',
    });
  });
});

describe('resolveVotePositions: "Mr. Speaker" after the roster moved (fails closed)', () => {
  const HOUSE_TERM: VoterDirectoryTerm = { chamber: 'house', startOn: '2025-11-18', endOn: null };
  /** Synthetic: whoever took Huston's seat, recorded (first sync) as seated since the session began. */
  const EARLY_SEATED_REPLACEMENT: VoterDirectoryEntry = {
    legislatorId: 'L:replacement',
    personIds: ['ocd-person/00000000-0000-4000-8000-00000000abcd'],
    displayName: 'Pat Newmember',
    givenName: 'Pat',
    familyName: 'Newmember',
    otherNames: [],
    chambers: ['house'],
    terms: [HOUSE_TERM],
  };

  /** The recorded roster with Huston's terms replaced (he left the House). */
  function withHustonTerms(
    terms: readonly VoterDirectoryTerm[],
    extra: readonly VoterDirectoryEntry[] = [],
  ): readonly VoterDirectoryEntry[] {
    return [
      ...recordedDirectoryEntries().map((entry) =>
        entry.legislatorId === HUSTON ? { ...entry, terms } : entry,
      ),
      ...extra,
    ];
  }

  function speakerOf(entries: readonly VoterDirectoryEntry[], input = rollCall344()) {
    return resolutionOf(
      resolveVotePositions(buildVoterDirectory(entries), input, NO_PREVIOUS_RESOLUTIONS),
      input,
      'Mr. Speaker',
    );
  }

  it('finds a Speaker who has since left through the closed term that covers the vote date', () => {
    const departed = withHustonTerms([{ ...HOUSE_TERM, endOn: '2026-06-30' }]);
    expect(speakerOf(departed)).toEqual({
      kind: 'resolved',
      legislatorId: HUSTON,
      personId: personIdOf('Todd Huston'),
      method: 'presiding-officer',
    });
  });

  it('departed Speaker plus one unmatched printed name: undetermined, never the unmatched member', () => {
    const departed = withHustonTerms([{ ...HOUSE_TERM, endOn: '2026-06-30' }]);
    const full = rollCall344();
    // 'Smith, Z' matches nobody, so V. Smith, still seated, is left without a position.
    const positions = full.positions.map((position) =>
      position.voterName === 'Smith, V' ? { ...position, voterName: 'Smith, Z' } : position,
    );
    const input = { ...full, positions };
    expect(speakerOf(departed, input)).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('departed Speaker with no seat on record (hydrated former member): undetermined', () => {
    expect(speakerOf(withHustonTerms([]))).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('a replacement recorded as seated too early next to the departed Speaker: undetermined, never the replacement', () => {
    const entries = withHustonTerms(
      [{ ...HOUSE_TERM, endOn: '2026-06-30' }],
      [EARLY_SEATED_REPLACEMENT],
    );
    expect(speakerOf(entries)).toEqual({
      kind: 'unresolved',
      reason: 'presiding-officer-undetermined',
    });
  });

  it('a stored match wins over the elimination, as on a --full rerun after the seat changed hands', () => {
    // Huston hydrated without a seat, his replacement seated "since the session began": the
    // elimination alone names the replacement; the stored earlier match must win.
    const entries = withHustonTerms([], [EARLY_SEATED_REPLACEMENT]);
    expect(speakerOf(entries)).toMatchObject({ legislatorId: 'L:replacement' });
    const input = rollCall344();
    const previous: PreviousPositionResolutions = {
      byVote: new Map([
        [
          ROLL_CALL_344_KEY,
          new Map([['mr speaker', { legislatorId: HUSTON, personId: personIdOf('Todd Huston') }]]),
        ],
      ]),
    };
    const resolutions = resolveVotePositions(buildVoterDirectory(entries), input, previous);
    expect(resolutionOf(resolutions, input, 'Mr. Speaker')).toEqual({
      kind: 'resolved',
      legislatorId: HUSTON,
      personId: personIdOf('Todd Huston'),
      method: 'previous',
    });
  });

  it('a legitimate single gap with a vacancy: 99 seats held, 99 printed names, the Speaker found', () => {
    const directory = recordedDirectory();
    const vSmith = resolveName(directory, 'Smith, V', 'house');
    if (vSmith.kind !== 'resolved') {
      throw new Error('Smith, V resolves in the recorded roster');
    }
    // Synthetic: V. Smith left before the vote and the seat stayed vacant that day.
    const entries = recordedDirectoryEntries().map((entry) =>
      entry.legislatorId === vSmith.legislatorId
        ? { ...entry, terms: [{ ...HOUSE_TERM, endOn: '2026-02-01' }] }
        : entry,
    );
    const full = rollCall344();
    const positions = full.positions.filter((position) => position.voterName !== 'Smith, V');
    const input = { ...full, positions, countedTotal: positions.length };
    expect(speakerOf(entries, input)).toMatchObject({
      legislatorId: HUSTON,
      method: 'presiding-officer',
    });
  });

  it('fails closed when the source counts are unknown', () => {
    expect(speakerOf(recordedDirectoryEntries(), { ...rollCall344(), countedTotal: null })).toEqual(
      { kind: 'unresolved', reason: 'presiding-officer-undetermined' },
    );
  });
});

describe('resolveVotePositions: person ids, previous resolutions, duplicates', () => {
  const directory = recordedDirectory();
  const senateVote = (positions: VoteResolutionInput['positions']): VoteResolutionInput => ({
    voteSourceId: 'in:2026:senate:rc:8',
    chamber: 'senate',
    votedOn: '2025-12-11',
    countedTotal: positions.length,
    positions,
  });

  it('never re-resolves a position that carries a person id: an unknown id stays unresolved', () => {
    const input = senateVote([
      { voterName: 'Walker G', voterPersonId: 'ocd-person/00000000-0000-0000-0000-000000000000' },
      { voterName: 'Zay', voterPersonId: RECORDED_FORMER_MEMBER_ID },
      { voterName: 'Walker K', voterPersonId: personIdOf('Kyle Walker') },
    ]);
    expect(resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS)).toEqual([
      { kind: 'unresolved', reason: 'unknown-person-id' },
      { kind: 'unresolved', reason: 'unknown-person-id' },
      {
        kind: 'resolved',
        legislatorId: recordedLegislatorId(personIdOf('Kyle Walker')),
        personId: personIdOf('Kyle Walker'),
        method: 'person-id',
      },
    ]);
  });

  it('restores a former member from the stored resolution when the name matches nobody now', () => {
    const input = senateVote([{ voterName: 'Zay', voterPersonId: null }]);
    const previous: PreviousPositionResolutions = {
      byVote: new Map([
        [
          'in:2026:senate:rc:8',
          new Map([
            ['zay', { legislatorId: 'legislator-zay', personId: RECORDED_FORMER_MEMBER_ID }],
          ]),
        ],
      ]),
    };
    expect(resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS)).toEqual([
      { kind: 'unresolved', reason: 'no-match' },
    ]);
    expect(resolveVotePositions(directory, input, previous)).toEqual([
      {
        kind: 'resolved',
        legislatorId: 'legislator-zay',
        personId: RECORDED_FORMER_MEMBER_ID,
        method: 'previous',
      },
    ]);
  });

  it('marks both positions when two printed names resolve to one legislator', () => {
    const input = senateVote([
      { voterName: 'Walker G', voterPersonId: null },
      { voterName: 'Greg Walker', voterPersonId: null },
      { voterName: 'Walker K', voterPersonId: null },
    ]);
    const resolutions = resolveVotePositions(directory, input, NO_PREVIOUS_RESOLUTIONS);
    expect(resolutions.slice(0, 2)).toEqual([
      { kind: 'unresolved', reason: 'duplicate-legislator' },
      { kind: 'unresolved', reason: 'duplicate-legislator' },
    ]);
    expect(resolutions[2]).toMatchObject({ kind: 'resolved', method: 'alias' });
  });

  it('knows the presiding-officer names per chamber', () => {
    expect(isPresidingOfficerName('Mr. Speaker', 'house')).toBe(true);
    expect(isPresidingOfficerName('Madam Speaker', 'house')).toBe(true);
    expect(isPresidingOfficerName('Mr. Speaker', 'senate')).toBe(false);
  });
});

describe('resolveSponsor', () => {
  const directory = recordedDirectory();
  const sponsor = (name: string, personId: string | null) => ({
    name,
    classification: 'author',
    primary: true,
    entityType: 'person',
    personId,
  });

  it('trusts a known person id and fails closed on an unknown one', () => {
    expect(
      resolveSponsor(directory, sponsor('Harold Slager', personIdOf('Hal Slager')), 'house'),
    ).toMatchObject({
      kind: 'resolved',
      legislatorId: recordedLegislatorId(personIdOf('Hal Slager')),
      method: 'person-id',
    });
    expect(
      resolveSponsor(
        directory,
        sponsor('Greg Walker', 'ocd-person/00000000-0000-0000-0000-000000000000'),
        'senate',
      ),
    ).toEqual({ kind: 'unresolved', reason: 'unknown-person-id' });
  });

  it('matches a name only within the role chamber (null = either chamber)', () => {
    expect(resolveSponsor(directory, sponsor('Greg Walker', null), 'senate')).toMatchObject({
      kind: 'resolved',
      method: 'alias',
    });
    expect(resolveSponsor(directory, sponsor('Greg Walker', null), 'house')).toEqual({
      kind: 'unresolved',
      reason: 'no-match',
    });
    expect(resolveSponsor(directory, sponsor('Greg Walker', null), null)).toMatchObject({
      kind: 'resolved',
    });
  });
});
