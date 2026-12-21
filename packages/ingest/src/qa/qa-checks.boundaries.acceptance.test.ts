/**
 * M1-08 AC1 / AC2 / AC13 (tester): the QA pass bar at real-world sizes and the interactions between
 * checks, from design §1.6 alone. The thresholds are acceptance criteria Dakota approved at gate 1
 * (Indiana positions ≤ 0.5 %, no unresolved name on more than 10 votes, Indiana sponsorships ≤ 0.5 %,
 * zero unresolved federal positions and sponsorships), so they are pinned here by value and probed at
 * the exact edge. Pure: no database, no network.
 */
import { describe, expect, it } from 'vitest';
import { evaluateQaChecks, hasFailingCheck, type QaReportSections } from './evaluate-qa-checks.js';
import type {
  QaBillGroup,
  QaCheck,
  QaCheckId,
  QaUnresolvedName,
  QaUnresolvedRate,
} from './qa-report.js';
import { QA_THRESHOLDS, type QaThresholds } from './qa-thresholds.js';
import { healthySections, scopeRuns, voteGroup } from './testing/qa-report-builders.js';

function check(
  sections: QaReportSections,
  id: QaCheckId,
  thresholds: QaThresholds = QA_THRESHOLDS,
): QaCheck {
  const found = evaluateQaChecks(sections, thresholds).find((entry) => entry.id === id);
  if (found === undefined) {
    throw new Error(`no check ${id}`);
  }
  return found;
}

function withRate(
  sections: QaReportSections,
  level: QaUnresolvedRate['level'],
  kind: QaUnresolvedRate['kind'],
  unresolved: number,
  total: number,
): QaReportSections {
  return {
    ...sections,
    unresolved: {
      ...sections.unresolved,
      rates: sections.unresolved.rates.map((rate) =>
        rate.level === level && rate.kind === kind ? { ...rate, unresolved, total } : rate,
      ),
    },
  };
}

function unresolvedName(overrides: Partial<QaUnresolvedName>): QaUnresolvedName {
  return {
    source: 'openstates',
    session: '2026',
    chamber: 'house',
    name: 'Walker G',
    rows: 1,
    parents: 1,
    ...overrides,
  };
}

describe('the approved pass bar (gate 1, 2026-10-01)', () => {
  it('pins every threshold the design lists', () => {
    expect(QA_THRESHOLDS.indianaUnresolvedPositionRateMax).toBe(0.005);
    expect(QA_THRESHOLDS.indianaUnresolvedNameVotesMax).toBe(10);
    expect(QA_THRESHOLDS.indianaUnresolvedSponsorshipRateMax).toBe(0.005);
    expect(QA_THRESHOLDS.indianaSeats).toEqual({ house: 100, senate: 50 });
    expect(QA_THRESHOLDS.federalSeats).toEqual({ house: 9, senate: 2 });
    expect(QA_THRESHOLDS.presidingOfficerLegislatorsMax).toBe(1);
    expect(QA_THRESHOLDS.clerkSourcedVotesPerSessionMax).toBe(25);
    expect(QA_THRESHOLDS.houseVoteTallyMin).toBe(400);
    expect(QA_THRESHOLDS.staleRunningRunAgeMs).toBe(6 * 3_600_000);
  });

  it.each([
    // 2026's real size: 53,732 live positions. 0.5 % of it is 268.66.
    [0, 53_732, 'pass'],
    [268, 53_732, 'pass'],
    [269, 53_732, 'fail'],
    // The edge is exact at round sizes too.
    [5, 1_000, 'pass'],
    [6, 1_000, 'fail'],
    [50, 10_000, 'pass'],
    [51, 10_000, 'fail'],
    // Nothing to resolve is not a failure.
    [0, 0, 'pass'],
  ] as const)('Indiana positions: %i of %i unresolved is a %s', (unresolved, total, status) => {
    const sections = withRate(healthySections(), 'state', 'positions', unresolved, total);
    expect(check(sections, 'indiana-voters-resolved').status).toBe(status);
    expect(hasFailingCheck(evaluateQaChecks(sections))).toBe(status === 'fail');
  });

  it.each([
    [24, 4_885, 'pass'],
    [25, 4_885, 'fail'],
    [0, 0, 'pass'],
  ] as const)('Indiana sponsorships: %i of %i unresolved is a %s', (unresolved, total, status) => {
    const sections = withRate(healthySections(), 'state', 'sponsorships', unresolved, total);
    expect(check(sections, 'indiana-sponsors-resolved').status).toBe(status);
  });

  it('a federal unresolved row is a failure at any rate, and never a mere warning', () => {
    for (const kind of ['positions', 'sponsorships'] as const) {
      const sections = withRate(healthySections(), 'federal', kind, 1, 100_000);
      expect(check(sections, 'federal-people-resolved').status, kind).toBe('fail');
    }
  });

  it('the 0.50 % edge reads consistently: a failing 269 of 53,732 says so in the observation', () => {
    const sections = withRate(healthySections(), 'state', 'positions', 269, 53_732);
    const failing = check(sections, 'indiana-voters-resolved');
    expect(failing.status).toBe('fail');
    // 0.5006 % prints with three decimals, so it never reads as the 0.50 % bar it fails.
    expect(failing.observed).toBe('0.501% (269 of 53,732 live positions)');
    expect(failing.expectation).toBe('≤ 0.500%');
  });
});

