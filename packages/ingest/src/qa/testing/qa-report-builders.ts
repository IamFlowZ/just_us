/**
 * Test support: QA report sections built in code. `healthySections()` passes every check; tests
 * override one part to make one check warn or fail.
 */
import type { QaReportSections } from '../evaluate-qa-checks.js';
import type {
  QaDigestCoverage,
  QaFederalMember,
  QaRunCounts,
  QaScopeRuns,
  QaVoteGroup,
} from '../qa-report.js';
import { QA_REPORT_SCHEMA_VERSION } from '../qa-report.js';

/** Every counter 0, no kinds. */
export const ZERO_RUN_COUNTS: QaRunCounts = {
  fetched: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  restored: 0,
  removed: 0,
  skipped: 0,
  failed: 0,
  failedByKind: {},
  holdsExpired: 0,
  holdsExpiredOldestAt: null,
};

/** A succeeded scope summary; override what the test is about. */
export function scopeRuns(overrides: Partial<QaScopeRuns> = {}): QaScopeRuns {
  return {
    source: 'openstates',
    scope: 'indiana:bills:2026',
    latest: {
      status: 'succeeded',
      startedAt: '2026-10-01T23:00:00.000Z',
      finishedAt: '2026-10-01T23:05:00.000Z',
      since: null,
      error: null,
      counts: ZERO_RUN_COUNTS,
    },
    lastSucceededAt: '2026-10-01T23:00:00.000Z',
    watermark: '2026-10-01T08:14:16.284Z',
    lastFullPassAt: '2026-10-01T23:00:00.000Z',
    sourceModifiedAt: null,
    latestSourceUpdateSeen: '2026-10-01T08:14:16.284Z',
    votesMovedTotal: 0,
    staleRunning: 0,
    unresolvedExpiredHolds: { count: 0, oldestAt: null },
    ...overrides,
  };
}

/** A vote group without anomalies; override what the test is about. */
export function voteGroup(overrides: Partial<QaVoteGroup> = {}): QaVoteGroup {
  return {
    source: 'openstates',
    chamber: 'house',
    session: '2026',
    congressSession: null,
    votes: 388,
    removedVotes: 0,
    withoutBill: 0,
    withoutBillByMotionKind: {},
    positions: 38_800,
    unresolvedPositions: 0,
    votesWithoutPositions: 0,
    positionCountMismatches: 0,
    clerkSourced: 0,
    implausibleTallies: 0,
    latestSourceUpdate: null,
    examples: { withoutPositions: [], positionCountMismatches: [], implausibleTallies: [] },
    ...overrides,
  };
}

function member(name: string, chamber: QaFederalMember['chamber'], index: number): QaFederalMember {
  return {
    name,
    chamber,
    bioguide: `X${String(index).padStart(6, '0')}`,
    lis: chamber === 'senate' ? `S${400 + index}` : null,
  };
}

/** The observed 2026 digest coverage (M2-11 design §7.1); override what the test is about. */
export function digestCoverage(overrides: Partial<QaDigestCoverage> = {}): QaDigestCoverage {
  return {
    session: '2026',
    eligibleBills: 759,
    eligibleWithCurrentDigest: 697,
    eligibleWithoutSourceDigest: 62,
    vehicleBillsWithoutSourceDigest: 62,
    resolutions: 176,
    resolutionsWithCurrentDigest: 174,
    sourceDigestNotCurrent: 0,
    sourceDigestDeferred: 0,
    multipleCurrentDigests: 0,
    examples: {
      sourceDigestNotCurrent: [],
      sourceDigestDeferred: [],
      multipleCurrentDigests: [],
      nonVehicleWithoutSourceDigest: [],
    },
    ...overrides,
  };
}

/** Nine representatives and two senators, every identifier present. */
export function fullDelegation(): readonly QaFederalMember[] {
  return [
    ...Array.from({ length: 9 }, (_, index) =>
      member(`Representative ${index + 1}`, 'house', index),
    ),
    member('Senator A', 'senate', 9),
    member('Senator B', 'senate', 10),
  ];
}

/** A report that passes every check. */
export function healthySections(): QaReportSections {
  return {
    schemaVersion: QA_REPORT_SCHEMA_VERSION,
    generatedAt: '2026-10-02T00:00:00.000Z',
    tables: [],
    sessions: [],
    roster: {
      indianaDate: '2026-10-01',
      indiana: [
        { chamber: 'house', seats: 100, filled: 100, vacantDistricts: [], overfullDistricts: [] },
        { chamber: 'senate', seats: 50, filled: 50, vacantDistricts: [], overfullDistricts: [] },
      ],
      federal: { congress: 119, members: fullDelegation() },
    },
    bills: [],
    federalDetailPending: [],
    latestActionDrift: [
      { source: 'openstates', billsWithLiveActions: 935, drifted: 0, exampleSlugs: [] },
      { source: 'congress_gov', billsWithLiveActions: 2_993, drifted: 0, exampleSlugs: [] },
    ],
    digests: [digestCoverage()],
    summaryProvenance: { generatedRows: 0, byGenerator: { crs: 1_386, lsa: 871 } },
    votes: [
      voteGroup(),
      voteGroup({ chamber: 'senate', votes: 301, positions: 14_932 }),
      voteGroup({
        source: 'congress_gov',
        session: '119',
        congressSession: 2,
        votes: 314,
        positions: 2_826,
        latestSourceUpdate: '2026-09-17T22:38:53.000Z',
      }),
    ],
    unresolved: {
      voters: [],
      sponsors: [],
      rates: [
        { level: 'federal', kind: 'positions', unresolved: 0, total: 6_084 },
        { level: 'federal', kind: 'sponsorships', unresolved: 0, total: 2_104 },
        { level: 'state', kind: 'positions', unresolved: 0, total: 53_732 },
        { level: 'state', kind: 'sponsorships', unresolved: 0, total: 4_885 },
      ],
    },
    presidingOfficer: [
      {
        session: '2026',
        chamber: 'house',
        positions: 388,
        unresolved: 0,
        legislators: [{ legislatorId: 'l-huston', name: 'Todd Huston', votes: 388 }],
      },
    ],
    voterChamberMismatches: [],
    openFirstTermSeatings: [],
    openFirstTermSeatingTotals: { positions: 0, votes: 0, legislators: 0 },
    indianaOpenTermStarts: { published: 150, derived: 0 },
    removals: [],
    identity: {
      indianaPersonIdConflicts: [],
      federalMissingIdentifiers: [],
      federalIdentifiersOnStateLegislators: [],
      crosswalk: { lastRunAt: '2026-10-01T23:30:00.000Z', status: 'succeeded', conflicts: 0 },
    },
    runs: [scopeRuns()],
  };
}
