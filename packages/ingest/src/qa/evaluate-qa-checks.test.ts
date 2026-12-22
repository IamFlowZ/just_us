import { describe, expect, it } from 'vitest';
import { evaluateQaChecks, hasFailingCheck, type QaReportSections } from './evaluate-qa-checks.js';
import {
  QA_CHECK_IDS,
  type QaCheck,
  type QaCheckId,
  type QaOpenFirstTermSeating,
  type QaUnresolvedRate,
  type QaVoterChamberMismatch,
} from './qa-report.js';
import { QA_THRESHOLDS } from './qa-thresholds.js';
import {
  digestCoverage,
  fullDelegation,
  healthySections,
  scopeRuns,
  voteGroup,
  ZERO_RUN_COUNTS,
} from './testing/qa-report-builders.js';

function checkOf(sections: QaReportSections, id: QaCheckId): QaCheck {
  const found = evaluateQaChecks(sections).find((qaCheck) => qaCheck.id === id);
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

describe('evaluateQaChecks', () => {
  it('returns the 25 checks in QA_CHECK_IDS order, all passing for a healthy report', () => {
    const checks = evaluateQaChecks(healthySections());
    expect(checks.map((qaCheck) => qaCheck.id)).toEqual([...QA_CHECK_IDS]);
    // M1-08's 19, plus indiana-digest-coverage and summaries-official-only (M2-11), plus
    // indiana-voter-chamber-mismatch (M2-14), plus federal-detail-pending and latest-action-drift (M2-18),
    // plus indiana-open-first-term-seating (M2-17).
    expect(QA_CHECK_IDS).toHaveLength(25);
    expect(QA_CHECK_IDS.indexOf('indiana-open-first-term-seating')).toBe(
      QA_CHECK_IDS.indexOf('indiana-voter-chamber-mismatch') + 1,
    );
    expect(checks.filter((qaCheck) => qaCheck.status !== 'pass')).toEqual([]);
    expect(hasFailingCheck(checks)).toBe(false);
  });

  it('pins the thresholds of §1.6', () => {
    expect(QA_THRESHOLDS).toEqual({
      indianaUnresolvedPositionRateMax: 0.005,
      indianaUnresolvedNameVotesMax: 10,
      indianaUnresolvedSponsorshipRateMax: 0.005,
      indianaSeats: { house: 100, senate: 50 },
      federalSeats: { house: 9, senate: 2 },
      presidingOfficerLegislatorsMax: 1,
      clerkSourcedVotesPerSessionMax: 25,
      houseVoteTallyMin: 400,
      staleRunningRunAgeMs: 21_600_000,
      indianaDigestCoverageMin: 0.85,
      federalDetailPendingRunsWarn: 12,
    });
  });
});

describe('run health', () => {
  it('latest-runs-succeeded fails on a failed latest run and ignores a running one', () => {
    const failed = scopeRuns({
      scope: 'federal:bills:119',
      latest: { ...scopeRuns().latest, status: 'failed', error: 'INGEST_X: boom' },
    });
    const running = scopeRuns({
      scope: 'indiana:people',
      latest: { ...scopeRuns().latest, status: 'running' },
    });
    expect(
      checkOf({ ...healthySections(), runs: [failed, running] }, 'latest-runs-succeeded'),
    ).toMatchObject({
      status: 'fail',
      observed: "1 of 2 scopes' latest runs failed: federal:bills:119 (INGEST_X: boom)",
    });
    expect(
      checkOf({ ...healthySections(), runs: [running] }, 'latest-runs-succeeded'),
    ).toMatchObject({
      status: 'pass',
      observed: '1 scopes; none failed; 1 running',
    });
  });

  it('no-stale-running-runs warns on a stale running row', () => {
    const stale = scopeRuns({ scope: 'federal:bills:119', staleRunning: 1 });
    expect(checkOf({ ...healthySections(), runs: [stale] }, 'no-stale-running-runs')).toMatchObject(
      {
        status: 'warn',
        observed: '1 running rows older than 6 h: federal:bills:119',
      },
    );
  });

  it('failed-items warns with the kinds; expired-watermark-holds warns per scope', () => {
    const failing = scopeRuns({
      scope: 'senate:votes:119-2',
      latest: {
        ...scopeRuns().latest,
        counts: {
          ...ZERO_RUN_COUNTS,
          failed: 2,
          failedByKind: { 'menu-lost-votes': 1, 'tally-mismatch': 1 },
          holdsExpired: 1,
          holdsExpiredOldestAt: '2026-09-20T04:00:00.000Z',
        },
      },
      unresolvedExpiredHolds: { count: 1, oldestAt: '2026-09-20T04:00:00.000Z' },
    });
    const sections = { ...healthySections(), runs: [failing] };
    expect(checkOf(sections, 'failed-items')).toMatchObject({
      status: 'warn',
      observed: 'senate:votes:119-2: failed 2 (menu-lost-votes 1, tally-mismatch 1)',
    });
    expect(checkOf(sections, 'expired-watermark-holds')).toMatchObject({ status: 'warn' });
    expect(checkOf(sections, 'expired-watermark-holds').observed).toContain(
      'senate:votes:119-2: 1 since 2026-09-20',
    );
  });

  it('expired-watermark-holds names a remedy per scope (M1-13 AC5a)', () => {
    const senate = scopeRuns({
      source: 'senate_gov',
      scope: 'senate:votes:119-1',
      unresolvedExpiredHolds: { count: 1, oldestAt: '2025-03-12T04:00:00.000Z' },
    });
    const bills = scopeRuns({
      source: 'congress_gov',
      scope: 'federal:bills:119',
      unresolvedExpiredHolds: { count: 2, oldestAt: '2026-09-20T04:00:00.000Z' },
    });
    const holds = checkOf(
      { ...healthySections(), generatedAt: '2026-10-02T05:12:55.000Z', runs: [senate, bills] },
      'expired-watermark-holds',
    );
    expect(holds.status).toBe('warn');
    expect(holds.observed).toBe(
      [
        'senate:votes:119-1: 1 since 2025-03-12 — after the fix: just ingest federal --congress 119 --only votes --refresh (a full pass of every Senate session clears the hold); for a vote that was never stored, --since 2026-10-01 also retries it and clears the hold once it loads (an older date re-fetches House roll calls too)',
        'federal:bills:119: 2 since 2026-09-20 — after the fix: just ingest federal --congress 119 --only bills --since 2026-09-20 (the hold clears once a run loads the bill)',
      ].join(', '),
    );
  });

  it('expired-watermark-holds reads the record, not the latest run (M1-12 AC10)', () => {
    // The latest run is clean, yet an earlier expiry was never re-covered: still a warning.
    const cleanLatest = scopeRuns({
      scope: 'senate:votes:119-2',
      unresolvedExpiredHolds: { count: 2, oldestAt: '2026-09-20T04:00:00.000Z' },
    });
    const onRecord = checkOf(
      { ...healthySections(), runs: [cleanLatest] },
      'expired-watermark-holds',
    );
    expect(onRecord).toMatchObject({
      status: 'warn',
      expectation: 'no expired watermark hold is still on record',
    });
    expect(onRecord.observed).toContain('senate:votes:119-2: 2 since 2026-09-20');
    // A legacy row's expiry has no instant.
    const legacy = scopeRuns({ unresolvedExpiredHolds: { count: 1, oldestAt: null } });
    expect(
      checkOf({ ...healthySections(), runs: [legacy] }, 'expired-watermark-holds').observed,
    ).toContain('indiana:bills:2026: 1 — after the fix: just ingest indiana --session 2026 --full');
    // The latest run expired a hold, but a covering run cleared the record: pass.
    const covered = scopeRuns({
      latest: { ...scopeRuns().latest, counts: { ...ZERO_RUN_COUNTS, holdsExpired: 1 } },
    });
    expect(
      checkOf({ ...healthySections(), runs: [covered] }, 'expired-watermark-holds'),
    ).toMatchObject({ status: 'pass', observed: 'none' });
  });
});

describe('Indiana', () => {
  it('indiana-roster: 100/50 pass, a vacancy warns, a district with two holders fails', () => {
    expect(checkOf(healthySections(), 'indiana-roster').status).toBe('pass');
    const vacant = healthySections();
    const withVacancy: QaReportSections = {
      ...vacant,
      roster: {
        ...vacant.roster,
        indiana: [
          {
            chamber: 'house',
            seats: 100,
            filled: 99,
            vacantDistricts: ['IN-HD-07'],
            overfullDistricts: [],
          },
          { chamber: 'senate', seats: 50, filled: 50, vacantDistricts: [], overfullDistricts: [] },
        ],
      },
    };
    expect(checkOf(withVacancy, 'indiana-roster')).toMatchObject({ status: 'warn' });
    expect(checkOf(withVacancy, 'indiana-roster').observed).toContain('vacant: IN-HD-07');
    const overfull: QaReportSections = {
      ...vacant,
      roster: {
        ...vacant.roster,
        indiana: [
          {
            chamber: 'house',
            seats: 100,
            filled: 99,
            vacantDistricts: ['IN-HD-07'],
            overfullDistricts: ['IN-HD-08'],
          },
          { chamber: 'senate', seats: 50, filled: 50, vacantDistricts: [], overfullDistricts: [] },
        ],
      },
    };
    expect(checkOf(overfull, 'indiana-roster')).toMatchObject({ status: 'fail' });
  });

  it('indiana-roster fails when the district rows are missing (an unseeded map)', () => {
    const sections = healthySections();
    expect(
      checkOf({ ...sections, roster: { ...sections.roster, indiana: [] } }, 'indiana-roster')
        .status,
    ).toBe('fail');
  });

  it('indiana-votes-have-positions: a vote without positions fails, count mismatches warn', () => {
    const without = {
      ...healthySections(),
      votes: [
        voteGroup({
          votesWithoutPositions: 1,
          examples: {
            withoutPositions: ['in:2026:house:rc:9'],
            positionCountMismatches: [],
            implausibleTallies: [],
          },
        }),
      ],
    };
    expect(checkOf(without, 'indiana-votes-have-positions')).toMatchObject({ status: 'fail' });
    expect(checkOf(without, 'indiana-votes-have-positions').observed).toContain(
      'in:2026:house:rc:9',
    );
    const mismatch = { ...healthySections(), votes: [voteGroup({ positionCountMismatches: 3 })] };
    expect(checkOf(mismatch, 'indiana-votes-have-positions').status).toBe('warn');
  });

  it('indiana-voters-resolved: 0.500% passes, 0.510% fails', () => {
    expect(
      checkOf(
        withRate(healthySections(), 'state', 'positions', 50, 10_000),
        'indiana-voters-resolved',
      ),
    ).toMatchObject({
      status: 'pass',
      observed: '0.500% (50 of 10,000 live positions)',
      expectation: '≤ 0.500%',
    });
    expect(
      checkOf(
        withRate(healthySections(), 'state', 'positions', 51, 10_000),
        'indiana-voters-resolved',
      ).status,
    ).toBe('fail');
  });

  it('a failing rate rounds up, so it never prints at or below its bar (M1-13 AC5d)', () => {
    const observed = (unresolved: number, total: number) =>
      checkOf(
        withRate(healthySections(), 'state', 'positions', unresolved, total),
        'indiana-voters-resolved',
      );
    expect(observed(5_004, 1_000_000)).toMatchObject({
      status: 'fail',
      observed: '0.501% (5,004 of 1,000,000 live positions)',
      expectation: '≤ 0.500%',
    });
    expect(observed(50_001, 10_000_000)).toMatchObject({
      status: 'fail',
      observed: '0.501% (50,001 of 10,000,000 live positions)',
    });
    expect(observed(269, 53_732)).toMatchObject({
      status: 'fail',
      observed: '0.501% (269 of 53,732 live positions)',
    });
    expect(observed(50, 10_000)).toMatchObject({
      status: 'pass',
      observed: '0.500% (50 of 10,000 live positions)',
    });
  });

  it('indiana-voter-name-concentration: a name on 10 votes passes, on 11 fails', () => {
    const name = (parents: number) => ({
      ...healthySections(),
      unresolved: {
        ...healthySections().unresolved,
        voters: [
          {
            source: 'openstates' as const,
            session: '2026',
            chamber: 'house' as const,
            name: 'Walker G',
            rows: parents,
            parents,
          },
        ],
      },
    });
    expect(checkOf(name(10), 'indiana-voter-name-concentration').status).toBe('pass');
    expect(checkOf(name(11), 'indiana-voter-name-concentration')).toMatchObject({
      status: 'fail',
      observed: "'Walker G' (2026 house) on 11 votes",
    });
  });

  describe('indiana-voter-chamber-mismatch (M2-14)', () => {
    const blakeOnSenate: QaVoterChamberMismatch = {
      session: '2026',
      chamber: 'senate',
      voterName: 'Johnson',
      legislatorSlug: 'blake-johnson',
      legislatorName: 'Blake Johnson',
      kind: 'not-seated',
      positions: 301,
      votes: 301,
    };
    const zayNoTerms: QaVoterChamberMismatch = {
      session: '2026',
      chamber: 'senate',
      voterName: 'Zay',
      legislatorSlug: 'andy-zay',
      legislatorName: 'Andy Zay',
      kind: 'no-terms',
      positions: 6,
      votes: 6,
    };
    const withMismatches = (
      voterChamberMismatches: readonly QaVoterChamberMismatch[],
    ): QaReportSections => ({ ...healthySections(), voterChamberMismatches });

    it('passes with no entries', () => {
      expect(checkOf(withMismatches([]), 'indiana-voter-chamber-mismatch')).toEqual({
        id: 'indiana-voter-chamber-mismatch',
        status: 'pass',
        observed:
          "every live Indiana position is credited to a member seated in the vote's chamber that day",
        expectation:
          "no live Indiana position credited to a legislator without a live term in the vote's chamber on the vote date (fail); none credited to a legislator with no terms at all (warn)",
      });
    });

    it('warns when only no-terms legislators are credited', () => {
      expect(checkOf(withMismatches([zayNoTerms]), 'indiana-voter-chamber-mismatch')).toMatchObject(
        {
          status: 'warn',
          observed: "2026 senate 'Zay' → andy-zay (no terms): 6 positions on 6 votes",
        },
      );
    });

    it('fails on any cross-chamber attribution, listing it first', () => {
      const result = checkOf(
        withMismatches([blakeOnSenate, zayNoTerms]),
        'indiana-voter-chamber-mismatch',
      );
      expect(result).toMatchObject({
        status: 'fail',
        observed:
          "2026 senate 'Johnson' → blake-johnson: 301 positions on 301 votes, 2026 senate 'Zay' → andy-zay (no terms): 6 positions on 6 votes",
      });
      expect(hasFailingCheck(evaluateQaChecks(withMismatches([blakeOnSenate])))).toBe(true);
    });
  });

  describe('indiana-open-first-term-seating (M2-17)', () => {
    const tyler: QaOpenFirstTermSeating = {
      session: '2026',
      chamber: 'senate',
      legislatorSlug: 'tyler-johnson',
      legislatorName: 'Tyler Johnson',
      termStartOn: '2026-11-04',
      termStartSource: 'derived',
      positions: 50,
      votes: 1,
      earliestVotedOn: '2026-01-14',
      latestVotedOn: '2026-01-14',
    };
    const RULE =
      "no live Indiana position is seated only because its legislator's earliest term, whose start is derived, counts as open backwards";

    it('passes with no group, still stating the open-term split', () => {
      expect(checkOf(healthySections(), 'indiana-open-first-term-seating')).toEqual({
        id: 'indiana-open-first-term-seating',
        status: 'pass',
        observed:
          '0 positions on 0 votes (0 legislators) seated only through the open-first-term allowance; open Indiana terms: 150 published starts, 0 derived',
        expectation: RULE,
      });
    });

    it('warns (never fails) on any group, stating the distinct SQL totals', () => {
      const sections: QaReportSections = {
        ...healthySections(),
        openFirstTermSeatings: [
          tyler,
          { ...tyler, session: '2025', positions: 2_000, votes: 40 },
          {
            ...tyler,
            legislatorSlug: 'ann-vermilion',
            termStartSource: 'published',
            positions: 3,
            votes: 2,
          },
        ],
        openFirstTermSeatingTotals: { positions: 2_053, votes: 41, legislators: 2 },
        indianaOpenTermStarts: { published: 1, derived: 149 },
      };
      expect(checkOf(sections, 'indiana-open-first-term-seating')).toEqual({
        id: 'indiana-open-first-term-seating',
        status: 'warn',
        observed:
          '2,053 positions on 41 votes (2 legislators) seated only through the open-first-term allowance; open Indiana terms: 1 published starts, 149 derived',
        expectation: RULE,
      });
      expect(hasFailingCheck(evaluateQaChecks(sections))).toBe(false);
    });

    it('takes the vote count from the distinct totals, never the sum of the groups (three legislators, one roll call)', () => {
      const shared = { ...tyler, positions: 1, votes: 1 };
      const sections: QaReportSections = {
        ...healthySections(),
        openFirstTermSeatings: [
          shared,
          { ...shared, legislatorSlug: 'ann-vermilion' },
          { ...shared, legislatorSlug: 'bea-bluff' },
        ],
        openFirstTermSeatingTotals: { positions: 3, votes: 1, legislators: 3 },
      };
      expect(checkOf(sections, 'indiana-open-first-term-seating').observed).toMatch(
        /^3 positions on 1 vote \(3 legislators\) seated only/,
      );
    });
  });

  it('indiana-sponsors-resolved: 0.50% passes, above fails', () => {
    expect(
      checkOf(
        withRate(healthySections(), 'state', 'sponsorships', 5, 1_000),
        'indiana-sponsors-resolved',
      ).status,
    ).toBe('pass');
    expect(
      checkOf(
        withRate(healthySections(), 'state', 'sponsorships', 6, 1_000),
        'indiana-sponsors-resolved',
      ).status,
    ).toBe('fail');
  });

  it('presiding-officer warns on two credited legislators or an unresolved Speaker position', () => {
    const base = healthySections();
    const two: QaReportSections = {
      ...base,
      presidingOfficer: [
        {
          session: '2026',
          chamber: 'house',
          positions: 388,
          unresolved: 0,
          legislators: [
            { legislatorId: 'a', name: 'Todd Huston', votes: 380 },
            { legislatorId: 'b', name: 'Someone Else', votes: 8 },
          ],
        },
      ],
    };
    expect(checkOf(two, 'presiding-officer')).toMatchObject({ status: 'warn' });
    expect(checkOf(two, 'presiding-officer').observed).toContain(
      'Todd Huston ×380, Someone Else ×8',
    );
    const unresolved: QaReportSections = {
      ...base,
      presidingOfficer: [
        { session: '2026', chamber: 'house', positions: 3, unresolved: 3, legislators: [] },
      ],
    };
    expect(checkOf(unresolved, 'presiding-officer').status).toBe('warn');
  });

  it('indiana-votes-moved warns on any move in an Indiana bills scope', () => {
    const moved = { ...healthySections(), runs: [scopeRuns({ votesMovedTotal: 2 })] };
    expect(checkOf(moved, 'indiana-votes-moved')).toMatchObject({ status: 'warn' });
    const federalScope = {
      ...healthySections(),
      runs: [scopeRuns({ scope: 'federal:votes:119-2', votesMovedTotal: 2 })],
    };
    expect(checkOf(federalScope, 'indiana-votes-moved').status).toBe('pass');
  });

  it('votes-without-bills fails on an Indiana vote without a bill and only counts federal ones', () => {
    const federalOnly = {
      ...healthySections(),
      votes: [
        voteGroup({
          source: 'senate_gov',
          chamber: 'senate',
          session: '119',
          congressSession: 2,
          withoutBill: 120,
          withoutBillByMotionKind: { cloture: 40, nomination: 80 },
        }),
      ],
    };
    expect(checkOf(federalOnly, 'votes-without-bills')).toMatchObject({
      status: 'pass',
      observed: 'Indiana 0; federal: senate_gov senate 119-2: cloture 40, nomination 80',
    });
    const indiana = { ...healthySections(), votes: [voteGroup({ withoutBill: 1 })] };
    expect(checkOf(indiana, 'votes-without-bills').status).toBe('fail');
  });
});

describe('federal', () => {
  it('federal-delegation: 9 + 2 pass, fewer warn, more fail', () => {
    const base = healthySections();
    const withMembers = (members: ReturnType<typeof fullDelegation>) => ({
      ...base,
      roster: { ...base.roster, federal: { congress: 119, members } },
    });
    expect(checkOf(base, 'federal-delegation').status).toBe('pass');
    expect(checkOf(withMembers(fullDelegation().slice(1)), 'federal-delegation').status).toBe(
      'warn',
    );
    expect(
      checkOf(
        withMembers([...fullDelegation(), ...fullDelegation().slice(0, 1)]),
        'federal-delegation',
      ).status,
    ).toBe('fail');
  });

  it('federal-people-resolved fails on a single unresolved federal position or sponsorship', () => {
    expect(
      checkOf(
        withRate(healthySections(), 'federal', 'positions', 1, 6_084),
        'federal-people-resolved',
      ).status,
    ).toBe('fail');
    expect(
      checkOf(
        withRate(healthySections(), 'federal', 'sponsorships', 1, 2_104),
        'federal-people-resolved',
      ).status,
    ).toBe('fail');
  });

  it('federal-delegation-positions fails on a count mismatch, naming examples', () => {
    const sections = {
      ...healthySections(),
      votes: [
        voteGroup({
          source: 'congress_gov',
          session: '119',
          congressSession: 1,
          positionCountMismatches: 1,
          examples: {
            withoutPositions: [],
            positionCountMismatches: ['119-1-7'],
            implausibleTallies: [],
          },
        }),
      ],
    };
    expect(checkOf(sections, 'federal-delegation-positions')).toMatchObject({ status: 'fail' });
    expect(checkOf(sections, 'federal-delegation-positions').observed).toContain('119-1-7');
  });

  it('federal-partial-bills warns on a partial bill with a live sponsorship or vote', () => {
    const sections = {
      ...healthySections(),
      bills: [
        {
          level: 'federal' as const,
          source: 'congress_gov' as const,
          session: '119',
          billType: 'hr',
          bills: 10,
          partial: 4,
          withoutLiveVersions: 0,
          withTrackedSponsorship: 10,
          voteLinked: 2,
          partialLinked: 3,
        },
      ],
    };
    expect(checkOf(sections, 'federal-partial-bills')).toMatchObject({
      status: 'warn',
      observed: '3 partial bills with a live Indiana sponsorship or vote (4 partial of 10)',
    });
  });

  it('clerk-sourced-votes warns above 25 in a session; house-vote-tallies warns on a low tally', () => {
    const house = (overrides: Parameters<typeof voteGroup>[0]) => ({
      ...healthySections(),
      votes: [
        voteGroup({ source: 'congress_gov', session: '119', congressSession: 2, ...overrides }),
      ],
    });
    expect(checkOf(house({ clerkSourced: 25 }), 'clerk-sourced-votes').status).toBe('pass');
    expect(checkOf(house({ clerkSourced: 26 }), 'clerk-sourced-votes').status).toBe('warn');
    expect(
      checkOf(
        house({
          implausibleTallies: 1,
          examples: {
            withoutPositions: [],
            positionCountMismatches: [],
            implausibleTallies: ['119-1-2'],
          },
        }),
        'house-vote-tallies',
      ),
    ).toMatchObject({ status: 'warn', observed: '1 votes (e.g. 119-1-2)' });
  });

  it('identifier-conflicts fails on a missing required identifier and warns on the rest', () => {
    const base = healthySections();
    expect(
      checkOf(
        {
          ...base,
          identity: {
            ...base.identity,
            federalMissingIdentifiers: [{ name: 'Senator A', chamber: 'senate', missing: ['lis'] }],
          },
        },
        'identifier-conflicts',
      ),
    ).toMatchObject({ status: 'fail', observed: 'Senator A (senate) lacks lis' });
    expect(
      checkOf(
        {
          ...base,
          identity: {
            ...base.identity,
            indianaPersonIdConflicts: [{ personId: 'ocd-person/x', legislators: ['A', 'B'] }],
          },
        },
        'identifier-conflicts',
      ).status,
    ).toBe('warn');
    expect(
      checkOf(
        {
          ...base,
          identity: {
            ...base.identity,
            federalIdentifiersOnStateLegislators: [
              { name: 'State Senator', scheme: 'bioguide', value: 'B001299' },
            ],
          },
        },
        'identifier-conflicts',
      ).status,
    ).toBe('warn');
    expect(
      checkOf(
        {
          ...base,
          identity: {
            ...base.identity,
            crosswalk: { lastRunAt: null, status: 'succeeded', conflicts: 1 },
          },
        },
        'identifier-conflicts',
      ).status,
    ).toBe('warn');
  });
});

describe('hasFailingCheck', () => {
  it('is true only when some check failed', () => {
    const checks = evaluateQaChecks(withRate(healthySections(), 'federal', 'positions', 1, 10));
    expect(hasFailingCheck(checks)).toBe(true);
    expect(
      hasFailingCheck(
        evaluateQaChecks({ ...healthySections(), runs: [scopeRuns({ staleRunning: 1 })] }),
      ),
    ).toBe(false);
  });
});

describe('LSA digests (M2-11 §7.1)', () => {
  const coverageExpectation =
    'every bill with a digest upstream and a live version has one current digest on its latest version; ≥ 85.000% of bills and joint resolutions have one; only vehicle bills lack one upstream';

  it('indiana-digest-coverage passes on the observed 2026 coverage', () => {
    expect(checkOf(healthySections(), 'indiana-digest-coverage')).toEqual({
      id: 'indiana-digest-coverage',
      status: 'pass',
      observed:
        '2026: 697 of 759 bills and joint resolutions have a current digest (91.831%); 62 without one upstream (62 vehicle bills, 0 others); resolutions 174 of 176',
      expectation: coverageExpectation,
    });
  });

  it('passes with no Indiana bills at all', () => {
    expect(checkOf({ ...healthySections(), digests: [] }, 'indiana-digest-coverage')).toMatchObject(
      {
        status: 'pass',
        observed: 'no Indiana bills',
      },
    );
  });

  it('warns below 85% of bills and joint resolutions, with the upstream remedy', () => {
    const low = digestCoverage({ eligibleWithCurrentDigest: 645 });
    const result = checkOf({ ...healthySections(), digests: [low] }, 'indiana-digest-coverage');
    expect(result.status).toBe('warn');
    expect(result.observed).toContain(
      '645 of 759 bills and joint resolutions have a current digest (84.980%)',
    );
    expect(result.observed).toContain('upstream has no digest yet');
  });

  it.each([
    [850, 'pass'],
    [849, 'warn'],
  ] as const)(
    'the 85%% boundary: %i of 1,000 bills and joint resolutions → %s',
    (withDigest, status) => {
      const coverage = digestCoverage({
        eligibleBills: 1_000,
        eligibleWithCurrentDigest: withDigest,
      });
      expect(
        checkOf({ ...healthySections(), digests: [coverage] }, 'indiana-digest-coverage').status,
      ).toBe(status);
    },
  );

  it('passes at exactly 85%', () => {
    const edge = digestCoverage({ eligibleBills: 100, eligibleWithCurrentDigest: 85 });
    expect(
      checkOf({ ...healthySections(), digests: [edge] }, 'indiana-digest-coverage').status,
    ).toBe('pass');
  });

  it('warns when a bill other than a vehicle bill has no digest upstream, and lists it', () => {
    const coverage = digestCoverage({
      eligibleWithoutSourceDigest: 63,
      examples: {
        sourceDigestNotCurrent: [],
        sourceDigestDeferred: [],
        multipleCurrentDigests: [],
        nonVehicleWithoutSourceDigest: ['HB 1500'],
      },
    });
    const result = checkOf(
      { ...healthySections(), digests: [coverage] },
      'indiana-digest-coverage',
    );
    expect(result.status).toBe('warn');
    expect(result.observed).toContain('63 without one upstream (62 vehicle bills, 1 others)');
    expect(result.observed).toContain('2026 without a digest upstream: HB 1500');
  });

  it('never judges simple and concurrent resolutions', () => {
    const coverage = digestCoverage({ resolutions: 176, resolutionsWithCurrentDigest: 0 });
    expect(
      checkOf({ ...healthySections(), digests: [coverage] }, 'indiana-digest-coverage').status,
    ).toBe('pass');
  });

  it('fails when a bill with a digest upstream has none current, naming it and the loader remedy', () => {
    const coverage = digestCoverage({
      sourceDigestNotCurrent: 2,
      examples: {
        sourceDigestNotCurrent: ['HB 1001', 'SR 4'],
        sourceDigestDeferred: [],
        multipleCurrentDigests: [],
        nonVehicleWithoutSourceDigest: [],
      },
    });
    const result = checkOf(
      { ...healthySections(), digests: [coverage] },
      'indiana-digest-coverage',
    );
    expect(result.status).toBe('fail');
    expect(result.observed).toMatch(
      /^2026: 2 with a digest upstream but none current \(HB 1001, SR 4\); re-run `just ingest indiana --session <s> --bill <ids>` \(or `--full`\); if it persists, the digest loader is wrong: open a defect\. 2026: 697 of 759/,
    );
    expect(hasFailingCheck(evaluateQaChecks({ ...healthySections(), digests: [coverage] }))).toBe(
      true,
    );
  });

  it('fails when a bill has several current digests, even if coverage is also low', () => {
    const coverage = digestCoverage({
      eligibleWithCurrentDigest: 10,
      multipleCurrentDigests: 1,
      examples: {
        sourceDigestNotCurrent: [],
        sourceDigestDeferred: [],
        multipleCurrentDigests: ['SB 2'],
        nonVehicleWithoutSourceDigest: [],
      },
    });
    const result = checkOf(
      { ...healthySections(), digests: [coverage] },
      'indiana-digest-coverage',
    );
    expect(result.status).toBe('fail');
    expect(result.observed).toContain('2026: 1 with several current digests (SB 2)');
  });

  describe('deferred digests: upstream digest, no live version yet (M2-13)', () => {
    const healthySummary =
      '2026: 697 of 759 bills and joint resolutions have a current digest (91.831%); 62 without one upstream (62 vehicle bills, 0 others); resolutions 174 of 176';
    const deferredRemedy =
      'upstream has a digest but no bill version yet; the next run that sees a version attaches it; if a bill stays listed after the weekly rescan, check its versions upstream';
    const twoDeferred = {
      sourceDigestDeferred: 2,
      examples: {
        sourceDigestNotCurrent: [],
        sourceDigestDeferred: ['HB 1999', 'SB 9'],
        multipleCurrentDigests: [],
        nonVehicleWithoutSourceDigest: [],
      },
    } as const;

    it('warns, names the bills and gives the deferred remedy; the summary is unchanged', () => {
      const sections = { ...healthySections(), digests: [digestCoverage(twoDeferred)] };
      const result = checkOf(sections, 'indiana-digest-coverage');
      expect(result).toEqual({
        id: 'indiana-digest-coverage',
        status: 'warn',
        observed: `${healthySummary}; 2026: 2 with a digest upstream but no version yet (HB 1999, SB 9); ${deferredRemedy}`,
        expectation: coverageExpectation,
      });
      expect(result.observed).not.toContain('upstream has no digest yet');
      expect(hasFailingCheck(evaluateQaChecks(sections))).toBe(false);
    });

    it('fails when a bill with a live version is also not current, without mentioning the deferred ones', () => {
      const coverage = digestCoverage({
        sourceDigestNotCurrent: 1,
        sourceDigestDeferred: 2,
        examples: { ...twoDeferred.examples, sourceDigestNotCurrent: ['HB 1001'] },
      });
      const result = checkOf(
        { ...healthySections(), digests: [coverage] },
        'indiana-digest-coverage',
      );
      expect(result.status).toBe('fail');
      expect(result.observed).toContain(
        '2026: 1 with a digest upstream but none current (HB 1001)',
      );
      expect(result.observed).not.toContain('no version yet');
      expect(result.observed).not.toContain('HB 1999');
    });

    it('gives one warn listing both the deferred bills and the low ratio, with both remedies', () => {
      const coverage = digestCoverage({ ...twoDeferred, eligibleWithCurrentDigest: 645 });
      const result = checkOf(
        { ...healthySections(), digests: [coverage] },
        'indiana-digest-coverage',
      );
      expect(result.status).toBe('warn');
      expect(result.observed).toContain('(84.980%)');
      expect(result.observed).toContain(
        '2026: 2 with a digest upstream but no version yet (HB 1999, SB 9)',
      );
      expect(result.observed).toContain('upstream has no digest yet');
      expect(result.observed.endsWith(deferredRemedy)).toBe(true);
    });

    it('orders the observation: summary, deferred, non-vehicle lists, then remedies', () => {
      const coverage = digestCoverage({
        sourceDigestDeferred: 1,
        eligibleWithoutSourceDigest: 63,
        examples: {
          sourceDigestNotCurrent: [],
          sourceDigestDeferred: ['SB 9'],
          multipleCurrentDigests: [],
          nonVehicleWithoutSourceDigest: ['HB 1500'],
        },
      });
      const { observed } = checkOf(
        { ...healthySections(), digests: [coverage] },
        'indiana-digest-coverage',
      );
      const positions = [
        'have a current digest',
        'no version yet (SB 9)',
        '2026 without a digest upstream: HB 1500',
        'upstream has no digest yet',
        deferredRemedy,
      ].map((fragment) => observed.indexOf(fragment));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    });

    it('lists each session with deferred bills, and only those', () => {
      const deferred2027 = digestCoverage({ ...twoDeferred, session: '2027' });
      const { observed, status } = checkOf(
        { ...healthySections(), digests: [digestCoverage(), deferred2027] },
        'indiana-digest-coverage',
      );
      expect(status).toBe('warn');
      expect(observed).toContain('2027: 2 with a digest upstream but no version yet');
      expect(observed).not.toContain('2026: 2 with a digest upstream but no version yet');
    });

    it('does not move the coverage sentence (AC2): the summary text is identical with or without deferred bills', () => {
      const plain = checkOf(healthySections(), 'indiana-digest-coverage').observed;
      const withDeferred = checkOf(
        {
          ...healthySections(),
          digests: [
            digestCoverage({
              sourceDigestDeferred: 3,
              examples: { ...twoDeferred.examples, sourceDigestDeferred: ['HB 1', 'HB 2', 'HB 3'] },
            }),
          ],
        },
        'indiana-digest-coverage',
      ).observed;
      expect(plain).toBe(healthySummary);
      expect(withDeferred.startsWith(`${healthySummary}; `)).toBe(true);
    });
  });

  it('summaries-official-only passes on CRS and LSA rows', () => {
    expect(checkOf(healthySections(), 'summaries-official-only')).toEqual({
      id: 'summaries-official-only',
      status: 'pass',
      observed: '2,257 summaries, all official text (crs 1,386, lsa 871)',
      expectation:
        'every summary is official text (CRS or LSA); no generated text at launch (CLAUDE.md)',
    });
  });

  it('summaries-official-only fails on any generated row', () => {
    const result = checkOf(
      {
        ...healthySections(),
        summaryProvenance: { generatedRows: 2, byGenerator: { crs: 10, llm: 1, lsa: 5 } },
      },
      'summaries-official-only',
    );
    expect(result.status).toBe('fail');
    expect(result.observed).toBe(
      '2 of 16 summaries are not official text (crs 10, llm 1, lsa 5); find the writer; generated summaries need their own card',
    );
  });
});

describe('latest-action-drift (M2-18 U1)', () => {
  const driftCheck = (sections: ReturnType<typeof healthySections>) =>
    evaluateQaChecks(sections).find((entry) => entry.id === 'latest-action-drift');

  it('passes at 0 drifted bills in every source', () => {
    expect(driftCheck(healthySections())).toEqual({
      id: 'latest-action-drift',
      status: 'pass',
      observed: 'openstates 0 of 935; congress_gov 0 of 2,993',
      expectation:
        '0 bills whose latest_action_* differs from the newest live action (fix: just ingest repair-latest-actions)',
    });
  });

  it('fails on one drifted bill and names the examples and the repair command', () => {
    const sections = {
      ...healthySections(),
      latestActionDrift: [
        {
          source: 'openstates',
          billsWithLiveActions: 935,
          drifted: 62,
          exampleSlugs: ['hb-1001-2026', 'hb-1003-2026'],
        },
        { source: 'congress_gov', billsWithLiveActions: 2_993, drifted: 0, exampleSlugs: [] },
      ],
    } as const;
    const result = driftCheck(sections);
    expect(result?.status).toBe('fail');
    expect(result?.observed).toBe(
      'openstates 62 of 935 (hb-1001-2026, hb-1003-2026 …); congress_gov 0 of 2,993',
    );
    expect(result?.expectation).toContain('just ingest repair-latest-actions');
  });

  it('a report with no bill sources passes with "no bills"', () => {
    expect(driftCheck({ ...healthySections(), latestActionDrift: [] })).toMatchObject({
      status: 'pass',
      observed: 'no bills',
    });
  });
});

describe('federal-detail-pending (M2-18 U3)', () => {
  const N = QA_THRESHOLDS.federalDetailPendingRunsWarn;

  /** One congress with one partial bill that has waited `runs` runs, grouped as the section does. */
  function pendingAfter(runs: number, partialBills = 41) {
    return {
      ...healthySections(),
      federalDetailPending: [
        {
          congress: '119',
          scope: 'federal:bills:119',
          partialBills,
          overdue: runs >= N ? [{ slug: 'hr-123-119', runsSinceCreated: runs }] : [],
          overdueAtWarn: runs >= N ? 1 : 0,
          overdueAtFail: runs >= 2 * N ? 1 : 0,
          maxRunsSinceCreated: runs,
        },
      ],
    };
  }

  const pendingCheck = (sections: ReturnType<typeof healthySections>) =>
    evaluateQaChecks(sections).find((entry) => entry.id === 'federal-detail-pending');

  it.each([
    [N - 1, 'pass'],
    [N, 'warn'],
    [2 * N - 1, 'warn'],
    [2 * N, 'fail'],
  ] as const)('%i runs since created → %s', (runs, status) => {
    expect(pendingCheck(pendingAfter(runs))?.status).toBe(status);
  });

  it('names the oldest bill and its run count, and the partial total', () => {
    expect(pendingCheck(pendingAfter(30))?.observed).toBe(
      '1 federal bills without detail after ≥ 12 bills runs (oldest: hr-123-119 after 30 runs); 41 partial in total',
    );
  });

  it('the expectation gives both thresholds, the congress and the --hydrate remedy', () => {
    const expectation = pendingCheck(pendingAfter(N))?.expectation ?? '';
    expect(expectation).toBe(
      'no federal bill without detail after 12 completed bills runs (warn) / 24 (fail); run: just ingest federal --congress 119 --only bills --hydrate',
    );
  });

  it('passes with no partial bills, and says how long the oldest has waited when under N', () => {
    expect(pendingCheck(healthySections())).toMatchObject({
      status: 'pass',
      observed: 'no federal bill without detail',
    });
    expect(pendingCheck(pendingAfter(3))?.observed).toBe(
      '41 partial federal bills, none after ≥ 12 bills runs (most: 3)',
    );
  });

  it('a failing check makes just qa exit 3', () => {
    expect(hasFailingCheck(evaluateQaChecks(pendingAfter(2 * N)))).toBe(true);
    expect(hasFailingCheck(evaluateQaChecks(pendingAfter(2 * N - 1)))).toBe(false);
  });
});

describe('federal-detail-pending hint with several congresses (M2-18)', () => {
  const entry = (congress: string) => ({
    congress,
    scope: `federal:bills:${congress}`,
    partialBills: 1,
    overdue: [],
    overdueAtWarn: 0,
    overdueAtFail: 0,
    maxRunsSinceCreated: 0,
  });
  const expectationFor = (congresses: readonly string[]) =>
    evaluateQaChecks({ ...healthySections(), federalDetailPending: congresses.map(entry) }).find(
      (item) => item.id === 'federal-detail-pending',
    )?.expectation;

  it.each([
    [['119', '120'], '--congress 119 and 120 --only bills'],
    [['118', '119', '120'], '--congress 118, 119 and 120 --only bills'],
  ] as const)('%j → %s', (congresses, hint) => {
    expect(expectationFor(congresses)).toContain(hint);
  });
});
