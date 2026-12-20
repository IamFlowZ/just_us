/**
 * Contract attack (1): the view models M2-06 §4.2, M2-07 §3.1 and M2-08 §4.1 expect, restated here from
 * the page notes (not from the implementation) and compared with the exported view types at compile
 * time (`just typecheck` is the check) and, as a shape test, against real reader output at run time.
 * Differences allowed by the approved M2-05 design are listed in each block.
 */
import type {
  Chamber,
  GovernmentLevel,
  SourceSystem,
  SummaryGenerator,
  VoteDocument,
  VoteOption,
} from '@just-us/db';
import { describe, expectTypeOf, it } from 'vitest';
import type { BillPageView } from './bill-page-view.js';
import type { LegislatorPageView } from './legislator-page-view.js';
import type { BillReference, BillRouteKey, VoteRouteKey } from './route-keys.js';
import type { SponsorshipRole } from './sponsorship-roles.js';
import type { IsoDate, IsoInstant } from './view-primitives.js';
import type { VotePageView } from './vote-page-view.js';

// M2-06 §4.2, verbatim apart from the shared types it names.
interface M206Legislator {
  readonly slug: string;
  readonly displayName: string;
  /** M2-15 §3.6: the family name, for the index's name order. */
  readonly familyName: string | null;
  readonly level: GovernmentLevel;
  readonly party: string | null;
  readonly websiteUrl: string | null;
  readonly terms: readonly {
    readonly chamber: Chamber;
    readonly party: string | null;
    readonly startOn: IsoDate;
    readonly endOn: IsoDate | null;
    readonly district: {
      readonly code: string;
      readonly name: string;
      readonly number: number | null;
    };
  }[];
  readonly sponsorships: readonly {
    readonly role: SponsorshipRole;
    readonly total: number;
    readonly recent: readonly {
      readonly billRouteKey: BillRouteKey;
      readonly billSlug: string;
      readonly billIdentifier: string;
      readonly billTitle: string;
      readonly sessionName: string;
      readonly activityOn: IsoDate | null;
      readonly activityBasis: 'sponsored' | 'introduced' | null;
    }[];
  }[];
  readonly voteTotal: number;
  readonly recentVotes: readonly {
    readonly voteRouteKey: VoteRouteKey;
    readonly votedOn: IsoDate;
    readonly chamber: Chamber;
    readonly question: string;
    readonly description: string | null;
    readonly result: string;
    readonly passed: boolean | null;
    readonly option: VoteOption;
    readonly rawOption: string;
    readonly bill: BillReference | null;
  }[];
}

// M2-07 §3.1 as adopted by M2-05 §3.3, plus `detailPending` (M2-05 review fix: an unfetched federal
// bill is a typed state; the orchestrator updates M2-07's note).
interface M207Bill {
  readonly routeKey: BillRouteKey;
  readonly slug: string;
  readonly identifier: string;
  readonly chamberOfOrigin: Chamber;
  readonly sessionName: string;
  readonly title: string;
  readonly officialTitle: string | null;
  readonly introducedOn: IsoDate | null;
  readonly latestAction: { readonly actedOn: IsoDate; readonly description: string } | null;
  readonly officialPageUrl: string | null;
  readonly detailPending: boolean;
  readonly federalSponsor: {
    readonly bioguideId: string;
    readonly firstName: string;
    readonly middleName: string | null;
    readonly lastName: string;
    readonly partyCode: string;
    readonly stateCode: string;
    readonly district: number | null;
    readonly isHouseMember: boolean;
    readonly legislatorSlug: string | null;
  } | null;
  readonly federalCosponsorCount: number | null;
  readonly sponsorships: readonly {
    readonly role: SponsorshipRole;
    readonly isPrimary: boolean;
    readonly chamber: Chamber | null;
    readonly sponsorName: string;
    readonly sponsoredOn: IsoDate | null;
    readonly withdrawnOn: IsoDate | null;
    readonly isOriginalCosponsor: boolean | null;
    readonly legislator: {
      readonly slug: string;
      readonly displayName: string;
      readonly familyName: string | null;
      readonly party: string | null;
    } | null;
  }[];
  readonly actions: readonly {
    readonly sequence: number;
    readonly actedOn: IsoDate;
    readonly actedAt: IsoInstant | null;
    readonly chamber: Chamber | null;
    readonly description: string;
    readonly classification: readonly string[];
  }[];
  readonly versions: readonly {
    readonly sourceKey: string;
    readonly sequence: number;
    readonly name: string;
    readonly publishedOn: IsoDate | null;
    readonly links: readonly { readonly mediaType: string; readonly url: string }[];
  }[];
  readonly rollCalls: readonly {
    readonly voteRouteKey: VoteRouteKey;
    readonly votedOn: IsoDate;
    readonly votedAt: IsoInstant | null;
    readonly question: string;
    readonly amendmentNumber: string | null;
    readonly description: string | null;
    readonly result: string;
    readonly passed: boolean | null;
    readonly yesCount: number;
    readonly noCount: number;
    readonly presentCount: number;
    readonly notVotingCount: number;
  }[];
  readonly officialSummaryCandidates: readonly {
    readonly generator: SummaryGenerator;
    readonly model: string | null;
    readonly promptVersion: string | null;
    readonly isCurrent: boolean;
    readonly headline: string;
    readonly bodyMarkdown: string;
    readonly versionSourceKey: string;
    readonly versionName: string;
    readonly versionSequence: number;
    readonly crsActionDate: IsoDate | null;
    readonly generatedAt: IsoInstant;
  }[];
}

// M2-08 §4.1.
interface M208Vote {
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
  readonly counts: {
    readonly yes: number;
    readonly no: number;
    readonly present: number;
    readonly notVoting: number;
  };
  readonly tieBreaker: { readonly byWhom: string; readonly option: 'yes' | 'no' } | null;
  readonly bill: BillReference | null;
  readonly amendmentNumber: string | null;
  readonly documents: readonly VoteDocument[];
  readonly sourceUrl: string | null;
  readonly positions: readonly {
    readonly voterKey: string;
    readonly voterName: string;
    readonly option: VoteOption;
    readonly rawOption: string;
    readonly positionParty: string | null;
    readonly legislator: {
      readonly slug: string;
      readonly displayName: string;
      readonly givenName: string | null;
      readonly familyName: string | null;
      readonly party: string | null;
    } | null;
    readonly seatAtVote: {
      readonly districtNumber: number | null;
      readonly termParty: string | null;
    } | null;
    readonly seatedInOtherChamberAtVote: boolean;
  }[];
}

describe('the read models carry exactly what the page notes expect (compile-time)', () => {
  it('LegislatorPageView equals M2-06 §4.2 (nullability, names, readonly)', () => {
    expectTypeOf<LegislatorPageView>().toEqualTypeOf<M206Legislator>();
  });

  it('BillPageView equals M2-07 §3.1 as adopted', () => {
    expectTypeOf<BillPageView>().toEqualTypeOf<M207Bill>();
  });

  it('VotePageView equals M2-08 §4.1', () => {
    expectTypeOf<VotePageView>().toEqualTypeOf<M208Vote>();
  });

  it('IsoDate and IsoInstant are plain strings (views stay JSON)', () => {
    expectTypeOf<IsoDate>().toEqualTypeOf<string>();
    expectTypeOf<IsoInstant>().toEqualTypeOf<string>();
  });
});