describe('unresolved-name concentration', () => {
  it('counts each (session, chamber, printed name) on its own: 10 in each chamber still passes', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      unresolved: {
        ...healthySections().unresolved,
        voters: [
          unresolvedName({ chamber: 'house', parents: 10 }),
          unresolvedName({ chamber: 'senate', parents: 10 }),
          unresolvedName({ session: '2025', parents: 10 }),
        ],
      },
    };
    expect(check(sections, 'indiana-voter-name-concentration').status).toBe('pass');
  });

  it('fails on the first name over 10 votes and names it with its chamber and count', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      unresolved: {
        ...healthySections().unresolved,
        voters: [
          unresolvedName({ name: 'Mr. Speaker', parents: 11 }),
          unresolvedName({ parents: 3 }),
        ],
      },
    };
    const result = check(sections, 'indiana-voter-name-concentration');
    expect(result.status).toBe('fail');
    expect(result.observed).toContain("'Mr. Speaker' (2026 house) on 11 votes");
    expect(result.observed).not.toContain('Walker G');
  });

  it('ignores federal names (they have their own zero-tolerance check)', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      unresolved: {
        ...healthySections().unresolved,
        voters: [
          unresolvedName({ source: 'senate_gov', session: '119', chamber: 'senate', parents: 400 }),
        ],
      },
    };
    expect(check(sections, 'indiana-voter-name-concentration').status).toBe('pass');
  });

  it('follows a different threshold when one is passed (thresholds are inputs, not constants in the checks)', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      unresolved: { ...healthySections().unresolved, voters: [unresolvedName({ parents: 3 })] },
    };
    expect(check(sections, 'indiana-voter-name-concentration').status).toBe('pass');
    const strict = { ...QA_THRESHOLDS, indianaUnresolvedNameVotesMax: 2 };
    expect(check(sections, 'indiana-voter-name-concentration', strict).status).toBe('fail');
  });
});

