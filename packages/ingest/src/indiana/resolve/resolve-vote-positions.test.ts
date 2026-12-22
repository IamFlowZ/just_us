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
  isPersonIdRejectedInChamber,
  isPresidingOfficerName,
  NO_PREVIOUS_RESOLUTIONS,
  type PositionResolution,
  type PositionResolutionMethod,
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
  const HOUSE_TERM: VoterDirectoryTerm = {
    chamber: 'house',
    startOn: '2025-11-18',
    endOn: null,
    startSource: 'derived',
  };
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
    slug: null,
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

describe('chamber rule (M2-14): an upstream id not seated in the vote chamber that day', () => {
  /** Constructed entries (synthetic ids); names and dates mirror the Indiana case in the research. */
  function member(
    key: string,
    givenName: string,
    familyName: string,
    terms: readonly VoterDirectoryTerm[],
  ): VoterDirectoryEntry {
    return {
      legislatorId: `L:${key}`,
      personIds: [`ocd-person/${key}`],
      displayName: `${givenName} ${familyName}`,
      givenName,
      familyName,
      otherNames: [],
      chambers: [...new Set(terms.map((term) => term.chamber))],
      terms,
      slug: `${givenName}-${familyName}`.toLowerCase(),
    };
  }
  const SESSION_START = '2025-11-18';
  const BLAKE = member('blake', 'Blake', 'Johnson', [
    { chamber: 'house', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const TYLER = member('tyler', 'Tyler', 'Johnson', [
    { chamber: 'senate', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const WALKER_G = member('walker-g', 'Greg', 'Walker', [
    { chamber: 'senate', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const WALKER_K = member('walker-k', 'Kyle', 'Walker', [
    { chamber: 'senate', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const ZAY = member('zay', 'Andy', 'Zay', []);
  /** Served in the House until the 2024 election, then moved to the Senate. */
  const MOVER = member('mover', 'Morgan', 'Mover', [
    { chamber: 'house', startOn: '2022-11-09', endOn: '2024-11-05', startSource: 'derived' },
    { chamber: 'senate', startOn: '2024-11-06', endOn: null, startSource: 'derived' },
  ]);
  /** A senator whose seat ended mid-2026. */
  const RETIREE = member('retiree', 'Ruth', 'Retiree', [
    { chamber: 'senate', startOn: SESSION_START, endOn: '2026-06-30', startSource: 'derived' },
  ]);
  const SPEAKERMAN = member('speakerman', 'Sam', 'Speakerman', [
    { chamber: 'house', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const ADAMS = member('adams', 'Alice', 'Adams', [
    { chamber: 'house', startOn: SESSION_START, endOn: null, startSource: 'derived' },
  ]);
  const directory = buildVoterDirectory([
    BLAKE,
    TYLER,
    WALKER_G,
    WALKER_K,
    ZAY,
    MOVER,
    RETIREE,
    SPEAKERMAN,
    ADAMS,
  ]);

  function idOf(entry: VoterDirectoryEntry): string {
    return entry.personIds[0];
  }

  function resolveOne(
    chamber: 'house' | 'senate',
    votedOn: string,
    voterName: string,
    voterPersonId: string | null,
  ): PositionResolution | undefined {
    const [resolution] = resolveVotePositions(
      directory,
      {
        voteSourceId: `in:2026:${chamber}:rc:test`,
        chamber,
        votedOn,
        countedTotal: 1,
        positions: [{ voterName, voterPersonId }],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    return resolution;
  }

  function resolvedAs(
    entry: VoterDirectoryEntry,
    method: PositionResolutionMethod,
  ): PositionResolution {
    return { kind: 'resolved', legislatorId: entry.legislatorId, personId: idOf(entry), method };
  }
  const NOT_SEATED = { kind: 'unresolved', reason: 'not-seated-in-chamber' } as const;

  it('(a) keeps an id whose legislator held a seat in the chamber that day', () => {
    expect(resolveOne('senate', '2026-01-08', 'Johnson', idOf(TYLER))).toEqual(
      resolvedAs(TYLER, 'person-id'),
    );
  });

  it('(b) re-attributes a House member\'s id on Senate "Johnson" to the seated senator by name', () => {
    expect(resolveOne('senate', '2026-01-08', 'Johnson', idOf(BLAKE))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
  });

  it('(b, symmetric) re-attributes a senator id on House "Johnson" to the House member', () => {
    expect(resolveOne('house', '2026-01-08', 'Johnson', idOf(TYLER))).toEqual(
      resolvedAs(BLAKE, 'chamber-name'),
    );
  });

  it('(c) leaves the position unresolved when the name is ambiguous in the chamber', () => {
    expect(resolveOne('senate', '2026-01-08', 'Walker', idOf(BLAKE))).toEqual(NOT_SEATED);
  });

  it('(d) leaves the position unresolved when the name matches nobody in the chamber', () => {
    expect(resolveOne('senate', '2026-01-08', 'Nobody', idOf(BLAKE))).toEqual(NOT_SEATED);
  });

  it('(e) keeps the id when the name resolves to the same legislator although the terms say not seated', () => {
    // Mover is House-eligible (closed House term) but not seated in the House in 2026.
    expect(resolveOne('house', '2026-01-08', 'Mover', idOf(MOVER))).toEqual(
      resolvedAs(MOVER, 'person-id'),
    );
  });

  it('(f) leaves the position unresolved when the named member was not yet seated on the vote date', () => {
    // Mover's Senate term is not his earliest term, so its start bounds (D1 applies to the first only).
    expect(resolveOne('senate', '2024-02-01', 'Mover', idOf(BLAKE))).toEqual(NOT_SEATED);
  });

  it("(f, D1) a legislator's earliest term is open-ended backwards: derived starts after the vote still seat them", () => {
    // Terms derived after the 2026 election all start 2026-11-04; the 2025 vote still finds Tyler.
    expect(resolveOne('senate', '2025-11-17', 'Johnson', idOf(BLAKE))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
    expect(resolveOne('senate', '2025-11-17', 'Johnson', idOf(TYLER))).toEqual(
      resolvedAs(TYLER, 'person-id'),
    );
    // A House member's own open-backwards term is in the House only: still rejected on a Senate vote.
    expect(resolveOne('senate', '2025-11-17', 'Nobody', idOf(BLAKE))).toEqual(NOT_SEATED);
  });

  it("(h, D1) a mover's House id on a Senate vote before the move is rejected; the later term's start bounds", () => {
    expect(resolveOne('senate', '2024-02-01', 'Johnson', idOf(MOVER))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
  });

  it('(g) the term boundary: seated on start_on and on end_on, not on end_on + 1', () => {
    expect(resolveOne('senate', SESSION_START, 'Johnson', idOf(BLAKE))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
    expect(resolveOne('senate', '2026-06-30', 'Retiree', idOf(BLAKE))).toEqual(
      resolvedAs(RETIREE, 'chamber-name'),
    );
    expect(resolveOne('senate', '2026-07-01', 'Retiree', idOf(BLAKE))).toEqual(NOT_SEATED);
    // The id's own legislator: seated on end_on keeps the id; the day after needs the name.
    expect(resolveOne('senate', '2026-06-30', 'Johnson', idOf(RETIREE))).toEqual(
      resolvedAs(RETIREE, 'person-id'),
    );
    expect(resolveOne('senate', '2026-07-01', 'Johnson', idOf(RETIREE))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
  });

  it('(h) keeps a chamber mover voting in the House before the move', () => {
    expect(resolveOne('house', '2024-02-01', 'Mover', idOf(MOVER))).toEqual(
      resolvedAs(MOVER, 'person-id'),
    );
    expect(resolveOne('senate', '2026-01-08', 'Mover', idOf(MOVER))).toEqual(
      resolvedAs(MOVER, 'person-id'),
    );
  });

  it('(i) a no-terms id: the name naming itself keeps it, an ambiguous name keeps it, a unique seated other wins', () => {
    expect(resolveOne('senate', '2026-01-08', 'Zay', idOf(ZAY))).toEqual(
      resolvedAs(ZAY, 'person-id'),
    );
    expect(resolveOne('senate', '2026-01-08', 'Walker', idOf(ZAY))).toEqual(
      resolvedAs(ZAY, 'person-id'),
    );
    expect(resolveOne('senate', '2026-01-08', 'Nobody', idOf(ZAY))).toEqual(
      resolvedAs(ZAY, 'person-id'),
    );
    expect(resolveOne('senate', '2026-01-08', 'Johnson', idOf(ZAY))).toEqual(
      resolvedAs(TYLER, 'chamber-name'),
    );
  });

  it('(j) a corrected target already present under its own id makes both positions duplicate-legislator', () => {
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: 'in:2026:senate:rc:test',
        chamber: 'senate',
        votedOn: '2026-01-08',
        countedTotal: 2,
        positions: [
          { voterName: 'Johnson', voterPersonId: idOf(BLAKE) },
          { voterName: 'Johnson, T', voterPersonId: idOf(TYLER) },
        ],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toEqual([
      { kind: 'unresolved', reason: 'duplicate-legislator' },
      { kind: 'unresolved', reason: 'duplicate-legislator' },
    ]);
    // Blake's id was still rejected (the mapper keys that row by name); Tyler's was not.
    expect(
      isPersonIdRejectedInChamber(
        directory,
        { voterName: 'Johnson', voterPersonId: idOf(BLAKE) },
        'senate',
        '2026-01-08',
      ),
    ).toBe(true);
    expect(
      isPersonIdRejectedInChamber(
        directory,
        { voterName: 'Johnson, T', voterPersonId: idOf(TYLER) },
        'senate',
        '2026-01-08',
      ),
    ).toBe(false);
    expect(
      isPersonIdRejectedInChamber(
        directory,
        { voterName: 'Johnson', voterPersonId: null },
        'senate',
        '2026-01-08',
      ),
    ).toBe(false);
  });

  it('(k) an unknown id is still unknown-person-id, never re-resolved by name', () => {
    expect(resolveOne('senate', '2026-01-08', 'Johnson', 'ocd-person/unknown')).toEqual({
      kind: 'unresolved',
      reason: 'unknown-person-id',
    });
  });

  it('(l) the presiding officer is still found by elimination when another position was corrected', () => {
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: 'in:2026:house:rc:test',
        chamber: 'house',
        votedOn: '2026-01-08',
        countedTotal: 3,
        positions: [
          { voterName: 'Johnson', voterPersonId: idOf(TYLER) },
          { voterName: 'Adams', voterPersonId: null },
          { voterName: 'Mr. Speaker', voterPersonId: null },
        ],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toEqual([
      resolvedAs(BLAKE, 'chamber-name'),
      resolvedAs(ADAMS, 'family-name'),
      resolvedAs(SPEAKERMAN, 'presiding-officer'),
    ]);
  });

  it('leaves sponsor resolution unchanged: resolveSponsor keeps the plain person-id rule', () => {
    expect(
      resolveSponsor(
        directory,
        {
          name: 'Johnson',
          personId: idOf(BLAKE),
          entityType: 'person',
          primary: true,
          classification: 'author',
        },
        'senate',
      ),
    ).toEqual(resolvedAs(BLAKE, 'person-id'));
  });
});

describe('chamber rule with a published earliest start (M2-21)', () => {
  /** Constructed entries (synthetic ids), one open Senate term each. */
  function senator(
    key: string,
    givenName: string,
    familyName: string,
    startOn: string,
    startSource: VoterDirectoryTerm['startSource'],
  ): VoterDirectoryEntry {
    return {
      legislatorId: `L:${key}`,
      personIds: [`ocd-person/${key}`],
      displayName: `${givenName} ${familyName}`,
      givenName,
      familyName,
      otherNames: [],
      chambers: ['senate'],
      terms: [{ chamber: 'senate', startOn, endOn: null, startSource }],
      slug: null,
    };
  }
  const VOTED_ON = '2026-01-14';
  /** Published start after the vote: a source says she was not yet seated. */
  const LANA_LATE = senator('lana-late', 'Lana', 'Late', '2026-02-01', 'published');
  /** Derived earliest start after the vote: a sync lower bound, open backwards. */
  const ROBIN_QUINN = senator('robin-quinn', 'Robin', 'Quinn', '2026-11-04', 'derived');
  /** Published earliest start after the vote: not open backwards. */
  const SKY_LATER = senator('sky-later', 'Sky', 'Later', '2026-11-04', 'published');
  const directory = buildVoterDirectory([LANA_LATE, ROBIN_QUINN, SKY_LATER]);

  function resolveOne(voterName: string, voterPersonId: string): PositionResolution | undefined {
    const [resolution] = resolveVotePositions(
      directory,
      {
        voteSourceId: 'in:2026:senate:rc:m2-21',
        chamber: 'senate',
        votedOn: VOTED_ON,
        countedTotal: 1,
        positions: [{ voterName, voterPersonId }],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    return resolution;
  }

  function resolvedAs(
    entry: VoterDirectoryEntry,
    method: PositionResolutionMethod,
  ): PositionResolution {
    return {
      kind: 'resolved',
      legislatorId: entry.legislatorId,
      personId: entry.personIds[0],
      method,
    };
  }

  it('(b) keeps the id when the name agrees, though the published start is after the vote', () => {
    expect(resolveOne('Late', LANA_LATE.personIds[0])).toEqual(resolvedAs(LANA_LATE, 'person-id'));
  });

  it('(c) credits a namesake whose derived earliest term covers the date through the allowance', () => {
    expect(resolveOne('Quinn', LANA_LATE.personIds[0])).toEqual(
      resolvedAs(ROBIN_QUINN, 'chamber-name'),
    );
  });

  it('(e) leaves the position unresolved when the namesake also has a published start after the vote', () => {
    expect(resolveOne('Later', LANA_LATE.personIds[0])).toEqual({
      kind: 'unresolved',
      reason: 'not-seated-in-chamber',
    });
  });

  it('the derived twin of the same id is seated through the allowance', () => {
    expect(resolveOne('Quinn', ROBIN_QUINN.personIds[0])).toEqual(
      resolvedAs(ROBIN_QUINN, 'person-id'),
    );
  });
});
