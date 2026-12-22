/**
 * The `just qa` report (M1-08 §3.6): what the database holds, read in one snapshot, plus the checks
 * that judge it. Plain data, so it serialises as the `--json` output; every array is sorted
 * deterministically so two snapshots diff cleanly.
 */
import type {
  Chamber,
  GovernmentLevel,
  RunStatus,
  SourceSystem,
  TermDateSource,
} from '@just-us/db';
import type { BillSource } from '../common/latest-action-rule.js';

/** Bumped when the JSON shape changes incompatibly. */
export const QA_REPORT_SCHEMA_VERSION = 1 as const;

/** How a check came out. `fail` makes `just qa` exit 3; `warn` must be explained. */
export const QA_CHECK_STATUSES = ['pass', 'warn', 'fail'] as const;
/** One of {@link QA_CHECK_STATUSES}. */
export type QaCheckStatus = (typeof QA_CHECK_STATUSES)[number];

/** Report order: run health first, then Indiana, then federal. */
export const QA_CHECK_IDS = [
  'latest-runs-succeeded',
  'no-stale-running-runs',
  'failed-items',
  'expired-watermark-holds',
  'indiana-roster',
  'indiana-votes-have-positions',
  'indiana-voters-resolved',
  'indiana-voter-name-concentration',
  'indiana-voter-chamber-mismatch',
  'indiana-open-first-term-seating',
  'indiana-sponsors-resolved',
  'indiana-digest-coverage',
  'presiding-officer',
  'indiana-votes-moved',
  'votes-without-bills',
  'federal-delegation',
  'federal-people-resolved',
  'federal-delegation-positions',
  'federal-partial-bills',
  'federal-detail-pending',
  'clerk-sourced-votes',
  'house-vote-tallies',
  'identifier-conflicts',
  'latest-action-drift',
  'summaries-official-only',
] as const;
/** One of {@link QA_CHECK_IDS}. */
export type QaCheckId = (typeof QA_CHECK_IDS)[number];

/** One check's outcome. */
export interface QaCheck {
  readonly id: QaCheckId;
  readonly status: QaCheckStatus;
  /** What was measured: '0.116% (61 of 52,410 live positions)'. */
  readonly observed: string;
  /** The rule: '≤ 0.500%'. */
  readonly expectation: string;
}

/** One table. Removable columns are null for tables without removed_at; hidden is null without a removable parent. */
export interface QaTableCount {
  /** SQL name. */
  readonly table: string;
  readonly total: number;
  /** removed_at set. */
  readonly removed: number | null;
  /** Live rows under a removed parent (positions of a removed vote, summaries of a removed version or vote): readers hide them. */
  readonly hiddenUnderRemovedParent: number | null;
  /** total − removed − hidden. */
  readonly live: number;
  /** md5 over the primary keys and live flags, ordered: equal digests prove a no-op re-run (a fingerprint, not security). */
  readonly digest: string;
}

/** One legislative session. */
export interface QaSession {
  readonly level: GovernmentLevel;
  readonly identifier: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly startOn: string | null;
  readonly endOn: string | null;
  /** Indiana: the per-session CSV archive URL from raw.downloads (what --from-bulk takes); else null. */
  readonly bulkCsvUrl: string | null;
}

/** Indiana seats on a date, per chamber. */
export interface QaIndianaSeats {
  readonly chamber: Chamber;
  readonly seats: number;
  readonly filled: number;
  readonly vacantDistricts: readonly string[];
  readonly overfullDistricts: readonly string[];
}

/** One tracked federal member. */
export interface QaFederalMember {
  readonly name: string;
  readonly chamber: Chamber;
  readonly bioguide: string | null;
  readonly lis: string | null;
}

/** Who holds the seats. */
export interface QaRoster {
  /** The Indiana-local date the seats are read on. */
  readonly indianaDate: string;
  /** Indiana seats on today's Indiana-local date, per chamber. */
  readonly indiana: readonly QaIndianaSeats[];
  /** Tracked federal members: congress_gov legislators with a live, open 'congress:{c}' term. */
  readonly federal: {
    readonly congress: number;
    readonly members: readonly QaFederalMember[];
  };
}

/** Bills per (level, source, session, bill_type). */
export interface QaBillGroup {
  readonly level: GovernmentLevel;
  readonly source: SourceSystem;
  readonly session: string;
  readonly billType: string;
  readonly bills: number;
  /** detail_fetched_at null. */
  readonly partial: number;
  /** Hydrated bills with no live version (partial bills excluded: they have none by construction). */
  readonly withoutLiveVersions: number;
  /** Bills with a live sponsorship whose legislator is resolved. */
  readonly withTrackedSponsorship: number;
  /** Bills with a live vote. */
  readonly voteLinked: number;
  /** Partial bills with a live resolved sponsorship or a live vote: the hydration backlog that matters. */
  readonly partialLinked: number;
}