describe('severity: what blocks the sign-off and what only needs explaining', () => {
  const failing: readonly QaCheckId[] = [
    'latest-runs-succeeded',
    'indiana-roster',
    'indiana-votes-have-positions',
    'indiana-voters-resolved',
    'indiana-voter-name-concentration',
    'indiana-sponsors-resolved',
    'votes-without-bills',
    'federal-people-resolved',
    'federal-delegation-positions',
    'identifier-conflicts',
    // M2-11 §7.1.
    'summaries-official-only',
    // M2-18 U1.
    'latest-action-drift',
  ];
  const warning: readonly QaCheckId[] = [
    'no-stale-running-runs',
    'failed-items',
    'expired-watermark-holds',
    'presiding-officer',
    'indiana-votes-moved',
    'federal-partial-bills',
    'clerk-sourced-votes',
    'house-vote-tallies',
    // M2-17.
    'indiana-open-first-term-seating',
  ];

  /** Checks that can both fail and warn (M2-11 adds the digest coverage check, M2-14 the voter chamber check). */
  const failOrWarn: readonly QaCheckId[] = [
    'federal-delegation',
    // M2-18 U3: warn at N runs, fail at 2N.
    'federal-detail-pending',
    'indiana-digest-coverage',
    'indiana-voter-chamber-mismatch',
  ];

  it('every check can fail or warn only as the design table says (25 checks, none unaccounted for)', () => {
    expect(new Set([...failing, ...warning, ...failOrWarn]).size).toBe(25);
    expect(
      evaluateQaChecks(healthySections())
        .map((entry) => entry.id)
        .toSorted(),
    ).toEqual([...failing, ...warning, ...failOrWarn].toSorted());
  });

  it('a warning alone never makes the report fail', () => {
    const base = healthySections();
    const sections: QaReportSections = {
      ...base,
      runs: [
        scopeRuns({
          staleRunning: 2,
          votesMovedTotal: 3,
          latest: {
            ...scopeRuns().latest,
            counts: {
              ...scopeRuns().latest.counts,
              failed: 2,
              failedByKind: { 'load-conflict': 2 },
              holdsExpired: 1,
            },
          },
          unresolvedExpiredHolds: { count: 1, oldestAt: '2026-09-20T04:00:00.000Z' },
        }),
      ],
      votes: [
        ...base.votes,
        voteGroup({
          source: 'congress_gov',
          session: '119',
          congressSession: 1,
          clerkSourced: 26,
          implausibleTallies: 1,
          examples: {
            withoutPositions: [],
            positionCountMismatches: [],
            implausibleTallies: ['119-1-2'],
          },
        }),
      ],
      presidingOfficer: [
        {
          session: '2026',
          chamber: 'house',
          positions: 10,
          unresolved: 1,
          legislators: [
            { legislatorId: 'a', name: 'A', votes: 6 },
            { legislatorId: 'b', name: 'B', votes: 3 },
          ],
        },
      ],
    };
    const checks = evaluateQaChecks(sections);
    const statuses = Object.fromEntries(checks.map((entry) => [entry.id, entry.status]));
    for (const id of [
      'no-stale-running-runs',
      'failed-items',
      'expired-watermark-holds',
      'presiding-officer',
      'indiana-votes-moved',
      'clerk-sourced-votes',
      'house-vote-tallies',
    ] as const) {
      expect(statuses[id], id).toBe('warn');
    }
    expect(hasFailingCheck(checks)).toBe(false);
  });

  it('Clerk-sourced votes: 25 in a session pass, 26 warn (the P4 backoff trigger)', () => {
    const base = healthySections();
    const at = (clerkSourced: number): QaReportSections => ({
      ...base,
      votes: [
        ...base.votes,
        voteGroup({ source: 'congress_gov', session: '119', congressSession: 1, clerkSourced }),
      ],
    });
    expect(check(at(25), 'clerk-sourced-votes').status).toBe('pass');
    expect(check(at(26), 'clerk-sourced-votes').status).toBe('warn');
  });

  it('a Senate session with Clerk-sourced counts is not a House session (the check reads Congress.gov House groups only)', () => {
    const base = healthySections();
    const sections: QaReportSections = {
      ...base,
      votes: [
        ...base.votes,
        voteGroup({
          source: 'senate_gov',
          chamber: 'senate',
          session: '119',
          congressSession: 2,
          clerkSourced: 500,
        }),
      ],
    };
    expect(check(sections, 'clerk-sourced-votes').status).toBe('pass');
  });

  it('the hard-date check: an unresolved Speaker position warns even with one credited legislator', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      presidingOfficer: [
        {
          session: '2026',
          chamber: 'house',
          positions: 388,
          unresolved: 1,
          legislators: [{ legislatorId: 'l-huston', name: 'Todd Huston', votes: 387 }],
        },
      ],
    };
    const result = check(sections, 'presiding-officer');
    expect(result.status).toBe('warn');
    expect(result.observed).toContain('1 unresolved');
  });
});

