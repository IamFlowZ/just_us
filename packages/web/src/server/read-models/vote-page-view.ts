/** The vote page's read model: M2-08 §4.1 under the uniform `…PageView` name (M2-05 §3.4). */
import type { SourceSystem, VoteDocument, VoteOption } from '@just-us/db';
import type { BillReference, VoteRouteKey } from './route-keys.js';
import type { IsoDate, IsoInstant } from './view-primitives.js';

export interface VotePageView {
  readonly routeKey: VoteRouteKey;
  readonly source: SourceSystem;
  readonly sessionName: string;
  readonly votedOn: IsoDate;
  readonly votedAt: IsoInstant | null;
  readonly question: string;
  readonly motionKind: string | null;
  readonly description: string | null;
  readonly result: string;
  readonly passed: boolean | null;
  readonly majorityRequirement: string | null;
  /** As stored: chamber-wide, independent of the positions listed. */
  readonly counts: {
    readonly yes: number;
    readonly no: number;
    readonly present: number;
    readonly notVoting: number;
  };
  /** senate_gov only. */
  readonly tieBreaker: VoteTieBreaker | null;
  readonly bill: BillReference | null;
  readonly amendmentNumber: string | null;
  /** zod-parsed jsonb, file order. */
  readonly documents: readonly VoteDocument[];
  readonly sourceUrl: string | null;
  /** Live positions as stored: Indiana's whole chamber, or Indiana's delegation only for federal votes. */
  readonly positions: readonly VotePositionView[];
}

export const TIE_BREAKER_OPTIONS = { yes: 'yes', no: 'no' } as const;
export type TieBreakerOption = (typeof TIE_BREAKER_OPTIONS)[keyof typeof TIE_BREAKER_OPTIONS];

export interface VoteTieBreaker {
  readonly byWhom: string;
  readonly option: TieBreakerOption;
}

export interface VotePositionView {
  readonly voterKey: string;
  readonly voterName: string;
  readonly option: VoteOption;
  readonly rawOption: string;
  /** vote_positions.party (null for every Indiana row). */
  readonly positionParty: string | null;
  readonly legislator: {
    readonly slug: string;
    readonly displayName: string;
    readonly givenName: string | null;
    readonly familyName: string | null;
    readonly party: string | null;
  } | null;
  /** The live term in THIS vote's chamber covering voted_on: party for Indiana positions comes from here. */
  readonly seatAtVote: {
    readonly districtNumber: number | null;
    readonly termParty: string | null;
  } | null;
  /** A live term in the OTHER chamber covers voted_on: M2-08's wrong-Johnson guard (M2-08 F6). */
  readonly seatedInOtherChamberAtVote: boolean;
}