/** M2-18 U3. One federal bill still without its detail. */
export interface QaPendingFederalBill {
  readonly slug: string;
  /** Succeeded, finished `federal:bills:<congress>` runs that started after the bill's created_at. */
  readonly runsSinceCreated: number;
}

/** M2-18 U3. Per congress: partial bills and how long they have waited, oldest (most runs) first. */
export interface QaFederalDetailPending {
  readonly congress: string;
  /** 'federal:bills:119'. */
  readonly scope: string;
  readonly partialBills: number;
  /** Only bills with runsSinceCreated ≥ the warn threshold, at most 20, most runs first then slug. */
  readonly overdue: readonly QaPendingFederalBill[];
  /** Bills with runs ≥ N. */
  readonly overdueAtWarn: number;
  /** Bills with runs ≥ 2N. */
  readonly overdueAtFail: number;
  /** 0 when none. */
  readonly maxRunsSinceCreated: number;
}

/**
 * M2-18 U1. One bill source: bills whose latest_action_* differs from the newest live action under
 * that source's rule (bills without live actions are not counted).
 */
export interface QaLatestActionDrift {
  readonly source: BillSource;
  readonly billsWithLiveActions: number;
  readonly drifted: number;
  /** Up to five drifted slugs, ordered by slug. */
  readonly exampleSlugs: readonly string[];
}

/** The anomalies a vote group lists examples of. */
export const QA_VOTE_ANOMALIES = [
  'withoutPositions',
  'positionCountMismatches',
  'implausibleTallies',
] as const;
/** One of {@link QA_VOTE_ANOMALIES}. */
export type QaVoteAnomaly = (typeof QA_VOTE_ANOMALIES)[number];

/** Live votes per (source, chamber, session, congress session). */
export interface QaVoteGroup {
  readonly source: SourceSystem;
  readonly chamber: Chamber;
  readonly session: string;
  readonly congressSession: number | null;
  readonly votes: number;
  readonly removedVotes: number;
  readonly withoutBill: number;
  /** 'nomination', 'cloture', …, '(none)' for a null motion_kind. */
  readonly withoutBillByMotionKind: Readonly<Record<string, number>>;
  /** Live positions under live votes. */
  readonly positions: number;
  readonly unresolvedPositions: number;
  readonly votesWithoutPositions: number;
  /** Federal: positions ≠ seated Indiana members of the chamber; Indiana: positions ≠ yes + no + present + not voting. */
  readonly positionCountMismatches: number;
  /** House (congress_gov) only: source_updated_at null. */
  readonly clerkSourced: number;
  /** House only: yes + no + present + not voting < QA_THRESHOLDS.houseVoteTallyMin. */
  readonly implausibleTallies: number;
  /** max(source_updated_at), ISO. */
  readonly latestSourceUpdate: string | null;
  /** First 25 offending source ids per anomaly, for the reader. */
  readonly examples: Readonly<Record<QaVoteAnomaly, readonly string[]>>;
}

/** An unresolved printed name: voters (positions) or sponsors (sponsorships). */
export interface QaUnresolvedName {
  readonly source: SourceSystem;
  readonly session: string;
  readonly chamber: Chamber | null;
  /** As printed by the source ('Mr. Speaker', 'Walker G', 'Young (R-IN)'). Public data. */
  readonly name: string;
  readonly rows: number;
  /** Distinct live votes (voters) or bills (sponsors). */
  readonly parents: number;
}

/** An unresolved rate. */
export interface QaUnresolvedRate {
  readonly level: GovernmentLevel;
  readonly kind: 'positions' | 'sponsorships';
  readonly unresolved: number;
  readonly total: number;
}

/** Unresolved voters and sponsors. */
export interface QaUnresolved {
  /** Live rows under live parents only (M1-10 §4.7): a re-keyed row left behind never counts. */
  readonly voters: readonly QaUnresolvedName[];
  readonly sponsors: readonly QaUnresolvedName[];
  readonly rates: readonly QaUnresolvedRate[];
}

/** "Mr./Madam Speaker" positions under live Indiana votes. */
export interface QaPresidingOfficerCredits {
  readonly session: string;
  readonly chamber: Chamber;
  readonly positions: number;
  readonly unresolved: number;
  readonly legislators: readonly {
    readonly legislatorId: string;
    readonly name: string;
    readonly votes: number;
  }[];
}