describe('partial federal bills and votes without bills', () => {
  const billGroup = (overrides: Partial<QaBillGroup>): QaBillGroup => ({
    level: 'federal',
    source: 'congress_gov',
    session: '119',
    billType: 'hr',
    bills: 1_854,
    partial: 0,
    withoutLiveVersions: 2,
    withTrackedSponsorship: 1_645,
    voteLinked: 264,
    partialLinked: 0,
    ...overrides,
  });

  it('a partial bill nobody tracks is not a finding; one with an Indiana sponsorship or vote warns', () => {
    const base = healthySections();
    const untracked: QaReportSections = {
      ...base,
      bills: [billGroup({ partial: 40, partialLinked: 0 })],
    };
    expect(check(untracked, 'federal-partial-bills').status).toBe('pass');
    const tracked: QaReportSections = {
      ...base,
      bills: [
        billGroup({ partial: 40, partialLinked: 3 }),
        billGroup({ billType: 's', partialLinked: 2 }),
      ],
    };
    const result = check(tracked, 'federal-partial-bills');
    expect(result.status).toBe('warn');
    expect(result.observed).toContain('5 partial bills with a live Indiana sponsorship or vote');
  });

  it('Indiana partial bills are not federal findings', () => {
    const sections: QaReportSections = {
      ...healthySections(),
      bills: [
        billGroup({
          level: 'state',
          source: 'openstates',
          session: '2026',
          partial: 5,
          partialLinked: 5,
        }),
      ],
    };
    expect(check(sections, 'federal-partial-bills').status).toBe('pass');
  });

  it('federal votes without a bill are counted by motion kind and never fail; an Indiana one fails', () => {
    const base = healthySections();
    const withFederal: QaReportSections = {
      ...base,
      votes: [
        ...base.votes,
        voteGroup({
          source: 'senate_gov',
          chamber: 'senate',
          session: '119',
          congressSession: 1,
          withoutBill: 356,
          withoutBillByMotionKind: { cloture: 168, nomination: 170, procedural: 18 },
        }),
      ],
    };
    const federal = check(withFederal, 'votes-without-bills');
    expect(federal.status).toBe('pass');
    expect(federal.observed).toContain('cloture 168, nomination 170, procedural 18');
    const withIndiana: QaReportSections = {
      ...base,
      votes: [
        voteGroup({ withoutBill: 1, withoutBillByMotionKind: { '(none)': 1 } }),
        ...base.votes.slice(1),
      ],
    };
    expect(check(withIndiana, 'votes-without-bills').status).toBe('fail');
  });
});

describe('federal-detail-pending follows its threshold (M2-18 U3, N = 2)', () => {
  const thresholds: QaThresholds = { ...QA_THRESHOLDS, federalDetailPendingRunsWarn: 2 };
  const sections = (runs: number): QaReportSections => ({
    ...healthySections(),
    federalDetailPending: [
      {
        congress: '120',
        scope: 'federal:bills:120',
        partialBills: 1,
        overdue: [{ slug: 'hr-5-120', runsSinceCreated: runs }],
        overdueAtWarn: 1,
        overdueAtFail: runs >= 4 ? 1 : 0,
        maxRunsSinceCreated: runs,
      },
    ],
  });

  it.each([
    [1, 'pass'],
    [2, 'warn'],
    [3, 'warn'],
    [4, 'fail'],
  ] as const)('%i runs → %s', (runs, status) => {
    const result = check(sections(runs), 'federal-detail-pending', thresholds);
    expect(result.status).toBe(status);
    expect(result.expectation).toContain('after 2 completed bills runs (warn) / 4 (fail)');
    expect(result.expectation).toContain('--congress 120 --only bills --hydrate');
  });
});
