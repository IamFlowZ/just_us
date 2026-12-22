import { describe, expect, it } from 'vitest';
import {
  NO_PREVIOUS_RESOLUTIONS,
  type PositionResolution,
  resolveVotePositions,
} from './resolve-vote-positions.js';
import {
  buildVoterDirectory,
  type VoterDirectoryEntry,
  type VoterDirectoryTerm,
} from './voter-directory.js';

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

const MOVE_DAY = '2024-11-06';
/** House until 2024-11-05, Senate from 2024-11-06 (name: Mover, also the House member's family name). */
const MOVER = member('mover', 'Morgan', 'Mover', [
  { chamber: 'house', startOn: '2022-11-09', endOn: '2024-11-05', startSource: 'derived' },
  { chamber: 'senate', startOn: MOVE_DAY, endOn: null, startSource: 'derived' },
]);
const OTHER_SENATOR_MOVER = member('mover2', 'Pat', 'Mover', [
  { chamber: 'senate', startOn: '2022-11-09', endOn: null, startSource: 'derived' },
]);
const directory = buildVoterDirectory([MOVER, OTHER_SENATOR_MOVER]);

function one(
  chamber: 'house' | 'senate',
  votedOn: string,
  voterName: string,
  voterPersonId: string | null,
): PositionResolution | undefined {
  return resolveVotePositions(
    directory,
    {
      voteSourceId: 'v',
      chamber,
      votedOn,
      countedTotal: 1,
      positions: [{ voterName, voterPersonId }],
    },
    NO_PREVIOUS_RESOLUTIONS,
  )[0];
}

describe('chamber movers', () => {
  it('keeps the House id on the last House day and the Senate id from the first Senate day', () => {
    expect(one('house', '2024-11-05', 'Mover, M', 'ocd-person/mover')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L:mover',
      method: 'person-id',
    });
    expect(one('senate', MOVE_DAY, 'Mover, M', 'ocd-person/mover')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L:mover',
    });
  });

  it('re-resolves a wrong mover id on a Senate vote the day before the move to the seated namesake', () => {
    expect(one('senate', '2024-11-05', 'Mover, P', 'ocd-person/mover')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L:mover2',
      method: 'chamber-name',
    });
  });

  it('leaves a mover id unresolved on a House vote after the move when the printed name names nobody seated', () => {
    expect(one('house', '2025-01-15', 'Smith', 'ocd-person/mover')).toEqual({
      kind: 'unresolved',
      reason: 'not-seated-in-chamber',
    });
  });

  it('design rule (b): a printed name that agrees with the id keeps it even outside the seat dates (QA fails on it)', () => {
    expect(one('senate', '2024-11-05', 'Mover, M', 'ocd-person/mover')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L:mover',
      method: 'person-id',
    });
    expect(one('house', '2025-01-15', 'Mover, M', 'ocd-person/mover')).toMatchObject({
      kind: 'resolved',
      legislatorId: 'L:mover',
    });
  });
});

describe('collisions after a correction', () => {
  it('marks two printed voters resolving to one legislator as duplicate-legislator, never both credited', () => {
    const resolutions = resolveVotePositions(
      directory,
      {
        voteSourceId: 'v',
        chamber: 'senate',
        votedOn: '2025-02-01',
        countedTotal: 2,
        positions: [
          { voterName: 'Mover, P', voterPersonId: 'ocd-person/mover2' },
          // Upstream put the House-era id on a printed name that names Pat Mover: both land on Pat.
          { voterName: 'Mover, P', voterPersonId: 'ocd-person/mover2' },
        ],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions).toEqual([
      { kind: 'unresolved', reason: 'duplicate-legislator' },
      { kind: 'unresolved', reason: 'duplicate-legislator' },
    ]);
  });

  it('a corrected position colliding with a genuine one makes both unresolved', () => {
    const pat = member('pat', 'Pat', 'Walker', [
      { chamber: 'senate', startOn: '2020-01-01', endOn: null, startSource: 'derived' },
    ]);
    const wrong = member('wrong', 'Wes', 'Walker', [
      { chamber: 'house', startOn: '2020-01-01', endOn: null, startSource: 'derived' },
    ]);
    const resolutions = resolveVotePositions(
      buildVoterDirectory([pat, wrong]),
      {
        voteSourceId: 'v',
        chamber: 'senate',
        votedOn: '2025-02-01',
        countedTotal: 2,
        positions: [
          { voterName: 'Walker', voterPersonId: 'ocd-person/wrong' },
          { voterName: 'Walker, P', voterPersonId: 'ocd-person/pat' },
        ],
      },
      NO_PREVIOUS_RESOLUTIONS,
    );
    expect(resolutions.map((resolution) => resolution.kind)).toEqual(['unresolved', 'unresolved']);
    expect(resolutions).toEqual([
      { kind: 'unresolved', reason: 'duplicate-legislator' },
      { kind: 'unresolved', reason: 'duplicate-legislator' },
    ]);
  });
});