/** How a live Indiana position is credited outside the vote's chamber (M2-14). */
export const QA_VOTER_CHAMBER_MISMATCH_KINDS = [
  /** Has live terms, none in the vote's chamber covering the vote date: fail. */
  'not-seated',
  /** No live term at all (hydrated former member): seat unknown, warn. */
  'no-terms',
] as const;
/** One of {@link QA_VOTER_CHAMBER_MISMATCH_KINDS}. */
export type QaVoterChamberMismatchKind = (typeof QA_VOTER_CHAMBER_MISMATCH_KINDS)[number];

/** Live Indiana positions credited to a legislator not seated in the vote's chamber on the vote date. */
export interface QaVoterChamberMismatch {
  readonly session: string;
  readonly chamber: Chamber;
  readonly voterName: string;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  readonly kind: QaVoterChamberMismatchKind;
  readonly positions: number;
  readonly votes: number;
}

/**
 * M2-17. Live Indiana positions seated only because the legislator's earliest live term, whose start
 * is derived, counts as open backwards (M2-14 §3.2a, narrowed by M2-21). One group per session, chamber, legislator and allowance term.
 */
export interface QaOpenFirstTermSeating {
  readonly session: string;
  readonly chamber: Chamber;
  readonly legislatorSlug: string;
  readonly legislatorName: string;
  /**
   * The allowance term: its stored start and who set it. Always 'derived' since M2-21 (a published
   * start is never open backwards); the field is kept so the report shape does not change.
   */
  readonly termStartOn: string;
  readonly termStartSource: TermDateSource;
  readonly positions: number;
  readonly votes: number;
  readonly earliestVotedOn: string;
  readonly latestVotedOn: string;
}

/** M2-17. Distinct totals over every allowance-seated position (a shared roll call is one vote). */
export interface QaOpenFirstTermSeatingTotals {
  readonly positions: number;
  readonly votes: number;
  readonly legislators: number;
}

/** M2-17. Live open Indiana terms by start source (AC1's flag, visible in `just qa`). */
export type QaIndianaOpenTermStarts = Readonly<Record<TermDateSource, number>>;

/** Removed rows split into one-time re-keys and rows that vanished upstream. */
export interface QaRemovals {
  readonly table: string;
  readonly removed: number;
  /** Superseded by a live sibling (same parent and identity): `:undated` → dated cosponsor, name → person-id voter key, hash → roll-call vote key. Null where not computed. */
  readonly superseded: number | null;
  readonly vanished: number | null;
}

/** Identity problems. */
export interface QaIdentity {
  /** Person ids several stored Indiana legislators claim (the resolver's own directory, read from the database). */
  readonly indianaPersonIdConflicts: readonly {
    readonly personId: string;
    readonly legislators: readonly string[];
  }[];
  /** Tracked federal members missing a required identifier (bioguide; lis for senators). */
  readonly federalMissingIdentifiers: readonly {
    readonly name: string;
    readonly chamber: Chamber;
    readonly missing: readonly ('bioguide' | 'lis')[];
  }[];
  /** Federal-scheme identifiers (bioguide, lis, govtrack, opensecrets, fec) held by a state legislator. */
  readonly federalIdentifiersOnStateLegislators: readonly {
    readonly name: string;
    readonly scheme: string;
    readonly value: string;
  }[];
  /** The latest federal:identifiers run: its failed count is the conflicts it planned around. */
  readonly crosswalk: {
    readonly lastRunAt: string | null;
    readonly status: RunStatus | null;
    readonly conflicts: number | null;
  };
}

/** LSA digest coverage of one Indiana session (M2-11 §3.5). */
export interface QaDigestCoverage {
  readonly session: string;
  /** hb, sb, hjr, sjr. */
  readonly eligibleBills: number;
  /** Eligible bills with a current lsa row on their latest live version. */
  readonly eligibleWithCurrentDigest: number;
  /** Eligible bills whose stored source payload has no real digest ('None', blank or no row). */
  readonly eligibleWithoutSourceDigest: number;
  /** Of those, titled 'Vehicle Bill.' (placeholders: no digest expected). */
  readonly vehicleBillsWithoutSourceDigest: number;
  /** hr, sr, hcr, scr: reported, not judged. */
  readonly resolutions: number;
  readonly resolutionsWithCurrentDigest: number;
  /**
   * Any type: the stored source payload has a real digest and the bill has at least one live version, but no
   * current lsa row sits on its latest live version. A loader defect or an ambiguous digest: the check fails.
   */
  readonly sourceDigestNotCurrent: number;
  /**
   * Any type: the stored source payload has a real digest but the bill has no live version, so the loader
   * deferred it (M2-11 outcome `deferred`). The first run that sees a version attaches it: the check warns (M2-13).
   */
  readonly sourceDigestDeferred: number;
  /** Any type: more than one current lsa row. */
  readonly multipleCurrentDigests: number;
  /** First 25 identifiers per anomaly. */
  readonly examples: {
    readonly sourceDigestNotCurrent: readonly string[];
    readonly sourceDigestDeferred: readonly string[];
    readonly multipleCurrentDigests: readonly string[];
    readonly nonVehicleWithoutSourceDigest: readonly string[];
  };
}

/** Where the stored summaries came from (M2-11 AC3: official text only at launch). */
export interface QaSummaryProvenance {
  /** generator not in (crs, lsa), or model / prompt_version not null. */
  readonly generatedRows: number;
  /** Every summary row by generator. */
  readonly byGenerator: Readonly<Record<string, number>>;
}

/** counts as read back (zod, missing keys 0). */
export interface QaRunCounts {
  readonly fetched: number;
  readonly inserted: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly restored: number;
  readonly removed: number;
  readonly skipped: number;
  readonly failed: number;
  readonly failedByKind: Readonly<Record<string, number>>;
  readonly holdsExpired: number;
  /** M1-12. ISO instant of the run's oldest expired hold; null when none, or for a row written before M1-12. */
  readonly holdsExpiredOldestAt: string | null;
}

/** One (source, scope). */
export interface QaScopeRuns {
  readonly source: SourceSystem;
  readonly scope: string;
  readonly latest: {
    readonly status: RunStatus;
    readonly startedAt: string;
    readonly finishedAt: string | null;
    readonly since: string | null;
    readonly error: string | null;
    readonly counts: QaRunCounts;
  };
  readonly lastSucceededAt: string | null;
  /** The default --since base: latest succeeded non-null watermark. */
  readonly watermark: string | null;
  /** lastSuccessfulFullPass. */
  readonly lastFullPassAt: string | null;
  /** Latest succeeded non-null source_modified_at (S1). */
  readonly sourceModifiedAt: string | null;
  /** max(source_updated_at) of the scope's rows; null where the scope has none. */
  readonly latestSourceUpdateSeen: string | null;
  /** Σ counts.votesMoved over all runs of the scope. */
  readonly votesMovedTotal: number;
  /** `running` rows of the scope older than the stale threshold. */
  readonly staleRunning: number;
  /**
   * M1-12. Expired holds still on record: Σ holdsExpired over the scope's runs whose expiry no
   * later succeeded run has re-covered, and the oldest such instant (unresolved-expired-holds.ts).
   */
  readonly unresolvedExpiredHolds: { readonly count: number; readonly oldestAt: string | null };
}

/** The whole report. */
export interface QaReport {
  readonly schemaVersion: typeof QA_REPORT_SCHEMA_VERSION;
  readonly generatedAt: string;
  readonly checks: readonly QaCheck[];
  readonly tables: readonly QaTableCount[];
  readonly sessions: readonly QaSession[];
  readonly roster: QaRoster;
  readonly bills: readonly QaBillGroup[];
  /** M2-18 U3: one entry per congress with partial federal bills. Additive. */
  readonly federalDetailPending: readonly QaFederalDetailPending[];
  /** M2-18 U1: one entry per bill source. Additive, so the schema version stays 1. */
  readonly latestActionDrift: readonly QaLatestActionDrift[];
  /** M2-11: one entry per Indiana session that has bills. */
  readonly digests: readonly QaDigestCoverage[];
  /** M2-11. */
  readonly summaryProvenance: QaSummaryProvenance;
  readonly votes: readonly QaVoteGroup[];
  readonly unresolved: QaUnresolved;
  readonly presidingOfficer: readonly QaPresidingOfficerCredits[];
  /** M2-14. Sorted by kind, session, chamber, voter name, slug. */
  readonly voterChamberMismatches: readonly QaVoterChamberMismatch[];
  /** M2-17. Sorted by session, chamber, slug, term start. Additive. */
  readonly openFirstTermSeatings: readonly QaOpenFirstTermSeating[];
  /** M2-17. Additive. */
  readonly openFirstTermSeatingTotals: QaOpenFirstTermSeatingTotals;
  /** M2-17. Additive. */
  readonly indianaOpenTermStarts: QaIndianaOpenTermStarts;
  readonly removals: readonly QaRemovals[];
  readonly identity: QaIdentity;
  readonly runs: readonly QaScopeRuns[];
}
